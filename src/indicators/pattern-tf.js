import { tfSpanMs } from '../core/bars.js';
import { pad2, px } from '../core/format.js';
import { tzParts } from '../core/session.js';
import { MTF_LIMIT, mkt, state } from '../state.js';
import { NOW_TF_LABEL } from './pattern-now.js';
import { KC_HTF, KC_HTF_BARS } from './pattern-kc.js';
import { computePatternPlan, kcHtfBars, kcKey, liveOrder, normalizePatternMode, panelAtrMult } from './pattern.js';
import { markText, patternObserveOnly } from './pattern-status.js';

// 收盘确认后多久内算新信号：面板上高亮，1 分图上响一声
export const FRESH_MS = 10 * 60000;

// 面板「大周期信号」要列的周期：1 分图列 3 分到 1 小时，5 分图只列 1 小时；没有 1h 规则的品种不列 1 小时
export function signalTfs() {
  if (!state.ind.pattern) return [];
  const h1 = mkt().patternH1 ? ['1h'] : [];
  if (state.tf === '1m') return ['3m', '5m', '15m'].concat(h1);
  return state.tf === '5m' ? h1 : [];
}

// KC 档启用「只顺 4 小时」时才要用 4 小时 EMA200 定方向
export function kcNeedsHtf() {
  return !!state.ind.pattern && state.patternMode === 'kc' && !!state.patternKcHtf;
}

// 各周期要加载的根数。3 / 5 / 15 分取得和切到那张图时一样多，算出来的订单才对得上；KC 档的 4 小时线要够 EMA200 用
export function signalDepth(tf) {
  if (tf === KC_HTF && kcNeedsHtf()) return KC_HTF_BARS;
  return tf !== '1h' && signalTfs().indexOf(tf) >= 0 ? Math.max(MTF_LIMIT, state.limit) : MTF_LIMIT;
}

// computePatternPlan 内部按 state.tf 判断周期；算别的周期时临时切换，同步算完即还原
function planOn(tf, bars, ticker, now, mode, opts) {
  const cur = state.tf;
  state.tf = tf;
  try {
    return computePatternPlan(bars, ticker, now, mode, opts);
  } finally {
    state.tf = cur;
  }
}

// 不切图读取某个大周期的计划，用推送维护的 K 线计算，设置与切到那张图时相同；没有 1h 规则的品种 1h 返回 null。
// 仅适用于黄金一分钟的档位，大周期对照采用经典档；KC 与指标 1 / 2 / 3 各周期都能算，对照用同一档。
export function getTfSignal(tf, ticker) {
  const h1 = tf === '1h';
  if (h1 && !mkt().patternH1) return null;
  const cur = normalizePatternMode(state.patternMode);
  const mode = cur === 'xaudz' || cur === 'enhanced' ? 'classic' : cur;
  const all = (state.mtf && state.mtf[tf]) || [];
  const bars = h1 ? all : all.slice(-state.limit);
  const daily = h1 ? ((state.mtf && state.mtf['1d']) || []) : null;
  const last = bars[bars.length - 1];
  const dLast = daily && daily[daily.length - 1];
  const live = ticker && Number.isFinite(ticker.last) ? ticker.last : null;
  const now = Date.now();
  // 末根是否已收盘只随时间变化，要进缓存键，否则收盘后仍沿用旧结果
  const closed = !!last && now >= last.t * 1000 + tfSpanMs(tf);
  const atrMult = mode === 'classic' ? panelAtrMult(tf) : null;
  const costFree = !h1 && !!state.patternCostFree;
  const htf = mode === 'kc' ? kcHtfBars() : null;
  const key = [state.mkt, mode, bars.length, bars.length && bars[0].t, last && last.t, last && last.h, last && last.l, last && last.c, closed,
    dLast ? daily.length + '@' + dLast.t : '', live, atrMult, costFree, htf ? kcKey(htf) : ''].join(':');
  const hit = state._tfSignal[tf];
  if (hit && hit.key === key) return hit.pack;
  const pack = planOn(tf, bars, ticker, now, mode, { daily: daily, costFree: costFree, atrMult: atrMult, htf: htf, kcMacd: state.patternKcMacd, kcHtf: state.patternKcHtf });
  pack.observeOnly = patternObserveOnly(state.mkt, tf, mode) || pack.overCost > 0 || atrMult != null || !!(pack.kcChanged && pack.kcChanged.length);
  pack.liveActive = closed ? pack.active : liveOrder(pack.active, last, live);
  state._tfSignal[tf] = { key: key, pack: pack };
  return pack;
}

