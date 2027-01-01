import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const code = await readFile(new URL('../src/net/source.js', import.meta.url), 'utf8');
let serial = 0;
async function load(saved, broken = false) {
  let stored = saved, reloads = 0;
  globalThis.localStorage = {
    getItem() { if (broken) throw Error('denied'); return stored; },
    setItem(key, value) { if (broken) throw Error('denied'); if (key === 'gold-minute-api-host') stored = value; },
    removeItem(key) { assert.equal(key, 'gold-minute-api-health'); },
  };
  globalThis.location = { reload() { reloads++; } };
  const mod = await import('data:text/javascript;base64,' + Buffer.from(code + '\n//' + serial++).toString('base64'));
  return { mod, stored: () => stored, reloads: () => reloads };
}
const gold = '/api/v4/tradfi/symbols/XAUUSD/klines';
const perp = '/api/v4/futures/usdt/candlesticks';
const ids = (mod, path, bridge) => mod.apiRoutes(path, bridge).map((r) => r.id);
for (const saved of [null, 'default', 'invalid']) {
  const { mod } = await load(saved);
  assert.equal(mod.selectedApiSource(), 'default');
  assert.deepEqual(ids(mod, perp, false), ['direct:api.gateio.ws', 'direct:fx-api.gateio.ws', 'proxy:', 'proxy:fx-api.gateio.ws', 'proxy:api.gateio.ws', 'proxy:www.gatenode.cash']);
  // 黄金不能跨域直连，fx-api 也没有黄金数据
  assert.deepEqual(ids(mod, gold, false), ['proxy:', 'proxy:api.gateio.ws', 'proxy:www.gatenode.cash']);
  assert.equal(ids(mod, gold, true)[0], 'bridge:api.gateio.ws');
}
// 手动选的域名永远排第一，其余线路仍在后面兜底
for (const [saved, first] of [['api.gateio.ws', 'direct:api.gateio.ws'], ['fx-api.gateio.ws', 'direct:fx-api.gateio.ws'], ['www.gatenode.cash', 'proxy:www.gatenode.cash']]) {
  const { mod } = await load(saved);
  assert.equal(ids(mod, perp, false)[0], first);
  assert.equal(ids(mod, perp, false).length, 6);
}
{
  const session = await load('api.gateio.ws');
  let change;
  const select = { value: '', addEventListener(event, callback) { assert.equal(event, 'change'); change = callback; } };
  session.mod.bindApiSource(select, assert.fail);
  assert.equal(select.value, 'api.gateio.ws');
  change();
  assert.equal(session.reloads(), 0);
  select.value = 'www.gatenode.cash';
  change();
  assert.equal(session.stored(), 'www.gatenode.cash');
  assert.equal(session.reloads(), 1);
  // The old document keeps its source until reload, avoiding mixed in-flight requests.
  assert.equal(session.mod.selectedApiSource(), 'api.gateio.ws');
  const next = await load(session.stored());
  assert.equal(next.mod.selectedApiSource(), 'www.gatenode.cash');
}
{
  const session = await load(null, true);
  let change, message;
  const select = { addEventListener(_, fn) { change = fn; } };
  session.mod.bindApiSource(select, (text) => { message = text; });
  select.value = 'www.gatenode.cash';
  change();
  assert.equal(select.value, 'default');
  assert.match(message, /无法保存/);
  assert.equal(session.reloads(), 0);
}
// All REST consumers use the selected host without changing paths or query strings.
await load('www.gatenode.cash');
const { getJson } = await import('../src/net/rest.js');
globalThis.fetch = async (url, options) => {
  assert.equal(url, '/api/v4/futures/usdt/candlesticks?contract=BTC_USDT&interval=1m');
  assert.equal(options.headers['X-Gate-API-Host'], 'www.gatenode.cash');
  return { ok: true, status: 200, text: async () => JSON.stringify([{ t: 1, c: '10' }]) };
};
assert.deepEqual(await getJson('/api/v4/futures/usdt/candlesticks?contract=BTC_USDT&interval=1m'), [{ t: 1, c: '10' }]);
console.log('PASS per-browser API source selection, reload, storage failure and REST headers');
