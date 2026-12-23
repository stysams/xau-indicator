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

export function usidxKlineUrl(tf, limit) {
  return '/api/v4/tradfi/symbols/' + SYMBOL + '/klines?kline_type=' + encodeURIComponent(tf) + '&limit=' + encodeURIComponent(limit);
}

export function usidxReady() {
  const m = state.usidxMeta;
  return !!(m && m.synced && state.wsOk && canPush() && state.usidxSub === m.tf && m.tf === usidxTf() && m.asked >= usidxCount());
}

// 定时检查用：推送已衔接时不需要请求
export function usidxDue(nowMs) {
  if (!state.ind.usidx || usidxReady()) return false;
  const m = state.usidxMeta;
  if (state.wsOk && canPush()) return true;
  return !m || m.tf !== usidxTf() || nowMs - m.at >= POLL_MS;
}

// 只订阅与主图同周期的 K 线；重新连接后传 reset 重新订阅
export function syncUsidxSub(reset) {
  if (reset) state.usidxSub = '';
  const want = state.ind.usidx && canPush() && state.wsOk ? usidxTf() : '';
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
  if (!state.ind.usidx) return false;
  syncUsidxSub();
  if (usidxReady()) return true;
  if (state.usidxInflight) return false;
  const reqId = ++state.usidxReqId;
  const tf = usidxTf();
  const count = usidxCount();
  let ok = false;
  state.usidxInflight = true;
  try {
    const raw = await getJson(usidxKlineUrl(tf, count), {
      isStale: () => !state.ind.usidx || reqId !== state.usidxReqId,
    });
    if (!raw || !state.ind.usidx || reqId !== state.usidxReqId) return false;
    const bars = parseKlines(raw);
    if (tf === usidxTf()) {
      state.usidxBars = bars;
      state.usidxMeta = { tf: tf, asked: count, synced: true, at: Date.now() };
      syncUsidxTicker();
      ok = true;
    }
  } catch (e) {
    return false;
  } finally {
    if (reqId === state.usidxReqId) state.usidxInflight = false;
  }
  // 请求途中换了周期，按新周期重取
  return ok || loadUsidx();
}

export function clearUsidx() {
  state.usidxReqId += 1;
  state.usidxInflight = false;
  state.usidxTicker = null;
  state.usidxMeta = null;
  state.usidxBars = [];
  syncUsidxSub();
}

// 推送的美元指数 K 线。返回 true 表示图上数据有更新
export function pushUsidxBar(tf, bar) {
  const m = state.usidxMeta;
  if (!state.ind.usidx || !m || tf !== m.tf || !state.usidxBars.length) return false;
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
