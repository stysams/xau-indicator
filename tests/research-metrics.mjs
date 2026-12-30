import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beijing, csvText, dateLimits, decodeSeries, groupTrades, measure, selectTrades, sessionAt } from '../src/research/metrics.js';
import { sessionProfileForTs } from '../src/indicators/pattern.js';
import { pairedDifference } from '../src/research/paired.js';

const a = Date.UTC(2026, 2, 5) / 1000;
const meta = { from: a, split: a + 600, to: a + 864000 };
assert.equal(beijing(a), '2026-03-05 08:00');
for (let h = 0; h < 24; h++) {
  const t = a + 3600 * h;
  assert.equal(sessionAt(t), sessionProfileForTs(t * 1000, '1m').id);
}
const tuple = (t) => [t, 0, 2, 1, 'signal', 2500, 2505, 5, 1, 'tp2', 'range'];
const names = { signal: '形态' };
const list = decodeSeries([tuple(a), tuple(a + 480), tuple(a + 600), tuple(a + 400000 - 40)], names);
assert.equal(selectTrades(list, meta, { span: 'train' }).length, 1, '跨分界交易不计入训练');
assert.equal(selectTrades(list, meta, { span: 'test' }).length, 2);
assert.equal(selectTrades(list, meta, { span: '7' }).length, 1);
assert.equal(selectTrades(list, meta, { span: 'all', side: -1 }).length, 0);
assert.equal(selectTrades(list, meta, { span: 'test', cost: 0.4 })[0].net, 0.92);
assert.equal(list[0].net, undefined);
assert.throws(() => dateLimits(meta, 'invalid'));
assert.throws(() => decodeSeries([tuple(a), tuple(a + 60)], names), /损坏/);
const stats = measure([-2, 4, -2, -2, 1, 0].map((net) => ({ net, open: 0, close: 120 })), true);
assert.equal(stats.dd, 4);
assert.equal(stats.worstStreak, 2);
assert.equal(stats.payoff, 1.25);
assert.equal(stats.win, 1 / 3);
assert.deepEqual(stats.points.map((p) => p.draw), [-2, 0, -2, -4, -3, -3]);
assert.equal(measure([]).avg, null);
assert.equal(csvText([['=1+2', '标"题', -2]]), '\uFEFF"\'=1+2","标""题",-2\r\n');

const data = JSON.parse(readFileSync(new URL('../src/research/snapshot.json', import.meta.url), 'utf8'));
const blocks = Array.from({ length: 120 }, (_, i) => ({ open: a + 86400 * i, net: i % 2 ? 1 : -1 }));
const period = { from: a, to: blocks.at(-1).open + 1 };
const identical = pairedDifference(blocks, blocks, period, 'all');
assert.deepEqual(identical.winInterval, [0, 0]);
assert.deepEqual(identical.avgInterval, [0, 0]);
const better = pairedDifference(blocks, blocks.map((o) => ({ ...o, net: o.net + 2 })), period, 'all');
assert.ok(better.avgInterval.every((x) => Math.abs(x - 2) < 1e-8));
assert.equal(pairedDifference(blocks, blocks.slice(0, 10), period, 'all').avgInterval, null);
for (const { rows } of Object.values(data.series)) {
  const trades = decodeSeries(rows, data.patterns);
  const sample = selectTrades(trades, data.meta, { span: 'test' });
  const summary = measure(sample);
  assert.equal(groupTrades(sample, 'pattern').reduce((v, group) => v + group.n, 0), summary.n);
  assert.equal(groupTrades(sample, 'session').reduce((v, group) => v + group.n, 0), summary.n);
  assert.ok(measure(selectTrades(trades, data.meta, { span: 'test', cost: 0.40 })).sum <= summary.sum);
}
console.log('PASS research-metrics');
