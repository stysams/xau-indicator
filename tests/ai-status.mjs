// AI 结论的失效判断与当前阶段：只用分析之后收盘的 K 线，未收盘的价格只提示待确认。
import assert from 'node:assert/strict';
import { marketPlanStatus, marketStage } from '../src/core/ai-status.js';

const MIN = 60000;
const start = Date.UTC(2026, 11, 30, 0, 0); // 北京时间 08:00
const make = (tf, closes, wick = 0.5) => {
  const span = tf === '15m' ? 900 : 300;
  return closes.map((c, i) => ({ t: start / 1000 + i * span, o: i ? closes[i - 1] : c, h: Math.max(c, i ? closes[i - 1] : c) + wick, l: Math.min(c, i ? closes[i - 1] : c) - wick, c }));
};
const plan = (over) => ({
  bias: '偏多', lastPx: 3570, digits: 2, trends: [{ tf: '5m', dir: '偏多', invalid: 3562 }],
  turnShort: { price: 3560, tf: '5m' }, turnLong: { price: 3580, tf: '5m' }, ...over,
});
// 60 根后收盘于 13:00
const base = Array.from({ length: 60 }, () => 3570);
const asOf = start + 60 * 5 * MIN;
const check = (p, tail, minutes, last, m15) => marketPlanStatus(p, {
  asOf, nowMs: asOf + minutes * MIN, last, bars: { '5m': make('5m', [...base, ...tail]), '15m': m15 || [] },
});

let s = check(plan(), [3569], 5.1, 3569);
assert.equal(s.kind, 'ok');
assert.match(s.text, /转空价 3560\.00.*5 分失效价 3562\.00 即失效/);
s = check(plan(), [3569, 3561.5], 8, 3561.5);
assert.equal(s.kind, 'watch', '没收盘不算失效');
s = check(plan(), [3569, 3561.5], 10.1, 3561.5);
assert.deepEqual([s.kind, s.label], ['broken', '已失效']);
assert.match(s.text, /^13:10 的 5 分收盘 3561\.50 跌破 5 分失效价 3562\.00/);
assert.equal(check(plan(), [3569, 3561.5, 3575], 60, 3575).kind, 'broken', '价格回来、时间过久都不改变已失效');
s = check(plan(), [3569, 3569, 3569, 3569, 3569, 3569], 30, 3569);
assert.equal(s.kind, 'old');
assert.match(s.text, /13:00 的行情/);
// 分析之前的收盘不算
const early = [...base];
early[50] = 3550;
assert.equal(marketPlanStatus(plan(), { asOf, nowMs: asOf + MIN, last: 3570, bars: { '5m': make('5m', early) } }).kind, 'ok');
// 偏空与震荡
const bear = plan({ bias: '偏空', trends: [{ tf: '5m', dir: '偏空', invalid: 3576 }] });
assert.match(check(bear, [3577], 5.1, 3577).text, /升破 5 分失效价 3576/);
assert.equal(check(bear, [3550], 5.1, 3550).kind, 'ok', '顺着结论走不算失效');
const flat = plan({ bias: '震荡' });
assert.equal(check(flat, [3581], 5.1, 3581).kind, 'broken');
assert.equal(check(flat, [3559], 5.1, 3559).kind, 'broken');
// 15 分确认的点位只看 15 分收盘
const slow = plan({ trends: [], turnShort: { price: 3560, tf: '15m' } });
assert.equal(check(slow, [3559], 5.1, 3559).kind, 'watch');
assert.equal(check(slow, [3559], 15.1, 3559, make('15m', [...base.slice(0, 20), 3559])).kind, 'broken');
// 位置不合理或缺失的失效价不采用
assert.match(check(plan({ trends: [{ tf: '5m', dir: '偏多', invalid: 3575 }], turnShort: null }), [3569], 5.1, 3569).text, /没有给出可用的失效价/);

const stage = (bias, closes, late = 0) => marketStage(plan({ bias }), { nowMs: start + closes.length * 5 * MIN + 5000 + late, bars: { '5m': make('5m', closes) } })?.label;
const rise = Array.from({ length: 70 }, (_, i) => 3500 + i);
const fall = rise.map((c) => 7000 - c);
assert.equal(stage('偏多', rise), '推动中');
assert.equal(stage('偏多', [...rise, 3566, 3564]), '回调中');
assert.equal(stage('偏多', [...rise, 3560, 3550]), '转弱');
assert.equal(stage('偏空', fall), '推动中');
assert.equal(stage('偏空', [...fall, 3434, 3436]), '反弹中');
assert.equal(stage('偏空', [...fall, 3440, 3450]), '转强');
assert.equal(stage('震荡', rise), undefined);
assert.equal(stage('偏多', rise, 20 * MIN), undefined, '行情没有更新时不给阶段');
console.log('PASS ai-status');
