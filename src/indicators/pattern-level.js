import { pbClosedEnd } from '../core/bars.js';
import { px } from '../core/format.js';
import { mkt, state } from '../state.js';
import { detectBarPattern, detectSweepPattern, wilderAtrSeries } from './pattern.js';

// 形态开单面板的「支压点位」：只按价格形态找支撑 / 压力，不引用「支压」「形态支撑」等指标的计算。
// 只看已收盘 K 线，长度单位是最后一根已收盘 K 线的 ATR14。
//   1. 找点：摆动前高 / 前低，以及出现在一段涨跌末端的反转 K 线形态（吞没、锤子、启明星、扫荡收回等）的极值
//   2. 归区：价差在 ZONE_ATR 内的点合成一个价格区；同侧两次、三次以上为双底 / 三重底（顶部对称）
//   3. 判断：收盘越过价格区再加 BREAK_ATR 才算破位，破位后支撑与压力互换；来回穿越 MAX_FLIPS 次以上视为失效
//   4. 依据多少：同侧次数、守住次数、颈线、突破后回踩守住加分，越久没碰到扣得越多。
//      只用来挑选和区分线型，不代表更容易守住：黄金历史上依据多的点位反弹比例反而略低，见发布说明
export const LEVEL_MIN_BARS = 40;
export const LEVEL_MAX_PER_SIDE = 3;
const SWING_ATR = 1.5;
const ZONE_ATR = 0.35;
const BREAK_ATR = 0.25;
const TOUCH_ATR = 0.1;
const HOLD_ATR = 1;
const MIN_GAP_ATR = 0.7;
const MAX_FLIPS = 3;
const DOUBLE_MIN_BARS = 8;
const CANDLE_LOOKBACK = 8;
const CONTINUATION = new Set(['three_soldiers', 'three_crows', 'inside_up', 'inside_dn']);

function swingSpan(tf) {
  if (tf === '10s') return 6;
  if (tf === '1m') return 5;
  if (tf === '3m' || tf === '5m') return 4;
  return 3;
}

// 摆动高低点：左右各 k 根的极值，且与前一个反向点相差 SWING_ATR 以上；高低交替，同侧连续时留更极端的
function findSwings(bars, atrArr, k, floor) {
  const out = [];
  for (let i = k; i < bars.length - k; i++) {
    let isH = true;
    let isL = true;
    for (let j = i - k; j <= i + k && (isH || isL); j++) {
      if (j === i) continue;
      if (bars[j].h > bars[i].h || (j < i && bars[j].h === bars[i].h)) isH = false;
      if (bars[j].l < bars[i].l || (j < i && bars[j].l === bars[i].l)) isL = false;
    }
    if (isH === isL) continue;
    const p = { i: i, side: isH ? 'res' : 'sup', price: isH ? bars[i].h : bars[i].l };
    const last = out[out.length - 1];
    if (last && last.side === p.side) {
      if (isH ? p.price > last.price : p.price < last.price) out[out.length - 1] = p;
      continue;
    }
    const unit = Math.max(atrArr[i] || 0, floor);
    if (last && Math.abs(p.price - last.price) < SWING_ATR * unit) continue;
    out.push(p);
  }
  return out.map((p) => ({ ...p, kind: 'swing', name: p.side === 'res' ? '前高' : '前低', weight: 1 }));
}

// 反转 K 线形态：看多形态取最低点作支撑，看空形态取最高点作压力。
// 极值必须是此前 CANDLE_LOOKBACK 根里的末端，且其后 3 根没有收盘越过它
function findCandles(bars, atrArr, floor) {
  const out = [];
  for (let i = CANDLE_LOOKBACK + 3; i < bars.length; i++) {
    const p = detectSweepPattern(bars, i, atrArr, CANDLE_LOOKBACK) || detectBarPattern(bars, i, atrArr, 'classic');
    if (!p || CONTINUATION.has(p.code)) continue;
    const up = p.dir > 0;
    const from = i - p.bars + 1;
    let at = from;
    for (let j = from; j <= i; j++) if (up ? bars[j].l < bars[at].l : bars[j].h > bars[at].h) at = j;
    const price = up ? bars[at].l : bars[at].h;
    const slack = 0.1 * Math.max(atrArr[i] || 0, floor);
    let ok = true;
    for (let j = from - CANDLE_LOOKBACK; j < from && ok; j++) ok = up ? bars[j].l >= price - slack : bars[j].h <= price + slack;
    for (let j = i + 1; j <= Math.min(bars.length - 1, i + 3) && ok; j++) ok = up ? bars[j].c >= price : bars[j].c <= price;
    if (ok) out.push({ i: at, side: up ? 'sup' : 'res', price: price, kind: 'candle', name: p.name, weight: 0.35 * p.weight });
  }
  return out;
}

