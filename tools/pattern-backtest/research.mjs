// node tools/pattern-backtest/research.mjs [--write]  生成研究面板的只读快照，不修改实时策略和验证表。
import { renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadBars, runPlan, SPLIT_FRAC } from './lib.mjs';
import { trend5Series } from './trend.mjs';
import { collectSignals, simulate } from './simulate.mjs';
import { EXIT_RULES } from './exits.mjs';
import { strategiesFor, walkForward } from './walk-forward.mjs';
import { ENTRY_RULES } from '../../src/research/entry.js';
import { patternCalendarAt } from '../../src/indicators/pattern-calendar.js';
import { tradeR } from '../../src/indicators/pattern.js';
import { classifyRegime } from '../../src/indicators/pattern-regime.js';
import { COST_SCENARIOS, SPANS, dateLimits, decodeSeries, measure, selectTrades } from '../../src/research/metrics.js';
import { MARKETS } from '../../src/state.js';

const DATA = fileURLToPath(new URL('./data/', import.meta.url));
export const SNAPSHOT = fileURLToPath(new URL('../../src/research/snapshot.json', import.meta.url));

export function researchBars() {
  const bars = loadBars(DATA, 'xau', '1m');
  if (!bars || bars.length < 2500) throw Error('请先准备黄金一分钟历史数据。');
  if (MARKETS.xau.patternCost.px !== 0.25 || MARKETS.xau.patternCost.pct) throw Error('黄金的默认往返成本已变化。');
  for (let i = 0; i < bars.length; i++) {
    const { t, o, h, l, c } = bars[i];
    if (!Number.isSafeInteger(t) || t % 60 || (i && t <= bars[i - 1].t) ||
        ![o, h, l, c].every((v) => Number.isFinite(v) && v > 0) ||
        h < Math.max(o, c) || l > Math.min(o, c)) throw Error('黄金一分钟数据异常，索引 ' + i);
    if (!patternCalendarAt(t + 60).covered) throw Error('经济日历未覆盖当前缓存，暂停生成。');
  }
  return bars;
}

// 费用提高后重放整条持仓路径。按面板支持的区间和方向预先汇总，以免发送全部被拦截候选。
export function stressTest(source, meta, options) {
  const result = {};
  for (const cost of COST_SCENARIOS) {
    const blocked = [];
    const { history } = simulate(source, { ...options, cost, onCost: (o) => blocked.push(o) });
    const trades = history.map((o) => ({
      open: o.t + 60, close: source.bars[o.exitI].t + 60, dir: o.dir,
      risk: Math.abs(o.entry - o.origSl), gross: tradeR(o, 0),
    }));
    const stats = result[cost] = {};
    for (const span of SPANS) {
      const [from, to] = dateLimits(meta, span);
      const bySide = stats[span] = {};
      for (const side of [0, 1, -1]) {
        const s = measure(selectTrades(trades, meta, { cost, span, side }));
        const count = blocked.filter((o) => o.t + 60 >= from && o.t + 60 <= to && (!side || side === o.dir)).length;
        bySide[side] = { n: s.n, win: s.win, avg: s.avg, sum: s.sum, dd: s.dd, payoff: s.payoff, blocked: count };
      }
    }
  }
  return result;
}

// 不改变成本准入条件，仅比较收盘和下一根连续分钟开盘两种成交方式。
export function openingTest(source, meta, rule) {
  const gaps = [];
  const { history } = simulate(source, { ...rule, nextOpen: true, onGap: (t, dir) => gaps.push({ t, dir }) });
  const trades = history.map((o) => ({
    open: o.t + 60, close: source.bars[o.exitI].t + 60, dir: o.dir,
    risk: Math.abs(o.entry - o.origSl), gross: tradeR(o, 0), shift: o.dir * (o.entry - source.bars[o.i].c),
  }));
  const result = {};
  for (const span of SPANS) {
    const [from, to] = dateLimits(meta, span);
    const group = result[span] = {};
    for (const side of [0, 1, -1]) {
      const set = selectTrades(trades, meta, { span, side });
      const record = group[side] = {
        gaps: gaps.filter((g) => g.t >= from && g.t <= to && (!side || g.dir === side)).length,
        shift: set.length ? set.reduce((v, o) => v + o.shift, 0) / set.length : null,
      };
      for (const cost of [0, ...COST_SCENARIOS]) {
        const { n, win, avg, sum, dd } = measure(set.map((o) => ({ ...o, net: o.gross - cost / o.risk, cost })));
        record[cost] = { n, win, avg, sum, dd };
      }
    }
  }
  return result;
}

