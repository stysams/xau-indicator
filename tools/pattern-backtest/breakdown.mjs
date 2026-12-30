// node tools/pattern-backtest/breakdown.mjs  只读分组，既不筛选成交，也不写入页面评分。
import { fileURLToPath, pathToFileURL } from 'node:url';
import { patternCalendarAt } from '../../src/indicators/pattern-calendar.js';
import {
  PATTERN_STATS_MIN_N, SESSION_PROFILES, sessionProfileForTs, summarizeTrades, tradeCostPx, tradeR,
} from '../../src/indicators/pattern.js';
import { MARKETS } from '../../src/state.js';
import { loadBars, mulberry32, runPlan, SPLIT_FRAC } from './lib.mjs';

const market = MARKETS.xau;
const stress = { patternCost: { px: 0.40 } };
const confirmed = (o) => o.t + 60;

// 对同一批有成交的北京时间自然周抽样，保留组内与组间同周的共同波动。
// 比较本组与其余成交的每笔净收益，避免把本组重复计入两边。
function differenceInterval(test, group) {
  if (group.length < PATTERN_STATS_MIN_N || test.length - group.length < PATTERN_STATS_MIN_N) return null;
  const members = new Set(group);
  const weeks = new Map();
  for (const o of test) {
    // Unix 纪元从周四开始。平移三天，使周一零时成为周界。
    const week = Math.floor((confirmed(o) + 8 * 3600 + 3 * 86400) / 604800);
    if (!weeks.has(week)) weeks.set(week, { n: 0, sum: 0, otherN: 0, otherSum: 0 });
    const w = weeks.get(week);
    const r = tradeR(o, tradeCostPx(o.entry, market));
    if (members.has(o)) { w.n++; w.sum += r; }
    else { w.otherN++; w.otherSum += r; }
  }
  const blocks = [...weeks.values()];
  if (blocks.filter((w) => w.n).length < 2 || blocks.filter((w) => w.otherN).length < 2) return null;
  const random = mulberry32(20261230);
  const samples = [];
  for (let i = 0; i < 2000; i++) {
    let n = 0, sum = 0, otherN = 0, otherSum = 0;
    for (let j = 0; j < blocks.length; j++) {
      const w = blocks[Math.floor(random() * blocks.length)];
      n += w.n;
      sum += w.sum;
      otherN += w.otherN;
      otherSum += w.otherSum;
    }
    if (n && otherN) samples.push(sum / n - otherSum / otherN);
  }
  if (samples.length < 1900) return null;
  samples.sort((a, b) => a - b);
  return [samples[Math.floor(samples.length * 0.025)], samples[Math.floor(samples.length * 0.975)]];
}

export function breakdown(history, split) {
  const train = [], test = [];
  const sessions = new Map(), patterns = new Map();
  function append(groups, key, label, part, order) {
    if (!groups.has(key)) groups.set(key, { key, label, train: [], test: [] });
    groups.get(key)[part].push(order);
  }
  for (const o of history) {
    if (!Number.isInteger(o.exitI) || o.exitI < o.i) continue;
    if (o.i < split && o.exitI >= split) continue;
    const part = o.i < split ? 'train' : 'test';
    (part === 'train' ? train : test).push(o);
    // 订单自带的 session 按 K 线开盘时间设置，时段边界需改用收盘确认时刻。
    const session = sessionProfileForTs(confirmed(o) * 1000, '1m');
    append(sessions, session.id, session.name, part, o);
    append(patterns, o.pattern.code, o.pattern.name, part, o);
  }
  function stats(group) {
    return {
      key: group.key, label: group.label,
      train: summarizeTrades(group.train, market),
      test: summarizeTrades(group.test, market),
      stressR: summarizeTrades(group.test, stress).avgR,
      interval: differenceInterval(test, group.test),
    };
  }
  return {
    total: stats({ label: '全部', train, test }),
    sessions: Object.keys(SESSION_PROFILES).filter((id) => sessions.has(id)).map((id) => stats(sessions.get(id))),
    patterns: [...patterns.keys()].sort().map((id) => stats(patterns.get(id))),
  };
}

const net = (x) => x == null ? '—' : x.toFixed(4) + 'R';
function printRow({ label, train, test, stressR, interval }) {
  const rate = test.total ? (100 * test.winRate).toFixed(2) + '%' : '—';
  const n = (s) => s.total + (s.enough ? '' : '*');
  console.log([label, n(train) + ' / ' + net(train.avgR), n(test) + ' / ' + rate + ' / ' + net(test.avgR),
    net(stressR), interval ? '[' + interval.map(net).join(', ') + ']' : '—'].join(' | '));
}

function main() {
  const bars = loadBars(fileURLToPath(new URL('./data/', import.meta.url)), 'xau', '1m');
  if (!bars || bars.length < 2500) throw Error('请先补齐黄金一分钟历史缓存。');
  if (!patternCalendarAt(bars[0].t + 60).covered || !patternCalendarAt(bars.at(-1).t + 60).covered) {
    throw Error('历史超出静态经济日历范围，请先更新日历。');
  }
  const plan = runPlan(bars, 'xau', '1m', 'enhanced');
  if (!plan.ok || plan.mode !== 'enhanced') throw Error(plan.why || '无法回放多周期增强档。');
  const split = Math.floor(bars.length * SPLIT_FRAC);
  const report = breakdown(plan.history, split);
  const time = (k) => new Date((k.t + 60) * 1000).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
  console.log('黄金一分钟多周期增强档。北京时间收盘确认，测试段 ' + time(bars[split]) + ' 至 ' + time(bars.at(-1)) + '。');
  console.log('训练段只计入分界前已经平仓的订单。测试段按原有成交分组，未使用实时新闻、点差或美元指数。');
  console.log('时段沿用北京时间固定边界。美盘 00–06，亚盘 06–15，欧盘 15–20，欧美重叠 20–24。各时段止损止盈倍数相同。');
  console.log('往返成本为 ' + market.patternCost.px.toFixed(2) + ' 美元，压力测试对同一批订单改扣 0.40 美元。* 表示不足 ' +
    PATTERN_STATS_MIN_N + ' 笔，— 表示无数据或不适用。');
  console.log('差值为测试段本组减其余订单的每笔净收益。按周重采样 2000 次估计 95% 区间，未校正多重比较，不据此筛选。');
  console.log('分组 | 训练笔数 / 每笔净收益 | 测试笔数 / 胜率 / 每笔净收益 | 提高成本后 | 差值区间');
  printRow(report.total);
  console.log('按交易时段');
  report.sessions.forEach(printRow);
  console.log('按形态');
  report.patterns.forEach(printRow);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
