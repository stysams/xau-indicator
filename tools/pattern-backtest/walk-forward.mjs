// 逐期在过去的完整窗口内选择，再进入互不重叠的验证区间。
// 交易记录与结算均不得跨边界。预热只允许使用当前时刻以前已经收盘的行情。
import { simulate } from './simulate.mjs';
import { EXIT_RULES } from './exits.mjs';
import { trend5Series } from './trend.mjs';
import { tradeR } from '../../src/indicators/pattern.js';
import { classifyRegime, regimeAligned } from '../../src/indicators/pattern-regime.js';
import { ENTRY_RULES } from '../../src/research/entry.js';
import { COST_SCENARIOS, measure } from '../../src/research/metrics.js';

const DAY = 86400, BJT = 8 * 3600;
export const WALK_CONFIG = Object.freeze({ trainDays: 180, testDays: 30, minTrades: 100 });

export function strategiesFor(source) {
  const rules = {};
  for (const entry of Object.keys(ENTRY_RULES)) rules[entry] = { entry };
  for (const [id, policy] of Object.entries(EXIT_RULES)) rules[id] = { policy };
  const five = trend5Series(source.bars);
  const aligned = new Set(source.signals.filter((o) =>
    regimeAligned(classifyRegime(source.bars, o.i, source.atr).id, o.dir)).map((o) => o.i));
  rules.aligned = { filter: (o) => aligned.has(o.i) };
  rules.triple = { filter: (o) => aligned.has(o.i) && five[o.i] === o.dir };
  return rules;
}

// 各段采用左闭右开区间，按分钟线的收盘时刻归属。
export function lowerBound(bars, close) {
  let lo = 0, hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].t + 60 < close) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function makeWindows(bars, config = WALK_CONFIG) {
  const { trainDays, testDays } = config;
  if (![trainDays, testDays].every((n) => Number.isSafeInteger(n) && n > 0)) throw Error('滚动天数无效。');
  const first = Math.ceil((bars[0].t + 60 + BJT) / DAY) * DAY - BJT;
  const last = bars.at(-1).t + 60;
  const windows = [];
  for (let from = first + trainDays * DAY; from + testDays * DAY <= last; from += testDays * DAY) {
    windows.push({ trainFrom: from - trainDays * DAY, from, until: from + testDays * DAY });
  }
  return windows;
}

export function settleWindow(source, config, from, until, cost) {
  const { history, active, pending } = simulate(source, { ...config, cost, from, until });
  const trades = history.map((o) => {
    if (o.signalI < from || o.exitI >= until) throw Error('发现跨区间交易。');
    return { open: o.t + 60, close: source.bars[o.exitI].t + 60, net: tradeR(o, cost), cost };
  });
  return { trades, open: Number(!!active), waiting: Number(!!pending) };
}

// 以每笔均值减一个样本标准误作为排序分数。仅用于抑制小样本极端值，不是显著性检验。
export function trainingScore(trades) {
  const { n, avg } = measure(trades);
  if (n < 2) return { n, avg, score: null };
  const squared = trades.reduce((sum, o) => sum + (o.net - avg) ** 2, 0);
  return { n, avg, score: avg - Math.sqrt(squared / ((n - 1) * n)) };
}

export function chooseTraining(source, rules, from, until, cost, minTrades) {
  const train = {};
  let pick = null, best = 0;
  for (const [id, rule] of Object.entries(rules)) {
    const { trades, open, waiting } = settleWindow(source, rule, from, until, cost);
    const score = train[id] = { ...trainingScore(trades), open, waiting };
    if (score.n >= minTrades && score.score > best) {
      pick = id;
      best = score.score;
    }
  }
  return { train, pick };
}

function summarize({ trades, open, waiting }) {
  const { n, wins, win, sum, avg, dd, payoff } = measure(trades);
  return { n, wins, win, sum, avg, dd, payoff, open, waiting };
}

const blank = () => ({ trades: [], open: 0, waiting: 0 });

export function walkForward(source, options = {}) {
  const config = { ...WALK_CONFIG, ...options.config };
  if (!Number.isSafeInteger(config.minTrades) || config.minTrades < 2) throw Error('训练样本门槛无效。');
  const rules = options.rules ?? strategiesFor(source);
  const ids = Object.keys(rules);
  const windows = makeWindows(source.bars, config);
  const runs = {};
  for (const cost of options.costs ?? COST_SCENARIOS) {
    const folds = [];
    const book = Object.fromEntries(['rolling', ...ids].map((id) => [id, blank()]));
    for (const { trainFrom, from, until } of windows) {
      const start = lowerBound(source.bars, trainFrom);
      const cut = lowerBound(source.bars, from);
      const end = lowerBound(source.bars, until);
      const { train, pick } = chooseTraining(source, rules, start, cut, cost, config.minTrades);
      // 必须先确定本期方案，再消费本期验证交易。同一成本下各方案独立回放。
      const results = {};
      for (const id of ids) results[id] = settleWindow(source, rules[id], cut, end, cost);
      results.rolling = pick ? results[pick] : blank();
      const test = {};
      for (const [id, result] of Object.entries(results)) {
        const account = book[id];
        for (const o of result.trades) account.trades.push(o);
        account.open += result.open;
        account.waiting += result.waiting;
        test[id] = summarize(result);
      }
      folds.push({ trainFrom, from, until, pick, train, test, trainBars: cut - start, testBars: end - cut });
    }
    const totals = {};
    for (const [id, account] of Object.entries(book)) {
      totals[id] = { ...summarize(account), positive: folds.filter((f) => f.test[id].sum > 0).length,
        active: folds.filter((f) => f.test[id].n > 0).length };
    }
    runs[cost] = { folds, totals };
  }
  return { ...config, ids, runs };
}