export function buildSnapshot(bars) {
  const split = Math.floor(bars.length * SPLIT_FRAC);
  const output = {
    version: 2,
    meta: { symbol: 'XAUUSD', tf: '1m', count: bars.length, from: bars[0].t + 60, split: bars[split].t + 60, to: bars.at(-1).t + 60 },
    patterns: {}, series: {}, exits: Object.keys(EXIT_RULES), stress: {},
  };
  const source = collectSignals(bars);
  const { atr } = source;
  function add(id, label, note, orders) {
    const rows = orders.map((o) => {
      const signal = o.signalI ?? o.i;
      const time = bars[signal].t + 60;
      const delay = (bars[o.i].t + 60 - time) / 60;
      const duration = (bars[o.exitI].t - bars[o.i].t) / 60;
      output.patterns[o.pattern.code] = o.pattern.name;
      const risk = Math.abs(o.entry - o.origSl);
      return [time, delay, duration, o.dir, o.pattern.code,
        +o.entry.toFixed(6), +o.exitPx.toFixed(6), +risk.toFixed(9),
        +tradeR(o, 0).toFixed(10), o.status, classifyRegime(bars, signal, atr).id,
        ...(delay ? [+o.signalPrice.toFixed(6)] : [])];
    });
    // 覆盖生成过程中的时序和单持仓约束，避免把重叠候选误作策略曲线。
    decodeSeries(rows, output.patterns);
    output.series[id] = { label, note, rows };
  }
  const replay = (mode, opts) => {
    const plan = runPlan(bars, 'xau', '1m', mode, opts);
    if (!plan.ok || plan.mode !== mode) throw Error(plan.why || '回测未完成。');
    return plan.history;
  };
  const original = replay('enhanced');
  for (const [entry, rule] of Object.entries(ENTRY_RULES)) {
    const { history, rejected } = simulate(source, { entry });
    if (entry === 'enhanced') {
      const fields = ['id', 'i', 'entry', 'origSl', 'tp1', 'tp2', 'hitTp1', 'exitI', 'exitPx', 'status'];
      if (original.length !== history.length || original.some((o, j) => fields.some((k) => o[k] !== history[j][k]))) {
        throw Error('研究回放与原始增强策略不一致，停止生成。');
      }
    }
    add(entry, entry === 'enhanced' ? '多周期增强' : rule.label, rule.note, history);
    output.series[entry].rejected = rejected.map((o) =>
      [bars[o.signalI].t + 60, o.dir, bars[o.decisionI].t + 60, o.reason]);
    output.stress[entry] = stressTest(source, output.meta, { entry });
  }
  for (const [id, policy] of Object.entries(EXIT_RULES)) {
    add(id, policy.label, policy.note, simulate(source, { policy }).history);
    output.stress[id] = stressTest(source, output.meta, { policy });
  }
  add('classic', '经典', '沿用一分钟经典形态和原始成本限制，信号收盘入场。', replay('classic'));
  add('aligned', '一分钟同向', '在多周期增强的基础上要求一分钟趋势或加速方向一致。', replay('enhanced', { requireRegime: true }));
  const five = trend5Series(bars);
  add('triple', '三周期同向', '再要求最近完整收盘的五分钟线趋势同向。', replay('enhanced', {
    requireRegime: true, acceptEntry: (order) => five[order.i] === order.dir,
  }));
  const rules = strategiesFor(source);
  for (const id of ['aligned', 'triple']) {
    const rule = rules[id];
    const check = simulate(source, rule).history;
    const rows = output.series[id].rows;
    if (check.length !== rows.length || check.some((o, i) => o.t + 60 !== rows[i][0] || o.status !== rows[i][9] ||
        Math.abs(tradeR(o, 0) - rows[i][8]) > 1e-8)) throw Error('趋势条件的持仓路径不一致。');
    output.stress[id] = stressTest(source, output.meta, rule);
  }
  output.walk = walkForward(source, { rules });
  output.opening = Object.fromEntries(Object.entries(rules).map(([id, rule]) => [id, openingTest(source, output.meta, rule)]));
  return output;
}

export function writeSnapshot(snapshot, path = SNAPSHOT) {
  const tmp = path + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(snapshot) + '\n');
  renameSync(tmp, path);
}

function main() {
  const snapshot = buildSnapshot(researchBars());
  console.log('测试段起点', new Date(dateLimits(snapshot.meta, 'test')[0] * 1000).toISOString());
  for (const { label, rows } of Object.values(snapshot.series)) {
    const stats = measure(selectTrades(decodeSeries(rows, snapshot.patterns), snapshot.meta, { span: 'test' }));
    console.log(label, stats.n, '笔', stats.n ? (stats.win * 100).toFixed(2) + '%' : '—',
      stats.n ? stats.avg.toFixed(5) + 'R' : '—', '最大回撤', stats.dd.toFixed(2) + 'R');
  }
  for (const [cost, run] of Object.entries(snapshot.walk.runs)) {
    const { rolling, enhanced } = run.totals;
    console.log('滚动验证', cost, run.folds.length, '期，参与', rolling.active, '期，盈利', rolling.positive,
      '期，累计', rolling.sum.toFixed(2) + 'R，同期直接入场', enhanced.sum.toFixed(2) + 'R');
  }
  if (process.argv.includes('--write')) {
    writeSnapshot(snapshot);
    console.log('已写入', SNAPSHOT);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
