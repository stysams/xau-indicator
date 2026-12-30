import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createNewsReader } from '../news-feeds.cjs';

// 仅使用本地样本，不依赖上游当日的标题或网络连通性。
const minute = 60000;
const start = Date.parse('2026-12-30T01:00:00Z');
let at = start;
let mode = 'normal';
const calls = [];
const date = new Date(start - 5 * minute).toUTCString();
const feed = (body) => '<rss version="2.0"><channel>' + body + '</channel></rss>';
const item = (title, link, when = date) => '<item><title>' + title + '</title><link>' + link +
  '</link><pubDate><![CDATA[' + when + ']]></pubDate><description>不应返回正文</description></item>';
const read = createNewsReader(async (address, opts) => {
  calls.push({ address, opts });
  const { origin, pathname } = new URL(address);
  const link = origin + pathname + '/article';
  if (mode === 'fail') throw new Error('连接失败');
  if (mode === 'partial') {
    if (origin.includes('fxstreet')) return new Response('<html>不可用</html>');
    if (pathname.includes('speeches')) return new Response('x'.repeat(256 * 1024 + 1));
    return new Response(null, { status: 304 });
  }
  const valid = item('Fed &amp; FX &#x2014; &#39;USD&#39;', '<![CDATA[' + link + ']]>');
  return new Response(feed(valid + valid +
    item('<![CDATA[<b>Gold</b> & USD]]>', link + '-2', new Date(start - minute).toUTCString()) +
    item('无效时间', link + '-3', 'unknown') +
    item('未来时间', link + '-4', 'Fri, 01 Jan 2027 00:00:00 GMT') +
    item('外部链接', 'https://other.example/news') +
    item('错误协议', 'javascript:alert(1)') +
    item('带凭据', link.replace('https://', 'https://name@'))), { headers: { etag: '"v1"' } });
}, () => at);

const [snapshot, shared] = await Promise.all([read(), read()]);
assert.strictEqual(shared, snapshot);
assert.equal(calls.length, 4, '并发只访问每个源一次');
assert.ok(calls.every(({ opts }) => opts.redirect === 'error' && opts.signal instanceof AbortSignal));
assert.equal(snapshot.checkedAt, start);
assert.equal(snapshot.nextCheckAt, start + minute);
assert.equal(snapshot.sources.length, 4);
assert.ok(snapshot.sources.every((s) => s.ok && s.at === start));
assert.ok(snapshot.sources.every((s) => s.delivery.n === 0 && s.delivery.medianMs == null));
assert.equal(snapshot.items.length, 8);
assert.equal(snapshot.items[0].title, 'Gold & USD');
assert.equal(snapshot.items.at(-1).title, "Fed & FX — 'USD'");
assert.deepEqual(Object.keys(snapshot.items[0]).sort(), ['publishedAt', 'receivedAt', 'source', 'title', 'url']);
assert.ok(snapshot.items.every((it) => it.receivedAt === start && it.publishedAt < start));
at += minute - 1;
assert.strictEqual(await read(), snapshot);
assert.equal((await read()).nextCheckAt, at + 1, '缓存命中后距最早的上游刷新只剩一毫秒');
at += 1;
const next = await read();
assert.equal(calls.length, 7, '一分钟后刷新三个来源，CNBC 按小时缓存');
assert.equal(next.checkedAt, at);
assert.equal(next.nextCheckAt, at + minute);
assert.ok(next.items.every((it) => it.receivedAt === start), '重复出现的消息保留首次接收时间');
assert.ok(calls.slice(4).every(({ opts }) => opts.headers['If-None-Match'] === '"v1"'));
mode = 'partial';
at += minute;
const partial = await read();
assert.equal(partial.sources.filter((s) => !s.ok).length, 2);
assert.equal(partial.sources.find((s) => s.name === 'FXStreet').at, start + minute);
assert.equal(partial.sources.find((s) => s.name === '美联储公告').at, at, '304 更新检查时间');
assert.deepEqual(partial.items, snapshot.items, '单个来源失败时只在短时间内保留已获取条目');
at = start + 60 * minute - 3000;
assert.equal((await read()).nextCheckAt, at + 3000, '按所有来源中最早到期的 CNBC 缓存设定下一次检查');
mode = 'fail';
at += 60 * minute;
const stale = await read();
assert.ok(stale.sources.every((s) => !s.ok && s.at > 0));
assert.equal(stale.nextCheckAt, at + minute, '上游全部失败也要尊重重试间隔');
assert.deepEqual(stale.items, [], '失败后不再显示过期缓存');
const unavailable = createNewsReader(async () => new Response('失败', { status: 503 }), () => at);
assert.ok((await unavailable()).sources.every((s) => !s.ok && s.at === 0));
at = start;
const slowReader = createNewsReader(async (address) => {
  if (address.includes('fxstreet')) at += 4000;
  return new Response(feed(item('News', new URL(address).origin + '/news')));
}, () => at);
const slow = await slowReader();
assert.equal(slow.checkedAt, start + 4000);
assert.equal(slow.nextCheckAt, start + minute, '请求耗时不能累加到下一次检查间隔');

