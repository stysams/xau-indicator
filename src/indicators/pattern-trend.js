import { bollCore, ema, swings } from '../core/math.js';
import { mkt } from '../state.js';
import { detectBarPattern, detectBbSnapPattern, detectSweepPattern, efficiencyRatio, wilderAtrSeries } from './pattern.js';
import { srPivotK } from './sr.js';

// 「形态分析」：用图上已有的 K 线描述当前涨跌趋势，不发请求。
// 四项各投一票（涨 +1 / 跌 -1 / 不明 0），只看已收盘 K 线；描述的是已经走出来的结构，不是预测
export const TREND_MIN_BARS = 60;
const PUSH_BARS = 20;
const BODY_BARS = 10;
const PATTERN_LOOKBACK = 10;

function voteMa(c, e20, e50) {
  if (c > e20 && e20 > e50) return { vote: 1, text: '收盘 > EMA20 > EMA50' };
  if (c < e20 && e20 < e50) return { vote: -1, text: '收盘 < EMA20 < EMA50' };
  return { vote: 0, text: (c > e20 ? '收盘在 EMA20 上方' : '收盘在 EMA20 下方') + '，均线未同向' };
}

function voteSwing(sw) {
  if (sw.highs.length < 2 || sw.lows.length < 2) return { vote: 0, text: '确认的高低点不足' };
  const hi = Math.sign(sw.highs[1] - sw.highs[0]);
  const lo = Math.sign(sw.lows[1] - sw.lows[0]);
  const word = (v) => (v > 0 ? '抬高' : (v < 0 ? '降低' : '持平'));
  return { vote: hi > 0 && lo > 0 ? 1 : (hi < 0 && lo < 0 ? -1 : 0), text: '高点' + word(hi) + '，低点' + word(lo) };
}

function votePush(closes, end, unit) {
  const move = (closes[end] - closes[end - PUSH_BARS]) / unit;
  const er = efficiencyRatio(closes, end, PUSH_BARS);
  const clear = Math.abs(move) >= 1.5 && er >= 0.2;
  return {
    vote: clear ? Math.sign(move) : 0,
    text: (move >= 0 ? '涨 ' : '跌 ') + Math.abs(move).toFixed(1) + ' ATR' + (clear ? '' : '，来回拉锯'),
  };
}

function voteBody(klines, end) {
  let up = 0;
  let all = 0;
  for (let i = end - BODY_BARS + 1; i <= end; i++) {
    const b = klines[i].c - klines[i].o;
    all += Math.abs(b);
    if (b > 0) up += b;
  }
  const share = all > 0 ? up / all : 0.5;
  return { vote: share >= 0.62 ? 1 : (share <= 0.38 ? -1 : 0), text: '阳线实体占 ' + Math.round(share * 100) + '%' };
}

export function trendLabel(score) {
  if (score >= 3) return '上涨';
  if (score === 2) return '偏涨';
  if (score <= -3) return '下跌';
  if (score === -2) return '偏跌';
  return '震荡';
}

// klines 为图上全部 K 线，end 为最后一根已收盘的下标；end 之后若还有一根，就是正在走的那根
export function analyzeTrend(klines, end, tf) {
  if (!klines || end == null || end + 1 < TREND_MIN_BARS) return { ok: false, need: TREND_MIN_BARS };
  const done = klines.slice(0, end + 1);
  const closes = done.map((k) => k.c);
  const atrArr = wilderAtrSeries(done, 14);
  const unit = Math.max(atrArr[end] || 0, mkt().atrFloor || 0);
  const c = closes[end];
  const sw = swings(done, srPivotK(tf), unit * 0.75);
  const items = [
    { name: '均线', ...voteMa(c, ema(closes, 20)[end], ema(closes, 50)[end]) },
    { name: '高低点', ...voteSwing(sw) },
    { name: '近' + PUSH_BARS + '根', ...votePush(closes, end, unit) },
    { name: '力度', ...voteBody(done, end) },
  ];
  const score = items.reduce((s, x) => s + x.vote, 0);

  let pattern = null;
  const boll = tf === '5m' ? bollCore(closes, 20) : null;
  for (let i = end; i > end - PATTERN_LOOKBACK && !pattern; i--) {
    const p = detectSweepPattern(done, i, atrArr, 8) || detectBarPattern(done, i, atrArr, 'classic') ||
      (boll ? detectBbSnapPattern(done, i, Math.max(atrArr[i] || 0, mkt().atrFloor || 0), boll) : null);
    if (p) pattern = { name: p.name, dir: p.dir, ago: end - i, t: done[i].t };
  }

  // 离现价最近的已确认前高 / 前低
  const above = sw.pivots.filter((p) => p.kind === 'h' && p.price > c).map((p) => p.price);
  const below = sw.pivots.filter((p) => p.kind === 'l' && p.price < c).map((p) => p.price);
  const cur = klines[end + 1] || null;
  return {
    ok: true,
    score: score,
    dir: score >= 2 ? 1 : (score <= -2 ? -1 : 0),
    label: trendLabel(score),
    items: items,
    pattern: pattern,
    high: above.length ? Math.min(...above) : null,
    low: below.length ? Math.max(...below) : null,
    current: cur ? { move: cur.c - cur.o, atr: Math.abs(cur.c - cur.o) / unit } : null,
  };
}
