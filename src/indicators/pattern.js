import { barsMatchTf, pbClosedEnd, tfSpanMs } from '../core/bars.js';
import { px } from '../core/format.js';
import { bollCore, ema } from '../core/math.js';
import { tzParts } from '../core/session.js';
import { mkt, state } from '../state.js';
import { dailyTrendDirs, detectH1Breakout } from './pattern-h1.js';
import { markNotice, patternObserveOnly } from './pattern-status.js';
import { createObservations, enhancedHistoryAllows, liveEnhancedContext, trend15Series } from './pattern-enhanced.js';
import { classifyRegime, regimeAligned } from './pattern-regime.js';
import { newsView } from './pattern-news.js';
import { findXaudzSetups, XAUDZ_MIN_BARS } from './xaudz.js';
import { KC_HTF, KC_MIN_BARS, kcArmed, kcBothDirs, kcHtfDirs, kcLevels, kcRule, kcSeries, kcSignal, kcSupports, kcTrail } from './pattern-kc.js';
import { ZB_LABEL, ZB_MIN_BARS, isZbMode, zbSeries, zbSignalsAt } from './pattern-zb.js';

export const PATTERN_MODES = ['classic', 'safe', 'strict', 'xaudz', 'kc', 'enhanced', 'zb1', 'zb2', 'zb3'];

export function normalizePatternMode(v) {
  return PATTERN_MODES.indexOf(v) >= 0 ? v : 'classic';
}

// safe（防追顶）的计算保留给离线回测，旧设置里存的这一档在页面上按经典处理。
export const PANEL_MODES = ['classic', 'strict', 'xaudz', 'kc', 'enhanced', 'zb1', 'zb2', 'zb3'];

export function normalizePanelMode(v) {
  return PANEL_MODES.indexOf(v) >= 0 ? v : 'classic';
}

// 经典档滑杆：止损为 ATR 的多少倍
export const ATR_MULT = { min: 1, max: 8, step: 0.5 };

// 取到最近的一格；不是有效数字时返回 null，表示沿用默认倍数
export function normalizeAtrMult(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const snapped = Math.round(v / ATR_MULT.step) * ATR_MULT.step;
  return Math.min(ATR_MULT.max, Math.max(ATR_MULT.min, snapped));
}

export const SESSION_PROFILES = {
  asia: { id: 'asia', name: '亚盘', slMult: 1.5, tp1Mult: 1.5, tp2Mult: 3.45 },
  europe: { id: 'europe', name: '欧盘', slMult: 1.65, tp1Mult: 1.65, tp2Mult: 3.8 },
  overlap: { id: 'overlap', name: '欧美重叠', slMult: 1.8, tp1Mult: 1.8, tp2Mult: 4.15 },
  us: { id: 'us', name: '美盘', slMult: 1.65, tp1Mult: 1.65, tp2Mult: 3.8 },
};

// 3 分钟周期专属盘口倍数：贴合 3m 形态 3~6 根惯性射程，同时严格维持 TP1=1R / TP2≈2.3R 结构
export const SESSION_PROFILES_3M = {
  asia: { id: 'asia', name: '亚盘', slMult: 1.3, tp1Mult: 1.3, tp2Mult: 3.0 },
  europe: { id: 'europe', name: '欧盘', slMult: 1.4, tp1Mult: 1.4, tp2Mult: 3.22 },
  overlap: { id: 'overlap', name: '欧美重叠', slMult: 1.5, tp1Mult: 1.5, tp2Mult: 3.45 },
  us: { id: 'us', name: '美盘', slMult: 1.4, tp1Mult: 1.4, tp2Mult: 3.22 },
};

// TP1 触达后移动保本锁盈的盈利侧缓冲幅度（ATR 倍数，覆盖点差避免回吐）
export const BE_CUSHION_ATR = 0.05;

// 近端统计少于该笔数时只作参考：单笔净 R 的标准差约 1R，100 笔时 95% 区间仍有约 ±0.2R
export const PATTERN_STATS_MIN_N = 100;

// 逐根推进一笔持仓，本根平仓时返回 true。成交假设：
// 1) 先判止损；开盘已跳空越过止损时按开盘价成交，而不是按止损价
// 2) 触达 TP1 后止损移到保本（beOffset 为盈利侧缓冲）。同一根内的先后按常用路径假设：
//    阳线 开→低→高→收，阴线 开→高→低→收。收盘逆持仓方向的 K 线先到 TP1 再回落，
//    逆向极值够到保本位就按保本离场；顺向收盘的 K 线逆向极值在 TP1 之前，不算
// 3) 再判 TP2；开盘已跳空越过 TP2 时按开盘价成交
export function stepOrder(o, bar, i, beOffset) {
  const d = o.dir;
  const adv = d > 0 ? bar.l : bar.h;
  const fav = d > 0 ? bar.h : bar.l;
  const close = (status, px) => {
    o.status = status;
    o.exitI = i;
    o.exitPx = px;
    return true;
  };
  if (d * (adv - o.sl) <= 0) {
    return close(o.breakeven ? 'be' : 'sl', d * (bar.o - o.sl) <= 0 ? bar.o : o.sl);
  }
  if (!o.hitTp1 && d * (fav - o.tp1) >= 0) {
    o.hitTp1 = true;
    o.hitTp1I = i;
    o.breakeven = true;
    o.sl = o.entry + d * (beOffset || 0);
    if (d * (bar.c - bar.o) < 0 && d * (adv - o.sl) <= 0) return close('be', o.sl);
  }
  if (d * (fav - o.tp2) >= 0) {
    return close('tp2', d * (bar.o - o.tp2) >= 0 ? bar.o : o.tp2);
  }
  return false;
}

// TP1 触达后保本位离开仓价的距离。止损已移到更有利的位置时（KC 档）不往回放
function beOffsetOf(o) {
  return Math.max(o.atr * BE_CUSHION_ATR, o.dir * (o.sl - o.entry));
}

// 3 分及以上周期：持仓期间的新信号和反向形态也给提醒，不改动持仓。1 分与 10 秒信号太密，不提醒
export function isAlertTf(tf) {
  return tfSpanMs(tf) >= 3 * 60000;
}

// 同一类提醒连着出现时，隔开这么多根才算新的一次，避免突破行情里每根都提醒
export const REPEAT_GAP = 5;

// 与持仓反向的形态，且收盘已越过 EMA20，才算走势转弱；只看形态会在正常回踩时反复提醒
function adversePattern(klines, i, atrArr, e20) {
  if (i < 20) return null;
  const p = detectSweepPattern(klines, i, atrArr, 8) || detectBarPattern(klines, i, atrArr, 'classic');
  return p && H1_REV_CODES.has(p.code) && p.dir * (klines[i].c - e20[i]) > 0 ? p : null;
}

// KC 档逐根推进：先按现有止损与目标结算，未平仓再用本根收盘移动止损
export function stepKcOrder(o, bar, i, series) {
  if (stepOrder(o, bar, i, beOffsetOf(o))) return true;
  kcTrail(o, bar, series, i);
  return false;
}

// 单笔往返成本（价格单位）：品种在 MARKETS.patternCost 里给固定点差 px 与按价格比例的手续费 pct
export function tradeCostPx(entry, market) {
  const c = ((market || (mkt && mkt())) || {}).patternCost || {};
  return (Number(c.px) || 0) + (Number(c.pct) || 0) * (Number(entry) || 0);
}

// 单笔净盈亏（R = 初始止损距离）。两档止盈按 TP1 平半仓、余仓随保本 / TP2 / 反手离场计算，再扣往返成本
export function tradeR(tr, costPx) {
  const risk = Math.abs(tr.entry - tr.origSl);
  if (!(risk > 0) || tr.exitPx == null || !Number.isFinite(tr.exitPx)) return null;
  const fullR = tr.dir * (tr.exitPx - tr.entry) / risk;
  const tp1R = tr.dir * (tr.tp1 - tr.entry) / risk;
  const gross = tr.hitTp1 ? 0.5 * tp1R + 0.5 * fullR : fullR;
  return gross - (Number(costPx) || 0) / risk;
}

// 已平仓订单统计：胜 = 扣成本后净 R > 0；avgR 为每笔净 R 期望，ciLo / ciHi 为 95% 区间
export function summarizeTrades(history, market) {
  const rs = [];
  let tp1Hits = 0;
  let tp2Hits = 0;
  let beHits = 0;
  for (let i = 0; i < (history || []).length; i++) {
    const tr = history[i];
    if (tr.hitTp1) tp1Hits++;
    if (tr.status === 'tp2') tp2Hits++;
    else if (tr.status === 'be') beHits++;
    const r = tradeR(tr, tr.snapshot?.costPx ?? tradeCostPx(tr.entry, market));
    if (r != null) rs.push(r);
  }
  const n = rs.length;
  const wins = rs.filter((r) => r > 0).length;
  const avgR = n ? rs.reduce((s, v) => s + v, 0) / n : null;
  let rSe = null;
  if (n >= 2) {
    const varR = rs.reduce((s, v) => s + (v - avgR) * (v - avgR), 0) / (n - 1);
    rSe = Math.sqrt(varR / n);
  }
  return {
    total: n,
    wins: wins,
    losses: n - wins,
    tp1Hits: tp1Hits,
    tp2Hits: tp2Hits,
    beHits: beHits,
    winRate: n ? wins / n : null,
    avgR: avgR,
    rSe: rSe,
    ciLo: rSe != null ? avgR - 1.96 * rSe : null,
    ciHi: rSe != null ? avgR + 1.96 * rSe : null,
    enough: n >= PATTERN_STATS_MIN_N,
    minN: PATTERN_STATS_MIN_N,
  };
}

// 低延迟 Range Filter 参数与双向限幅结构止损
const RF_PERIOD = 14;
const RF_MULT = 1.6;
const ANTI_WICK_BUF_ATR = 0.22;
const ANTI_WICK_MAX_EXTRA_ATR = 0.30;
const ANTI_WICK_MAX_EXTRA_ATR_3M = 0.22;
const STRUCT_SL_MIN_RATIO = 0.85;

const SHORT_TFS = new Set(['1m', '3m', '5m']);

function shortCfgFor(tf, market) {
  const sc = market && market.patternShort;
  if (!sc) return null;
  const hit = sc.tfs ? sc.tfs.indexOf(tf) >= 0 : SHORT_TFS.has(tf);
  if (!hit) return null;
  return (sc.byTf && sc.byTf[tf]) ? { ...sc, ...sc.byTf[tf] } : sc;
}

export function sessionProfileForTs(tsMs, tf) {
  const t = Number.isFinite(tsMs) ? tsMs : Date.now();
  const bj = tzParts('Asia/Shanghai', new Date(t));
  const h = bj.h;
  const market = mkt();
  const sc = shortCfgFor(tf, market);
  const table = (tf === '3m' && !sc) ? SESSION_PROFILES_3M : SESSION_PROFILES;
  let sess = table.us;
  if (h >= 6 && h < 15) sess = table.asia;
  else if (h >= 15 && h < 20) sess = table.europe;
  else if (h >= 20 && h < 24) sess = table.overlap;
  return sc ? shortTfProfile(sess, sc) : sess;
}

