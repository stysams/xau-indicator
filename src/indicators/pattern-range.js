import { pbClosedEnd, tfSpanMs } from '../core/bars.js';
import { fmtHm, fmtMd, px } from '../core/format.js';
import { mkt, state } from '../state.js';
import { barsMatchTf } from './pattern-now.js';
import { wilderAtrSeries } from './pattern.js';

// 形态开单面板的「震荡区间」：由已平仓的形态单反推，只作图示，不参与开单、统计和点位记录。
//   1. 连续 RANGE_LOSSES 笔以上先到止损，且多空都有，说明两个方向都走不出去
//   2. 区间取第一笔止损单开仓那根到确认那根的最高价与最低价，之后不再改动
//   3. 收盘越过上下沿再加 RANGE_BREAK_ATR 才算破位；破位后新开的单重新计数
// 黄金 1 分经典档两年回看，约八成区间在 2 小时内破位，边沿没有反弹优势，见发布说明；不要用它过滤或开反向单
export const RANGE_LOSSES = 3;
export const RANGE_BREAK_ATR = 0.25;
// 相邻两单隔得太久就不算同一段
const RUN_GAP_BARS = 240;
// 破位后再保留多少根
export const RANGE_KEEP_BARS = 120;

// 按时间先后找出所有区间，只用 end 及之前的已收盘 K 线
export function findOrderRanges(history, klines, end, atrFloor) {
  const out = [];
  const atrArr = wilderAtrSeries(klines.slice(0, end + 1), 14);
  let run = [];
  let last = null; // 当前这段连损已给出的区间
  for (const o of history || []) {
    if (o.exitI > end) break;
    if (o.hitTp1 || o.status !== 'sl') {
      run = [];
      last = null;
      continue;
    }
    const gone = last && last.breakI >= 0 && o.i > last.breakI;
    if (gone || (run.length && o.i - run[run.length - 1].exitI > RUN_GAP_BARS)) {
      run = [];
      last = null;
    }
    run.push(o);
    const longs = run.filter((x) => x.dir > 0).length;
    if (last || run.length < RANGE_LOSSES || !longs || longs === run.length) continue;
    let top = -Infinity;
    let bot = Infinity;
    for (let j = run[0].i; j <= o.exitI; j++) {
      top = Math.max(top, klines[j].h);
      bot = Math.min(bot, klines[j].l);
    }
    const buf = RANGE_BREAK_ATR * Math.max(atrArr[o.exitI] || 0, atrFloor || 0);
    last = { top: top, bot: bot, buf: buf, startI: run[0].i, confirmI: o.exitI, longs: longs, shorts: run.length - longs, breakI: -1, breakDir: 0 };
    for (let j = o.exitI + 1; j <= end && last.breakI < 0; j++) {
      const c = klines[j].c;
      if (c > top + buf || c < bot - buf) {
        last.breakI = j;
        last.breakDir = c > top ? 1 : -1;
      }
    }
    out.push(last);
  }
  return out;
}

// 已给出的区间，键为品种、周期与影响开单的设置。K 线窗口每滑动一根，较早的形态单都可能重排，
// 每次都重算的话区间会事后冒出、变动或消失。所以首次按已加载的 K 线识别，之后只接受新收盘的 K 线上确认的区间，
// 给出后上下沿不再改动。只放内存，重新打开页面会重新识别
const held = new Map();

const pin = (r, klines) => ({
  top: r.top, bot: r.bot, buf: r.buf, longs: r.longs, shorts: r.shorts,
  startT: klines[r.startI].t, confirmT: klines[r.confirmI].t, breakT: null, breakDir: 0,
});

// 最近一个区间，下标按传入的 K 线换算；没有、或破位已超过 RANGE_KEEP_BARS 根时返回 null
export function getOrderRange(klines, pack) {
  if (!klines || !klines.length || !pack || !pack.ok) return null;
  const end = pbClosedEnd(klines);
  const endT = klines[end].t;
  // 切换周期途中、断档未补齐时只临时计算，不留存
  const stable = barsMatchTf(klines, state.tf) && (state.tf === '10s' || !!(state.barMeta[state.tf] && state.barMeta[state.tf].synced));
  const key = [state.mkt, state.tf, pack.mode, pack.atrMult, state.patternCostFree, !!(pack.lossPause && pack.lossPause.on), state.limit].join(':');
  let h = held.get(key);
  // 时间倒退，或离开太久、上次看到的那根已不在窗口里，都重新识别
  if (h && (endT < h.seen || klines[0].t > h.seen)) h = null;
  if (!h || (stable && endT > h.seen)) {
    const r = findOrderRanges(pack.history, klines, end, mkt().atrFloor).pop();
    const fresh = r && (!h || klines[r.confirmI].t > h.seen);
    h = { seen: endT, r: fresh ? pin(r, klines) : (h && h.r) };
    if (stable) held.set(key, h);
  }
  if (!h.r) return null;
  const at = (t) => klines.findIndex((k) => k.t === t);
  const r = { ...h.r };
  for (let i = 0; i <= end && r.breakT == null; i++) {
    const k = klines[i];
    if (k.t > r.confirmT && (k.c > r.top + r.buf || k.c < r.bot - r.buf)) {
      r.breakT = k.t;
      r.breakDir = k.c > r.top ? 1 : -1;
      if (stable) h.r = { ...r };
    }
  }
  const breakI = r.breakT == null ? -1 : at(r.breakT);
  if (r.breakT != null && (breakI < 0 || end - breakI > RANGE_KEEP_BARS)) return null;
  const span = tfSpanMs(state.tf) / 1000;
  return {
    top: r.top, bot: r.bot, longs: r.longs, shorts: r.shorts, breakDir: r.breakDir,
    // 起点已滑出窗口时从第一根画起
    startI: Math.max(0, at(r.startT)), confirmI: at(r.confirmT), breakI: breakI,
    confirmT: r.confirmT + span, breakT: r.breakT == null ? null : r.breakT + span,
  };
}

// 15 分及以上周期，区间常跨天，时间带上日期
const stamp = (sec) => (tfSpanMs(state.tf) >= 900000 ? fmtMd(sec) + ' ' : '') + fmtHm(sec);

// 面板与主图共用的文字
export function orderRangeView(r) {
  const broken = r.breakDir ? stamp(r.breakT) + ' 收盘' + (r.breakDir > 0 ? '上破' : '下破') : '';
  return {
    prices: px(r.bot) + ' – ' + px(r.top),
    status: broken || '震荡中',
    note: stamp(r.confirmT) + ' 确认 · ' + r.longs + ' 多 ' + r.shorts + ' 空止损',
    title: '由形态单反推：' + (r.longs + r.shorts) + ' 笔连续先到止损，多空都有，区间取这段的最高价与最低价。' +
      '收盘越过边沿 ' + RANGE_BREAK_ATR + ' ATR 以上才算破位。\n仅图示，不影响开单、统计和点位记录。',
  };
}
