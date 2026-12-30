import { tfSpanMs } from '../core/bars.js';
import { px } from '../core/format.js';
import { NOW_TF_LABEL } from './pattern-now.js';
import { PATTERN_MODES, normalizeAtrMult } from './pattern.js';

// 形态信号的点位记录：只记开始记录时的当前单和之后新确认的信号，历史信号不补记。
// 存下的点位不随后续重算改动，只往后判断先到止损还是先到 TP1；不影响近端统计和离线回测。
export const LOG_MAX = 200;

const spanSec = (tf) => tfSpanMs(tf) / 1000;
const TFS = Object.keys(NOW_TF_LABEL);

export const logId = (r) => [r.tf, r.mode, r.t, r.dir].join(':');

// 已走到下一根，信号所在的 K 线才不会再变；末根即使时间到了也等下一根出现
export function logCutoff(klines) {
  const n = (klines || []).length;
  return n >= 2 ? klines[n - 2].t : null;
}

// 本次要记的订单。since 为上次看到的截止 K 线；首次为 null，只取当前仍持有的单。
// 窗口滑动会重排较早的订单，早于 since 才冒出来的属于历史，不记
export function ordersToLog(pack, klines, since) {
  const cut = logCutoff(klines);
  if (cut == null || !pack || !pack.ok || pack.h1Ready === false) return [];
  const list = since == null ? [pack.active] : (pack.history || []).concat(pack.active);
  return list.filter((o) => o && o.t <= cut && (since == null || o.t > since));
}

export function makeLogRecord(order, pack, tf) {
  return normalizeLogRecord({
    t: order.t,
    tf: tf,
    mode: pack.mode,
    snapshot: order.snapshot,
    atr: pack.atrMult,
    observe: !!pack.observeOnly,
    dir: order.dir,
    name: order.pattern && order.pattern.name,
    entry: order.entry,
    // 触达 TP1 后 sl 会移到保本，这里要的是开仓时的止损
    sl: order.origSl,
    tp1: order.tp1,
    tp2: order.tp2,
    nextT: order.t + spanSec(tf),
  });
}

function touched(r, bar) {
  if (r.dir * ((r.dir > 0 ? bar.l : bar.h) - r.sl) <= 0) return 'sl';
  if (r.dir * ((r.dir > 0 ? bar.h : bar.l) - r.tp1) >= 0) return 'tp1';
  return '';
}

// 从 nextT 起逐根判断先到哪一边，返回新记录。口径同 stepOrder：只用已收盘 K 线，同一根两边都触到按止损。
// sources 为各周期没有断档的 K 线。本周期的窗口够不到 nextT 时（页面关了一段时间），改用能覆盖到的更大周期补上；
// 大周期那一根若横跨 nextT 且触到点位，分不清是在信号之前还是之后，标 gap，等有更细的数据再判
export function settleLogRecord(rec, sources) {
  if (rec.result) return rec;
  const r = { ...rec, gap: false };
  const tfs = TFS.slice(TFS.indexOf(r.tf)).filter((tf) => (sources[tf] || []).length >= 2);
  // 本周期的 K 线还没加载好就等一等，不急着用大周期；10 秒线离开该图后不再更新，直接用 1 分起的周期接着判
  if (!tfs.length || (tfs[0] !== r.tf && r.tf !== '10s')) return rec;
  for (;;) {
    const tf = tfs.find((x) => sources[x][0].t <= r.nextT);
    if (!tf) {
      r.gap = true;
      return r;
    }
    const from = r.nextT;
    const bars = sources[tf];
    for (let i = 0; i < bars.length - 1; i++) {
      const bar = bars[i];
      // 黄金日线遇夏令时不足 24 小时，以下一根开盘为准
      const close = Math.min(bar.t + spanSec(tf), bars[i + 1].t);
      if (close <= r.nextT) continue;
      const hit = touched(r, bar);
      if (hit && bar.t < r.nextT) {
        r.gap = true;
        return r;
      }
      r.nextT = close;
      if (hit) {
        r.result = hit;
        r.doneT = close;
        return r;
      }
    }
    if (r.nextT === from) return r;
  }
}

// 先到的那一边离入场多远（价差）：TP1 为正，止损为负；还没出结果时为 null。
// 按显示的价位相减，和表里的入场、止损、TP1 对得上
export function logPoints(r) {
  if (!r.result) return null;
  return r.dir * (Number(px(r.result === 'tp1' ? r.tp1 : r.sl)) - Number(px(r.entry)));
}

// 快照仅保存本地判断摘要，不保存外部文章或人工智能返回内容。
function normalizeSnapshot(s) {
  if (!s || !['bid', 'ask', 'costPx', 'bookAt', 'bookReceivedAt', 'confirmedAt'].every((k) => Number.isFinite(s[k])) ||
      !(s.bid > 0 && s.ask >= s.bid && s.costPx > 0) ||
      ![-1, 0, 1].includes(s.dxyVote) || ![-1, 1].includes(s.trend)) return null;
  const { bid, ask, costPx, bookAt, bookReceivedAt, confirmedAt, dxyVote, trend } = s;
  const snapshot = { bid, ask, costPx, bookAt, bookReceivedAt, confirmedAt, dxyVote, trend };
  for (const key of ['regimeId', 'regime', 'quality', 'news']) {
    if (typeof s[key] === 'string') snapshot[key] = s[key].replace(/[<>&"']/g, '').slice(0, 48);
  }
  if (Number.isFinite(s.newsCheckedAt)) snapshot.newsCheckedAt = s.newsCheckedAt;
  if (typeof s.newsPause === 'boolean') snapshot.newsPause = s.newsPause;
  return snapshot;
}

// 本机存的记录可能缺字段或被改过，不合格的丢弃
export function normalizeLogRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.dir !== 1 && raw.dir !== -1) return null;
  if (!['t', 'entry', 'sl', 'tp1', 'tp2', 'nextT'].every((k) => Number.isFinite(raw[k]))) return null;
  if (!Object.hasOwn(NOW_TF_LABEL, raw.tf) || PATTERN_MODES.indexOf(raw.mode) < 0) return null;
  const done = (raw.result === 'sl' || raw.result === 'tp1') && Number.isFinite(raw.doneT);
  return {
    t: raw.t,
    tf: raw.tf,
    mode: raw.mode,
    atr: normalizeAtrMult(raw.atr),
    observe: raw.mode === 'enhanced' || !!raw.observe,
    ...(raw.mode === 'enhanced' ? { snapshot: normalizeSnapshot(raw.snapshot) } : {}),
    dir: raw.dir,
    // 会拼进表格 HTML，去掉标记字符
    name: String(raw.name || '').replace(/[<>&"']/g, '').slice(0, 24),
    entry: raw.entry,
    sl: raw.sl,
    tp1: raw.tp1,
    tp2: raw.tp2,
    nextT: raw.nextT,
    result: done ? raw.result : '',
    doneT: done ? raw.doneT : null,
    gap: !done && !!raw.gap,
  };
}
