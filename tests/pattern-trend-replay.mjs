import assert from 'node:assert/strict';
import { replayTrend, trend5Series } from '../tools/pattern-backtest/trend.mjs';
import { runPlan } from '../tools/pattern-backtest/lib.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

const t0 = Date.parse('2026-08-03T00:00:00Z') / 1000;
const bars = Array.from({ length: 510 }, (_, i) => ({ t: t0 + i * 60, c: 3000 + i }));
const up = trend5Series(bars);
assert.equal(up[498], 0, '第五百根分钟线未收盘时，五分钟 EMA100 还没有预热完成');
assert.equal(up[499], 1);
assert.equal(trend5Series(bars.map((b) => ({ ...b, c: 6000 - b.c })))[499], -1);
const changed = bars.map((b, i) => i === 504 ? { ...b, c: 1000 } : b);
const updated = trend5Series(changed);
assert.deepEqual(updated.slice(0, 504), up.slice(0, 504), '第五分钟尚未收盘，期间不得读取其收盘价');
assert.equal(updated[504], 0, '收盘价跌破 EMA50 后不再确认上涨');
const gap = trend5Series(bars.filter((_, i) => i !== 501));
assert.equal(gap[501], 0, '断档后不沿用旧趋势');
assert.equal(gap[503], 0, '缺少一分钟的五分钟组不参与确认');
assert.equal(gap[508], 1, '下一组完整收盘后恢复判断');

const sample = randomWalkOHLC({ n: 12000, t0, seed: 42, vol: 5 });
const { baseline, aligned } = replayTrend(sample);
const dirs = trend5Series(sample);
assert.ok(baseline.length && aligned.length, '合成样本需要覆盖成交');
assert.ok(aligned.every((tr) => dirs[tr.i] === tr.dir), '新增条件必须约束每一笔入场');
const reject = runPlan(sample, 'xau', '1m', 'enhanced', { requireRegime: true, acceptEntry: () => false });
assert.ok(!reject.active && !reject.history.length, '回放应在开仓前执行过滤');
assert.throws(() => replayTrend(sample.map((b) => ({ ...b, t: b.t + 10 * 365 * 86400 }))), /日历/);

console.log('PASS pattern-trend-replay');
