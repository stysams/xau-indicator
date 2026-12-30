// node tools/pattern-backtest/quality.mjs [--write]
// 只有 --write 才更新页面使用的历史分组。后 40% 仅用于对照，不参与任何评分。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadBars, runPlan, SPLIT_FRAC } from './lib.mjs';
import { summarizeTrades, wilderAtrSeries } from '../../src/indicators/pattern.js';
import { classifyRegime, REGIME_LABELS } from '../../src/indicators/pattern-regime.js';
import { qualityFor } from '../../src/indicators/pattern-quality.js';
import { patternCalendarAt } from '../../src/indicators/pattern-calendar.js';
import { MARKETS } from '../../src/state.js';

const data = loadBars(fileURLToPath(new URL('./data/', import.meta.url)), 'xau', '1m');
if (!data || data.length < 2500) throw Error('请先补齐黄金一分钟历史缓存。');
if (!patternCalendarAt(data[0].t + 60).covered || !patternCalendarAt(data.at(-1).t + 60).covered) {
  throw Error('历史超出静态经济日历范围，请先更新日历。');
}
const split = Math.floor(data.length * SPLIT_FRAC);
const atr = wilderAtrSeries(data, 14);
const regimeOf = (o) => classifyRegime(data, o.i, atr);
const orders = runPlan(data, 'xau', '1m', 'enhanced').history;
const train = orders.filter((o) => o.exitI < split);
const test = orders.filter((o) => o.i >= split);
const profile = { from: data[0].t, asOf: data[split].t, n: train.length, groups: {} };

function append(map, key, order) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(order);
}
const groups = new Map();
for (const o of train) {
  append(groups, o.pattern.code, o);
  append(groups, o.pattern.code + '/' + regimeOf(o).id, o);
}
for (const [code, group] of [...groups].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
  const { total: n, wins, avgR } = summarizeTrades(group, MARKETS.xau);
  profile.groups[code] = { n, wins, avgR: Number(avgR.toFixed(5)) };
}
console.log('训练段只计入分界前已结束的 ' + train.length + ' 笔。分界时间为 ' + new Date(profile.asOf * 1000).toISOString());
if (process.argv.includes('--write')) {
  if (train.length < 100 || !test.length) throw Error('历史不足，保留原评分表。');
  const path = new URL('../../src/indicators/pattern-quality-data.js', import.meta.url);
  const head = '// 使用 node tools/pattern-backtest/quality.mjs --write 生成，仅包含已结束的训练样本。\n';
  const rows = Object.entries(profile.groups).map(([key, value]) => '    ' + JSON.stringify(key) + ': ' + JSON.stringify(value));
  writeFileSync(path, head + 'export const QUALITY_DATA = {\n  from: ' + profile.from + ', asOf: ' +
    profile.asOf + ', n: ' + profile.n + ',\n  groups: {\n' + rows.join(',\n') + '\n  },\n};\n');
}
const regimes = new Map(), scores = new Map();
for (const o of test) {
  const regime = regimeOf(o);
  const { score } = qualityFor(profile, o.pattern, regime, o.t + 60);
  append(regimes, regime.id, o);
  append(scores, score == null ? '样本不足' : score < 50 ? '低于 50 分' : '达到 50 分', o);
}
function show(name, group) {
  const result = summarizeTrades(group, MARKETS.xau);
  console.log(name, result.total + ' 笔', '胜率 ' + (result.winRate * 100).toFixed(2) + '%', '每笔净收益 ' + result.avgR.toFixed(5) + 'R');
}
console.log('以下是测试段已有交易分组，未过滤交易，未使用实时新闻、美元指数或动态点差。');
show('全部', test);
for (const [id, group] of regimes) show(REGIME_LABELS[id], group);
for (const [name, group] of scores) show(name, group);
