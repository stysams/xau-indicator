import { ema } from '../core/math.js';
import { nyDayOpen } from './pattern-h1.js';

// KC 趋势档：双肯特纳通道回拉。规则来自 TradingView 脚本「KC 高级趋势战法 · 双通道回拉」，进场条件与原脚本一致：
// 触及外轨 KC2 后收盘站回内轨 KC1 之内。原脚本只顺 4 小时 EMA200 做一侧，这里默认多空都做，可在设置里切回。
// 两条轨道的波幅沿用原脚本的算法：KC1 用 EMA 平滑（ta.kc），KC2 用 Wilder 平滑（ta.atr）。
export const KC = { len: 50, inner: 2.75, outer: 3.75, htfLen: 200, protect: 0.01 };
// back：往前几根内触过外轨都算；swing：止损放到这段极值与外轨中较远的一侧，两条轨道统一用 EMA 平滑；
// maxCostR：往返成本超过初始止损的这个比例就不开
const KC_BASE = { id: 'base', back: 1, swing: false, maxCostR: 0 };
// 黄金 1 分专用：原规则止损中位约 2.3 美元，点差占比过高，回拉也常常慢几根
const KC_XAU_1M = { id: 'xau1m', back: 10, swing: true, maxCostR: 0.08 };

export function kcRule(mktId, tf) {
  return mktId === 'xau' && tf === '1m' ? KC_XAU_1M : KC_BASE;
}
export const KC_HTF = '4h';
// 前 150 根 EMA50 与波幅还没稳定，不出信号
export const KC_MIN_BARS = 150;
// 黄金接口单次最多给 500 根。EMA200 至少要 200 根已收盘的 4 小时线
export const KC_HTF_BARS = 500;

const HOUR = 3600;
const HTF_SPAN = 4 * HOUR;
const SPAN = { '10s': 10, '1m': 60, '3m': 180, '5m': 300, '15m': 900, '1h': HOUR, '4h': HTF_SPAN };

export const kcSupports = (tf) => Object.hasOwn(SPAN, tf);

function trueRanges(klines) {
  return klines.map((k, i) => {
    if (!i) return k.h - k.l;
    const c = klines[i - 1].c;
    return Math.max(k.h - k.l, Math.abs(k.h - c), Math.abs(k.l - c));
  });
}

// Wilder 平滑，前 period 根取均值起算
function rma(values, period) {
  let sum = 0;
  let v = null;
  return values.map((x, i) => {
    if (i < period) {
      sum += x;
      v = sum / (i + 1);
    } else v = (v * (period - 1) + x) / period;
    return v;
  });
}

// 中轨、内轨、外轨与 MACD 柱（DIF 减 DEA）
export function kcSeries(klines, rule = KC_BASE) {
  const closes = klines.map((k) => k.c);
  const tr = trueRanges(klines);
  const mid = ema(closes, KC.len);
  const inner = ema(tr, KC.len);
  const outer = rule.swing ? inner : rma(tr, KC.len);
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const dif = closes.map((_, i) => e12[i] - e26[i]);
  const dea = ema(dif, 9);
  return {
    mid: mid,
    up1: mid.map((m, i) => m + KC.inner * inner[i]),
    lo1: mid.map((m, i) => m - KC.inner * inner[i]),
    up2: mid.map((m, i) => m + KC.outer * outer[i]),
    lo2: mid.map((m, i) => m - KC.outer * outer[i]),
    hist: dif.map((d, i) => d - dea[i]),
  };
}

// 离线回测没有单独的 4 小时线，由本周期合成。黄金按纽约 17:00 起每 4 小时切一根，与 Gate 一致；永续按 UTC 整点
export function kcHtfFromBars(klines, nySession) {
  const out = [];
  let cur = null;
  let hour = null;
  let start = 0;
  for (const k of klines) {
    const h = Math.floor(k.t / HOUR);
    if (h !== hour) {
      hour = h;
      const base = nySession ? nyDayOpen(h * HOUR) : 0;
      start = base + Math.floor((h * HOUR - base) / HTF_SPAN) * HTF_SPAN;
    }
    if (!cur || cur.t !== start) {
      cur = { t: start, c: k.c };
      out.push(cur);
    } else cur.c = k.c;
  }
  return out;
}