// 黄金 1m / 3m / 5m / 15m：按品种与周期配置固定止损，TP1 保持 1:1，TP2 按配置的 R 倍数；未配置的品种沿用原倍数
export function shortTfProfile(sess, cfg) {
  if (!cfg) return sess;
  const slMult = cfg.slMult != null ? cfg.slMult : sess.slMult * (cfg.slScale || 1);
  return { ...sess, slMult: slMult, tp1Mult: slMult * cfg.tp1R, tp2Mult: slMult * cfg.tp2R, fixedSl: cfg.slMult != null };
}

// 换成滑杆选的止损倍数，TP1 / TP2 保持原来的 R 倍数；mult 为 null 时原样返回
export function withAtrMult(sess, mult) {
  if (mult == null) return sess;
  const k = mult / sess.slMult;
  return { ...sess, slMult: mult, tp1Mult: sess.tp1Mult * k, tp2Mult: sess.tp2Mult * k, fixedSl: true };
}

// 止损距离太小时成本占比过高，这类单不开
export function costTooHigh(order, market, tf) {
  const sc = tf ? shortCfgFor(tf, market) : (market && market.patternShort);
  const cap = sc && sc.maxCostR;
  if (!cap) return false;
  return tradeCostPx(order.entry, market) > cap * Math.abs(order.entry - order.origSl);
}

// 成本限制的当前状态：止损固定为 slMult 倍 ATR 时，ATR 低于 needAtr 的单都会被挡。没有成本限制的品种与周期返回 null
function costLimitState(tf, market, price, atrNow, slMult, free) {
  const sc = shortCfgFor(tf, market);
  if (!sc || !sc.maxCostR || !(slMult > 0)) return null;
  const needAtr = tradeCostPx(price, market) / (sc.maxCostR * slMult);
  return { free: free, atr: atrNow, needAtr: needAtr, low: atrNow < needAtr };
}

export function formatSessionMults(sess) {
  const s = sess || SESSION_PROFILES.asia;
  const f = (v) => String(Math.round(v * 100) / 100);
  return 'SL×' + f(s.slMult) + ' | TP1×' + f(s.tp1Mult) + ' | TP2×' + f(s.tp2Mult);
}

export function wilderAtrSeries(klines, period) {
  period = period || 14;
  const n = klines.length;
  const out = new Array(n).fill(null);
  if (n < 2) return out;
  const trs = new Array(n).fill(0);
  trs[0] = Math.max(0, klines[0].h - klines[0].l);
  for (let i = 1; i < n; i++) {
    const c = klines[i];
    const p = klines[i - 1];
    trs[i] = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
  }
  const initLen = Math.min(period, n - 1);
  let sum = 0;
  for (let i = 1; i <= initLen; i++) sum += trs[i];
  let a = sum / Math.max(1, initLen);
  for (let i = 0; i <= initLen; i++) out[i] = a;
  for (let i = initLen + 1; i < n; i++) {
    a = (a * (period - 1) + trs[i]) / period;
    out[i] = a;
  }
  return out;
}

// Kaufman 趋势效率比 ER(len)：用于稳健档过滤窄幅锯齿震荡
export function efficiencyRatio(closes, i, len) {
  len = len || 14;
  if (!closes || i < len || i >= closes.length) return 0;
  const change = Math.abs(closes[i] - closes[i - len]);
  let vol = 0;
  for (let j = i - len + 1; j <= i; j++) {
    vol += Math.abs(closes[j] - closes[j - 1]);
  }
  return vol > 0 ? change / vol : 0;
}

export function computeRangeFilter(closes, period, mult) {
  period = period || 20;
  mult = mult || 2.0;
  const n = closes.length;
  const filt = new Array(n).fill(null);
  const dir = new Array(n).fill(0);
  if (!n) return { filt: filt, dir: dir };

  const diff = new Array(n).fill(0);
  for (let i = 1; i < n; i++) diff[i] = Math.abs(closes[i] - closes[i - 1]);
  const avrng = ema(diff, period);
  const smrng = ema(avrng, Math.max(2, period * 2 - 1)).map((v) => v * mult);

  filt[0] = closes[0];
  let curDir = 0;
  for (let i = 1; i < n; i++) {
    const c = closes[i];
    const r = smrng[i] || 0;
    const prev = filt[i - 1];
    let next = prev;
    if (c > prev) next = Math.max(prev, c - r);
    else if (c < prev) next = Math.min(prev, c + r);
    filt[i] = next;
    if (next > prev) curDir = 1;
    else if (next < prev) curDir = -1;
    dir[i] = curDir;
  }
  return { filt: filt, dir: dir };
}

function candleMetrics(k) {
  const hi = Math.max(k.o, k.c);
  const lo = Math.min(k.o, k.c);
  const range = Math.max(0, k.h - k.l);
  const body = Math.abs(k.c - k.o);
  const upWick = Math.max(0, k.h - hi);
  const dnWick = Math.max(0, lo - k.l);
  return {
    o: k.o, h: k.h, l: k.l, c: k.c,
    hi: hi, lo: lo, range: range, body: body,
    upWick: upWick, dnWick: dnWick,
    bull: k.c > k.o, bear: k.c < k.o,
    closePos: range > 0 ? (k.c - k.l) / range : 0.5,
  };
}

// 经典 K 线形态识别（与 2ec7e90 保持完全一致的经典口径；strict 档附加收盘强度过滤）
export function detectBarPattern(klines, i, atrArr, mode) {
  if (!klines || i < 2 || i >= klines.length) return null;
  const strict = mode === 'strict';
  const at = Math.max(Number(atrArr && atrArr[i]) || 0, (mkt && mkt().atrFloor) || 0.4);
  const m0 = candleMetrics(klines[i]);
  const m1 = candleMetrics(klines[i - 1]);
  const m2 = candleMetrics(klines[i - 2]);

  if (m0.range < at * (strict ? 0.45 : 0.38)) return null;
  if (strict && m0.range > at * 3.0) return null;

  const bullCloseOk = !strict || m0.closePos >= 0.62;
  const bearCloseOk = !strict || m0.closePos <= 0.38;

  // 1. 启明星 (Morning Star) / 黄昏之星 (Evening Star) - 3根反转形态
  if (bullCloseOk && m2.bear && m2.body >= at * 0.55 && m0.bull && m0.body >= at * 0.45) {
    const starSmall = m1.body <= Math.max(m2.body * 0.42, at * 0.35);
    const starLow = m1.hi <= m2.o - m2.body * 0.35 && m1.l <= Math.min(m2.l, m0.l) + at * 0.15;
    const mid2 = (m2.o + m2.c) / 2;
    if (starSmall && starLow && m0.c >= mid2) {
      return { dir: 1, name: '启明星', code: 'morning_star', weight: 3, bars: 3 };
    }
  }
  if (bearCloseOk && m2.bull && m2.body >= at * 0.55 && m0.bear && m0.body >= at * 0.45) {
    const starSmall = m1.body <= Math.max(m2.body * 0.42, at * 0.35);
    const starHigh = m1.lo >= m2.o + m2.body * 0.35 && m1.h >= Math.max(m2.h, m0.h) - at * 0.15;
    const mid2 = (m2.o + m2.c) / 2;
    if (starSmall && starHigh && m0.c <= mid2) {
      return { dir: -1, name: '黄昏之星', code: 'evening_star', weight: 3, bars: 3 };
    }
  }

  // 2. 红三兵 / 三只乌鸦 - 3根强动能延续形态
  if (bullCloseOk && m2.bull && m1.bull && m0.bull && m2.c < m1.c && m1.c < m0.c) {
    const bodiesOk = m2.body >= at * 0.35 && m1.body >= at * 0.35 && m0.body >= at * 0.40;
    const wicksOk = m0.upWick <= m0.body * 0.65 && m1.upWick <= m1.body * 0.75;
    if (bodiesOk && wicksOk) {
      return { dir: 1, name: '红三兵', code: 'three_soldiers', weight: 3, bars: 3 };
    }
  }
  if (bearCloseOk && m2.bear && m1.bear && m0.bear && m2.c > m1.c && m1.c > m0.c) {
    const bodiesOk = m2.body >= at * 0.35 && m1.body >= at * 0.35 && m0.body >= at * 0.40;
    const wicksOk = m0.dnWick <= m0.body * 0.65 && m1.dnWick <= m1.body * 0.75;
    if (bodiesOk && wicksOk) {
      return { dir: -1, name: '三只乌鸦', code: 'three_crows', weight: 3, bars: 3 };
    }
  }

  // 3. 看涨吞没 / 看跌吞没 - 2根强反转形态（保持 1.08 实体倍比，避免假反抽洗单）
  if (bullCloseOk && m1.bear && m0.bull && m0.body >= at * 0.45 && m0.body > m1.body * 1.08) {
    if (m0.c >= m1.o && m0.o <= m1.c + at * 0.10) {
      return { dir: 1, name: '看涨吞没', code: 'bull_engulf', weight: 2, bars: 2 };
    }
  }
  if (bearCloseOk && m1.bull && m0.bear && m0.body >= at * 0.45 && m0.body > m1.body * 1.08) {
    if (m0.c <= m1.o && m0.o >= m1.c - at * 0.10) {
      return { dir: -1, name: '看跌吞没', code: 'bear_engulf', weight: 2, bars: 2 };
    }
  }

  // 4. 刺透形态 / 乌云盖顶 - 2根反转形态
  if (bullCloseOk && m1.bear && m1.body >= at * 0.55 && m0.bull && m0.body >= at * 0.40) {
    const mid1 = (m1.o + m1.c) / 2;
    if (m0.o <= m1.c + at * 0.08 && m0.c > mid1 && m0.c < m1.o) {
      return { dir: 1, name: '刺透形态', code: 'piercing', weight: 2, bars: 2 };
    }
  }
  if (bearCloseOk && m1.bull && m1.body >= at * 0.55 && m0.bear && m0.body >= at * 0.40) {
    const mid1 = (m1.o + m1.c) / 2;
    if (m0.o >= m1.c - at * 0.08 && m0.c < mid1 && m0.c > m1.o) {
      return { dir: -1, name: '乌云盖顶', code: 'dark_cloud', weight: 2, bars: 2 };
    }
  }

  // 5. 孕线突破 (Inside Bar Breakout) - 3根蓄势破位
  const inside = m1.h <= m2.h + at * 0.04 && m1.l >= m2.l - at * 0.04 && m2.range >= at * 0.6;
  if (inside && m0.body >= at * 0.42) {
    if (bullCloseOk && m0.bull && m0.c > m2.h) {
      return { dir: 1, name: '孕线上破', code: 'inside_up', weight: 2, bars: 3 };
    }
    if (bearCloseOk && m0.bear && m0.c < m2.l) {
      return { dir: -1, name: '孕线下破', code: 'inside_dn', weight: 2, bars: 3 };
    }
  }

  // 6. 单根形态：锤子线 (看涨PinBar) / 流星线 (看跌PinBar)
  const lookFrom = Math.max(0, i - 5);
  let recentHi = -Infinity;
  let recentLo = Infinity;
  for (let j = lookFrom; j < i; j++) {
    if (klines[j].h > recentHi) recentHi = klines[j].h;
    if (klines[j].l < recentLo) recentLo = klines[j].l;
  }

  if (m0.range >= at * 0.65) {
    const minBody = Math.max(m0.body, at * 0.10);
    if (m0.dnWick >= minBody * 2.0 && m0.dnWick >= m0.range * 0.56 && m0.upWick <= m0.range * 0.25) {
      if (m0.l <= recentLo + at * 0.18 && (!strict || m0.closePos >= 0.65)) {
        return { dir: 1, name: '锤子线', code: 'hammer', weight: 1, bars: 1 };
      }
    }
    if (m0.upWick >= minBody * 2.0 && m0.upWick >= m0.range * 0.56 && m0.dnWick <= m0.range * 0.25) {
      if (m0.h >= recentHi - at * 0.18 && (!strict || m0.closePos <= 0.35)) {
        return { dir: -1, name: '流星线', code: 'shooting_star', weight: 1, bars: 1 };
      }
    }
  }

  return null;
}

