// 形态开单离线回测核心：直接调用页面同一个 computePatternPlan，按时间逐根推进（无未来函数），
// 用前 60% / 后 40% 切分训练段与测试段，并在测试段上与「同样止损止盈、随机时点随机方向」的基线比较。
import fs from 'node:fs';
import path from 'node:path';
import {
  BE_CUSHION_ATR,
  PATTERN_STATS_MIN_N,
  computePatternPlan,
  stepKcOrder,
  stepOrder,
  summarizeTrades,
  tradeCostPx,
  tradeR,
  wilderAtrSeries,
} from '../../src/indicators/pattern.js';
import { kcRule, kcSeries } from '../../src/indicators/pattern-kc.js';
import { MARKETS, state } from '../../src/state.js';

export const SPLIT_FRAC = 0.6;
// 合格门槛：训练段、测试段扣成本后每笔净 R 都 > 0 且都高于同时段随机基线；
// 测试段笔数 ≥ PATTERN_STATS_MIN_N，优势超过 2 个合并标准误。
// 要求训练段也成立，是因为历次调参看的是最近行情，测试段（最近 40%）对现有参数并非真正的样本外。
export const PASS_SIGMA = 2;
const SPAN = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '1h': 3600 };
const DERIVE = { '3m': '1m', '15m': '5m', '1h': '5m' };

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function aggregate(src, spanSec) {
  const out = [];
  let cur = null;
  for (const k of src) {
    const b = Math.floor(k.t / spanSec) * spanSec;
    if (!cur || cur.t !== b) {
      if (cur) out.push(cur);
      cur = { t: b, o: k.o, h: k.h, l: k.l, c: k.c };
    } else {
      cur.h = Math.max(cur.h, k.h);
      cur.l = Math.min(cur.l, k.l);
      cur.c = k.c;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// 优先读同周期缓存；3m / 15m / 1h 由 1m / 5m 合成（最后一组可能不完整，丢弃）
export function loadBars(dataDir, mktId, tf) {
  const own = path.join(dataDir, `${mktId}-${tf}.json`);
  if (fs.existsSync(own)) return JSON.parse(fs.readFileSync(own, 'utf8'));
  const base = DERIVE[tf];
  const src = base && path.join(dataDir, `${mktId}-${base}.json`);
  if (!src || !fs.existsSync(src)) return null;
  const out = aggregate(JSON.parse(fs.readFileSync(src, 'utf8')), SPAN[tf]);
  out.pop();
  return out;
}

export function runPlan(bars, mktId, tf, mode, options) {
  const prev = { mkt: state.mkt, tf: state.tf };
  state.mkt = mktId;
  state.tf = tf;
  try {
    // 「现在」放在最后一根收盘之后，所有 K 线都按已收盘处理
    const now = (bars[bars.length - 1].t + 86400) * 1000;
    return computePatternPlan(bars, null, now, mode, options);
  } finally {
    state.mkt = prev.mkt;
    state.tf = prev.tf;
  }
}

// 随机基线：在 [from, to) 内随机挑开仓根与方向，止损距离（ATR 倍数）与 TP1/TP2 的 R 倍数从策略自己的成交里随机抽样，
// 出场规则与成本完全相同。这样两边唯一的差别是「入场时点与方向」是否来自形态。
export function randomBaseline(bars, templates, market, opts) {
  const o = opts || {};
  const n = bars.length;
  const from = Math.max(30, o.from || 0);
  const to = Math.min(n - 1, o.to || n - 1);
  if (!templates.length || to - from < 10) return { total: 0, avgR: null, rSe: null };
  const rnd = mulberry32(o.seed || 1);
  const floor = market.atrFloor || 0.4;
  const atr = wilderAtrSeries(bars, 14);
  const tpl = templates.map((t) => {
    const risk = Math.abs(t.entry - t.origSl);
    const unit = Math.max(atr[t.i] || 0, floor);
    return {
      riskAtr: risk / unit,
      tp1R: t.dir * (t.tp1 - t.entry) / risk,
      tp2R: t.dir * (t.tp2 - t.entry) / risk,
    };
  }).filter((x) => Number.isFinite(x.riskAtr) && x.riskAtr > 0);
  const beAtr = o.beOffsetAtr != null ? o.beOffsetAtr : BE_CUSHION_ATR;
  const step = o.step || ((ord, bar, j) => stepOrder(ord, bar, j, ord.atr * beAtr));
  const rs = [];
  const draws = o.draws || 3000;
  for (let d = 0; d < draws; d++) {
    const i = from + Math.floor(rnd() * (to - from));
    const dir = rnd() < 0.5 ? 1 : -1;
    const tp = tpl[Math.floor(rnd() * tpl.length)];
    const unit = Math.max(atr[i] || 0, floor);
    const risk = tp.riskAtr * unit;
    const entry = bars[i].c;
    const ord = {
      dir, entry, i, atr: unit,
      sl: entry - dir * risk, origSl: entry - dir * risk,
      tp1: entry + dir * risk * tp.tp1R, tp2: entry + dir * risk * tp.tp2R,
      hitTp1: false, breakeven: false, status: 'open', exitI: -1, exitPx: null,
    };
    let closed = false;
    for (let j = i + 1; j < n && !closed; j++) closed = step(ord, bars[j], j);
    if (!closed) continue;
    const r = tradeR(ord, tradeCostPx(entry, market));
    if (r != null) rs.push(r);
  }
  const total = rs.length;
  const avgR = total ? rs.reduce((s, v) => s + v, 0) / total : null;
  const rSe = total >= 2 ? Math.sqrt(rs.reduce((s, v) => s + (v - avgR) * (v - avgR), 0) / (total - 1) / total) : null;
  return { total, avgR, rSe };
}

export function verdictOf(train, test, baseTrain, baseTest) {
  if (!test || test.total < PATTERN_STATS_MIN_N || test.rSe == null || baseTest.rSe == null) return 'insufficient';
  if (!train || train.avgR == null || baseTrain.avgR == null) return 'insufficient';
  const seDiff = Math.sqrt(test.rSe * test.rSe + baseTest.rSe * baseTest.rSe);
  const testOk = test.avgR > 0 && test.avgR - baseTest.avgR > PASS_SIGMA * seDiff;
  const trainOk = train.avgR > 0 && train.avgR > baseTrain.avgR;
  return testOk && trainOk ? 'pass' : 'fail';
}

export function evaluate(bars, mktId, tf, mode, opts) {
  const o = opts || {};
  const market = o.market || MARKETS[mktId];
  const plan = runPlan(bars, mktId, tf, mode);
  if (!plan.ok) return { ok: false, reason: plan.label || plan.why };
  const splitI = Math.floor(bars.length * (o.splitFrac || SPLIT_FRAC));
  const closed = plan.history;
  const train = summarizeTrades(closed.filter((t) => t.i < splitI), market);
  const test = summarizeTrades(closed.filter((t) => t.i >= splitI), market);
  // KC 档的止损随通道移动，随机基线也要用同一套出场规则
  const series = mode === 'kc' ? kcSeries(bars, kcRule(mktId, tf)) : null;
  const baseOpts = {
    ...(series ? { step: (ord, bar, j) => stepKcOrder(ord, bar, j, series) } : {}),
    draws: o.draws || 3000,
    seed: o.seed || 20261201,
    beOffsetAtr: mode === 'xaudz' ? 0 : BE_CUSHION_ATR,
  };
  const baseTrain = randomBaseline(bars, closed, market, { ...baseOpts, from: 0, to: splitI });
  const base = randomBaseline(bars, closed, market, { ...baseOpts, from: splitI });
  return {
    ok: true,
    mkt: mktId, tf, mode,
    bars: bars.length,
    from: bars[splitI] ? bars[splitI].t : null,
    to: bars[bars.length - 1].t,
    train, test, base, baseTrain,
    verdict: verdictOf(train, test, baseTrain, base),
  };
}