function clusterZones(points, unit) {
  const left = points.slice().sort((a, b) => b.weight - a.weight || b.i - a.i);
  const zones = [];
  while (left.length) {
    const seed = left[0];
    const got = left.filter((p) => Math.abs(p.price - seed.price) <= ZONE_ATR * unit);
    got.forEach((p) => left.splice(left.indexOf(p), 1));
    const prices = got.map((p) => p.price).sort((a, b) => a - b);
    const mid = prices[prices.length >> 1];
    const half = 0.1 * unit;
    zones.push({
      points: got.sort((a, b) => a.i - b.i),
      price: mid,
      lo: Math.min(prices[0], mid - half),
      hi: Math.max(prices[prices.length - 1], mid + half),
    });
  }
  return zones;
}

// 从第一个点之后逐根走到末尾：记录触碰、守住与破位换边
function walkZone(bars, zone, unit) {
  const st = { role: zone.points[0].side, flips: 0, flipI: -1, touches: 0, holds: 0, lastI: zone.points[0].i };
  let touchI = -99;
  let pending = false;
  for (let i = zone.points[0].i + 1; i < bars.length; i++) {
    const k = bars[i];
    const sup = st.role === 'sup';
    if (sup ? k.c < zone.lo - BREAK_ATR * unit : k.c > zone.hi + BREAK_ATR * unit) {
      st.role = sup ? 'res' : 'sup';
      st.flips++;
      st.flipI = i;
      st.touches = 0;
      st.holds = 0;
      st.lastI = i;
      pending = false;
      touchI = i;
      continue;
    }
    if (sup ? k.l <= zone.hi + TOUCH_ATR * unit : k.h >= zone.lo - TOUCH_ATR * unit) {
      if (i - touchI > 3) {
        st.touches++;
        pending = true;
      }
      touchI = i;
      st.lastI = i;
    } else if (pending && (sup ? k.h >= zone.hi + HOLD_ATR * unit : k.l <= zone.lo - HOLD_ATR * unit)) {
      st.holds++;
      pending = false;
    }
  }
  return st;
}

// 同侧相邻两个摆动点构成双底 / 双顶，两点之间的反向极值为颈线，之后收盘越过颈线才算形态成立
function findNeck(bars, swings, role, unit) {
  for (let q = swings.length - 1; q > 0; q--) {
    const a = swings[q - 1].i;
    const b = swings[q].i;
    if (b - a < DOUBLE_MIN_BARS) continue;
    let neck = role === 'sup' ? -Infinity : Infinity;
    for (let j = a; j <= b; j++) neck = role === 'sup' ? Math.max(neck, bars[j].h) : Math.min(neck, bars[j].l);
    let done = false;
    for (let j = b + 1; j < bars.length && !done; j++) {
      done = role === 'sup' ? bars[j].c > neck + BREAK_ATR * unit : bars[j].c < neck - BREAK_ATR * unit;
    }
    return { price: neck, done: done };
  }
  return null;
}

function nameOf(z) {
  const sup = z.role === 'sup';
  if (z.repeat >= 3) return sup ? '三重底' : '三重顶';
  if (z.repeat === 2) return sup ? '双底' : '双顶';
  if (z.neckOf) return z.neckOf + '颈线';
  if (z.flips === 1) return sup ? '前高转支撑' : '前低转压力';
  if (z.flips) return sup ? '跌破后收回' : '突破后跌回';
  if (z.swings.length) return sup ? '前低' : '前高';
  return z.candles[z.candles.length - 1].name;
}

function gradeOf(score) {
  return score >= 3 ? '多' : (score >= 1.6 ? '中' : '少');
}