// 3 分钟高胜率流动性扫荡收回识别：刺破前 N 根极值后长影线快速收回，1 根 K 线直接确认
export function detectSweepPattern(klines, i, atrArr, lookback) {
  const lb = lookback || 8;
  if (!klines || i < lb || i >= klines.length) return null;
  const at = Math.max(Number(atrArr && atrArr[i]) || 0, (mkt && mkt().atrFloor) || 0.4);
  const m0 = candleMetrics(klines[i]);
  if (m0.range < at * 0.48 || m0.range > at * 2.8) return null;

  let prevHi = -Infinity;
  let prevLo = Infinity;
  for (let j = i - lb; j < i; j++) {
    if (klines[j].h > prevHi) prevHi = klines[j].h;
    if (klines[j].l < prevLo) prevLo = klines[j].l;
  }

  if (m0.l < prevLo - at * 0.04 && m0.c > prevLo + at * 0.04 && m0.dnWick >= m0.range * 0.35 && m0.closePos >= 0.58) {
    return { dir: 1, name: '扫低收回', code: 'sweep_up', weight: 3, bars: 1 };
  }
  if (m0.h > prevHi + at * 0.04 && m0.c < prevHi - at * 0.04 && m0.upWick >= m0.range * 0.35 && (1 - m0.closePos) >= 0.58) {
    return { dir: -1, name: '扫高收回', code: 'sweep_dn', weight: 3, bars: 1 };
  }
  return null;
}

// 低延迟单棒形态：流动性扫荡收回（专吃假突破插针）与顺势均线回踩拒收
export function detectLowLatencyPattern(klines, i, atrArr, e9, e20) {
  if (!klines || i < 6 || i >= klines.length) return null;
  const at = Math.max(Number(atrArr && atrArr[i]) || 0, (mkt && mkt().atrFloor) || 0.4);
  const m0 = candleMetrics(klines[i]);
  if (m0.range < at * 0.50 || m0.range > at * 3.0) return null;

  let prevHi = -Infinity;
  let prevLo = Infinity;
  for (let j = i - 6; j < i; j++) {
    if (klines[j].h > prevHi) prevHi = klines[j].h;
    if (klines[j].l < prevLo) prevLo = klines[j].l;
  }

  // 1. 流动性扫荡收回（Liquidity Sweep Reversal）：刺破前6根极值后长影收回，1根K线极速确认
  if (m0.l < prevLo - at * 0.05 && m0.c > prevLo + at * 0.05 && m0.dnWick >= m0.range * 0.38 && m0.closePos >= 0.60) {
    return { dir: 1, name: '扫低收回', code: 'sweep_up', weight: 3, bars: 1 };
  }
  if (m0.h > prevHi + at * 0.05 && m0.c < prevHi - at * 0.05 && m0.upWick >= m0.range * 0.38 && m0.closePos <= 0.40) {
    return { dir: -1, name: '扫高收回', code: 'sweep_dn', weight: 3, bars: 1 };
  }

  // 2. 顺势均线回踩拒收（EMA Pullback Rejection）：比等2根吞没或3根星线早1~2根确认
  if (e9 && e20 && e9[i] != null && e20[i] != null && e20[i - 3] != null) {
    const bullTrend = e9[i] > e20[i] && e20[i] > e20[i - 3];
    const bearTrend = e9[i] < e20[i] && e20[i] < e20[i - 3];
    if (bullTrend && m0.bull && m0.l <= e9[i] + at * 0.10 && m0.c > e9[i] &&
        m0.dnWick >= m0.range * 0.40 && m0.closePos >= 0.68 && m0.body >= at * 0.25) {
      return { dir: 1, name: '回踩拒跌', code: 'pb_reject_up', weight: 2, bars: 1 };
    }
    if (bearTrend && m0.bear && m0.h >= e9[i] - at * 0.10 && m0.c < e9[i] &&
        m0.upWick >= m0.range * 0.40 && m0.closePos <= 0.32 && m0.body >= at * 0.25) {
      return { dir: -1, name: '反抽拒涨', code: 'pb_reject_dn', weight: 2, bars: 1 };
    }
  }

  return null;
}

// 布林 ±2.0σ 外轨刺破强收回识别（专抓 5m 等短周期超伸均值回归）
export function detectBbSnapPattern(klines, i, at, boll) {
  if (!klines || i < 2 || i >= klines.length || !at || !boll || boll.mid[i] == null || !(boll.sd[i] > 0)) return null;
  const k = klines[i];
  const m0 = candleMetrics(k);
  const rangeAtr = m0.range / at;
  if (rangeAtr < 0.45 || rangeAtr > 2.2) return null;
  const z = (k.c - boll.mid[i]) / boll.sd[i];
  const zLo = (k.l - boll.mid[i]) / boll.sd[i];
  const zHi = (k.h - boll.mid[i]) / boll.sd[i];
  if (zLo <= -2.0 && z <= -0.40 && m0.closePos >= 0.58 && (m0.bull || m0.dnWick >= m0.range * 0.45)) {
    return { dir: 1, name: '布林下轨收回', code: 'bb_snap_up', weight: 3, bars: 1 };
  }
  if (zHi >= 2.0 && z >= 0.40 && m0.closePos <= 0.42 && (m0.bear || m0.upWick >= m0.range * 0.45)) {
    return { dir: -1, name: '布林上轨收回', code: 'bb_snap_dn', weight: 3, bars: 1 };
  }
  return null;
}

// 计算当前收盘在近 lookback 根波段区间中的相对位置（按交易方向归一化：0=低吸起爆位，1=顶部追高位）
export function rangePosInDir(klines, i, dir, at, lookback) {
  const lb = lookback || 24;
  if (!klines || i < 2 || !at) return 0.5;
  let rHi = -Infinity;
  let rLo = Infinity;
  const from = Math.max(0, i - lb);
  for (let j = from; j <= i; j++) {
    if (klines[j].h > rHi) rHi = klines[j].h;
    if (klines[j].l < rLo) rLo = klines[j].l;
  }
  const span = rHi - rLo;
  if (span < at * 1.8) return 0.5;
  const c = klines[i].c;
  return dir > 0 ? (c - rLo) / span : (rHi - c) / span;
}

// 统一防追顶/防砸底判定：多重墙体（不因顺 EMA50 旁路）+ 波段高位/低位区间分位 + 布林超伸
export function isChasingExtreme(klines, i, dir, at, boll, opts) {
  if (!klines || i < 4 || !at) return false;
  if (isBlockedByWall(klines, i, dir, at, boll)) return true;
  const cfg = opts || {};
  const maxPos = cfg.maxPos != null ? cfg.maxPos : 0.82;
  const maxZ = cfg.maxZ != null ? cfg.maxZ : 1.8;
  const pos = rangePosInDir(klines, i, dir, at, cfg.lookback || 24);
  if (pos > maxPos) return true;
  if (boll && boll.mid[i] != null && boll.sd[i] > 0) {
    const z = dir * (klines[i].c - boll.mid[i]) / boll.sd[i];
    if (z > maxZ) return true;
  }
  return false;
}

// 判断是否撞在「多重受阻压力天花板 / 支撑地板」或带阻滞影线的布林极端外沿（放行干净真突破）
export function isBlockedByWall(klines, i, dir, at, boll) {
  if (!klines || i < 4 || !at) return false;
  const k = klines[i];
  const m0 = candleMetrics(k);
  const oppWickRatio = m0.range > 0 ? (dir > 0 ? m0.upWick / m0.range : m0.dnWick / m0.range) : 0;

  // 布林极端外沿：仅拦截冲出 ±2.2σ 且留明显阻滞影线的追顶/砸底，避免误杀干净单边真突破
  if (boll && boll.mid[i] != null && boll.sd[i] > 0) {
    const z = (k.c - boll.mid[i]) / boll.sd[i];
    if (dir > 0 && z > 2.2 && oppWickRatio > 0.22) return true;
    if (dir < 0 && z < -2.2 && oppWickRatio > 0.22) return true;
  }

  const from = Math.max(0, i - 40);
  const to = i - 3;
  if (to <= from + 4) return false;
  let hi = -Infinity;
  let lo = Infinity;
  for (let j = from; j <= to; j++) {
    if (klines[j].h > hi) hi = klines[j].h;
    if (klines[j].l < lo) lo = klines[j].l;
  }
  // 仅拦截仍在墙下未有效收破的撞墙单；若收盘明显突破墙顶 (> hi + 0.05 ATR) 视为真突破放行
  if (dir > 0 && k.c <= hi + at * 0.05 && (hi - k.c) < at * 0.90) {
    let touches = 0;
    let lastT = -99;
    for (let j = from; j <= to; j++) {
      if (klines[j].h >= hi - at * 0.45 && j - lastT >= 3) {
        touches++;
        lastT = j;
      }
    }
    if (touches >= 2) return true;
  }
  if (dir < 0 && k.c >= lo - at * 0.05 && (k.c - lo) < at * 0.90) {
    let touches = 0;
    let lastT = -99;
    for (let j = from; j <= to; j++) {
      if (klines[j].l <= lo + at * 0.45 && j - lastT >= 3) {
        touches++;
        lastT = j;
      }
    }
    if (touches >= 2) return true;
  }
  return false;
}

// 1h 顺日线开单用到的反转形态（延续类三兵 / 孕线在回测里没有增益，不用）
const H1_REV_CODES = new Set([
  'sweep_up', 'sweep_dn',
  'bull_engulf', 'bear_engulf',
  'hammer', 'shooting_star',
  'morning_star', 'evening_star',
  'piercing', 'dark_cloud',
]);

export function patternH1Cfg(tf) {
  return tf === '1h' ? ((mkt && mkt().patternH1) || null) : null;
}

function h1Session(tsMs, cfg, isBreak) {
  const slMult = isBreak ? cfg.brkSl : cfg.revSl;
  return {
    ...sessionProfileForTs(tsMs, '1h'),
    slMult: slMult, tp1Mult: slMult * cfg.tp1R, tp2Mult: slMult * cfg.tp2R, fixedSl: true,
  };
}

