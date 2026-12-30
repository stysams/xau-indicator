// node tools/pattern-backtest/trend.mjs  只读比较，一次固定规则，不调参或写入准入结论。
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ema } from '../../src/core/math.js';
import { CALENDAR_COVERAGE, patternCalendarAt } from '../../src/indicators/pattern-calendar.js';
import { summarizeTrades } from '../../src/indicators/pattern.js';
import { MARKETS } from '../../src/state.js';
import { loadBars, runPlan, SPLIT_FRAC } from './lib.mjs';

// 仅用五根连续的完整分钟线合成五分钟收盘价。方向条件与增强档十五分钟趋势一致。
export function trend5Series(bars) {
  const ends = [];
  for (let i = 4; i < bars.length; i++) {
    if ((bars[i].t + 60) % 300 !== 0) continue;
    let n = 0;
    while (n < 5 && bars[i - n].t === bars[i].t - 60 * n && Number.isFinite(bars[i - n].c)) n++;
    if (n === 5) ends.push(i);
  }
  const closes = ends.map((i) => bars[i].c);
  const fast = ema(closes, 20), mid = ema(closes, 50), slow = ema(closes, 100);
  const dirs = new Int8Array(bars.length);
  for (let j = 99; j < ends.length; j++) {
    const dir = fast[j] > mid[j] && mid[j] > slow[j] && closes[j] > mid[j] ? 1
      : fast[j] < mid[j] && mid[j] < slow[j] && closes[j] < mid[j] ? -1 : 0;
    const end = ends[j];
    // 从当前五分钟线的最后一分钟收盘开始使用，遇到时间断档就失效。
    for (let k = 0; k < 5 && bars[end + k]?.t === bars[end].t + 60 * k; k++) dirs[end + k] = dir;
  }
  return dirs;
}

const stamp = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');

export function replayTrend(bars) {
  if (!bars || bars.length < 1500) throw new Error('请先准备足够预热十五分钟 EMA100 的黄金一分钟历史。');
  for (const bar of bars) {
    if (!patternCalendarAt(bar.t + 60).covered) {
      throw new Error('经济日历仅覆盖' + CALENDAR_COVERAGE + '，无法验证 UTC ' + stamp(bar.t + 60) + ' 的收盘信号。');
    }
  }
  const dirs = trend5Series(bars);
  function replay(acceptEntry) {
    const plan = runPlan(bars, 'xau', '1m', 'enhanced', { requireRegime: true, acceptEntry });
    if (!plan.ok || plan.mode !== 'enhanced') throw new Error(plan.why || '无法回放增强档。');
    return plan.history;
  }
  // 两次独立回放，跳过入场会改变之后的反手和平仓时点。
  const baseline = replay();
  const aligned = replay((tr) => dirs[tr.i] === tr.dir);
  return { baseline, aligned };
}

function report(trades) {
  const normal = summarizeTrades(trades, { patternCost: { px: 0.25 } });
  const stress = summarizeTrades(trades, { patternCost: { px: 0.40 } });
  if (!normal.total) return '0 笔，收益未知';
  return [normal.total + ' 笔', (normal.winRate * 100).toFixed(2) + '%',
    normal.avgR.toFixed(5) + 'R', stress.avgR.toFixed(5) + 'R'].join(' / ');
}

function main() {
  if (MARKETS.xau.patternCost.px !== 0.25 || MARKETS.xau.patternCost.pct) {
    throw new Error('黄金入场成本参数已变更，请复核此次固定成本实验。');
  }
  const bars = loadBars(fileURLToPath(new URL('./data/', import.meta.url)), 'xau', '1m');
  const { baseline, aligned } = replayTrend(bars);
  const split = Math.floor(bars.length * SPLIT_FRAC);
  const start = bars[split].t, end = bars.at(-1).t + 60;
  console.log('黄金一分钟。同向基线要求一分钟趋势或加速方向与十五分钟趋势一致，实验组另要求五分钟趋势同向。');
  console.log('两组均保留增强档的静态日历和固定成本门槛，不含实时点差及美元指数。');
  console.log('按入场 K 线起始时间分段，区间为 UTC 左闭右开。后 40% 测试段曾参与调参，仅供探索。');
  console.log('各列依次为笔数、胜率、每笔净收益和同笔订单提高成本后的每笔净收益。往返成本从 0.25 美元提高到 0.40 美元。');
  console.log('区间 | 一分钟与十五分钟同向 | 增加五分钟同向');
  function section(label, from, to) {
    const inSection = (tr) => tr.t >= from && tr.t < to;
    console.log([label + ' ' + stamp(from) + ' 至 ' + stamp(to),
      report(baseline.filter(inSection)), report(aligned.filter(inSection))].join(' | '));
  }
  section('训练段', bars[0].t, start);
  section('测试段', start, end);
  const edge = (k) => start + Math.floor((end - start) / 60 * k / 4) * 60;
  for (let k = 0; k < 4; k++) section('测试第 ' + (k + 1) + ' 段', edge(k), edge(k + 1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