// 每根 K 收盘时可见的 4 小时方向：收盘在 EMA200 之上为 1，之下为 -1。只用当时已收盘的 4 小时线，不会事后变动。
// 4 小时线不足 200 根时返回 null
export function kcHtfDirs(klines, tf, htf, nySession) {
  const n = klines.length;
  if (!n || !kcSupports(tf)) return null;
  let src = htf;
  if (!src || src.length < KC.htfLen) {
    // 图上只有几百根时跨度不够合成，直接判为缺数据
    if (klines[n - 1].t - klines[0].t < KC.htfLen * HTF_SPAN) return null;
    src = kcHtfFromBars(klines, nySession);
  }
  const line = ema(src.map((k) => k.c), KC.htfLen);
  const out = new Int8Array(n);
  let d = -1;
  for (let i = 0; i < n; i++) {
    const now = klines[i].t + SPAN[tf];
    while (d + 1 < src.length && src[d + 1].t + HTF_SPAN <= now) d++;
    if (d + 1 < KC.htfLen) continue;
    out[i] = Math.sign(klines[i].c - line[d]);
  }
  return out;
}

// 不看 4 小时方向时，收盘在中轨下方只找做多，上方只找做空
export function kcBothDirs(klines, s) {
  return Int8Array.from(klines, (k, i) => (k.c < s.mid[i] ? 1 : -1));
}

const touchedAt = (klines, s, i, dir) => (dir > 0 ? klines[i].l <= s.lo2[i] : klines[i].h >= s.up2[i]);
function touched(klines, s, i, dir, back) {
  for (let j = i; j >= i - back; j--) if (touchedAt(klines, s, j, dir)) return true;
  return false;
}
const outsideInner = (klines, s, i, dir) => (dir > 0 ? klines[i].c <= s.lo1[i] : klines[i].c >= s.up1[i]);

// 第 i 根收盘的开单方向，没有信号时为 0。
// 剧烈波动时两种平滑会让内轨跑到外轨之外，此时止损与目标的次序不成立，不开单
export function kcSignal(klines, s, dirs, i, useMacd, rule = KC_BASE) {
  const dir = dirs[i];
  if (i < KC_MIN_BARS || !dir) return 0;
  if (s.up2[i] <= s.up1[i]) return 0;
  if (useMacd && !(dir * s.hist[i] > 0)) return 0;
  if (!outsideInner(klines, s, i - 1, dir) || outsideInner(klines, s, i, dir)) return 0;
  return touched(klines, s, i, dir, rule.back) ? dir : 0;
}

// 已触外轨、还没站回内轨：下一根收回就会触发
export function kcArmed(klines, s, dirs, i, rule = KC_BASE) {
  const dir = dirs[i];
  return i >= KC_MIN_BARS && dir && touched(klines, s, i, dir, rule.back - 1) && outsideInner(klines, s, i, dir) ? dir : 0;
}

// 开单点位：止损在同侧外轨（1 分专用规则再放到触轨那段的极值外），TP1 / TP2 在对侧内轨 / 外轨，取信号那根收盘时的位置，之后不随通道移动
export function kcLevels(klines, s, i, dir, rule = KC_BASE) {
  let sl = dir > 0 ? s.lo2[i] : s.up2[i];
  if (rule.swing) {
    for (let j = i - rule.back; j <= i; j++) sl = dir > 0 ? Math.min(sl, klines[j].l) : Math.max(sl, klines[j].h);
  }
  return dir > 0
    ? { sl: sl, tp1: s.up1[i], tp2: s.up2[i] }
    : { sl: sl, tp1: s.lo1[i], tp2: s.lo2[i] };
}

// 收盘后移动止损，只向盈利方向移，下一根起生效：跟随同侧外轨；浮盈到 1% 移到开仓价；收盘过中轨移到中轨
export function kcTrail(o, bar, s, i) {
  const d = o.dir;
  const tighten = (p) => { if (d * (p - o.sl) > 0) o.sl = p; };
  tighten(d > 0 ? s.lo2[i] : s.up2[i]);
  if (d * (bar.c - o.entry) >= o.entry * KC.protect) tighten(o.entry);
  if (d * (bar.c - s.mid[i]) > 0) tighten(s.mid[i]);
  if (d * (o.sl - o.entry) >= 0) o.breakeven = true;
}
