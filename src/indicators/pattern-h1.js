import { ema } from '../core/math.js';
import { tzParts } from '../core/session.js';

// 1 小时形态开单：只顺着日线趋势做。日线按纽约 17:00 切日，与 Gate 黄金日线一致，
// 离线回测由 1 小时线合成、页面直接读日线推送，两边口径相同。
const DAY = 86400;
const HOUR = 3600;

// 已收盘日线少于该数量时 EMA50 还没稳定，不出信号
export const H1_DAILY_MIN = 60;
export const H1_BREAK_LOOKBACK = 20;

// 所属交易日的开盘时刻（纽约 17:00，单位秒）
export function nyDayOpen(t) {
  const p = tzParts('America/New_York', new Date(t * 1000));
  return t - ((p.h + 7) % 24) * HOUR - p.mi * 60 - p.s;
}

export function dailyFromHourly(klines) {
  const out = [];
  let cur = null;
  for (let i = 0; i < (klines || []).length; i++) {
    const k = klines[i];
    const t = nyDayOpen(k.t);
    if (!cur || cur.t !== t) {
      cur = { t: t, o: k.o, h: k.h, l: k.l, c: k.c };
      out.push(cur);
    } else {
      cur.h = Math.max(cur.h, k.h);
      cur.l = Math.min(cur.l, k.l);
      cur.c = k.c;
    }
  }
  return out;
}

// 切换周期时 state.tf 先变、K 线后到，这段时间图上还是旧周期的数据；按最小间隔认出来，避免拿它算 1h 信号
export function isHourlyBars(klines) {
  const n = (klines || []).length;
  if (n < 2) return false;
  let gap = Infinity;
  for (let i = Math.max(1, n - 24); i < n; i++) gap = Math.min(gap, klines[i].t - klines[i - 1].t);
  return gap === HOUR;
}

// 每根 1 小时 K 收盘时可见的日线方向：EMA20 在 EMA50 之上且收盘在 EMA50 之上为 1，反之 -1，其余 0。
// 只用当时已收盘的日线。日线不足、或传入的不是 1 小时 K 线时返回 null。
export function dailyTrendDirs(klines, daily) {
  const n = (klines || []).length;
  if (!isHourlyBars(klines)) return null;
  let src = daily;
  if (!src || src.length < H1_DAILY_MIN) {
    // 图上只有几百根时跨度不够合成，直接判为缺数据
    if (klines[n - 1].t - klines[0].t < H1_DAILY_MIN * DAY) return null;
    src = dailyFromHourly(klines);
  }
  if (src.length < H1_DAILY_MIN) return null;
  const closes = src.map((k) => k.c);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const out = new Int8Array(n);
  let d = -1;
  for (let i = 0; i < n; i++) {
    const now = klines[i].t + HOUR;
    while (d + 1 < src.length && src[d + 1].t + DAY <= now) d++;
    if (d + 1 < H1_DAILY_MIN) continue;
    if (e20[d] > e50[d] && closes[d] > e50[d]) out[i] = 1;
    else if (e20[d] < e50[d] && closes[d] < e50[d]) out[i] = -1;
  }
  return out;
}

// 收盘突破前 20 根高低点
export function detectH1Breakout(klines, i) {
  if (!klines || i < H1_BREAK_LOOKBACK || i >= klines.length) return null;
  let hi = -Infinity;
  let lo = Infinity;
  for (let j = i - H1_BREAK_LOOKBACK; j < i; j++) {
    if (klines[j].h > hi) hi = klines[j].h;
    if (klines[j].l < lo) lo = klines[j].l;
  }
  const c = klines[i].c;
  if (c > hi) return { dir: 1, name: '顺势上破', code: 'h1_break_up', weight: 2, bars: 1 };
  if (c < lo) return { dir: -1, name: '顺势下破', code: 'h1_break_dn', weight: 2, bars: 1 };
  return null;
}
