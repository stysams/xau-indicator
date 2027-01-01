import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.localStorage = { getItem() { return null; }, setItem() {} };
globalThis.location = { protocol: 'https:', host: 'desk.example.com' };
globalThis.document = {
  getElementById() { return null; },
  documentElement: { dataset: {} },
};

const { state } = await import('../src/state.js');
const { getJson, hasDirectBridge, resetRestRoutes } = await import('../src/net/rest.js');
const { wsUrl } = await import('../src/net/ws.js');

// 1) 永续 REST 默认由浏览器直连 https://api.gateio.ws，且不带 X-Gate-API-Host 避免 CORS 预检
resetRestRoutes();
state.apiRetryAt = 0;
const calls = [];
globalThis.fetch = async (url, options) => {
  calls.push({ url, headers: (options && options.headers) || {} });
  return { ok: true, status: 200, text: async () => JSON.stringify([{ t: 1, c: '100' }]) };
};
const futPath = '/api/v4/futures/usdt/candlesticks?contract=BTC_USDT&interval=1m&limit=10';
const futData = await getJson(futPath);
assert.deepEqual(futData, [{ t: 1, c: '100' }]);
assert.equal(calls.length, 1);
assert.equal(calls[0].url, 'https://api.gateio.ws' + futPath);
assert.equal(calls[0].headers['X-Gate-API-Host'], undefined, '直连不附带自定义头，避免触发预检');
assert.equal(state.restRoute, 'direct');

// 2) 永续直连网络/CORS 失败时自动回退服务端代理，且冷却内不再重复试错
calls.length = 0;
resetRestRoutes();
globalThis.fetch = async (url, options) => {
  calls.push({ url, headers: (options && options.headers) || {} });
  if (url.startsWith('https://')) throw new TypeError('Failed to fetch');
  return { ok: true, status: 200, text: async () => JSON.stringify([{ t: 2, c: '101' }]) };
};
const fallbackData = await getJson(futPath);
assert.deepEqual(fallbackData, [{ t: 2, c: '101' }]);
assert.deepEqual(calls.map((c) => c.url), ['https://api.gateio.ws' + futPath, 'https://fx-api.gateio.ws' + futPath, futPath]);
assert.equal(state.restRoute, 'proxy');

calls.length = 0;
await getJson(futPath);
assert.equal(calls.length, 1, '冷却期内直接走服务端代理');
assert.equal(calls[0].url, futPath);

// 3) 直连遇到 429 时不回退服务器，直接触发 8 秒熔断
calls.length = 0;
resetRestRoutes();
state.apiRetryAt = 0;
globalThis.fetch = async (url) => {
  calls.push({ url });
  return { ok: false, status: 429, text: async () => JSON.stringify({ label: 'TOO_MANY_REQUESTS' }) };
};
await assert.rejects(() => getJson(futPath), /限流/);
assert.equal(calls.length, 1, '直连 429 不回退到服务器代理');
assert.ok(state.apiRetryAt > Date.now());
state.apiRetryAt = 0;

// 4) TradFi REST 在检测到客户端桥接时优先走桥接（客户自己 IP）
calls.length = 0;
resetRestRoutes();
const bridgeCalls = [];
globalThis.__gateDirectFetch = async (url) => {
  bridgeCalls.push(url);
  return { status: 200, text: JSON.stringify({ data: { list: [{ t: '1', c: '2600' }] } }), transportError: false };
};
assert.equal(hasDirectBridge(), true);
const tradfiPath = '/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=1m&limit=10';
const tradfiData = await getJson(tradfiPath);
assert.equal(tradfiData.data.list[0].c, '2600');
assert.deepEqual(bridgeCalls, ['https://api.gateio.ws' + tradfiPath]);
assert.equal(calls.length, 0, '走桥接时不消耗服务器代理');
assert.equal(state.restRoute, 'bridge');

