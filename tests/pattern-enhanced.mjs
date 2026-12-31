import assert from 'node:assert/strict';
import { computePatternPlan, normalizePanelMode, tradeR, wilderAtrSeries } from '../src/indicators/pattern.js';
import { createObservations, enhancedHistoryAllows, trend15Series } from '../src/indicators/pattern-enhanced.js';
import { classifyRegime, regimeAligned } from '../src/indicators/pattern-regime.js';
import { makeLogRecord, normalizeLogRecord } from '../src/indicators/pattern-log.js';
import { getTfSignal } from '../src/indicators/pattern-tf.js';
import { patternObserveOnly } from '../src/indicators/pattern-status.js';
import { state } from '../src/state.js';
import { aggregate } from '../tools/pattern-backtest/lib.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';
state.tf = '1m';
state.patternMode = 'enhanced';
assert.equal(normalizePanelMode('enhanced'), 'enhanced');
assert.equal(patternObserveOnly('xau', '1m', 'enhanced'), true);
const t0 = Date.parse('2026-08-03T00:00:00Z') / 1000;
const bars = randomWalkOHLC({ n: 2800, vol: 5, seed: 42, step: 60, t0 });
const quarter = aggregate(bars, 900);
const endMs = (bars.at(-1).t + 60) * 1000;
const history = computePatternPlan(bars, null, endMs, 'enhanced', { costFree: true, atrMult: 8, lossPause: true });
assert.ok(history.ok && history.observeOnly && history.stats.total > 0);
assert.ok(!history.cost && !history.lossPause && !history.atrMult && !history.watch && !history.forming);
const dirs = trend15Series(bars);
const aligned = computePatternPlan(bars, null, endMs, 'enhanced', { requireRegime: true });
const atr = wilderAtrSeries(bars, 14);
assert.ok(aligned.history.length > 0 && aligned.history.length < history.history.length, '额外条件只用于离线同向实验');
for (const order of aligned.history) {
  assert.ok(regimeAligned(classifyRegime(bars, order.i, atr).id, order.dir));
}
for (const o of history.history) {
  assert.equal(o.dir, dirs[o.i]);
  assert.ok(o.i >= 1499 && Math.abs(o.entry - o.origSl) >= 5 && !o.snapshot);
}
const future = quarter.map((b, j) => j < 100 ? b : { ...b, c: 100000 });
assert.deepEqual(trend15Series(bars, future).slice(0, 1514), dirs.slice(0, 1514), '未收盘的十五分钟线不参与判断');
const event = Date.parse('2026-08-07T12:30:00Z') / 1000;
const testOrder = { t: event - 60, dir: 1, entry: 2500, origSl: 2495 };
assert.equal(enhancedHistoryAllows(testOrder, 1, 0.25), false, '非农窗口暂停新信号');
testOrder.t += 900;
assert.equal(enhancedHistoryAllows(testOrder, 1, 0.25), true);
assert.equal(enhancedHistoryAllows(testOrder, 1, 0.26), false);
assert.equal(enhancedHistoryAllows(testOrder, -1, 0.25), false);
assert.equal(enhancedHistoryAllows({ ...testOrder, t: 0 }, 1, 0.25), false);

