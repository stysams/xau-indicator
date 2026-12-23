// 「仅观察」标记：只有回测判为通过的组合才按开单信号显示
import { getPatternPlan } from '../src/indicators/pattern.js';
import { costLimitView, h1SignalView, patternObserveOnly, patternWording } from '../src/indicators/pattern-status.js';
import { PATTERN_VALIDATION } from '../src/indicators/pattern-validation.js';
import { state } from '../src/state.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

const results = PATTERN_VALIDATION.results;
const KEY = 'xau:5m:classic';
const saved = results[KEY];
const bars = [];
for (let i = 0; i < 60; i++) {
  const o = 3600 + Math.sin(i / 3) * 4;
  const c = 3600 + Math.sin((i + 1) / 3) * 4;
  bars.push({ t: 1780000000 + i * 300, o, c, h: Math.max(o, c) + 0.6, l: Math.min(o, c) - 0.6 });
}
const planFor = () => {
  state._patternKey = '';
  state._pattern = null;
  return getPatternPlan(bars, null);
};

try {
  state.mkt = 'xau';
  state.tf = '5m';
  state.patternMode = 'classic';

  ['fail', 'insufficient'].forEach((verdict) => {
    results[KEY] = { ...saved, verdict };
    assert(patternObserveOnly('xau', '5m', 'classic'), verdict + ' 应标仅观察');
    assert(planFor().observeOnly === true, verdict + ' 应写入 plan.observeOnly');
  });
  delete results[KEY];
  assert(patternObserveOnly('xau', '5m', 'classic'), '没有回测记录应标仅观察');

  results[KEY] = { ...saved, verdict: 'pass' };
  assert(!patternObserveOnly('xau', '5m', 'classic'), '通过后应恢复为开单信号');
  assert(planFor().observeOnly === false, '通过后 plan.observeOnly 应为 false');
  assert(patternObserveOnly('xau', '4h', 'classic'), '通过只对该周期生效');
} finally {
  results[KEY] = saved;
}

// 「放开限制」开关：默认关闭；打开后即使该组合已通过回测，只要出现成本超限的单就按仅观察
{
  const low = randomWalkOHLC({ n: 480, seed: 77, vol: 1.35, step: 300 });
  const plan = (free) => {
    state.patternCostFree = free;
    return getPatternPlan(low, null);
  };
  assert(state.patternCostFree === false, '默认有成本限制');
  try {
    results[KEY] = { ...saved, verdict: 'pass' };
    const on = plan(false);
    const off = plan(true);
    assert(on.overCost === 0 && on.observeOnly === false, '有限制时不受影响');
    assert(off !== on && off.overCost > 0, '切换开关应立即重算，不沿用缓存');
    assert(off.observeOnly === true, '含成本超限的单时一律仅观察');
    assert(plan(false).overCost === 0, '恢复限制后超限的单消失');
    state.tf = '1h';
    assert(plan(true).cost === null, '1 小时没有这项限制');
    state.mkt = 'eth';
    state.tf = '5m';
    assert(plan(true).cost === null, '永续没有这项限制');
  } finally {
    results[KEY] = saved;
    state.patternCostFree = false;
    state.mkt = 'xau';
    state.tf = '5m';
  }
  assert(costLimitView(null) === null, '没有限制时不显示');
  const c = { free: false, atr: 1.21, needAtr: 1.5625, low: true };
  assert(costLimitView(c).head === '波动不足，暂不开单' && costLimitView(c).nums === 'ATR 1.21，需 1.56', '说明不开单的原因');
  assert(costLimitView({ ...c, atr: 2, low: false }).warn === false, '波动达标不提醒');
  assert(costLimitView({ ...c, free: true }).head === '已放开', '放开后标明');
}

assert(patternWording('新触发做多', true) === '新触发偏多', '仅观察应改为偏多');
assert(patternWording('待反抽均线做空', true) === '待反抽均线偏空', '仅观察应改为偏空');
assert(patternWording('做多 · 开 3600.00', true) === '偏多 · 参考 3600.00', '仅观察不写开仓');
assert(patternWording('已触TP1 · 持有', true) === '已触TP1 · 跟踪', '仅观察不写持有');
assert(patternWording('做多 · 开 3600.00', false) === '做多 · 开 3600.00', '通过的组合保持原措辞');
assert(patternWording(null, true) === '', '空值返回空串');

// 1 小时信号的文字
{
  const active = {
    dir: -1, t: Date.UTC(2026, 11, 22, 6) / 1000, entry: 3592.95, sl: 3613.58, tp1: 3582.63, tp2: 3545.5,
    hitTp1: false, breakeven: false, status: 'open', pattern: { name: '看跌吞没' },
  };
  const v = h1SignalView({ ok: true, observeOnly: false, active });
  assert(v.dir === -1 && v.head === '空头 · 看跌吞没', '通过检验时按方向显示：' + v.head);
  assert(v.when === '12-22 15:00', '时间取 1 小时 K 收盘的北京时间：' + v.when);
  assert(v.levels.entry === '3592.95' && v.levels.sl === '3613.58' && v.levels.tp1 === '3582.63' && v.levels.tp2 === '3545.50', '四个价位');
  const be = h1SignalView({ ok: true, observeOnly: false, active: { ...active, hitTp1: true, breakeven: true, sl: 3592.21 } });
  assert(be.head.endsWith('已触 TP1') && be.levels.sl === '3592.21（保本）', '触 TP1 后标明保本');
  assert(h1SignalView({ ok: true, observeOnly: true, active }).head === '仅观察 · 偏空 · 看跌吞没', '未通过检验时只标仅观察');
  const out = (status) => h1SignalView({ ok: true, observeOnly: false, active, liveActive: { ...active, status } });
  assert(out('be').head === '空头已保本离场 · 等待新信号' && out('be').dir === 0 && out('be').levels === null, '盘中已离场时不再显示成持仓');
  assert(out('sl').head.startsWith('空头已止损') && out('tp2').head.startsWith('空头已达 TP2'), '盘中止损与 TP2');
  const idle = h1SignalView({ ok: true, observeOnly: false, active: null, rfSignal: '等待日线数据' });
  assert(idle.dir === 0 && idle.levels === null && idle.head === '等待日线数据', '空仓时说明状态，不给价位');
  assert(h1SignalView({ ok: false, active: null }).head === '等待 1 小时数据', '数据未到');
  assert(h1SignalView(null) === null, '没有 1h 规则的品种不显示');
}

console.log('PASS pattern-status');