// 某周期的默认止损倍数；黄金 1 小时的反转与突破各有一个
export function defaultAtrMults(tf) {
  const h1 = patternH1Cfg(tf);
  return h1 ? [h1.revSl, h1.brkSl] : [sessionProfileForTs(Date.now(), tf).slMult];
}

// 当前品种在某周期用滑杆选的倍数；没调过、或与固定默认倍数相同时返回 null
export function panelAtrMult(tf) {
  const v = normalizeAtrMult((state.patternAtr || {})[state.mkt + ':' + tf]);
  if (v == null) return null;
  // ETH / BTC 默认按时段取倍数并随形态微调，选到相同数字也不等于默认
  const fixed = !!patternH1Cfg(tf) || !!sessionProfileForTs(Date.now(), tf).fixedSl;
  return fixed && defaultAtrMults(tf).every((d) => d === v) ? null : v;
}

// 经典 = 反转 + 突破；防追顶只做反转；稳健只做突破
function detectH1Pattern(klines, i, atrArr, mode) {
  if (mode !== 'strict') {
    const p = detectSweepPattern(klines, i, atrArr, 8) || detectBarPattern(klines, i, atrArr, 'classic');
    if (p && H1_REV_CODES.has(p.code)) return p;
  }
  return mode === 'safe' ? null : detectH1Breakout(klines, i);
}

// 本周期顺势判定：EMA20 / EMA50 / EMA100 多空排列且收盘站稳 EMA50 同侧（完全独立于 1 小时，不跨周期绑定）
function ownTrendAligned(dir, close, e20v, e50v, e100v) {
  return dir > 0
    ? (e20v > e50v && e50v > e100v && close > e50v)
    : (e20v < e50v && e50v < e100v && close < e50v);
}

// 非 1h 周期统一顺势形态识别（1m 不追 20 根尖刺突破，只做顺势回踩反转；其余周期经典档含 20 根顺势突破）
function detectTrendPattern(klines, i, atrArr, mode, tf) {
  const rev = detectSweepPattern(klines, i, atrArr, 8) || detectBarPattern(klines, i, atrArr, 'classic');
  if (rev && H1_REV_CODES.has(rev.code)) return rev;
  if (mode === 'classic' && tf !== '1m') return detectH1Breakout(klines, i);
  return null;
}

// 1m 紧凑止损下只做贴近 EMA20 的顺势回踩反转，避免在远离均线的尖刺末端追单
function nearEma20Pullback(klines, i, dir, e20v, at) {
  const k = klines[i];
  const p1 = klines[i - 1];
  return dir > 0
    ? (Math.min(k.l, p1.l) <= e20v + 0.25 * at && k.c >= e20v - 0.15 * at)
    : (Math.max(k.h, p1.h) >= e20v - 0.25 * at && k.c <= e20v + 0.15 * at);
}

// 1m 经典档大区间支撑压力位（严格因果、无未来函数，纯由当前 1m K 线 O(n) 预计算）：
// 汇总 60m / 120m 滚动大区间高低点、上一根已收盘 15m / 1h 高低点、150 根内 K=6 确认波段支压点
function buildMacroSr1m(klines) {
  const m = klines.length;
  const roll = (L, skip) => {
    const hi = new Float64Array(m);
    const lo = new Float64Array(m);
    const dqMax = [];
    const dqMin = [];
    let hMax = 0;
    let hMin = 0;
    for (let i = 0; i < m; i++) {
      const a = i - skip;
      if (a >= 0) {
        const h = klines[a].h;
        const l = klines[a].l;
        while (dqMax.length > hMax && klines[dqMax[dqMax.length - 1]].h <= h) dqMax.pop();
        dqMax.push(a);
        while (dqMin.length > hMin && klines[dqMin[dqMin.length - 1]].l >= l) dqMin.pop();
        dqMin.push(a);
      }
      const minI = i - L;
      while (dqMax.length > hMax && dqMax[hMax] < minI) hMax++;
      while (dqMin.length > hMin && dqMin[hMin] < minI) hMin++;
      if (dqMax.length > hMax && i >= Math.min(L, 30)) {
        hi[i] = klines[dqMax[hMax]].h;
        lo[i] = klines[dqMin[hMin]].l;
      }
    }
    return { hi: hi, lo: lo };
  };
  const bucket = (span) => {
    const pHi = new Float64Array(m);
    const pLo = new Float64Array(m);
    let cur = -1;
    let cH = -Infinity;
    let cL = Infinity;
    let lastH = 0;
    let lastL = 0;
    for (let i = 0; i < m; i++) {
      const b = Math.floor(klines[i].t / span) * span;
      if (b !== cur) {
        if (cur >= 0) {
          lastH = cH;
          lastL = cL;
        }
        cur = b;
        cH = klines[i].h;
        cL = klines[i].l;
      } else {
        if (klines[i].h > cH) cH = klines[i].h;
        if (klines[i].l < cL) cL = klines[i].l;
      }
      pHi[i] = lastH;
      pLo[i] = lastL;
    }
    return { hi: pHi, lo: pLo };
  };
  const K = 6;
  const pHi = new Float64Array(m);
  const pLo = new Float64Array(m);
  for (let i = 2 * K; i < m; i++) {
    const p = i - K;
    const h = klines[p].h;
    const l = klines[p].l;
    let isH = true;
    let isL = true;
    for (let j = p - K; j <= i; j++) {
      if (j === p) continue;
      if (klines[j].h > h || (j < p && klines[j].h === h)) isH = false;
      if (klines[j].l < l || (j < p && klines[j].l === l)) isL = false;
      if (!isH && !isL) break;
    }
    if (isH) pHi[i] = h;
    if (isL) pLo[i] = l;
  }
  return {
    r60: roll(60, 4),
    r120: roll(120, 6),
    b15: bucket(900),
    b1h: bucket(3600),
    pHi: pHi,
    pLo: pLo,
  };
}

// 1m 经典档信号：顺大均线（EMA50/100）在大区间支撑压力位触碰企稳或扫荡收回 + 顺势 EMA20 回踩，叠加防追极值护盾
function detect1mClassicSr(klines, i, atrArr, closes, e20, e50, e100, boll, sr, pivs, pivHead, floor) {
  const k = klines[i];
  const p1 = klines[i - 1];
  const at = Math.max(atrArr[i] || 0, floor);
  const range = k.h - k.l;
  if (range < at * 0.35 || range > at * 2.8) return null;

  const cp = (k.c - k.l) / range;
  const body = Math.abs(k.c - k.o);
  const dnWick = (Math.min(k.o, k.c) - k.l) / range;
  const upWick = (k.h - Math.max(k.o, k.c)) / range;
  const er20 = efficiencyRatio(closes, i, 20);

  const rawPat = detectSweepPattern(klines, i, atrArr, 8) || detectBarPattern(klines, i, atrArr, 'classic');
  const pat = rawPat && H1_REV_CODES.has(rawPat.code) ? rawPat : null;
  const patDir = pat ? pat.dir : 0;

  const sups = [];
  const ress = [];
  if (sr.r60.lo[i] > 0) sups.push(sr.r60.lo[i]);
  if (sr.r60.hi[i] > 0) ress.push(sr.r60.hi[i]);
  if (sr.r120.lo[i] > 0) sups.push(sr.r120.lo[i]);
  if (sr.r120.hi[i] > 0) ress.push(sr.r120.hi[i]);
  if (sr.b15.lo[i] > 0) sups.push(sr.b15.lo[i]);
  if (sr.b15.hi[i] > 0) ress.push(sr.b15.hi[i]);
  if (sr.b1h.lo[i] > 0) sups.push(sr.b1h.lo[i]);
  if (sr.b1h.hi[i] > 0) ress.push(sr.b1h.hi[i]);

  let bs = 0;
  let bsd = Infinity;
  let br = 0;
  let brd = Infinity;
  for (let q = pivHead; q < pivs.length; q++) {
    const pv = pivs[q];
    if (i - pv.idx < 8) continue;
    if (pv.p <= k.c + 0.35 * at) {
      const d = Math.abs(k.c - pv.p);
      if (d < bsd) { bsd = d; bs = pv.p; }
    }
    if (pv.p >= k.c - 0.35 * at) {
      const d = Math.abs(pv.p - k.c);
      if (d < brd) { brd = d; br = pv.p; }
    }
  }
  if (bs > 0) sups.push(bs);
  if (br > 0) ress.push(br);

  const bullRej = (k.c > k.o && cp >= 0.65 && body >= at * 0.35) || (dnWick >= 0.45 && cp >= 0.62 && range >= at * 0.55);
  const bearRej = (k.c < k.o && cp <= 0.35 && body >= at * 0.35) || (upWick >= 0.45 && cp <= 0.38 && range >= at * 0.55);
  const macroUp = e50[i] > e100[i];
  const macroDn = e50[i] < e100[i];

  const matchSr = (d, levels) => {
    const ext = d > 0 ? Math.min(k.l, p1.l) : Math.max(k.h, p1.h);
    const sweptBar = d > 0 ? (cp >= 0.62 && dnWick >= 0.25) : (1 - cp >= 0.62 && upWick >= 0.25);
    const rej = d > 0 ? bullRej : bearRej;
    for (let q = 0; q < levels.length; q++) {
      const L = levels[q];
      const isSweep = sweptBar && (d > 0
        ? (ext < L - 0.04 * at && k.c > L + 0.04 * at)
        : (ext > L + 0.04 * at && k.c < L - 0.04 * at));
      if (isSweep) {
        return patDir === d ? pat : {
          dir: d,
          name: d > 0 ? '大区间支撑扫荡多' : '大区间压力扫荡空',
          code: d > 0 ? 'sr_sweep_up' : 'sr_sweep_dn',
          weight: 3,
          bars: 2,
        };
      }
      const isTouch = d > 0
        ? (ext <= L + 0.30 * at && k.c >= L - 0.10 * at)
        : (ext >= L - 0.30 * at && k.c <= L + 0.10 * at);
      if (isTouch && (patDir === d || rej)) {
        return patDir === d ? pat : {
          dir: d,
          name: d > 0 ? '大区间支撑企稳多' : '大区间压力受阻空',
          code: d > 0 ? 'sr_bounce_up' : 'sr_bounce_dn',
          weight: 2,
          bars: 2,
        };
      }
    }
    return null;
  };

  let out = null;
  if (macroUp) out = matchSr(1, sups);
  else if (macroDn) out = matchSr(-1, ress);

  if (!out && er20 >= 0.15) {
    if (ownTrendAligned(1, k.c, e20[i], e50[i], e100[i]) && nearEma20Pullback(klines, i, 1, e20[i], at) && (patDir === 1 || bullRej)) {
      out = patDir === 1 ? pat : { dir: 1, name: '顺势回踩多', code: 'trend_pb_up', weight: 2, bars: 2 };
    } else if (ownTrendAligned(-1, k.c, e20[i], e50[i], e100[i]) && nearEma20Pullback(klines, i, -1, e20[i], at) && (patDir === -1 || bearRej)) {
      out = patDir === -1 ? pat : { dir: -1, name: '顺势反抽空', code: 'trend_pb_dn', weight: 2, bars: 2 };
    }
  }

  if (!out) return null;
  if (isChasingExtreme(klines, i, out.dir, at, boll, { lookback: 24, maxPos: 0.78, maxZ: 1.5 })) return null;
  return out;
}