export function computePatternLevels(klines, end, tf) {
  if (!klines || end == null || end + 1 < LEVEL_MIN_BARS) return { ok: false, need: LEVEL_MIN_BARS, sig: 'empty', res: [], sup: [] };
  const bars = klines.slice(0, end + 1);
  const n = bars.length;
  const floor = mkt().atrFloor || 0;
  const atrArr = wilderAtrSeries(bars, 14);
  const unit = Math.max(atrArr[n - 1] || 0, floor);
  const close = bars[n - 1].c;

  const swings = findSwings(bars, atrArr, swingSpan(tf), floor);
  const zones = clusterZones(swings.concat(findCandles(bars, atrArr, floor)), unit)
    .map((z) => ({ ...z, ...walkZone(bars, z, unit) }))
    .filter((z) => z.flips < MAX_FLIPS);

  zones.forEach((z) => {
    // 破位换边后，之前的点不再算同侧次数
    const cur = z.points.filter((p) => p.i > z.flipI && p.side === z.role);
    z.swings = cur.filter((p) => p.kind === 'swing');
    z.candles = cur.filter((p) => p.kind === 'candle');
    z.repeat = z.swings.filter((p, q, arr) => !q || p.i - arr[q - 1].i >= DOUBLE_MIN_BARS).length;
    z.neck = z.repeat >= 2 ? findNeck(bars, z.swings, z.role, unit) : null;
  });
  zones.forEach((z) => {
    if (!z.neck || !z.neck.done) return;
    const hit = zones.find((o) => o !== z && z.neck.price >= o.lo - ZONE_ATR * unit && z.neck.price <= o.hi + ZONE_ATR * unit);
    if (hit) hit.neckOf = z.role === 'sup' ? '双底' : '双顶';
  });

  const levels = zones
    // 没换过边又没有同侧点，只剩已失效的来源
    .filter((z) => z.flips || z.swings.length || z.candles.length)
    .map((z) => {
      const raw = Math.min(3, z.repeat) + Math.min(0.9, z.candles.reduce((s, p) => s + p.weight, 0)) +
        0.5 * Math.min(3, z.holds) + (z.flips ? (z.holds ? 1 : 0.5) : 0) + (z.neckOf ? 0.8 : 0);
      const score = raw * (1 - 0.4 * (n - 1 - z.lastI) / n);
      const sup = z.role === 'sup';
      return {
        role: z.role,
        price: z.price,
        lo: z.lo,
        hi: z.hi,
        name: nameOf(z),
        grade: gradeOf(score),
        score: score,
        repeat: z.repeat,
        touches: z.touches,
        holds: z.holds,
        flips: z.flips,
        flipI: z.flipI,
        neck: z.neck,
        points: z.points.map((p) => ({ i: p.i, price: p.price, side: p.side, name: p.name })),
        startI: z.points[0].i,
        testing: sup ? close <= z.hi : close >= z.lo,
        dist: Math.max(0, sup ? close - z.hi : z.lo - close),
      };
    });

  // 靠得太近的只留依据更多的，支撑和压力之间也一样；之后每侧先留最近的一个，再按依据多少补足
  const kept = [];
  levels.sort((a, b) => b.score - a.score).forEach((z) => {
    if (kept.every((o) => Math.abs(o.price - z.price) >= MIN_GAP_ATR * unit)) kept.push(z);
  });
  const pick = (role) => {
    const side = kept.filter((z) => z.role === role);
    const near = side.slice().sort((a, b) => a.dist - b.dist)[0];
    return (near ? [near] : []).concat(side.filter((z) => z !== near).slice(0, LEVEL_MAX_PER_SIDE - 1)).sort((a, b) => a.dist - b.dist);
  };
  const res = pick('res');
  const sup = pick('sup');
  return {
    ok: true,
    unit: unit,
    close: close,
    res: res,
    sup: sup,
    sig: [bars[n - 1].t].concat(res.concat(sup).map((z) => z.role + z.price.toFixed(3) + z.grade + z.name)).join('|'),
  };
}

// 主图与面板共用的短标签：只写价格、形态和守住次数
export function levelLabel(z) {
  return (z.role === 'sup' ? '支撑 ' : '压力 ') + px(z.price) + ' ' + z.name + (z.holds ? ' · 守' + z.holds + '次' : '');
}

// 面板与主图提示共用的说明
export function levelTitle(z) {
  const parts = [(z.role === 'sup' ? '支撑 ' : '压力 ') + px(z.price) + '（' + px(z.lo) + '–' + px(z.hi) + '） · ' + z.name + ' · 形态依据' + z.grade];
  if (z.repeat >= 2 && z.neck) {
    parts.push('颈线 ' + px(z.neck.price) + (z.neck.done ? '，已收盘越过，形态成立' : '，尚未越过，形态未成立'));
  }
  if (z.flips) {
    parts.push((z.flips === 1 ? '收盘破位后支撑与压力互换' : '破位后又收盘越回') + (z.holds ? '，之后回踩守住 ' + z.holds + ' 次' : '，还没有回踩确认'));
  }
  else parts.push('形成后再触碰 ' + z.touches + ' 次，守住 ' + z.holds + ' 次');
  parts.push('来源：' + [...new Set(z.points.map((p) => p.name))].join('、'));
  if (z.testing) parts.push('最新收盘在区间内，正在测试');
  return parts.join('\n');
}

export function getPatternLevels(klines) {
  const end = pbClosedEnd(klines);
  const last = klines && klines[end];
  const key = [state.mkt, state.tf, klines && klines.length, klines && klines[0] && klines[0].t, last && last.t, last && last.h, last && last.l, last && last.c].join(':');
  if (state._patternLevelsKey === key && state._patternLevels) return state._patternLevels;
  state._patternLevelsKey = key;
  state._patternLevels = computePatternLevels(klines, end, state.tf);
  return state._patternLevels;
}
