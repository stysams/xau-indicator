import assert from 'node:assert/strict';
import { state } from '../src/state.js';
import { bindPatternNews, recheckNews, syncPatternNews } from '../src/net/pattern-news.js';

// 模拟浏览器时间和定时器，不依赖行情重绘、真实网络或墙钟等待。
const minute = 60000;
let now = Date.parse('2026-12-30T02:34:00Z');
let serial = 0;
const jobs = new Map();
Date.now = () => now;
globalThis.setTimeout = (run, ms) => {
  jobs.set(++serial, { run, at: now + ms });
  return serial;
};
globalThis.clearTimeout = (id) => jobs.delete(id);
globalThis.document = { getElementById: () => ({ addEventListener() {} }) };
function onlyJob() {
  assert.equal(jobs.size, 1, '只有一个定时器在等待下一次检查或网络超时');
  return [...jobs.values()][0];
}
function fire() {
  const job = onlyJob();
  jobs.clear();
  now = job.at;
  return job.run();
}

let calls = 0;
let reply = () => ({ checkedAt: now - 56000, nextCheckAt: now + 4000 });
globalThis.fetch = async (url, { signal }) => {
  assert.equal(url, '/api/pattern-news');
  calls++;
  const data = await reply(signal);
  return { ok: true, json: async () => ({ sources: [], items: [], ...data }) };
};
state.mkt = 'xau';
state.tf = '1m';
state.ind.pattern = true;
state.paused = false;
state.patternMode = 'classic';
bindPatternNews(() => syncPatternNews());
assert.equal(jobs.size, 0);
assert.equal(calls, 0);

state.patternMode = 'enhanced';
await Promise.all([syncPatternNews(), syncPatternNews()]);
assert.equal(onlyJob().at, now + 4000, '读到 56 秒前的快照只需再等 4 秒');
now += 3999;
await syncPatternNews();
assert.equal(calls, 1);
assert.equal(onlyJob().at, now + 1);
reply = () => {
  const nextCheckAt = now + minute;
  now += 4000;
  return { checkedAt: now, nextCheckAt };
};
await fire();
assert.equal(calls, 2);
assert.equal(onlyJob().at, now + 56000, '慢请求完成后根据实际到期时间继续等待');
state.paused = true;
syncPatternNews();
assert.equal(jobs.size, 0);
now += 5000;
state.paused = false;
syncPatternNews();
assert.equal(calls, 2);
assert.equal(onlyJob().at, now + 51000, '恢复后继续等待同一到期时间');

reply = () => {
  now += 100;
  return { checkedAt: now - minute, nextCheckAt: now - 50 };
};
await fire();
assert.equal(onlyJob().at, now + 2000, '在途期间过期的快照不能导致连续空转');
reply = () => {
  now += 4000;
  return { checkedAt: now, nextCheckAt: now - 2000 };
};
await fire();
assert.equal(onlyJob().at, now + 2000, '一个慢源返回前其他源已到期，不必再等待整分钟');
for (const next of [undefined, null, '1', 0, minute + 1, -minute]) {
  reply = () => ({ checkedAt: now, nextCheckAt: typeof next === 'number' ? now + next : next });
  await fire();
  assert.equal(onlyJob().at, now + minute, '旧接口或异常到期时间按原间隔重试');
}
reply = () => ({ checkedAt: now, items: null, nextCheckAt: now + 5000 });
await fire();
assert.ok(state.patternNews.failed);
assert.equal(onlyJob().at, now + minute);
reply = (signal) => new Promise((_, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});
const stalled = fire();
assert.equal(onlyJob().at, now + 9000);
fire();
await stalled;
assert.ok(state.patternNews.failed);
assert.equal(onlyJob().at, now + minute, '超时后仍可按原间隔恢复');
const last = state.patternNews;
const pending = fire();
state.patternMode = 'classic';
syncPatternNews();
await pending;
assert.equal(state.patternNews, last);
assert.equal(jobs.size, 0, '退出增强档时取消请求且不再轮询');

// 打开新闻面板后，其他品种和周期也读取；关闭后停止。
Object.assign(state, { newsOpen: true, mkt: 'eth', tf: '5m' });
reply = () => ({ checkedAt: now, nextCheckAt: now + minute });
now += 2 * minute;
const seen = calls;
await syncPatternNews();
assert.equal(calls, seen + 1);
assert.equal(onlyJob().at, now + minute);
await recheckNews();
assert.equal(calls, seen + 2, '手动检查不等定时');
state.newsOpen = false;
syncPatternNews();
assert.equal(jobs.size, 0);
console.log('PASS pattern-news-schedule');