const MODE_ER_MIN = { classic: 0.15, safe: 0.18, strict: 0.22 };

// 日线、1h EMA20/50 与信号三者同向才算合格
function h1Aligned(dir, dailyDir, e20v, e50v) {
  return dailyDir === dir && dir * (e20v - e50v) > 0;
}

// 「连损暂停」：同一方向连续 losses 笔先到止损后，该方向停 bars 根再开。
// 中间有反向单、或先到 TP1 的单就重新数。只减少单数，回看并不提高胜率
export const LOSS_PAUSE = { losses: 2, bars: 60 };

// 第 i 根还在暂停期内时返回剩余根数（含第 i 根），否则为 0
export function lossPauseLeft(history, dir, i) {
  const last = history[history.length - 1];
  for (let j = 1; j <= LOSS_PAUSE.losses; j++) {
    const o = history[history.length - j];
    if (!o || o.dir !== dir || o.status !== 'sl') return 0;
  }
  return Math.max(0, LOSS_PAUSE.bars + 1 - (i - last.exitI));
}

function emptyPlan(nowMs, mode, why, atrMult) {
  const sess = withAtrMult(sessionProfileForTs(nowMs, state.tf), atrMult);
  return {
    ok: false,
    mode: mode,
    sig: 'empty:' + mode,
    trendDir: 0,
    trendLab: '观望',
    session: sess,
    orderSession: sess,
    multText: formatSessionMults(sess),
    active: null,
    lastClosed: null,
    forming: null,
    watch: null,
    rfDir: 0,
    rfSignal: '等待数据',
    rfFilt: [],
    er: 0,
    chopFiltered: false,
    marks: [],
    history: [],
    stats: summarizeTrades([]),
    pnlPct: null,
    pnlPts: null,
    lastPx: null,
    cost: null,
    overCost: 0,
    atrMult: atrMult == null ? null : atrMult,
    lossPause: null,
    label: '形态开单 · 样本不足',
    why: why || '至少需要 24 根 K 线计算形态与波动区间。',
  };
}

function buildOrder(klines, i, dir, pattern, atrVal, sess, is3m) {
  const k = klines[i];
  const entry = k.c;
  const floor = (mkt && mkt().atrFloor) || 0.4;
  const unit = Math.max(Number(atrVal) || 0, floor);

  // 双向限幅结构止损：形态紧凑时按形态极值外侧缓冲适度收紧止损（不低于基础止损 0.85 倍），
  // 形态影线略长时适度外推防插针（3m 不超过基础止损 + 0.22 ATR，其余周期 + 0.30 ATR），避免单笔止损过大
  const baseSlDist = unit * sess.slMult;
  const minSlDist = baseSlDist * STRUCT_SL_MIN_RATIO;
  const maxExtra = is3m ? ANTI_WICK_MAX_EXTRA_ATR_3M : ANTI_WICK_MAX_EXTRA_ATR;
  const maxSlDist = unit * (sess.slMult + maxExtra);
  let slDist = baseSlDist;
  const isSingleExt = pattern && (
    pattern.code === 'sweep_up' || pattern.code === 'sweep_dn' ||
    pattern.code === 'bb_snap_up' || pattern.code === 'bb_snap_dn'
  );
  const lookBars = isSingleExt ? 1 : Math.max((pattern && pattern.bars) || 2, 2);
  let patExt = dir > 0 ? Infinity : -Infinity;
  for (let j = Math.max(0, i - lookBars + 1); j <= i; j++) {
    patExt = dir > 0 ? Math.min(patExt, klines[j].l) : Math.max(patExt, klines[j].h);
  }
  if (Number.isFinite(patExt) && !sess.fixedSl) {
    const structDist = dir * (entry - patExt) + unit * ANTI_WICK_BUF_ATR;
    if (structDist > 0) {
      slDist = Math.min(maxSlDist, Math.max(minSlDist, structDist));
    }
  }

  // TP1 / TP2 按时段配置的 tp/sl 比例随实际止损距离等比映射
  const tp1Dist = slDist * (sess.tp1Mult / sess.slMult);
  const tp2Dist = slDist * (sess.tp2Mult / sess.slMult);
  const origSl = dir > 0 ? entry - slDist : entry + slDist;
  const tp1 = dir > 0 ? entry + tp1Dist : entry - tp1Dist;
  const tp2 = dir > 0 ? entry + tp2Dist : entry - tp2Dist;
  return {
    id: k.t + ':' + dir + ':' + pattern.code,
    i: i,
    t: k.t,
    dir: dir,
    entry: entry,
    origSl: origSl,
    sl: origSl,
    tp1: tp1,
    tp2: tp2,
    atr: unit,
    pattern: pattern,
    session: sess,
    status: 'open',
    hitTp1: false,
    hitTp1I: -1,
    breakeven: false,
    exitI: -1,
    exitPx: null,
  };
}

function minuteClosedEnd(klines, now) {
  const end = (klines?.length || 0) - 1;
  if (end < 0 || (klines[end].t + 60) * 1000 <= now) return end;
  return end - 1;
}

function computeXaudzPlan(klines, ticker, now) {
  const why = '反推增强版在一分钟 K 线收盘后结合 EMA100 斜率与强实体确认判断多空，含防插针摆动止损与 TP1 移动保本。';
  const pack = emptyPlan(now, 'xaudz', why);
  pack.multText = 'TP1 1R · TP2 2R';
  if (state.mkt !== 'xau' || state.tf !== '1m') {
    pack.label = '仅支持黄金 1 分钟';
    pack.rfSignal = pack.label;
    return pack;
  }

  const end = minuteClosedEnd(klines, now);
  if (end + 1 < XAUDZ_MIN_BARS) {
    pack.label = '样本不足';
    pack.rfSignal = '需要至少 ' + XAUDZ_MIN_BARS + ' 根已收盘 K 线';
    return pack;
  }

  const setups = findXaudzSetups(klines, end);
  const setupByIndex = new Map();
  for (let s = 0; s < setups.length; s++) {
    setupByIndex.set(setups[s].i, setups[s]);
  }
  const marks = [];
  const history = [];
  let active = null;

  function openXaudzOrder(setup) {
    const t = klines[setup.i].t;
    const mark = {
      ...setup,
      t,
      id: t + ':' + setup.dir + ':xaudz',
      pattern: { name: 'xaudz 反推版', code: 'xaudz' },
      session: sessionProfileForTs(t * 1000),
    };
    marks.push(mark);
    return {
      ...mark,
      origSl: mark.sl,
      status: 'open',
      hitTp1: false,
      hitTp1I: -1,
      breakeven: false,
      exitI: -1,
      exitPx: null,
    };
  }

  for (let i = 0; i <= end; i++) {
    const bar = klines[i];
    if (active && stepOrder(active, bar, i, 0)) {
      history.push(active);
      active = null;
    }

    const setup = setupByIndex.get(i);
    if (!setup) continue;
    // 持仓期间忽略同方向重复信号，仅在反向信号出现时反手平仓，避免同向新信号强杀未走完的持仓。
    if (!active) {
      active = openXaudzOrder(setup);
    } else if (setup.dir !== active.dir) {
      Object.assign(active, { status: 'flip', exitI: i, exitPx: setup.entry });
      history.push(active);
      active = openXaudzOrder(setup);
    }
  }

  const lastClosed = history.at(-1) || null;
  const lastPx = ticker?.last > 0 && Number.isFinite(ticker.last) ? ticker.last : klines.at(-1).c;
  const pnlPts = active ? active.dir * (lastPx - active.entry) : null;
  const stats = summarizeTrades(history);
  const label = active
    ? (active.dir > 0 ? '做多' : '做空') + ' · 开 ' + px(active.entry)
    : '等待信号';
  let rfSignal = active?.hitTp1 ? (active.breakeven ? '已触 TP1 · 移动保本' : '已触及 TP1') : label;
  if (!active && lastClosed?.exitI === end && lastClosed.status === 'tp2') rfSignal = '已达 TP2 止盈';
  return {
    ...pack,
    ok: true,
    sig: ['xaudz', klines[end].t, active?.id, active?.hitTp1, active?.breakeven, lastClosed?.status].join('|'),
    label, rfSignal, active, lastClosed, history, pnlPts, lastPx, stats,
    pnlPct: active ? (pnlPts / active.entry) * 100 : null,
    orderSession: active?.session || pack.session,
    marks: marks.slice(-5),
  };
}