function bjStamp(ms) {
  const p = tzParts('Asia/Shanghai', new Date(ms));
  return pad2(p.mo) + '-' + pad2(p.d) + ' ' + pad2(p.h) + ':' + pad2(p.mi);
}

const ENDED = { sl: '已止损', be: '已保本', tp2: '已达TP2' };

// 把一个周期的计划整理成「大周期信号」的一行；plan 为 null（没有该规则）时返回 null。
// loaded 为假表示 K 线还没取够，先不下结论
export function tfSignalView(tf, plan, nowMs, loaded) {
  if (!plan) return null;
  const row = { tf: tf, label: NOW_TF_LABEL[tf], dir: 0, observe: !!plan.observeOnly, side: '观望', fresh: false, levels: null, title: '' };
  const side = (dir) => (row.observe ? (dir > 0 ? '偏多' : '偏空') : (dir > 0 ? '做多' : '做空'));
  if (loaded === false || !plan.ok || plan.h1Ready === false) return { ...row, side: '加载中' };
  const o = plan.liveActive || plan.active;
  // 最近一条是持仓期间的提醒时，同样高亮，内容写在悬停提示里
  const note = (plan.marks || []).at(-1);
  const noteAt = note && note.kind ? note.t * 1000 + tfSpanMs(tf) : 0;
  const noteFresh = noteAt > 0 && nowMs - noteAt < FRESH_MS;
  const noteTitle = noteAt ? '北京时间 ' + bjStamp(noteAt) + ' ' + markText(note) : '';
  if (!o) return plan.forming ? { ...row, side: '预备' + side(plan.forming.dir), title: plan.forming.name + '，K 线收盘才确认' } : row;
  const at = o.t * 1000 + tfSpanMs(tf);
  const title = o.pattern.name + '，北京时间 ' + bjStamp(at) + ' 收盘确认，' + (row.observe ? '未通过回测检验，仅观察' : '已通过回测检验') +
    '\n入场 ' + px(o.entry) + (o.sl == null ? '' : ' | 止损 ' + px(o.sl) + (o.breakeven ? '（保本）' : '') + ' | TP1 ' + px(o.tp1) + (o.hitTp1 ? '（已触）' : '') + ' | TP2 ' + px(o.tp2)) +
    (noteTitle ? '\n' + noteTitle : '');
  if (o.status !== 'open') return { ...row, side: ENDED[o.status] || '已离场', title: title };
  return {
    ...row,
    dir: o.dir,
    side: side(o.dir),
    fresh: nowMs - at < FRESH_MS || noteFresh,
    levels: { entry: px(o.entry), sl: px(o.sl), tp1: px(o.tp1), hitTp1: !!o.hitTp1, breakeven: !!o.breakeven },
    title: title,
  };
}

// 该周期最近一次信号的时间，含持仓期间的提醒；没有时为 0
export function lastSignalAt(plan) {
  const m = plan && plan.ok && plan.marks[plan.marks.length - 1];
  return m ? m.t : 0;
}

// 有没有刚确认的新信号。seen 按「设置」记住上次看到的时间：第一次看到、换设置后重排出来的、确认太久的都不提醒
export function isNewSignal(seen, key, tf, plan, nowMs) {
  const t = lastSignalAt(plan);
  const prev = seen.get(key);
  seen.set(key, Math.max(prev || 0, t));
  return prev != null && t > prev && nowMs - (t * 1000 + tfSpanMs(tf)) < FRESH_MS;
}
