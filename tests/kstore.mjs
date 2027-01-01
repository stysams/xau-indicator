import { assert } from './_lib/assert.mjs';

globalThis.localStorage = { getItem() { return null; }, setItem() {} };
const { state } = await import('../src/state.js');
const { barsReady, ensureBars, markStaleBars, pushBar } = await import('../src/net/kstore.js');

const NOW = Math.floor(Date.now() / 60000) * 60;
const urls = [];
let fail = false;
let release = null;
let hold = false;
globalThis.fetch = async (url) => {
  urls.push(url);
  if (hold) await new Promise((r) => { release = r; });
  if (fail) return { ok: false, status: 500, text: async () => JSON.stringify({ label: 'ERR' }) };
  const q = new URL(url, 'http://x').searchParams;
  const n = Number(q.get('limit'));
  const span = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '10s': 10 }[q.get('kline_type')];
  const end = Math.floor(NOW / span) * span;
  const list = Array.from({ length: n }, (_, i) => ({ t: String(end - (n - 1 - i) * span), o: '1', h: '2', l: '0.5', c: '1.5' }));
  return { ok: true, status: 200, text: async () => JSON.stringify({ data: { list } }) };
};
const reset = () => { state.mkt = 'xau'; state.reqId += 1; state.mtf = {}; state.barMeta = {}; state.wsOk = true; state.apiRetryAt = 0; urls.length = 0; };

// 1) 主图与多周期同时要同一周期，只发一次请求；之后推送在线就不再请求
reset();
const [a, b] = await Promise.all([ensureBars('1m', 180), ensureBars('1m', 240)]);
assert(urls.length === 1 && a === b && a.length === 240, '并发请求合并为一次，按统一深度取 240 根');
assert(urls[0].includes('/klines?') && !urls[0].includes('ticker'), '只请求 K 线接口');
await ensureBars('1m', 180);
assert(urls.length === 1 && barsReady('1m', 240), '历史已衔接时直接用本地数据');
await ensureBars('1m', 480);
assert(urls.length === 2 && state.mtf['1m'].length === 480, '要更深的历史才重新请求');
await ensureBars('1m', 180);
assert(urls.length === 2, '改回较少根数不再请求');
await ensureBars('1m', 180, true);
assert(urls.length === 3 && urls[2].includes('limit=480'), '手动刷新强制请求，且不缩短已有深度');

// 2) 推送更新同一根与追加新一根，不触发请求；根数保持上限
const bar = (t, c) => ({ t, o: 1, h: 2, l: 0.5, c, v: 0 });
pushBar('1m', bar(NOW, 1.9));
assert(state.mtf['1m'].at(-1).c === 1.9 && state.mtf['1m'].length === 480, '更新正在走的那根');
pushBar('1m', bar(NOW + 60, 2.1));
assert(state.mtf['1m'].at(-1).t === NOW + 60 && state.mtf['1m'].length === 480 && barsReady('1m', 180), '相邻新一根直接续上');

// 3) 推送漏了几根：标记断档。刚拉过历史时不重复补拉，避免循环请求
pushBar('1m', bar(NOW + 300, 2.2));
assert(barsReady('1m', 180), '一分钟内刚请求过，不立即重拉');
state.barMeta['1m'].at = Date.now() - 120000;
pushBar('1m', bar(NOW + 600, 2.3));
assert(!barsReady('1m', 180), '漏推后标记为需要补拉');
const healed = await ensureBars('1m', 180);
assert(barsReady('1m', 180) && healed.at(-1).t === NOW + 600, '补拉后保留接口尚未返回的最新一根');

// 4) 断线重连：只有跨过收盘的周期需要重拉
reset();
await Promise.all([ensureBars('1m', 180), ensureBars('1h', 180)]);
const hourEnd = (state.mtf['1h'].at(-1).t + 3600) * 1000;
markStaleBars(Math.min(hourEnd - 1, (NOW + 61) * 1000));
assert(!barsReady('1m', 180) && barsReady('1h', 180), '1 分已跨收盘要重拉，1 小时仍在同一根不用');
state.wsOk = false;
assert(!barsReady('1h', 180), '推送断开时一律视为未衔接，恢复请求');

