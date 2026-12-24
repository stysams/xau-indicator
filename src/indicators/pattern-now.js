import { tfSpanMs } from '../core/bars.js';
import { ema } from '../core/math.js';
import { mkt } from '../state.js';
import { normalizeAtrMult, normalizePatternMode, wilderAtrSeries } from './pattern.js';
import { TREND_MIN_BARS, analyzeTrend } from './pattern-trend.js';

// 「当前信号」：点击时按图上现有 K 线给出一个多空方向和点位，只存成记录，
// 不进入近端期望 / 胜率、模拟订单和离线回测结论。
export const NOW_HIST_MAX = 50;
export const NOW_TF_LABEL = { '10s': '10秒', '1m': '1分', '3m': '3分', '5m': '5分', '15m': '15分', '1h': '1时', '4h': '4时', '1d': '1日' };
export const NOW_MODE_LABEL = { classic: '经典', safe: '防追顶', strict: '稳健', xaudz: 'xaudz' };

// 切换周期后新 K 线到达前，图上还是旧周期的数据；按最近的最小间隔认出来（日线遇夏令时会差 1 小时，留余量）
export function barsMatchTf(klines, tf) {
  const n = (klines || []).length;
  if (n < 2) return false;
  let gap = Infinity;
  for (let i = Math.max(1, n - 24); i < n; i++) gap = Math.min(gap, klines[i].t - klines[i - 1].t);
  const span = tfSpanMs(tf) / 1000;
  return Math.abs(gap - span) <= span * 0.1;
}

// 六项各投一票：形态分析的均线、高低点、近 20 根、力度，加上面板的趋势方向和形态单方向。
// 票多的一方为方向；打平时看收盘在 EMA20 哪一侧，所以总能给出多或空。
// pack 为同一批 K 线的形态计划，止损止盈沿用它的倍数；end 为最后一根已收盘的下标
export function computeNowSignal(klines, end, pack, livePx, tf) {
  const a = analyzeTrend(klines, end, tf);
  if (!a.ok || !pack || !pack.session) return { ok: false, need: TREND_MIN_BARS };
  const done = klines.slice(0, end + 1);
  const order = pack.active || pack.forming;
  const votes = a.items.map((x) => x.vote).concat(Math.sign(pack.trendDir || 0), order ? order.dir : 0);
  const score = votes.reduce((s, v) => s + v, 0);
  const c = done[end].c;
  const dir = Math.sign(score) || (c >= ema(done.map((k) => k.c), 20)[end] ? 1 : -1);

  const unit = Math.max(wilderAtrSeries(done, 14)[end] || 0, mkt().atrFloor || 0);
  const entry = Number.isFinite(livePx) && livePx > 0 ? livePx : klines[klines.length - 1].c;
  const s = pack.session;
  return {
    ok: true,
    dir: dir,
    ups: votes.filter((v) => v > 0).length,
    dns: votes.filter((v) => v < 0).length,
    entry: entry,
    sl: entry - dir * unit * s.slMult,
    tp1: entry + dir * unit * s.tp1Mult,
    tp2: entry + dir * unit * s.tp2Mult,
  };
}

// 本机存的记录可能缺字段或来自旧版本，不合格的丢弃
export function normalizeNowRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.dir !== 1 && raw.dir !== -1) return null;
  if (!['at', 'entry', 'sl', 'tp1', 'tp2'].every((k) => Number.isFinite(raw[k]))) return null;
  if (!Object.hasOwn(NOW_TF_LABEL, raw.tf)) return null;
  return {
    at: raw.at,
    tf: raw.tf,
    mode: normalizePatternMode(raw.mode),
    // 拉动过 ATR 滑杆时的倍数，默认倍数为 null
    atr: normalizeAtrMult(raw.atr),
    dir: raw.dir,
    ups: Number(raw.ups) || 0,
    dns: Number(raw.dns) || 0,
    entry: raw.entry,
    sl: raw.sl,
    tp1: raw.tp1,
    tp2: raw.tp2,
  };
}
