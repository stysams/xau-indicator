// 大周期信号：1 分图上读取 3 / 5 / 15 分与 1 小时的计划、整理成一行文字、判断是不是新信号
import { computePatternPlan } from '../src/indicators/pattern.js';
import { FRESH_MS, getTfSignal, isNewSignal, lastSignalAt, signalDepth, signalTfs, tfSignalView } from '../src/indicators/pattern-tf.js';
import { MTF_LIMIT, state } from '../src/state.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const SPAN = { '3m': 180, '5m': 300, '15m': 900 };
state.mkt = 'xau';
state.patternMode = 'classic';

// 1. 哪些图上列哪些周期、各取多少根
{
  state.tf = '1m';
  state.ind.pattern = false;
  assert(!signalTfs().length && signalDepth('3m') === MTF_LIMIT, '面板关着不列，也不多加载');
  state.ind.pattern = true;
  assert(same(signalTfs(), ['3m', '5m', '15m', '1h']), '黄金 1 分图列四个周期');
  assert(signalDepth('3m') === state.limit && signalDepth('1h') === MTF_LIMIT, '3 / 5 / 15 分与主图根数相同');
  state.mkt = 'eth';
  assert(same(signalTfs(), ['3m', '5m', '15m']) && getTfSignal('1h', null) === null, '永续没有 1 小时规则');
  state.mkt = 'xau';
  state.tf = '5m';
  assert(same(signalTfs(), ['1h']), '5 分图只列 1 小时');
  state.tf = '15m';
  assert(!signalTfs().length, '其它周期不列');
  state.tf = '1m';
}

// 2. 与切到那张图时算出来的一致，设置也相同，读取后还原当前周期
{
  let orders = 0;
  for (const tf of ['3m', '5m', '15m']) {
    const last = Math.floor(Date.now() / 1000 / SPAN[tf]) * SPAN[tf];
    const all = randomWalkOHLC({ n: 480, seed: 7, vol: 3, start: 3600, step: SPAN[tf], t0: last - 479 * SPAN[tf] });
    state.mtf = { [tf]: all };
    for (const [mode, free, atr] of [['classic', false, null], ['classic', true, 3], ['strict', false, null], ['xaudz', false, null]]) {
      state.patternMode = mode;
      state.patternCostFree = free;
      state.patternAtr = atr ? { ['xau:' + tf]: atr } : {};
      const got = getTfSignal(tf, null);
      assert(state.tf === '1m', '读取后应还原当前周期');
      assert(getTfSignal(tf, null) === got, '输入不变时复用缓存');
      state.tf = tf;
      const want = computePatternPlan(all.slice(-state.limit), null, Date.now(), mode === 'xaudz' ? 'classic' : mode, { costFree: free, atrMult: atr });
      state.tf = '1m';
      assert(same([got.history, got.active, got.marks], [want.history, want.active, want.marks]), tf + ' ' + mode + ' 应与该周期图上一致');
      if (atr) assert(got.observeOnly, '改过 ATR 倍数的按仅观察');
      orders += got.history.length;
    }
  }
  assert(orders > 0, '样本里应有历史单可比');
  state.patternMode = 'classic';
  state.patternCostFree = false;
  state.patternAtr = {};
  state.mtf = {};
  assert(getTfSignal('3m', null).ok === false, 'K 线未到时不报错');
}

// 3. 一行文字
{
  const t = Date.UTC(2026, 11, 22, 6) / 1000;
  const at = (t + 900) * 1000;
  const active = {
    dir: -1, t, entry: 3592.95, sl: 3613.58, tp1: 3572.32, tp2: 3545.5,
    hitTp1: false, breakeven: false, status: 'open', pattern: { name: '看跌吞没' },
  };
  const view = (plan, now, loaded) => tfSignalView('15m', { ok: true, observeOnly: false, active: null, forming: null, marks: [], ...plan }, now || at, loaded);
  const v = view({ active }, at + 1000);
  assert(v.label === '15分' && v.side === '做空' && v.dir === -1 && v.fresh, '刚确认的单标为新信号');
  assert(v.levels.entry === '3592.95' && v.levels.sl === '3613.58' && v.levels.tp1 === '3572.32', '三个价位');
  assert(v.title.includes('看跌吞没，北京时间 12-22 14:15 收盘确认，已通过回测检验'), '悬停写明形态和确认时间：' + v.title);
  assert(!view({ active }, at + FRESH_MS).fresh, '满 10 分钟后不再标新');
  assert(view({ active, observeOnly: true }).side === '偏空' && view({ active, observeOnly: true }).title.includes('仅观察'), '未通过检验的不写做空');
  const be = view({ active: { ...active, hitTp1: true, breakeven: true, sl: 3592.7 } });
  assert(be.levels.hitTp1 && be.levels.breakeven && be.levels.sl === '3592.70', '触 TP1 后止损显示保本位');
  const out = (status) => view({ active, liveActive: { ...active, status } });
  assert(out('sl').side === '已止损' && out('be').side === '已保本' && out('tp2').side === '已达TP2', '盘中离场');
  assert(out('sl').dir === 0 && out('sl').levels === null && !out('sl').fresh, '离场后不再给方向和价位');
  assert(view({}).side === '观望' && view({}).levels === null, '空仓');
  assert(view({ forming: { dir: 1, name: '锤子线' } }).side === '预备做多' && view({ forming: { dir: 1, name: '锤子线' } }).dir === 0, '未收盘只写预备');
  assert(view({ active }, at, false).side === '加载中' && view({ ok: false }).side === '加载中' && view({ h1Ready: false }).side === '加载中', 'K 线没取够先不下结论');
  assert(tfSignalView('1h', null, at) === null, '没有规则的品种不列');
}

// 4. 新信号只提醒一次；第一次看到的、换设置后重排出来的、确认太久的都不提醒
{
  const t = 1800000000;
  const plan = (...ts) => ({ ok: true, marks: ts.map((x) => ({ t: x })) });
  const now = (t + 180) * 1000 + 2000;
  const seen = new Map();
  assert(lastSignalAt(plan()) === 0 && lastSignalAt(plan(5, 9)) === 9 && lastSignalAt({ ok: false }) === 0, '取最近一次开单时间');
  assert(!isNewSignal(seen, 'a', '3m', plan(t - 1800), now), '打开页面时已有的不提醒');
  assert(isNewSignal(seen, 'a', '3m', plan(t - 1800, t), now), '新确认的提醒');
  assert(!isNewSignal(seen, 'a', '3m', plan(t - 1800, t), now + 1000), '同一个信号只提醒一次');
  assert(!isNewSignal(seen, 'b', '3m', plan(t), now), '换了设置重新算起');
  assert(!isNewSignal(seen, 'a', '3m', plan(t - 1800), now) && !isNewSignal(seen, 'a', '3m', plan(t), now), '重排后又出现的旧信号不再提醒');
  assert(!isNewSignal(seen, 'a', '3m', plan(t + 180), (t + 360) * 1000 + FRESH_MS), '确认超过 10 分钟的不提醒');
  seen.clear();
  isNewSignal(seen, 'c', '3m', plan(), now);
  assert(isNewSignal(seen, 'c', '3m', plan(t), now), '原先没有信号的，第一个新信号也提醒');
}

console.log('PASS pattern-tf');