// KC 档。opts.kcMacd：MACD 柱过滤，默认启用；opts.kcHtf：只顺 4 小时方向，默认关闭；
// opts.htf：4 小时线，不传时由足够长的本周期 K 线合成（离线回测），只在 kcHtf 启用时用到
function computeKcPlan(klines, ticker, now, opts) {
  const useMacd = !(opts && opts.kcMacd === false);
  const useHtf = !!(opts && opts.kcHtf);
  const rule = kcRule(state.mkt, state.tf);
  const why = (useHtf ? '顺 4 小时 EMA200，' : '多空都做，') + '等价格触及外轨 KC2 后收盘站回内轨 KC1。止损在外轨' + (rule.swing ? '与触轨极值之外' : '') + '，收盘过中轨后移到中轨；TP1、TP2 为对侧内轨、外轨。';
  const pack = {
    ...emptyPlan(now, 'kc', why),
    // 与默认规则不同的地方；有改动时回测结论不适用
    kcChanged: [].concat(useMacd ? [] : '已关闭 MACD 过滤', useHtf ? '只顺 4 小时方向' : []),
    multText: '止损 KC2' + (rule.swing ? ' 与触轨极值外' : '') + ' | TP1 对侧 KC1 | TP2 对侧 KC2',
  };
  const stop = (label) => ({ ...pack, label: label, rfSignal: label });
  if (!kcSupports(state.tf)) return stop('KC 趋势不支持该周期');
  if (!klines || klines.length <= KC_MIN_BARS) return stop('需要至少 ' + (KC_MIN_BARS + 1) + ' 根 K 线');

  const n = klines.length;
  const end = pbClosedEnd(klines);
  const s = kcSeries(klines, rule);
  const dirs = useHtf ? kcHtfDirs(klines, state.tf, opts.htf, mkt().hasSession) : kcBothDirs(klines, s);
  if (!dirs) return stop('等待 4 小时数据');
  // 成本占止损比例过高的单不开
  const costly = (entry, sl) => rule.maxCostR > 0 && tradeCostPx(entry, mkt()) > rule.maxCostR * Math.abs(entry - sl);
  const atrArr = wilderAtrSeries(klines, 14);
  const floor = mkt().atrFloor || 0.4;
  const history = [];
  const marks = [];
  let active = null;
  let skipI = -1;
  for (let i = KC_MIN_BARS; i <= end; i++) {
    const k = klines[i];
    if (active && stepKcOrder(active, k, i, s)) {
      history.push(active);
      active = null;
    }
    // 持仓期间不理会新信号，也不反手，与原脚本一致
    const dir = active ? 0 : kcSignal(klines, s, dirs, i, useMacd, rule);
    if (!dir) continue;
    const lv = kcLevels(klines, s, i, dir, rule);
    if (costly(k.c, lv.sl)) {
      skipI = i;
      continue;
    }
    const base = {
      i: i, t: k.t, dir: dir, entry: k.c, sl: lv.sl, tp1: lv.tp1, tp2: lv.tp2,
      pattern: { dir: dir, name: 'KC 回拉', code: dir > 0 ? 'kc_up' : 'kc_dn', bars: 2 },
      session: sessionProfileForTs(k.t * 1000, state.tf),
    };
    marks.push(base);
    active = {
      ...base, id: k.t + ':' + dir + ':' + base.pattern.code, origSl: lv.sl,
      atr: Math.max(atrArr[i] || 0, floor),
      status: 'open', hitTp1: false, hitTp1I: -1, breakeven: false, exitI: -1, exitPx: null,
    };
  }

  const lastClosed = history[history.length - 1] || null;
  const lastPx = ticker && Number.isFinite(ticker.last) && ticker.last > 0 ? ticker.last : klines[n - 1].c;
  let fDir = !active && end < n - 1 ? kcSignal(klines, s, dirs, n - 1, useMacd, rule) : 0;
  if (fDir && costly(klines[n - 1].c, kcLevels(klines, s, n - 1, fDir, rule).sl)) fDir = 0;
  const forming = fDir ? { dir: fDir, name: 'KC 回拉', code: fDir > 0 ? 'kc_up' : 'kc_dn', bars: 2 } : null;
  const trendDir = useHtf ? dirs[end] : 0;
  const armed = active ? 0 : kcArmed(klines, s, dirs, end, rule);
  const wait = [].concat(trendDir > 0 ? [] : '上 ' + px(s.up2[end]), trendDir < 0 ? [] : '下 ' + px(s.lo2[end]));
  let rfSignal = '等触外轨 ' + wait.join(' / ');
  if (active) {
    rfSignal = active.hitTp1 ? '已触TP1 · 移动止损'
      : (active.breakeven ? '止损已移过开仓价' : (active.i === end ? (active.dir > 0 ? '新触发做多' : '新触发做空') : '持有'));
  } else if (forming) rfSignal = '预备 · ' + forming.name;
  else if (skipI >= 0 && end - skipI <= 2) rfSignal = '止损过窄 · 点差占比高，不开单';
  else if (armed) rfSignal = armed > 0 ? '已触下外轨 · 等收回内轨' : '已触上外轨 · 等收回内轨';
  else if (lastClosed && end - lastClosed.exitI <= 2) {
    rfSignal = lastClosed.status === 'tp2' ? '已达TP2止盈' : (lastClosed.status === 'sl' ? '已触发止损' : '移动止损离场');
  }
  const pnlPts = active ? active.dir * (lastPx - active.entry) : null;
  const visible = (arr) => arr.map((v, i) => (i < KC_MIN_BARS || i > end ? null : v));
  return {
    ...pack,
    ok: true,
    // 移动止损每根收盘都可能变，主图靠 end 与 sl 判断要不要重画
    sig: ['kc', end, klines[end].t, active && active.id, active && active.sl, active && active.hitTp1, forming && forming.code,
      trendDir, marks.length, history.length, useMacd, useHtf, rule.id].join('|'),
    trendDir: trendDir,
    trendLab: useHtf ? '4 小时' + (trendDir > 0 ? '偏多' : (trendDir < 0 ? '偏空' : '持平')) : '多空都做',
    label: active ? (active.dir > 0 ? '多头' : '空头') + ' · KC 回拉 · 开 ' + px(active.entry)
      : (forming ? '预备' + (forming.dir > 0 ? '多' : '空') + ' · KC 回拉' : 'KC 趋势 · 观望'),
    rfSignal: rfSignal,
    active: active,
    lastClosed: lastClosed,
    forming: forming,
    orderSession: active ? active.session : pack.session,
    history: history,
    marks: marks.slice(-12),
    stats: summarizeTrades(history),
    lastPx: lastPx,
    pnlPts: pnlPts,
    pnlPct: active ? (pnlPts / active.entry) * 100 : null,
    rails: { mid: visible(s.mid), up1: visible(s.up1), lo1: visible(s.lo1), up2: visible(s.up2), lo2: visible(s.lo2) },
  };
}

// 指标 1 / 2 / 3。原码只有开 / 加 / 平仓信号，没有止损止盈，订单只带入场价，也就没有按 R 计的盈亏与点位记录。
// stats 只记胜负：开仓到平仓的价差扣成本后为正算胜，与其它档位同一口径；加仓不另计
// signals 为图上的全部信号，marks 只留开仓信号，供大周期信号判断有没有新单
function computeZbPlan(klines, ticker, now, mode) {
  const pack = {
    ...emptyPlan(now, mode, ZB_LABEL[mode] + '由 TradingHero 指标移植，只给出开仓、加仓和平仓信号。'),
    multText: '指标没有给出止损和止盈',
    signals: [],
    stats: null,
  };
  if (!klines || klines.length <= ZB_MIN_BARS) {
    const why = '需要至少 ' + (ZB_MIN_BARS + 1) + ' 根 K 线';
    return { ...pack, label: why, rfSignal: why };
  }
  const n = klines.length;
  const end = pbClosedEnd(klines);
  const s = zbSeries(klines, mode);
  const signals = [];
  let active = null;
  let total = 0;
  let wins = 0;
  const settle = (price) => {
    total++;
    if (active.dir * (price - active.entry) > tradeCostPx(active.entry)) wins++;
    active = null;
  };
  for (let i = ZB_MIN_BARS; i <= end; i++) {
    const k = klines[i];
    for (const x of zbSignalsAt(s, i)) {
      const sig = { i: i, t: k.t, dir: x.dir, entry: k.c, text: x.text, below: x.below, color: x.color, pattern: { dir: x.dir, name: x.text, code: x.code } };
      signals.push(sig);
      if (x.code === 'exit_long' || x.code === 'exit_short') {
        if (active && active.dir === (x.code === 'exit_long' ? 1 : -1)) settle(k.c);
      } else if ((x.code === 'open_long' || x.code === 'open_short') && (!active || active.dir !== x.dir)) {
        // 指标 3 反向开仓时可能不另给平仓信号，按换向处理
        if (active) settle(k.c);
        active = { ...sig, id: k.t + ':' + x.dir + ':' + mode, status: 'open', hitTp1: false, breakeven: false };
      }
    }
  }
  const live = end < n - 1 ? zbSignalsAt(s, n - 1) : [];
  const open = live.find((x) => x.code === 'open_long' || x.code === 'open_short');
  const last = signals[signals.length - 1];
  const lastPx = ticker && Number.isFinite(ticker.last) && ticker.last > 0 ? ticker.last : klines[n - 1].c;
  const pnlPts = active ? active.dir * (lastPx - active.entry) : null;
  const visible = (arr) => arr.map((v, i) => (i < ZB_MIN_BARS || i > end ? null : v));
  return {
    ...pack,
    ok: true,
    sig: [mode, end, klines[end].t, active && active.id, signals.length, live.map((x) => x.code)].join('|'),
    label: active ? (active.dir > 0 ? '多头' : '空头') + ' · ' + ZB_LABEL[mode] + ' · 开 ' + px(active.entry) : ZB_LABEL[mode] + ' · 观望',
    rfSignal: live.length ? '预备 · ' + live.map((x) => x.text).join('、') : (last ? '最近信号 ' + last.text + ' ' + px(last.entry) : '等待信号'),
    active: active,
    forming: open && (!active || active.dir !== open.dir) ? { dir: open.dir, name: open.text, code: open.code } : null,
    signals: signals,
    marks: signals.filter((x) => x.pattern.code.startsWith('open')),
    stats: { total: total, wins: wins, losses: total - wins, winRate: total ? wins / total : null, enough: total >= PATTERN_STATS_MIN_N, minN: PATTERN_STATS_MIN_N },
    lastPx: lastPx,
    pnlPts: pnlPts,
    pnlPct: active ? (pnlPts / active.entry) * 100 : null,
    rails: { mid: visible(s.KCM), up1: visible(s.KCU), lo1: visible(s.KCL) },
  };
}

