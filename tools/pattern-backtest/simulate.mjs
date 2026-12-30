// 黄金一分钟研究专用。按收盘时刻逐根重放，一个持仓、一个待确认候选。
import { runPlan } from './lib.mjs';
import { BE_CUSHION_ATR, stepOrder, wilderAtrSeries } from '../../src/indicators/pattern.js';
import { ENHANCED_COST_R, enhancedHistoryAllows, trend15Series } from '../../src/indicators/pattern-enhanced.js';
import { advanceConfirmation, beginConfirmation } from '../../src/research/entry.js';

export function collectSignals(bars) {
  const signals = [];
  const plan = runPlan(bars, 'xau', '1m', 'enhanced', { collectCandidate: (s) => signals.push(s) });
  if (!plan.ok || plan.history.length || plan.active) throw Error('未能单独收集形态候选。');
  return { bars, signals, directions: trend15Series(bars), atr: wilderAtrSeries(bars, 14) };
}

export function baselineStep(order, bar, i) {
  return stepOrder(order, bar, i, order.atr * BE_CUSHION_ATR);
}

function fromConfirmation(signal, bar, i, price) {
  const order = { ...signal, signalI: signal.i, signalPrice: signal.entry, i, t: bar.t, entry: price };
  const offset = price - signal.entry;
  for (const key of ['origSl', 'sl', 'tp1', 'tp2']) order[key] += offset;
  return order;
}

export function simulate(source, options = {}) {
  const { bars, signals, directions } = source;
  const { entry = 'enhanced', cost = 0.25, policy, from = 0, until = bars.length, filter } = options;
  if (!(Number.isFinite(cost) && cost >= 0) || !Number.isInteger(from) || !Number.isInteger(until) ||
      from < 0 || from > until || until > bars.length) throw Error('回放区间或成本异常。');
  const history = [], rejected = [];
  let active = null, pending = null, queued = null, next = 0, skippedCost = 0;
  while (next < signals.length && signals[next].i < from) next++;
  const advance = policy?.advance || baselineStep;
  function fill(signal, bar, i, price) {
    const order = fromConfirmation(signal, bar, i, price);
    if (active) {
      if (!active.hitTp1 || active.dir === order.dir) throw Error('持仓路径冲突。');
      Object.assign(active, { status: 'flip', exitI: i, exitPx: order.entry });
      history.push(active);
    }
    active = order;
  }
  function confirm(signal, bar, i) {
    if (options.nextOpen) queued = { signal, bar, i };
    else fill(signal, bar, i, bar.c);
  }
  for (let i = from; i < until; i++) {
    const bar = bars[i];
    const candidate = signals[next]?.i === i ? signals[next++] : null;
    // 连续两根的收盘和开盘属于同一时刻。先用开盘价成交，然后才可检查这一分钟内的高低价。
    if (queued) {
      if (bar.t === queued.bar.t + 60) fill(queued.signal, queued.bar, queued.i, bar.o);
      else options.onGap?.(queued.bar.t + 60, queued.signal.dir);
      queued = null;
    }
    // 以收盘价成交的订单从下一根才检查止盈止损。
    if (active && advance(active, bar, i, source)) {
      history.push(active);
      active = null;
    }
    if (pending) {
      const { order, wait } = pending;
      const eligible = enhancedHistoryAllows({ ...order, t: bar.t }, directions[i], cost);
      const step = advanceConfirmation(wait, bar, eligible);
      if (step.status === 'filled') {
        confirm(order, bar, i);
        pending = null;
        continue;
      }
      if (step.status === 'waiting' || step.status === 'broken') {
        pending.wait = step;
        continue;
      }
      rejected.push({ signalI: order.i, dir: order.dir, decisionI: i, reason: step.status });
      pending = null;
    }
    if (!candidate || (active && (!active.hitTp1 || active.dir === candidate.dir))) continue;
    if (filter && !filter(candidate, source)) continue;
    const order = policy?.prepare ? policy.prepare(candidate, source) : candidate;
    if (!order) continue;
    const risk = Math.abs(order.entry - order.origSl);
    if (!Number.isFinite(risk) || risk <= 0 || cost > risk * ENHANCED_COST_R) {
      skippedCost++;
      options.onCost?.(order);
      continue;
    }
    if (entry === 'enhanced') confirm(order, bar, i);
    else pending = { order, wait: beginConfirmation(entry, order, bar) };
  }
  return { history, active, pending, rejected, skippedCost, queued };
}