// 5) 桥接传输失败时自动无缝回退服务器代理；429 则不回退
calls.length = 0;
globalThis.fetch = async (url) => {
  calls.push({ url });
  return { ok: true, status: 200, text: async () => JSON.stringify({ data: { list: [{ t: '2', c: '2601' }] } }) };
};
globalThis.__gateDirectFetch = async () => ({ status: 0, text: '', transportError: true, error: 'timeout' });
const tradfiFallback = await getJson(tradfiPath);
assert.equal(tradfiFallback.data.list[0].c, '2601');
assert.equal(calls.length, 1);
assert.equal(calls[0].url, tradfiPath);
assert.equal(state.restRoute, 'proxy');

calls.length = 0;
resetRestRoutes();
state.apiRetryAt = 0;
globalThis.__gateDirectFetch = async () => ({ status: 429, text: '<html>rate</html>', transportError: false });
await assert.rejects(() => getJson(tradfiPath), /限流/);
assert.equal(calls.length, 0, '桥接 429 不把压力转给服务器');
delete globalThis.__gateDirectFetch;
state.apiRetryAt = 0;

// 6) WS 直连失败后走代理，但超过重试窗口后会恢复尝试浏览器直连
state.mkt = 'xau';
state.wsDirectFailed = true;
state.wsDirectRetryAt = Date.now() + 60000;
assert.equal(wsUrl(), 'wss://desk.example.com/ws/tradfi', '冷却期内使用服务端 WS 转发');
state.wsDirectRetryAt = Date.now() - 1;
assert.equal(wsUrl(), 'wss://fx-ws.gateio.ws/v4/ws/tradfi', '冷却到期后恢复尝试直连 Gate WS');

// 7) 校验油猴脚本与 Chrome 扩展文件语法及白名单拦截行为
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tools/gate-direct-ext/manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.host_permissions, ['https://api.gateio.ws/*', 'https://www.gatenode.cash/*']);

function runUserScriptTest() {
  const posted = [];
  const gmCalls = [];
  let onMessage;
  const win = {
    addEventListener(ev, fn) { if (ev === 'message') onMessage = fn; },
    postMessage(msg) { posted.push(msg); },
  };
  const doc = {
    documentElement: { dataset: {} },
    querySelector(sel) { return sel === 'meta[name="xau-indicator"]' ? {} : null; },
  };
  const ctx = {
    window: win,
    document: doc,
    URL,
    Set,
    GM_xmlhttpRequest(opts) {
      gmCalls.push(opts);
      opts.onload({ status: 200, responseText: '{"ok":true}' });
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'tools/gate-direct.user.js'), 'utf8'), ctx);
  assert.equal(doc.documentElement.dataset.gateDirect, '1');
  assert.equal(posted[0].type, 'GATE_DIRECT_READY');

  // 允许的 Gate 公共行情 URL
  onMessage({ source: win, data: { type: 'GATE_DIRECT_REQ', id: 'ok1', url: 'https://api.gateio.ws/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=1m&limit=10' } });
  assert.equal(gmCalls.length, 1);
  assert.equal(gmCalls[0].anonymous, true);
  assert.equal(posted.at(-1).id, 'ok1');
  assert.equal(posted.at(-1).status, 200);

  // 非法域名或非公共路径必须被白名单拒绝
  for (const bad of [
    'https://evil.example.com/api/v4/tradfi/symbols/XAUUSD/klines',
    'http://api.gateio.ws/api/v4/tradfi/symbols/XAUUSD/klines',
    'https://api.gateio.ws/api/v4/spot/accounts',
  ]) {
    onMessage({ source: win, data: { type: 'GATE_DIRECT_REQ', id: 'bad', url: bad } });
    assert.equal(posted.at(-1).transportError, true, '拒绝非法 URL: ' + bad);
  }
  assert.equal(gmCalls.length, 1, '非法 URL 不得发出任何网络请求');
}
runUserScriptTest();

// 扩展 background.js / content.js 语法校验
new vm.Script(fs.readFileSync(path.join(root, 'tools/gate-direct-ext/background.js'), 'utf8'));
new vm.Script(fs.readFileSync(path.join(root, 'tools/gate-direct-ext/content.js'), 'utf8'));

console.log('PASS direct-fetch, bridge protocol, WS direct retry and extension allowlist');