// opts.daily：1h 周期用的日线；不传时由足够长的 1h K 线合成（离线回测）
// opts.costFree：放开成本限制，成本占比过高的单也开，并标 overCost。只由页面开关传入，离线回测始终按限制计算
// opts.atrMult：经典档止损的 ATR 倍数，只由页面滑杆传入；不传为默认倍数，离线回测始终用默认
// opts.lossPause：1 分经典档的连损暂停，只由页面开关传入，离线回测始终不启用
export function computePatternPlan(klines, ticker, nowMs, modeOverride, opts) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const mode = normalizePatternMode(modeOverride != null ? modeOverride : state.patternMode);
  if (mode === 'xaudz') return computeXaudzPlan(klines, ticker, now);
  if (mode === 'kc') return computeKcPlan(klines, ticker, now, opts);
  if (isZbMode(mode)) return computeZbPlan(klines, ticker, now, mode);
  const enhanced = mode === 'enhanced';
  if (enhanced && (state.mkt !== 'xau' || state.tf !== '1m')) {
    const why = '多周期增强仅支持黄金 1 分钟';
    return { ...emptyPlan(now, mode, why), label: why, rfSignal: why, observeOnly: true };
  }
  if (enhanced && !barsMatchTf(klines, '1m')) {
    return { ...emptyPlan(now, mode, '等待黄金一分钟行情'), observeOnly: true };
  }
  const atrMult = mode === 'classic' ? normalizeAtrMult(opts && opts.atrMult) : null;
  if (!klines || klines.length < 24) return emptyPlan(now, mode, '', atrMult);

  const n = klines.length;
  const closes = klines.map((k) => k.c);
  const atrArr = wilderAtrSeries(klines, 14);
  const e9 = ema(closes, 9);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const e100 = ema(closes, 100);
  const boll = bollCore(closes, 20);
  const rf = computeRangeFilter(closes, RF_PERIOD, RF_MULT);
  const end = enhanced ? minuteClosedEnd(klines, now) : Math.max(14, pbClosedEnd(klines));
  const hasForming = end < n - 1;
  const floor = (mkt && mkt().atrFloor) || 0.4;
  const isStrict = mode === 'strict';
  const useWall = mode === 'safe' || mode === 'strict';
  const tf = state.tf || '1m';
  const is3m = tf === '3m';
  const isShortTf = SHORT_TFS.has(tf);
  const h1Cfg = patternH1Cfg(tf);
  const h1Daily = h1Cfg ? dailyTrendDirs(klines, opts && opts.daily) : null;
  const erMin = MODE_ER_MIN[mode] || 0.15;
  const use1mClassicSr = tf === '1m' && (mode === 'classic' || enhanced);
  const live = enhanced && opts?.live;
  const directions = enhanced ? trend15Series(klines, live ? live.quarter : undefined) : null;
  const baseCost = enhanced ? tradeCostPx(klines[end].c, mkt()) : 0;
  const context = live && liveEnhancedContext(klines, end, now, ticker, live, directions[end],
    baseCost, Math.max(atrArr[end] || 0, floor) * shortCfgFor(tf, mkt()).slMult,
    classifyRegime(klines, end, atrArr));
  const macroSr = use1mClassicSr ? buildMacroSr1m(klines) : null;
  const srPivs = [];
  let srPivHead = 0;

  let active = null;
  let lastClosed = null;
  let coolUntil = -1;
  const costFree = !enhanced && !!(opts && opts.costFree);
  const lossPause = !enhanced && use1mClassicSr && !!(opts && opts.lossPause);
  const alerts = isAlertTf(tf);
  let overCost = 0;
  // 各类提醒上次出现在第几根，开新单时重置
  let lastAt = {};
  const marks = [];
  const history = [];
  const closeActive = () => {
    lastClosed = active;
    history.push(active);
    active = null;
  };
  // marks 的 kind：不填为开单；其余是持仓期间的提醒，repeat 同向新信号、counter 反向新信号、weak 反向形态
  const orderMark = (o, kind) => ({
    i: o.i,
    t: o.t,
    dir: o.dir,
    entry: o.entry,
    sl: o.origSl,
    tp1: o.tp1,
    tp2: o.tp2,
    pattern: o.pattern,
    session: o.session,
    overCost: o.overCost,
    ...(kind ? { kind: kind } : {}),
  });
  const remind = (kind, mark) => {
    const again = !(mark.i - lastAt[kind] <= REPEAT_GAP);
    lastAt[kind] = mark.i;
    if (!again) return;
    // 同一根上既有反向形态又有新信号，只留新信号
    const last = marks[marks.length - 1];
    if (last && last.i === mark.i && last.kind === 'weak') marks.pop();
    marks.push(mark);
  };
  // 空仓时开单；到 TP1 后遇反向信号反手；其余持仓期间的信号只提醒，不改动持仓
  const place = (o) => {
    if (active && (active.dir === o.dir || !active.hitTp1)) {
      const kind = active.dir === o.dir ? 'repeat' : 'counter';
      if (!o.overCost) remind(kind, orderMark(o, kind));
      return;
    }
    if (active) {
      active.status = 'flip';
      active.exitI = o.i;
      active.exitPx = o.entry;
      closeActive();
    }
    if (o.overCost) overCost++;
    active = o;
    lastAt = { repeat: o.i };
    marks.push(orderMark(o));
  };

  for (let i = live ? 0 : 15; i <= end; i++) {
    if (macroSr) {
      if (macroSr.pHi[i]) srPivs.push({ idx: i - 6, p: macroSr.pHi[i], k: 1 });
      if (macroSr.pLo[i]) srPivs.push({ idx: i - 6, p: macroSr.pLo[i], k: -1 });
      while (srPivHead < srPivs.length && srPivs[srPivHead].idx < i - 150) srPivHead++;
    }
    const k = klines[i];
    const at = atrArr[i] || atrArr[i - 1] || 0;
    const effAt = Math.max(at, floor);
    const rfD = rf.dir[i];

    // 1. 先检查当前持仓是否触发止损 / TP1（自动移动保本）/ TP2
    if (active && stepOrder(active, k, i, active.atr * BE_CUSHION_ATR)) {
      if (active.status === 'sl') {
        if (isStrict) coolUntil = i + 2;
        else if (mode === 'safe') coolUntil = i + 1;
      }
      closeActive();
    }

    // 2. 3 分及以上：未到 TP1 时出现反向形态，提醒走势转弱，由人决定要不要止损或保本
    if (alerts && active && !active.hitTp1) {
      const bad = adversePattern(klines, i, atrArr, e20);
      if (bad && bad.dir !== active.dir) {
        const gain = active.dir * (k.c - active.entry) > tradeCostPx(active.entry, mkt());
        remind('weak', { i: i, t: k.t, dir: bad.dir, entry: k.c, pattern: bad, kind: 'weak', gain: gain });
      }
    }

    // 统一风控：未触达 TP1 前严禁反向信号提前割肉平仓；仅触达 TP1 锁利后遇反向合格信号才锁利反手。
    // 3 分以下持仓期间不理会新信号；3 分及以上继续往下识别，只用来提醒
    const recorded = live && live.observations.orders.get(k.t);
    if (!recorded && (i < 20 || (live && i !== end))) continue;
    if (active && !active.hitTp1 && !alerts) continue;
    if (!active && i <= coolUntil) continue;

    if (h1Cfg) {
      // 前 50 根 EMA50 未稳定，不出信号
      if (!h1Daily || i < 50) continue;
      const patH = detectH1Pattern(klines, i, atrArr, mode);
      if (!patH || !h1Aligned(patH.dir, h1Daily[i], e20[i], e50[i])) continue;
      const sessH = withAtrMult(h1Session(k.t * 1000, h1Cfg, patH.code === 'h1_break_up' || patH.code === 'h1_break_dn'), atrMult);
      place(buildOrder(klines, i, patH.dir, patH, at, sessH, false));
      continue;
    }

    // 非 1h 周期统一顺势形态内核（TP1:SL = 1:1，完全基于本周期均线与大区间支压，不与 1 小时绑定）：
    // 1) 1m 经典档：结合 60m/120m 区间高低点、15m/1h 前高低点与 K=6 确认波段支撑压力位 + 顺势 EMA20 回踩，提升 180 根内信号覆盖
    // 2) 其余周期与档位：本周期 EMA20/50/100 同向排列 + ER(20) 过滤横盘锯齿
    // 3) 放宽止损降低点差占比与噪声洗损，未达 TP1 严禁提前割肉反手
    let patT = null;
    if (recorded) {
      patT = recorded.pattern;
    } else if (use1mClassicSr) {
      patT = detect1mClassicSr(klines, i, atrArr, closes, e20, e50, e100, boll, macroSr, srPivs, srPivHead, floor);
    } else {
      const er20 = efficiencyRatio(closes, i, 20);
      if (er20 < erMin) continue;
      patT = detectTrendPattern(klines, i, atrArr, mode, tf);
      if (!patT || !ownTrendAligned(patT.dir, k.c, e20[i], e50[i], e100[i])) continue;
      if (tf === '1m' && !nearEma20Pullback(klines, i, patT.dir, e20[i], effAt)) continue;
      if (mode === 'safe' && isChasingExtreme(klines, i, patT.dir, effAt, boll, { lookback: 24, maxPos: 0.78, maxZ: 1.5 })) continue;
    }
    if (!patT) continue;
    if (active && active.dir === patT.dir && !alerts) continue;
    if (lossPause && lossPauseLeft(history, patT.dir, i) > 0) continue;

    const sessT = recorded ? recorded.session : withAtrMult(sessionProfileForTs(k.t * 1000, tf), atrMult);
    const orderT = recorded ? { ...recorded, i } : buildOrder(klines, i, patT.dir, patT, at, sessT, is3m && !shortCfgFor(tf, mkt()));
    if (enhanced && !recorded) {
      // 离线研究按相同的趋势与日历收集候选，留给各方案独立执行止损距离、成本和持仓约束。
      if (!live && opts?.collectCandidate) {
        if (enhancedHistoryAllows(orderT, directions[i], 0)) opts.collectCandidate(orderT);
        continue;
      }
      if (live ? !context.accept(orderT) : !enhancedHistoryAllows(orderT, directions[i], baseCost)) continue;
      // 只供离线对照。必须在入场前判定，事后删除成交会遗漏持仓路径的变化。
      if (!live && opts?.requireRegime && !regimeAligned(classifyRegime(klines, i, atrArr).id, orderT.dir)) continue;
      if (!live && opts?.acceptEntry && !opts.acceptEntry(orderT)) continue;
    }
    orderT.overCost = !enhanced && costTooHigh(orderT, mkt(), tf);
    if (orderT.overCost && !costFree) continue;
    place(orderT);
  }

  // 正在暂停的方向，剩余根数从下一根收盘的 K 线算起
  const pauseDir = lossPause && lastClosed ? lastClosed.dir : 0;
  const pauseLeft = pauseDir ? lossPauseLeft(history, pauseDir, end + 1) : 0;
  const pausedDir = pauseLeft > 0 ? pauseDir : 0;

  // 未收盘 K 线只作预备提示，不提前确认开仓
  let forming = null;
  if (hasForming && !enhanced) {
    const fAt = Math.max(atrArr[n - 1] || atrArr[end] || 0, floor);
    const h1Pat = h1Cfg && h1Daily ? detectH1Pattern(klines, n - 1, atrArr, mode) : null;
    let fPat = null;
    if (h1Cfg) {
      fPat = h1Pat && h1Aligned(h1Pat.dir, h1Daily[end], e20[end], e50[end]) ? h1Pat : null;
    } else if (use1mClassicSr) {
      if (macroSr.pHi[n - 1]) srPivs.push({ idx: n - 1 - 6, p: macroSr.pHi[n - 1], k: 1 });
      if (macroSr.pLo[n - 1]) srPivs.push({ idx: n - 1 - 6, p: macroSr.pLo[n - 1], k: -1 });
      while (srPivHead < srPivs.length && srPivs[srPivHead].idx < n - 1 - 150) srPivHead++;
      fPat = detect1mClassicSr(klines, n - 1, atrArr, closes, e20, e50, e100, boll, macroSr, srPivs, srPivHead, floor);
    } else {
      const fRaw = detectTrendPattern(klines, n - 1, atrArr, mode, tf);
      const fEr = efficiencyRatio(closes, n - 1, 20);
      const fTrendOk = fRaw && fEr >= erMin && ownTrendAligned(fRaw.dir, klines[n - 1].c, e20[n - 1], e50[n - 1], e100[n - 1]) &&
        (tf !== '1m' || nearEma20Pullback(klines, n - 1, fRaw.dir, e20[n - 1], fAt)) &&
        !(mode === 'safe' && isChasingExtreme(klines, n - 1, fRaw.dir, fAt, boll, { lookback: 24, maxPos: 0.78, maxZ: 1.5 }));
      fPat = fTrendOk ? fRaw : null;
    }
    if (fPat && fPat.dir !== pausedDir && (!active || active.dir !== fPat.dir)) {
      forming = fPat;
    }
  }

  // 趋势方向判定（结合 RF 与 EMA20/EMA50）
  const rfDirNow = rf.dir[end] || 0;
  const erNow = efficiencyRatio(closes, end, 20);
  const emaDir = e20[end] > e50[end] ? 1 : (e20[end] < e50[end] ? -1 : 0);
  const cEnd = klines[end].c;
  const fEnd = rf.filt[end];
  const chopFiltered = !h1Cfg && erNow < erMin;

  let trendDir = 0;
  if (rfDirNow > 0 && (emaDir >= 0 || cEnd >= fEnd)) trendDir = 1;
  else if (rfDirNow < 0 && (emaDir <= 0 || cEnd <= fEnd)) trendDir = -1;
  else if (emaDir !== 0 && ((emaDir > 0 && cEnd > e20[end]) || (emaDir < 0 && cEnd < e20[end]))) trendDir = emaDir;

  const trendLab = trendDir > 0 ? '多头趋势' : (trendDir < 0 ? '空头趋势' : '震荡整理');

  const lastBar = klines[n - 1];
  const livePx = (ticker && Number.isFinite(ticker.last) && ticker.last > 0) ? ticker.last : lastBar.c;
  const liveSess = withAtrMult(h1Cfg ? h1Session(now, h1Cfg, isStrict) : sessionProfileForTs(now, tf), atrMult);
  const atEnd = Math.max(atrArr[end] || 0, floor);

  // 空仓时给出参考建议（趋势回踩或压力/支撑反转观察）
  let watch = null;
  const h1Off = !!h1Cfg && (!h1Daily || !h1Aligned(trendDir, h1Daily[end], e20[end], e50[end]));
  if (!enhanced && !active && livePx != null && trendDir !== 0 && trendDir !== pausedDir && !chopFiltered && !h1Off) {
    let wDir = trendDir;
    let wKind = 'trend';
    const watchBlocked = useWall && (mode === 'safe'
      ? isChasingExtreme(klines, end, wDir, atEnd, boll, {
        lookback: 24,
        maxPos: isShortTf ? 0.65 : 0.78,
        maxZ: isShortTf ? 0.85 : 1.4,
      })
      : isBlockedByWall(klines, end, wDir, atEnd, boll));
    if (watchBlocked) {
      if (mode === 'safe') { wDir = -wDir; wKind = 'rev'; }
      else wDir = 0;
    }
    if (wDir !== 0) {
      let refEntry = livePx;
      if (wKind === 'trend') {
        const anchor = wDir > 0
          ? Math.min(livePx, Math.max(e20[end], e9[end]))
          : Math.max(livePx, Math.min(e20[end], e9[end]));
        const maxPull = atEnd * 0.85;
        refEntry = wDir > 0 ? Math.max(livePx - maxPull, anchor) : Math.min(livePx + maxPull, anchor);
      }
      watch = {
        dir: wDir,
        kind: wKind,
        entry: refEntry,
        sl: wDir > 0 ? refEntry - atEnd * liveSess.slMult : refEntry + atEnd * liveSess.slMult,
        tp1: wDir > 0 ? refEntry + atEnd * liveSess.tp1Mult : refEntry - atEnd * liveSess.tp1Mult,
        tp2: wDir > 0 ? refEntry + atEnd * liveSess.tp2Mult : refEntry - atEnd * liveSess.tp2Mult,
        session: liveSess,
      };
    }
  }

  let pnlPts = null;
  let pnlPct = null;
  if (active && livePx != null && active.entry > 0) {
    pnlPts = active.dir > 0 ? (livePx - active.entry) : (active.entry - livePx);
    pnlPct = (pnlPts / active.entry) * 100;
  }

  const usedSess = active ? active.session : liveSess;
  const multText = formatSessionMults(usedSess);

  // 窗口内已平仓订单统计：按 TP1 平半仓口径、扣往返成本后的净 R
  const stats = summarizeTrades(history);
  if (context && active?.snapshot) context.showQuality(active);
  if (context && active && !context.view.blocked) {
    context.view.reason = '按确认时的点位跟踪，仅供观察';
  }
  const totalClosed = stats.total;
  const wins = stats.wins;

  let rfSignal = h1Cfg && !h1Daily ? '等待日线数据'
    : (h1Off ? '日线与 1 小时不同向 · 观望' : (chopFiltered ? '震荡过滤 · 观望' : (pausedDir && trendDir === pausedDir ? '连损暂停 · 观望' : '观望等待')));
  if (active) {
    const barsHeld = end - active.i;
    if (barsHeld === 0) rfSignal = active.dir > 0 ? '新触发做多' : '新触发做空';
    else if (active.hitTp1) rfSignal = active.breakeven ? '已触TP1 · 移动保本' : '已触TP1 · 持有';
    else if (forming && forming.dir !== active.dir) rfSignal = '持有 · 警惕' + forming.name;
    else rfSignal = '持有';
  } else if (forming) {
    rfSignal = '预备 · ' + forming.name;
  } else if (watch) {
    rfSignal = watch.kind === 'rev'
      ? (watch.dir > 0 ? '支撑低多观察' : '压力高空观察')
      : (watch.dir > 0 ? '待回踩均线做多' : '待反抽均线做空');
  } else if (lastClosed && end - lastClosed.exitI <= 2) {
    rfSignal = lastClosed.status === 'tp2'
      ? '已达TP2止盈'
      : (lastClosed.status === 'sl' ? '已触发止损' : '已平仓观望');
  }

  const label = active
    ? ((active.dir > 0 ? '多头' : '空头') + ' · ' + active.pattern.name + ' · 开 ' + px(active.entry))
    : (forming
      ? ('预备' + (forming.dir > 0 ? '多' : '空') + ' · ' + forming.name)
      : (watch ? ((watch.dir > 0 ? '待回踩多' : '待反抽空') + ' · 参考 ' + px(watch.entry)) : ('形态观望 · ' + trendLab)));

  const why = active
    ? (active.pattern.name + '触发' + (active.dir > 0 ? '多单' : '空单') + '，开仓 ' + px(active.entry) +
      '，' + (active.breakeven ? '保本止损 ' : '止损 ') + px(active.sl) +
      '，TP1 ' + px(active.tp1) + '，TP2 ' + px(active.tp2) + '。')
    : '等待已收盘 K 线出现有效形态后给出开仓与止盈止损点位。';

  const sig = [
    mode,
    end,
    active ? active.id : (watch ? ('w:' + watch.dir + ':' + watch.kind) : 'none'),
    active ? (active.hitTp1 ? 1 : 0) : 0,
    forming ? forming.code : 'none',
    trendDir,
    marks.length,
    totalClosed,
    wins,
    usedSess.id,
    overCost,
    atrMult,
  ].concat(lossPause ? ['pause', pausedDir] : []).join('|');

  return {
    ok: true,
    mode: mode,
    sig: sig,
    trendDir: trendDir,
    trendLab: trendLab,
    session: liveSess,
    orderSession: usedSess,
    multText: multText,
    active: active,
    lastClosed: lastClosed,
    forming: forming,
    watch: watch,
    rfDir: rfDirNow,
    rfSignal: rfSignal,
    rfFilt: rf.filt,
    er: erNow,
    chopFiltered: chopFiltered,
    h1Ready: h1Cfg ? !!h1Daily : null,
    ...(enhanced ? { observeOnly: true, enhanced: context?.view || null } : {}),
    cost: enhanced ? null : costLimitState(tf, mkt(), cEnd, atEnd, liveSess.slMult, costFree),
    overCost: overCost,
    notice: active ? markNotice(marks[marks.length - 1], end) : '',
    atrMult: atrMult,
    lossPause: use1mClassicSr && !enhanced ? { on: lossPause, dir: pausedDir, left: pauseLeft, ...LOSS_PAUSE } : null,
    marks: marks.slice(alerts ? -40 : -12),
    history: history,
    stats: stats,
    pnlPct: pnlPct,
    pnlPts: pnlPts,
    lastPx: livePx,
    label: label,
    why: why,
  };
}