// 连续轮询中只计尚未发现过的链接，冷启动和中断后恢复时不累加。
let clock = start, token = 'old', title = '原题', fail = false;
const tracked = createNewsReader(async (address) => {
  if (fail) throw Error('中断');
  return new Response(feed(item(title, new URL(address).origin + '/' + token, new Date(clock - 12000).toUTCString())));
}, () => clock);
assert.equal((await tracked()).sources[0].delivery.n, 0);
clock += minute;
token = 'new';
const lag = (await tracked()).sources[0].delivery;
assert.deepEqual(lag, { intervalMs: minute, n: 1, medianMs: 12000, p90Ms: 12000 });
clock += minute;
title = '修订标题';
assert.equal((await tracked()).sources[0].delivery.n, 1);
clock += minute;
fail = true;
await tracked();
clock += minute;
fail = false;
token = 'recovery';
assert.equal((await tracked()).sources[0].delivery.n, 1);
clock += 5 * minute;
token = 'resume';
assert.equal((await tracked()).sources[0].delivery.n, 1);

// 直接装载服务端请求处理器，验证路由优先级和来源不可由用户指定。
const entry = new URL('../serve.js', import.meta.url);
const require = createRequire(entry);
let handler;
vm.runInNewContext(readFileSync(entry, 'utf8'), {
  require(name) {
    if (name === 'http') return { createServer(fn) { handler = fn; return { on() {}, listen() {} }; } };
    if (name === './news-feeds.cjs') return { patternNews: async () => snapshot };
    if (name === './research-rates.cjs') return { researchRates: async () => ({ date: '2026-12-28' }) };
    return require(name);
  },
  __dirname: fileURLToPath(new URL('..', entry)), process: { env: {} }, Buffer, URL,
});
function call(url, method = 'GET') {
  return new Promise((resolve) => {
    let code;
    handler({ method, url, headers: {} }, {
      writeHead(status) { code = status; },
      end(body) { resolve({ code, body }); },
    });
  });
}
const reply = await call('/api/pattern-news');
assert.equal(reply.code, 200);
assert.deepEqual(JSON.parse(reply.body), snapshot);
assert.equal((await call('/api/pattern-news?url=https://other.example')).code, 400);
assert.equal((await call('/api/pattern-news', 'POST')).code, 405);
assert.equal((await call('/api/pattern-news/other')).code, 404);
assert.deepEqual(JSON.parse((await call('/api/research-rates')).body), { date: '2026-12-28' });
assert.equal((await call('/api/research-rates?url=https://other.example')).code, 400);
assert.equal((await call('/api/research-rates', 'POST')).code, 405);
console.log('PASS pattern-news-feeds');
