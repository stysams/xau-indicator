// 默认域名被拦（请求既不成功也不报错）时，自动换线且不拖住后面的请求
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
globalThis.location = { protocol: 'http:', host: '127.0.0.1:8787' };
globalThis.document = { getElementById: () => null, documentElement: { dataset: {} } };
// 时间按 20 倍速走，6 秒超时只等 0.3 秒
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms / 20, ...args);
const realNow = Date.now;
const startAt = realNow();
let shift = 0;
Date.now = () => startAt + (realNow() - startAt) * 20 + shift;

const { state } = await import('../src/state.js');
const { getJson } = await import('../src/net/rest.js');
const { HEALTH_KEY } = await import('../src/net/routes.js');

const calls = [];
let reply;
globalThis.fetch = (url, { headers, signal }) => {
  const host = url.startsWith('https://') ? new URL(url).host : 'proxy:' + (headers['X-Gate-API-Host'] || '');
  calls.push(host);
  const out = reply(host);
  if (out !== 'hang') return Promise.resolve(out);
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
};
const ok = (data) => ({ status: 200, text: async () => JSON.stringify(data) });
const upstream = (message) => ({ status: 502, text: async () => JSON.stringify({ label: 'UPSTREAM', message }) });
const perp = (n) => '/api/v4/futures/usdt/candlesticks?contract=ETH_USDT&interval=1m&limit=' + n;
const gold = (n) => '/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=1m&limit=' + n;

// 1) 主站直连一直挂着：超时后走 fx-api，之后的请求不再碰主站
reply = (host) => (host === 'api.gateio.ws' ? 'hang' : ok([{ t: 1 }]));
const all = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => getJson(perp(n))));
assert.ok(all.every((x) => x[0].t === 1));
assert.equal(calls.filter((h) => h === 'api.gateio.ws').length, 2, '只有最先占用两个请求位的会等超时');
assert.deepEqual([state.restRoute, state.restHost], ['direct', 'fx-api.gateio.ws']);
assert.ok(JSON.parse(store.get(HEALTH_KEY))['direct:api.gateio.ws'], '记在本机，下次打开不用再等');

// 2) 冷却过后再试一次，恢复就用回主站
shift += 16000;
calls.length = 0;
reply = () => ok([{ t: 2 }]);
await getJson(perp(7));
assert.deepEqual(calls, ['api.gateio.ws']);
assert.equal(JSON.parse(store.get(HEALTH_KEY))['direct:api.gateio.ws'], undefined);

// 3) 黄金全部不通：说明每个域名的原因；5 秒内不重复访问，之后整体重试
calls.length = 0;
reply = (host) => upstream(host === 'proxy:www.gatenode.cash' ? '上游 www.gatenode.cash 返回非 JSON' : '上游 api.gateio.ws 连接超时');
await assert.rejects(() => getJson(gold(1)), (e) => e.allBlocked && /api\.gateio\.ws 连接超时；www\.gatenode\.cash 返回网站验证页/.test(e.message));
assert.deepEqual(calls, ['proxy:', 'proxy:api.gateio.ws', 'proxy:www.gatenode.cash']);
await assert.rejects(() => getJson(gold(2)), /都连不上/);
assert.equal(calls.length, 3);
shift += 5100;
reply = () => ok({ data: { list: [] } });
await getJson(gold(3));
assert.equal(calls.length, 4);

// 4) 接口自己的报错不换线
calls.length = 0;
reply = () => ({ status: 400, text: async () => JSON.stringify({ label: 'INVALID_PARAM', message: '参数错误' }) });
await assert.rejects(() => getJson(perp(8)), /参数错误/);
assert.equal(calls.length, 1);
// 5) 偶发 500 会换线，但不停用该域名
calls.length = 0;
reply = (host) => (host === 'api.gateio.ws' ? { status: 500, text: async () => '{"label":"SERVER_ERROR"}' } : ok([{ t: 3 }]));
assert.equal((await getJson(perp(9)))[0].t, 3);
assert.equal(JSON.parse(store.get(HEALTH_KEY))['direct:api.gateio.ws'], undefined);
reply = () => ok([{ t: 4 }]);
await getJson(perp(10));
assert.equal(calls.at(-1), 'api.gateio.ws');
console.log('PASS api failover: timeout, sticky backup, recovery, full outage and API errors');