// 计划只在 K 线收盘时结算。用正在走的那根把持仓往前推一步，得到盘中的实际状态（可能已触 TP1 或已离场）；
// 返回副本，不改动原订单
export function liveOrder(order, bar, live) {
  if (!order || !bar || bar.t <= order.t) return order || null;
  const o = { ...order };
  const c = Number.isFinite(live) ? live : bar.c;
  stepOrder(o, { ...bar, c: c, h: Math.max(bar.h, c), l: Math.min(bar.l, c) }, o.i + 1, beOffsetOf(o));
  return o;
}

// 页面推送维护的 4 小时线；末根还没走完也传入，算方向时只用已收盘的
export function kcHtfBars() {
  return (state.mtf && state.mtf[KC_HTF]) || [];
}

// 4 小时线与开关变了要重算
export function kcKey(htf) {
  const last = htf[htf.length - 1];
  return [htf.length, last ? last.t : '', state.patternKcMacd, state.patternKcHtf].join('@');
}

const observations = createObservations();

export function getPatternPlan(klines, ticker) {
  const last = klines && klines[klines.length - 1];
  const mode = normalizePatternMode(state.patternMode);
  const now = Date.now();
  // 实时观察必须重新核对报价时效与多周期同步状态。不能复用只按主图价格生成的缓存。
  if (mode === 'enhanced') {
    const live = {
      observations,
      news: newsView(state.patternNews, now, state.patternNewsPause),
      newsPause: state.patternNewsPause,
      ready: !!(state.ind.pattern && !state.paused && state.wsOk && state.barMeta['1m']?.synced),
      quarter: state.barMeta['15m']?.synced ? state.mtf['15m'] || [] : [],
      usidx: state.usidxMeta?.tf === '1m' && state.usidxMeta.synced ? state.usidxBars || [] : [],
    };
    const pack = computePatternPlan(klines, ticker, now, mode, { live });
    if (pack.ok && live.ready) {
      pack.comparison = { end: Math.min(klines.length - 2, minuteClosedEnd(klines, now)), sample: observations.sample };
    }
    pack.observeOnly = true;
    return pack;
  }
  const live = ticker && Number.isFinite(ticker.last) ? ticker.last : (last && last.c);
  const daily = patternH1Cfg(state.tf) ? ((state.mtf && state.mtf['1d']) || []) : null;
  const dLast = daily && daily[daily.length - 1];
  const atrMult = mode === 'classic' ? panelAtrMult(state.tf) : null;
  const htf = mode === 'kc' ? kcHtfBars() : null;
  const key = [
    mode,
    htf ? kcKey(htf) : '',
    klines && klines.length,
    last && last.t,
    last && last.o,
    last && last.h,
    last && last.l,
    last && last.c,
    live,
    state.tf,
    state.mkt,
    mode === 'xaudz' ? minuteClosedEnd(klines, now) : '',
    dLast ? daily.length + '@' + dLast.t : '',
    state.patternCostFree ? 'free' : '',
    atrMult,
    state.patternLossPause ? 'pause' : '',
  ].join(':');
  if (state._patternKey === key && state._pattern) return state._pattern;
  const pack = computePatternPlan(klines, ticker, now, mode, {
    daily: daily, costFree: !!state.patternCostFree, atrMult: atrMult, lossPause: !!state.patternLossPause,
    htf: htf, kcMacd: state.patternKcMacd, kcHtf: state.patternKcHtf,
  });
  // 浮窗、主图、悬停与信号线统一读这个标记；计算与离线回测不受影响。
  // 回测结论只对默认倍数、有成本限制、不暂停、KC 档默认设置的规则成立：改动过任何一项，一律按仅观察
  pack.observeOnly = patternObserveOnly(state.mkt, state.tf, mode) || pack.overCost > 0 || atrMult != null ||
    !!(pack.lossPause && pack.lossPause.on) || !!(pack.kcChanged && pack.kcChanged.length);
  state._patternKey = key;
  state._pattern = pack;
  return pack;
}
