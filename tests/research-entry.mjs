import assert from 'node:assert/strict';
import { advanceConfirmation, beginConfirmation } from '../src/research/entry.js';
import { entryImpact } from '../src/research/metrics.js';
import { simulate } from '../tools/pattern-backtest/simulate.mjs';

const t = Date.UTC(2026, 2, 5, 4) / 1000;
const bar = (i, o, c, l, h) => ({ t: t + 60 * i, o, c, l, h });
const signal = { i: 0, t, entry: 100, dir: 1, atr: 2, origSl: 95, sl: 95, tp1: 105, tp2: 110 };
const bars = [bar(0, 99, 100, 98, 101), bar(1, 100, 102, 99, 104), bar(2, 102, 103, 101, 104), bar(3, 103, 100, 97, 104)];
const start = (id) => beginConfirmation(id, signal, bars[0]);
const confirm = (id, b = bars[1]) => advanceConfirmation(start(id), b, true);
assert.equal(start('enhanced').status, 'filled');
assert.equal(confirm('breakout').status, 'filled');
assert.equal(confirm('breakout', { ...bars[1], c: 101 }).status, 'waiting');
assert.equal(confirm('delayed', { ...bars[1], c: 100.5 }).status, 'filled');
assert.equal(confirm('delayed', { ...bars[1], o: 103 }).status, 'waiting');
assert.equal(confirm('retest').status, 'broken', '不能用突破当根的影线回踩');
assert.equal(advanceConfirmation(confirm('retest'), bars[2], true).status, 'filled');
assert.equal(confirm('breakout', { ...bars[1], l: 95, h: 106 }).status, 'invalid');
assert.equal(confirm('delayed', { ...bars[1], h: 105 }).status, 'target');
assert.equal(confirm('delayed', bars[2]).status, 'gap');
assert.equal(advanceConfirmation(start('breakout'), bars[1], false).status, 'gate');
let wait = start('retest');
for (let i = 1; i <= 3; i++) wait = advanceConfirmation(wait, bar(i, 100, 100, 99, 101), true);
assert.equal(wait.status, 'expired');
assert.equal(advanceConfirmation(wait, bars[1], true).status, 'expired');

for (const dir of [1, -1]) {
  const px = (n) => 100 + dir * (n - 100);
  const flip = (o) => ({ ...o, dir, origSl: px(o.origSl), sl: px(o.sl), tp1: px(o.tp1), tp2: px(o.tp2) });
  const candles = bars.map((b, i) => bar(i, px(b.o), px(b.c), px(dir > 0 ? b.l : b.h), px(dir > 0 ? b.h : b.l)));
  const source = { bars: candles, signals: [flip(signal), flip({ ...signal, i: 1 })], directions: bars.map(() => dir) };
  const first = simulate(source, { entry: 'retest', until: 2 });
  assert.equal(first.pending.wait.status, 'broken');
  assert.equal(first.active, null);
  const result = simulate(source, { entry: 'retest' });
  assert.equal(result.history.length, 1);
  const [o] = result.history;
  assert.deepEqual([o.signalI, o.i, o.entry, o.origSl, o.exitI, o.exitPx], [0, 2, px(103), px(98), 3, px(98)]);
  assert.equal(simulate(source, { entry: 'breakout', until: 2 }).active.entry, px(102));
  assert.equal(simulate(source, { entry: 'breakout', cost: 0.4 }).skippedCost, 2);
  assert.equal(source.signals[0].sl, px(95));
}
const impact = entryImpact([{ time: t, net: 1 }, { time: t + 60, net: -1 }, { time: t + 120, net: 1 }],
  [{ time: t, open: t + 60, signalPrice: 100, entry: 99, dir: -1 }],
  [[t, 1, t + 60, 'expired'], [t, -1, t + 60, 'target']], { from: t, to: t + 200 }, { span: 'all', side: -1 });
assert.deepEqual([impact.minutes, impact.shift, impact.missed, impact.avoided, impact.count], [1, 1, 1, 1, 1]);
const execution = { bars: [bars[0], bar(1, 102, 103, 96, 104)], signals: [signal], directions: [1, 1] };
assert.equal(simulate(execution).history.length, 0);
const shifted = simulate(execution, { nextOpen: true });
assert.equal(shifted.history.length, 1, '下一根开盘入场后，本根就可能止损');
assert.equal(shifted.history[0].entry, 102);
assert.equal(shifted.history[0].exitPx, 97);
assert.ok(simulate(execution, { nextOpen: true, until: 1 }).queued, '不能读取截止点之后的开盘价');
let gaps = 0;
const gap = simulate({ ...execution, bars: [bars[0], bars[2]] }, { nextOpen: true, onGap: () => gaps++ });
assert.equal(gaps, 1);
assert.equal(gap.active, null);
console.log('PASS research-entry');
