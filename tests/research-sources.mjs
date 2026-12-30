import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkSources, closedQuotes } from '../src/research/sources.js';
import { healthView, sourceView } from '../src/research/source-view.js';
import { createRatesReader, parseRates } from '../research-rates.cjs';
import { normalizeMinutes } from '../tools/pattern-backtest/fetch-research.mjs';
import { joinSample, silverDirection } from '../tools/pattern-backtest/external.mjs';

const t = Date.UTC(2026, 11, 29, 20) / 1000;
const candle = (i) => ({ t: t + 60 * i, o: 99, l: 95, c: 100, h: 104 });
const closes = new Map(Array.from({ length: 8 }, (_, i) => [t - i * 60, 100 - i]));
assert.equal(silverDirection(closes, t), 1);
closes.set(t, 1);
assert.equal(silverDirection(closes, t), 1, '不可引用与黄金同时收盘的白银行情');
closes.set(t - 60, 50);
assert.equal(silverDirection(closes, t), -1);
closes.delete(t - 180);
assert.equal(silverDirection(closes, t), null);
assert.deepEqual(normalizeMinutes([candle(-1), candle(-2), candle(-1)]), [candle(-2), candle(-1)]);
assert.throws(() => normalizeMinutes([candle(0), { ...candle(0), c: 101 }]));
assert.throws(() => normalizeMinutes([{ ...candle(0), l: 102 }]));
const old = Array.from({ length: 100 }, (_, i) => candle(i - 100));
assert.equal(joinSample(old, [...old, candle(0)]).bars.length, 101);
assert.throws(() => joinSample(old, [...old.slice(0, -1), { ...candle(-1), o: 103 }, candle(0)]));
assert.throws(() => joinSample(old, old));

const sample = (date) => '<entry><d:NEW_DATE m:type="Edm.DateTime">' + date + 'T00:00:00</d:NEW_DATE>' +
  '<d:BC_2YEAR>4.01</d:BC_2YEAR><d:BC_10YEAR>4.50</d:BC_10YEAR></entry>';
const xml = '<feed>' + sample('2026-12-30') + sample('2026-12-28') + sample('2026-12-29') + '</feed>';
const expected = { date: '2026-12-29', two: 4.01, ten: 4.5 };
assert.deepEqual(parseRates(xml, expected.date), expected);
assert.equal(parseRates(sample('2026-02-30'), expected.date), null);
assert.equal(parseRates(xml.replaceAll('4.01', ''), expected.date), null);
let clock = 1000 * t;
let count = 0;
const rates = createRatesReader(async (url, opts) => {
  count++;
  assert.ok(url.startsWith('https://home.treasury.gov/'));
  assert.equal(opts.redirect, 'error');
  return new Response(xml);
}, () => clock);
const [a, b] = await Promise.all([rates(), rates()]);
assert.strictEqual(a, b);
assert.deepEqual(a, { ...expected, checkedAt: clock });
await rates();
assert.equal(count, 1);
clock += 3600000;
await rates();
assert.equal(count, 2);
const jan = createRatesReader(async (url) => new Response(url.endsWith('2027') ? '<feed/>' : xml),
  () => Date.UTC(2027, 0, 1, 22));
assert.equal((await jan()).date, '2026-12-30');
const failure = createRatesReader(async () => new Response('invalid', { status: 503 }), () => clock);
await assert.rejects(failure());
await assert.rejects(failure());
const quote = { data: { list: [candle(-2), candle(-1), candle(0)] } };
assert.equal(closedQuotes(quote, 1000 * t).last, t - 60);
assert.equal(closedQuotes({ ...quote, timestamp: (t - 60) * 1000 }, t * 1000).last, t - 120);
const partial = await checkSources(async (url) => {
  if (url.includes('XAGUSD')) throw Error('超时');
  if (url.endsWith('-rates')) return Response.json(a);
  if (url.endsWith('-news')) return new Response('unavailable', { status: 503 });
  return Response.json(quote);
}, () => 1000 * t);
assert.equal(partial.gold.bars.size, 2);
assert.equal(partial.silver, null);
assert.equal(partial.matched, null);
assert.equal(partial.rates.date, expected.date);
assert.equal(partial.news, null);
assert.match(healthView(partial).body, /无法核对/);
const data = JSON.parse(readFileSync(new URL('../src/research/external.json', import.meta.url), 'utf8'));
assert.equal(data.historical.count, data.early.count + data.late.count);
assert.equal(data.extra.count, data.added);
assert.equal(data.late.last + 60, data.extra.first);
for (const key of ['historical', 'early', 'late', 'extra']) {
  const set = data[key];
  assert.ok(set.continuous <= set.count && set.matched <= set.count);
  const { csv } = sourceView(data, key, 0.25);
  assert.ok(csv.every((o) => o.length === csv[0].length));
}
console.log('PASS research-sources');
