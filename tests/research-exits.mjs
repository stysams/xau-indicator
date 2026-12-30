import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tradeR } from '../src/indicators/pattern.js';
import { breakEvenCost, decodeSeries, measure, selectTrades, SPANS } from '../src/research/metrics.js';
import { EXIT_RULES as rules } from '../tools/pattern-backtest/exits.mjs';

const t = 1772683200;
for (const dir of [1, -1]) {
  const px = (n) => 100 + dir * (n - 100);
  const bar = (i, o, l, h, c) => ({
    t: t + (i - 80) * 60, o: px(o), l: px(dir > 0 ? l : h), h: px(dir > 0 ? h : l), c: px(c),
  });
  const order = () => ({ dir, t, i: 80, entry: 100, atr: 3, origSl: px(94), sl: px(94), tp1: px(106), tp2: px(112), hitTp1: false });
  const src = { bars: Array.from({ length: 90 }, (_, i) => bar(i, 100, 99, 101, 100)), atr: Array(90).fill(3) };
  const candle = order();
  assert.equal(rules.structure.prepare(candle, src).origSl, px(95.5));
  assert.equal(rules.volatility.prepare(candle, src).origSl, px(94));
  src.bars[78] = bar(78, 100, 94, 104, 100);
  assert.equal(rules.structure.prepare(candle, src).origSl, px(93.4));
  assert.equal(candle.origSl, px(94));
  assert.equal(rules.room.prepare(candle, src), null, '确认的价位挡住目标');
  src.bars[79] = bar(79, 100, 89, 105, 100);
  assert.equal(rules.room.prepare(candle, src), candle, '只有一根右侧线，不能确认枢轴');
  assert.equal(rules.structure.prepare(candle, src), null);
  const stopped = order();
  assert.ok(rules.full.advance(stopped, bar(81, 93, 91, 109, 99), 81));
  assert.equal(stopped.exitPx, px(93));
  const win = order();
  assert.ok(rules.full.advance(win, bar(81, 109, 102, 110, 104), 81));
  assert.equal(win.status, 'tp1');
  assert.equal(tradeR(win, 0), 1.5, '第一目标全平的跳空不应减半');
  const trail = order();
  assert.equal(rules.trailing.advance(trail, bar(81, 100, 99, 109, 108), 81, src), false);
  assert.equal(trail.sl, px(106), '当根低点不得触发下一根才生效的跟踪价');
  assert.equal(rules.trailing.advance(trail, bar(82, 104, 102, 108, 105), 82, src), true);
  assert.equal(trail.status, 'trail');
  assert.equal(trail.exitPx, px(104));
  assert.ok(Math.abs(tradeR(trail, 0) - 5 / 6) < 1e-9);
  const timed = order();
  assert.equal(rules.timed.advance(timed, bar(109, 100, 99, 103, 101), 109), false);
  assert.equal(rules.timed.advance(timed, bar(110, 100, 99, 103, 101), 110), true);
  assert.equal(timed.status, 'time');
  const risk = order();
  assert.ok(rules.timed.advance(risk, bar(110, 100, 90, 105, 103), 110));
  assert.equal(risk.status, 'sl');
}
const data = JSON.parse(readFileSync(new URL('../src/research/snapshot.json', import.meta.url), 'utf8'));
for (const [key, series] of Object.entries(data.stress)) {
  const trades = decodeSeries(data.series[key].rows, data.patterns);
  for (const span of SPANS) for (const side of [0, 1, -1]) {
    const sample = selectTrades(trades, data.meta, { span, side });
    const expected = measure(sample);
    const replay = series[0.25][span][side];
    assert.equal(replay.n, expected.n);
    for (const k of ['sum', 'dd']) assert.ok(Math.abs(expected[k] - replay[k]) < 1e-5, key + ' ' + k);
    const limit = breakEvenCost(sample);
    if (limit != null) assert.ok(Math.abs(measure(selectTrades(trades, data.meta, { span, side, cost: limit })).sum) < 1e-6);
    assert.ok(series[0.4][span][side].blocked >= 0 && series[0.6][span][side].blocked >= 0);
  }
}
console.log('PASS research-exits');
