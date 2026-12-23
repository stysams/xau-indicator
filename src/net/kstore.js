import { tfSpanMs } from '../core/bars.js';
import { MTF_LIMIT, state, streamTfs } from '../state.js';
import { getJson, klineUrl, parseKlines, upsertBar } from './rest.js';

// K 线仓库：每个周期只向接口要一次历史，之后由推送续上。主图、多周期、AI、报价推导都从这里取。
// 数据仍放在 state.mtf[tf]；state.barMeta[tf] 记录 { asked 已请求的根数, synced 历史与推送是否衔接, at 上次请求时刻 }
const RESYNC_GAP_MS = 60000;
const FRESH_REST_MS = 15000;
const inflight = new Map();

// 已有足够历史、且推送没有断档时为真，此时不需要再请求接口。
// 黄金 10 秒线没有推送，永远不算衔接
export function barsReady(tf, count) {
  const m = state.barMeta[tf];
  const have = (state.mtf[tf] || []).length > 0;
  return !!(m && m.synced && have && state.wsOk && streamTfs().indexOf(tf) >= 0 && m.asked >= (count || 0));
}

// 取某周期至少 count 根。衔接时直接返回本地数据；同一周期的并发请求合并为一次。
// 途中切换品种返回 null；接口失败会抛错，由调用方决定提示还是等下一轮
export function ensureBars(tf, count, force) {
  if (!force && barsReady(tf, count)) return Promise.resolve(state.mtf[tf]);
  const reqId = state.reqId;
  const meta = state.barMeta[tf];
  // 按统一深度请求，主图与多周期才能共用；已经要过更深的历史就不再缩短
  const need = Number(count) || 0;
  const want = tf === '10s' ? need : Math.max(need, MTF_LIMIT, meta ? meta.asked : 0);
  const key = reqId + ':' + tf;
  const running = inflight.get(key);
  if (running && running.want >= want) return running.job;
  const askedAt = Date.now();
  const pushed = new Map();
  const job = getJson(klineUrl(tf, want), { isStale: () => reqId !== state.reqId }).then((raw) => {
    if (reqId !== state.reqId || !raw) return null;
    const bars = parseKlines(raw);
    // 10 秒线由快单模块维护，不进仓库
    if (!bars.length || tf === '10s') return bars;
    const lastT = bars[bars.length - 1].t;
    // 接口返回的是请求那一刻的快照：途中收盘的那根以推送为准，已走到的下一根也要保留
    const newer = (state.mtf[tf] || []).concat([...pushed.values()]).filter((b) => b.t > lastT);
    const merged = new Map(bars.map((b) => [b.t, pushed.get(b.t) || b]));
    newer.forEach((b) => merged.set(b.t, b));
    state.mtf[tf] = [...merged.values()].sort((x, y) => x.t - y.t).slice(-want);
    // 记请求发起的时刻：重连时据此判断最后一根取到时是否已经收盘
    state.barMeta[tf] = { asked: want, synced: true, at: askedAt };
    return state.mtf[tf];
  }).finally(() => {
    const cur = inflight.get(key);
    if (cur && cur.job === job) inflight.delete(key);
  });
  inflight.set(key, { want: want, job: job, pushed: pushed });
  return job;
}

// 推送的 K 线写入仓库。没有历史时忽略，避免只有一两根就被当成完整数据。
// 与上一根不相邻说明中间漏了推送（或刚过休市），标记后由下一轮检查补拉一次
export function pushBar(tf, bar) {
  const running = inflight.get(state.reqId + ':' + tf);
  if (running) running.pushed.set(bar.t, bar);
  const m = state.barMeta[tf];
  const list = state.mtf[tf] || [];
  if (!m || !list.length) return;
  const gap = bar.t - list[list.length - 1].t > tfSpanMs(tf) / 1000;
  if (gap && Date.now() - m.at > RESYNC_GAP_MS) m.synced = false;
  state.mtf[tf] = upsertBar(list, bar, m.asked);
}

// 推送重新连上时调用：断线期间跨过收盘的周期，上一根可能不完整，需要重拉；
// 仍停在同一根的周期不用；休市期间刚从 REST 拉完历史（且拉取前该根就已收盘）15 秒内也不重复重拉
export function markStaleBars(nowMs) {
  Object.keys(state.barMeta).forEach((tf) => {
    const m = state.barMeta[tf];
    const list = state.mtf[tf] || [];
    const last = list[list.length - 1];
    if (!last) { m.synced = false; return; }
    const barCloseMs = last.t * 1000 + tfSpanMs(tf);
    if (barCloseMs <= nowMs && (barCloseMs > (m.at || 0) || nowMs - (m.at || 0) >= FRESH_REST_MS)) {
      m.synced = false;
    }
  });
}
