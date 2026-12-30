// node tools/pattern-backtest/enhanced.mjs  只读对照，不更新形态验证文件。
import { fileURLToPath } from 'node:url';
import { CALENDAR_COVERAGE, patternCalendarAt } from '../../src/indicators/pattern-calendar.js';
import { summarizeTrades, tradeCostPx, tradeR } from '../../src/indicators/pattern.js';
import { MARKETS } from '../../src/state.js';
import { loadBars, runPlan, SPLIT_FRAC } from './lib.mjs';

const bars = loadBars(fileURLToPath(new URL('./data/', import.meta.url)), 'xau', '1m');
const market = MARKETS.xau;
const stressed = { ...market, patternCost: { px: 0.40 } };
const stamp = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');

if (!bars || bars.length < 500) {
  throw new Error('黄金一分钟历史不足，请先运行 node tools/pattern-backtest/fetch.mjs xau 1m');
}
for (const bar of bars) {
  const close = bar.t + 60;
  if (!patternCalendarAt(close).covered) {
    throw new Error('经济日历仅覆盖' + CALENDAR_COVERAGE + '，无法验证 UTC ' + stamp(close) + ' 的收盘信号。');
  }
}

function report(label, trades) {
  const stats = summarizeTrades(trades, market);
  if (!stats.total) {
    console.log(label + '没有已平仓订单。');
    return;
  }
  let net = 0, peak = 0, drawdown = 0;
  for (const tr of trades) {
    net += tradeR(tr, tradeCostPx(tr.entry, market));
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, peak - net);
  }
  // 固定原成交集合，只重算每笔费用，不改变开仓门槛和持仓路径。
  const stress = summarizeTrades(trades, stressed);
  const interval = stats.rSe == null ? '样本不足' :
    '[' + stats.ciLo.toFixed(3) + ', ' + stats.ciHi.toFixed(3) + ']R';
  console.log([
    label, stats.total + ' 笔', '胜率 ' + (stats.winRate * 100).toFixed(2) + '%',
    '每笔净收益 ' + stats.avgR.toFixed(5) + 'R', '累计净收益 ' + net.toFixed(2) + 'R',
    '最大回撤 ' + drawdown.toFixed(2) + 'R', '提高成本后每笔净收益 ' + stress.avgR.toFixed(5) + 'R',
    '每笔均值的近似 95% 区间 ' + interval,
  ].join(' | '));
}

const split = Math.floor(bars.length * SPLIT_FRAC);
const span = (first, last) => stamp(bars[first].t) + ' 至 ' + stamp(bars[last].t);
console.log('黄金一分钟共 ' + bars.length + ' 根，按入场 K 线起始时间分段，使用 UTC。');
console.log('训练段前 ' + SPLIT_FRAC * 100 + '%，' + span(0, split - 1));
console.log('测试段后 ' + (1 - SPLIT_FRAC) * 100 + '%，' + span(split, bars.length - 1));
console.log('增强档离线仅增加十五分钟趋势、静态经济日历和更严格的固定成本限制，不含实时点差与美元指数。');
console.log('固定往返成本为 ' + market.patternCost.px.toFixed(2) + ' 美元。压力测试对同一批订单改用 0.40 美元。');
console.log('同向实验还要求一分钟处于同向趋势或加速状态，只作离线对照。均值区间按逐笔标准误估算，未校正交易相关性和多次试验。');
const cases = [['classic', '经典'], ['enhanced', '多周期增强'], ['enhanced', '同向实验', { requireRegime: true }]];
for (const [mode, label, options] of cases) {
  const plan = runPlan(bars, 'xau', '1m', mode, options);
  if (!plan.ok || plan.mode !== mode) throw new Error(label + '档无法回放。' + (plan.why || ''));
  report(label + '训练段', plan.history.filter((t) => t.i < split));
  report(label + '测试段', plan.history.filter((t) => t.i >= split));
}