// 用合成行情截取一笔真实触发的形态。只向实时重放提供当前能看到的行情。
const first = history.history[0];
const at = (first.t + 60) * 1000;
const window = bars.slice(first.i - 358, first.i + 2);
const quote = { bid: first.entry - 0.10, ask: first.entry + 0.20, bookAt: at + 300, bookReceivedAt: at + 500 };
const usidx = window.map((b) => ({ t: b.t, c: 100 }));
const live = () => ({
  observations: createObservations(), ready: true,
  quarter: quarter.filter((b) => b.t <= at / 1000), usidx,
});
function replay(input, ticker = quote, now = at + 800, source = window) {
  return computePatternPlan(source, ticker, now, 'enhanced', { live: input });
}
const noBook = live();
assert.equal(replay(noBook, null).marks.length, 0, '没有快照时不能回补历史');
assert.equal(noBook.observations.sample, undefined, '没有双边报价不进入对照统计');
assert.equal(replay({ ...live(), ready: false }).active, null);
assert.equal(replay({ ...live(), quarter: [] }).active, null);
assert.equal(replay({ ...live(), usidx: usidx.slice(0, -1) }).active, null, '美元指数末根尚未确认');
assert.equal(replay(live(), { ...quote, bookAt: at - 1 }).active, null);
assert.equal(replay(live(), { ...quote, ask: quote.bid }).active, null);
assert.equal(replay(live(), quote, at + 7000).active, null, '过期报价无效');
assert.equal(replay(live(), { ...quote, bookAt: at + 11000, bookReceivedAt: at + 11000 }, at + 11000).active, null);
const touched = window.slice();
touched[touched.length - 1] = { ...touched.at(-1), h: first.entry + 50 };
const tooLate = live();
assert.equal(replay(tooLate, quote, at + 900, touched).active, null, '不能在确认前已触位的行情中记录信号');
assert.equal(tooLate.observations.sample, undefined);
const wide = live();
const wideCost = quote.ask + 2 - quote.bid;
const costly = replay(wide, { ...quote, ask: quote.ask + 2 });
assert.ok(costly.active && wideCost > 0.05 * Math.abs(costly.active.entry - costly.active.origSl), '往返成本超过止损距离的 5% 仍记录信号');
assert.equal(costly.active.snapshot.costPx, wideCost);
assert.deepEqual(replay(wide).active, costly.active, '同一根不能改选较有利的报价');
assert.equal(wide.observations.sample.group, 'pass');
const delayed = live();
assert.equal(replay({ ...delayed, usidx: [] }).active, null);
const later = { ...quote, ask: quote.ask + 2, bookAt: at + 2000, bookReceivedAt: at + 2100 };
assert.equal(replay(delayed, later, at + 2200).active.snapshot.costPx, wideCost, '等待美元指数时不得锁定此前较窄的点差');
const dollar = { ...live(), usidx: window.map((b) => ({ t: b.t, c: 300 - b.c * 0.05 })) };
const conflict = replay(dollar);
assert.ok(!conflict.active && conflict.enhanced.reason.includes('美元指数与形态方向冲突'));
assert.equal(dollar.observations.sample.group, 'dxy');
assert.equal(dollar.observations.orders.size, 0, '拦截候选不会出现在实际持仓中');
const observed = live();
const news = { level: 'high', label: '地缘局势 · 高风险提示', checkedAt: at + 500, until: at + 50000 };
const paused = replay({ ...live(), news, newsPause: true });
assert.equal(paused.active, null);
assert.match(paused.enhanced.reason, /新闻暂停/);
const earlyNews = live();
replay({ ...earlyNews, news, newsPause: true }, null);
assert.equal(earlyNews.observations.sample, undefined);
assert.equal(replay(earlyNews).active, null, '同一根的首次新闻否决不能因开关变化被撤销');
const shadow = earlyNews.observations.sample;
assert.equal(shadow.group, 'news');
assert.equal(shadow.order.snapshot.news, news.label);
assert.equal(shadow.order.snapshot.newsPause, true);
const noPause = replay({ ...live(), news });
assert.equal(noPause.active.snapshot.news, news.label);
assert.equal(noPause.active.snapshot.newsPause, false);
assert.equal(noPause.active.snapshot.quality, noPause.enhanced.quality.label);
assert.equal(noPause.active.snapshot.regime, noPause.enhanced.regime.label);
assert.ok(replay({ ...live(), news: { ...news, until: at + 799 }, newsPause: true }).active);
const accepted = replay(observed);
assert.ok(accepted.active && accepted.active.snapshot);
assert.equal(accepted.marks.length, 1);
assert.equal(accepted.active.entry, (quote.bid + quote.ask) / 2);
assert.equal(accepted.active.snapshot.costPx, quote.ask - quote.bid);
assert.equal(observed.observations.sample.group, 'pass');
for (const key of ['entry', 'origSl', 'tp1', 'tp2']) {
  assert.equal(shadow.order[key], accepted.active[key], '两组以同一报价生成相同参考点位');
}
const saved = makeLogRecord(accepted.active, accepted, '1m');
assert.deepEqual(normalizeLogRecord(JSON.parse(JSON.stringify(saved))).snapshot, accepted.active.snapshot);
assert.equal(normalizeLogRecord({ ...saved, snapshot: { ...saved.snapshot, ask: '文本' } }).snapshot, null);
const again = replay(observed, { ...quote, bid: quote.bid - 20 }, at + 4000);
assert.deepEqual(again.active, accepted.active, '后续报价不改写已记录的信号');
assert.deepEqual(replay({ ...observed, news, newsPause: true }).active, accepted.active, '迟到的新闻不能影响已有观察信号');
const next = bars.slice(first.i - 357, first.i + 3);
const nextPlan = replay(observed, null, at + 61000, next);
assert.equal(nextPlan.active.t, first.t, '滑动窗口仍然跟踪已确认信号');
const exit = bars.slice(first.i - 300, first.exitI + 2);
const done = replay(observed, null, (bars[first.exitI].t + 61) * 1000, exit);
assert.equal(done.stats.total, 1);
assert.equal(done.stats.avgR, tradeR(done.history[0], quote.ask - quote.bid), '按快照扣一次成本');
const shortView = bars.slice(first.i + 1, first.i + 361);
const longView = bars.slice(first.i - 119, first.i + 361);
const laterMs = shortView.at(-1).t * 1000 + 500;
replay(observed, null, laterMs, shortView);
assert.equal(replay(observed, null, laterMs, longView).history[0].t, first.t, '缩短图表再恢复不能丢失已确认记录');
assert.equal(replay(observed, null, laterMs, quarter).ok, false, '切图中旧周期的数据不得用作一分钟行情');
state.mtf['15m'] = quarter;
assert.equal(getTfSignal('15m', null).mode, 'classic');
state.tf = '5m';
assert.equal(replay(live()).ok, false);
state.tf = '1m';
state.mkt = 'btc';
assert.equal(replay(live()).ok, false);
console.log('PASS pattern-enhanced');
