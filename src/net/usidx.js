import { tfSpanMs } from '../core/bars.js';
import { mkt, state } from '../state.js';
import { getJson, parseKlines, upsertBar } from './rest.js';
import { wsSend } from './ws.js';

const SYMBOL = 'USIDX';
const MAX_BARS = 480;
// 没有推送可用时（永续连的是另一条通道，或推送断开）才按这个间隔轮询
const POLL_MS = 60000;
// 美元指数清淡时会缺分钟，断档补拉不能太勤
const RESYNC_GAP_MS = 300000;
const FRESH_REST_MS = 15000;

const usidxTf = () => (state.tf === '10s' ? '1m' : state.tf);
const usidxCount = () => Math.min(state.limit, MAX_BARS);
const canPush = () => mkt().kind !== 'perp';
const patternNeedsUsidx = () => state.mkt === 'xau' && state.tf === '1m' && state.ind.pattern && state.patternMode === 'enhanced';
const usidxNeeded = () => state.ind.usidx || patternNeedsUsidx();
let pending = null;

// 副图与黄金一分钟增强档共用一条订阅。只有两边都关闭时才释放历史、在途请求和推送。
export async function syncPatternFeeds() {
  if (!usidxNeeded()) {
    if (!state.usidxSub && !state.usidxMeta && !state.usidxInflight && !state.usidxBars.length) return false;
    clearUsidx();
    return true;
  }
  if ((state.usidxMeta && state.usidxMeta.tf !== usidxTf()) || (pending && pending.tf !== usidxTf())) clearUsidx();
  return loadUsidx();
}

export function usidxKlineUrl(tf, limit) {
  return '/api/v4/tradfi/symbols/' + SYMBOL + '/klines?kline_type=' + encodeURIComponent(tf) + '&limit=' + encodeURIComponent(limit);
}

export function usidxReady() {
  const m = state.usidxMeta;
  return !!(m && m.synced && state.wsOk && canPush() && state.usidxSub === m.tf && m.tf === usidxTf() && m.asked >= usidxCount());
}

// 定时检查用：推送已衔接时不需要请求
export function usidxDue(nowMs) {
  if (!usidxNeeded()) return false;
  const m = state.usidxMeta;
  if (usidxReady()) {
    // 黄金的推送仍在线时，美元指数也可能单独停止更新。增强档每分钟最多补拉一次。
    const last = state.usidxBars.at(-1);
    if (!patternNeedsUsidx() || nowMs - m.at < POLL_MS || (last && nowMs - last.t * 1000 < 2 * POLL_MS)) return false;
    m.synced = false;
  }
  if (state.wsOk && canPush()) return true;
  return !m || m.tf !== usidxTf() || nowMs - m.at >= POLL_MS;
}

// 只订阅与主图同周期的 K 线；重新连接后传 reset 重新订阅
export function syncUsidxSub(reset) {
  if (reset) state.usidxSub = '';
  const want = usidxNeeded() && canPush() && state.wsOk ? usidxTf() : '';
  if (want === state.usidxSub) return;
  const time = Math.floor(Date.now() / 1000);
  if (state.usidxSub) wsSend({ time: time, channel: 'tradfi.candlesticks', event: 'unsubscribe', payload: [state.usidxSub, SYMBOL] });
  if (want) wsSend({ time: time, channel: 'tradfi.candlesticks', event: 'subscribe', payload: [want, SYMBOL] });
  state.usidxSub = want;
}

// 现价取最后一根收盘，不另外请求报价
function syncUsidxTicker() {
  const last = state.usidxBars[state.usidxBars.length - 1];
  state.usidxTicker = last ? { last: last.c } : null;
}

export async function loadUsidx() {
  if (!usidxNeeded()) return false;
  syncUsidxSub();
  if (usidxReady()) return true;
  if (state.usidxInflight) return false;
  const reqId = ++state.usidxReqId;
  const tf = usidxTf();
  const count = usidxCount();
  const request = { tf, pushed: new Map() };
  pending = request;
  let ok = false;
  state.usidxInflight = true;
  try {
    const raw = await getJson(usidxKlineUrl(tf, count), {
      isStale: () => !usidxNeeded() || reqId !== state.usidxReqId,
    });
    if (!raw || !usidxNeeded() || reqId !== state.usidxReqId) return false;
    const bars = parseKlines(raw);
    if (tf === usidxTf()) {
      if (!bars.length) return false;
      // 初次加载和断档补拉期间可能恰好跨过收盘，保留推送的更新和新开的一根。
      const merged = new Map(bars.map((b) => [b.t, b]));
      const lastT = bars.at(-1).t;
      if (state.usidxMeta?.tf === tf) {
        for (const b of state.usidxBars) if (b.t > lastT) merged.set(b.t, b);
      }
      request.pushed.forEach((b, t) => merged.set(t, b));
      state.usidxBars = [...merged.values()].sort((a, b) => a.t - b.t).slice(-MAX_BARS);
      state.usidxMeta = { tf: tf, asked: count, synced: true, at: Date.now() };
      syncUsidxTicker();
      ok = true;
    }
  } catch (e) {
    return false;
  } finally {
    if (pending === request) pending = null;
    if (reqId === state.usidxReqId) state.usidxInflight = false;
  }
  // 请求途中换了周期，按新周期重取
  return ok || loadUsidx();
}

export function clearUsidx() {
  pending = null;
  state.usidxReqId += 1;
  state.usidxInflight = false;
  state.usidxTicker = null;
  state.usidxMeta = null;
  state.usidxBars = [];
  syncUsidxSub();
}

// 推送的美元指数 K 线。返回 true 表示图上数据有更新
export function pushUsidxBar(tf, bar) {
  if (!usidxNeeded() || tf !== usidxTf()) return false;
  if (pending?.tf === tf) pending.pushed.set(bar.t, bar);
  const m = state.usidxMeta;
  if (!m || tf !== m.tf || !state.usidxBars.length) return false;
  const last = state.usidxBars[state.usidxBars.length - 1];
  if (bar.t - last.t > tfSpanMs(tf) / 1000 && Date.now() - m.at > RESYNC_GAP_MS) m.synced = false;
  state.usidxBars = upsertBar(state.usidxBars, bar, MAX_BARS);
  syncUsidxTicker();
  return true;
}

// 推送重新连上：跨过收盘的那根可能不完整，标记后补拉；休市刚拉完 15 秒内不重复重拉
export function markStaleUsidx(nowMs) {
  const m = state.usidxMeta;
  if (!m) return;
  const last = state.usidxBars[state.usidxBars.length - 1];
  if (!last) { m.synced = false; return; }
  const barCloseMs = last.t * 1000 + tfSpanMs(m.tf);
  if (barCloseMs <= nowMs && (barCloseMs > (m.at || 0) || nowMs - (m.at || 0) >= FRESH_REST_MS)) {
    m.synced = false;
  }
}
