import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lowerBound, makeWindows, settleWindow, trainingScore, walkForward } from '../tools/pattern-backtest/walk-forward.mjs';
import { walkView } from '../src/research/walk-view.js';

const t = Date.UTC(2026, 2, 1, 16) / 1000;
const day = 86400;
const bars = Array.from({ length: 3 * 1440 + 1 }, (_, i) =>
  ({ t: t + i * 60 - 60, o: 100, h: 100, l: 100, c: 100 }));
const signals = [0, 100, 1439, 1440, 1480, 2880].map((i) =>
  ({ t: bars[i].t, i, dir: 1, atr: 2, entry: 100, origSl: 95, sl: 95, tp1: 105, tp2: 110 }));
for (const i of [1, 101, 1440, 1441, 1481, 2881]) bars[i].h = 111;
const source = { bars, signals, directions: bars.map(() => 1) };
const config = { trainDays: 1, testDays: 1, minTrades: 2 };
const opts = { config, costs: [0.25], rules: { enhanced: {}, skipped: { filter: () => false } } };
assert.equal(lowerBound(bars, t + day), 1440);
assert.equal(makeWindows(bars, config).length, 2);
assert.equal(makeWindows(bars.slice(0, -1), config).length, 1);
assert.throws(() => makeWindows(bars, { ...config, testDays: 0 }));
const train = settleWindow(source, {}, 0, 1440, 0.25);
assert.equal(train.trades.length, 2);
assert.equal(train.open, 1);
assert.equal(trainingScore([{ net: 1 }, { net: 3 }]).score, 1);
const first = walkForward(source, opts).runs[0.25].folds[0];
assert.equal(first.pick, 'enhanced');
assert.equal(first.test.rolling.n, 2);
assert.equal(first.test.rolling.wins, 2);
for (const b of bars.slice(1440)) { b.h = 100; b.l = 90; }
const updated = walkForward(source, opts).runs[0.25].folds;
assert.equal(updated[0].test.rolling.wins, 0);
assert.deepEqual(updated[0].train, first.train);
assert.equal(updated[0].pick, first.pick);
assert.equal(updated[1].pick, null, '得分非正时观望');
assert.equal(updated[1].test.rolling.n, 0);
assert.equal(updated[1].test.enhanced.n, 1, '观望期仍保留对照');
assert.equal(walkForward(source, { ...opts, config: { ...config, minTrades: 3 } }).runs[0.25].folds[0].pick, null);

const data = JSON.parse(readFileSync(new URL('../src/research/snapshot.json', import.meta.url), 'utf8'));
for (const [cost, { folds, totals }] of Object.entries(data.walk.runs)) {
  for (const [i, f] of folds.entries()) {
    assert.ok(f.trainFrom < f.from && f.from < f.until && f.until <= data.meta.to);
    assert.equal(f.until - f.from, data.walk.testDays * day);
    if (i) assert.equal(folds[i - 1].until, f.from);
    const best = Object.entries(f.train).filter(([, x]) => x.n >= data.walk.minTrades && x.score > 0)
      .sort((a, b) => b[1].score - a[1].score)[0];
    assert.equal(f.pick, best?.[0] ?? null);
    if (f.pick) assert.deepEqual(f.test.rolling, f.test[f.pick]);
    else assert.equal(f.test.rolling.n, 0);
  }
  for (const [id, s] of Object.entries(totals)) {
    assert.equal(s.n, folds.reduce((n, f) => n + f.test[id].n, 0));
    assert.ok(Math.abs(s.sum - folds.reduce((n, f) => n + f.test[id].sum, 0)) < 1e-7);
    assert.ok(folds.every((f) => f.test[id].dd <= s.dd + 1e-7));
  }
  const summary = walkView(data, 'rolling', cost, -1);
  assert.equal(summary.csv.length, folds.length + 1);
  if (folds.length) assert.equal(walkView(data, 'enhanced', cost, 0).csv.length, data.walk.ids.length + 1);
}
console.log('PASS research-walk');