// 5) 没有历史时忽略推送；接口失败会抛错且可以重试
reset();
pushBar('1m', bar(NOW, 1));
assert(!state.mtf['1m'] && !barsReady('1m', 1), '只有推送的一根不能当成完整历史');
fail = true;
let threw = false;
try { await ensureBars('1m', 180); } catch (e) { threw = true; }
fail = false;
assert(threw && !barsReady('1m', 180) && (await ensureBars('1m', 180)).length === 240, '失败后可重试');

// 6) 请求途中切换品种，旧品种的数据不能写进来
reset();
hold = true;
release = null;
const old = ensureBars('1m', 180);
while (!release) await new Promise((r) => setTimeout(r, 10));
hold = false;
state.reqId += 1;
state.mkt = 'btc';
release();
assert((await old) === null && !state.mtf['1m'], '切换品种后丢弃旧响应');

// 6a) 请求途中这根收盘并走到下一根：收盘价以推送为准，不能留下没走完的快照
reset();
hold = true;
release = null;
const crossing = ensureBars('1m', 180);
while (!release) await new Promise((r) => setTimeout(r, 10));
hold = false;
pushBar('1m', bar(NOW, 1.77));
pushBar('1m', bar(NOW + 60, 1.88));
release();
const crossed = await crossing;
assert(crossed.length === 240 && crossed.at(-2).t === NOW && crossed.at(-2).c === 1.77, '途中收盘的那根用推送的收盘价');
assert(crossed.at(-1).t === NOW + 60 && crossed.at(-1).c === 1.88 && crossed.at(-3).c === 1.5, '保留途中新开的一根，其余仍用接口数据');

// 6b) 排队中切换品种，未发出的旧品种请求直接跳过，不占用 API 额度
reset();
const queuedUrlsBefore = urls.length;
const p1 = ensureBars('1m', 180);
const p2 = ensureBars('5m', 180);
const p3 = ensureBars('15m', 180);
state.reqId += 1;
const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
assert(r1 === null && r2 === null && r3 === null, '切品种后排队中请求全部返回 null');
assert(urls.length === queuedUrlsBefore, '排队中的旧品种请求直接跳过，不再发出 fetch');

// 6c) 休市期间刚拉完历史（拉取时该根已收盘），15 秒内重连不重复标记过期；超过 15 秒才标记
reset();
await ensureBars('1m', 180);
state.mtf['1m'][state.mtf['1m'].length - 1].t = Math.floor((Date.now() - 3600 * 1000) / 1000);
state.barMeta['1m'].at = Date.now();
markStaleBars(state.barMeta['1m'].at + 500);
assert(barsReady('1m', 180), '休市刚拉完 15 秒内不重复标过期');
markStaleBars(state.barMeta['1m'].at + 16000);
assert(!barsReady('1m', 180), '超过 15 秒后休市数据允许重新检查');

// 7) 黄金 10 秒线没有推送，不进仓库，也不会被判为已衔接
reset();
const ten = await ensureBars('10s', 180);
assert(ten.length === 180 && !state.mtf['10s'] && !barsReady('10s', 1), '10 秒线按需请求');

// 8) 首屏多个周期排队发出：同时最多 2 个，间隔至少 250 毫秒，且先到先发
reset();
let live = 0;
let peak = 0;
const starts = [];
const plain = globalThis.fetch;
globalThis.fetch = async (url) => {
  live += 1;
  peak = Math.max(peak, live);
  starts.push(Date.now());
  await new Promise((r) => setTimeout(r, 400));
  live -= 1;
  return plain(url.replace(/kline_type=\w+/, 'kline_type=1m'));
};
await Promise.all(['1m', '5m', '15m', '1h'].map((tf) => ensureBars(tf, 240)));
assert(peak === 2 && urls.length === 4, '同时最多两个请求');
assert(starts.every((t, i) => !i || t - starts[i - 1] >= 240), '相邻请求保持间隔');

console.log('PASS kstore');
