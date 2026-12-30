import assert from 'node:assert/strict';
import { breakdown } from '../tools/pattern-backtest/breakdown.mjs';
import { sessionProfileForTs } from '../src/indicators/pattern.js';
import { state } from '../src/state.js';

state.mkt = 'xau';
state.tf = '1m';
const bj = (hour) => Date.parse('2026-08-04T' + String(hour).padStart(2, '0') + ':00:00+08:00') / 1000;
function order(i, t, code, win = true) {
  return {
    i, t, exitI: i + 1, entry: 3000, origSl: 2995, dir: 1, tp1: 3005, exitPx: win ? 3010 : 2995,
    hitTp1: win, status: win ? 'tp2' : 'sl', pattern: { code, name: code }, session: sessionProfileForTs(t * 1000, '1m'),
  };
}

const times = [0, 6, 15, 20];
const profiles = times.map((hour) => sessionProfileForTs(bj(hour) * 1000, '1m'));
assert.deepEqual(profiles.map((s) => s.id), ['us', 'asia', 'europe', 'overlap']);
assert.ok(profiles.every((s) => s.slMult === 2 && s.tp1Mult === 2 && s.tp2Mult === 4));

const data = [
  order(0, bj(0) - 600, 'train'),
  order(9, bj(0) - 120, 'pending'),
  ...times.map((hour, k) => order(10 + 60 * hour, bj(hour) - 60, 'case' + k, k !== 0)),
];
const groups = breakdown(data, 10);
assert.equal(groups.total.train.total, 1);
assert.equal(groups.total.test.total, 4);
assert.ok(!groups.patterns.some((p) => p.key === 'pending'), '分界前入场且分界后才平仓的订单不能用于训练');
assert.equal(groups.total.test.winRate, 0.75);
assert.equal(groups.total.test.enough, false);
assert.deepEqual(groups.sessions.map((s) => s.test.total), [1, 1, 1, 1]);
assert.equal(groups.sessions.find((s) => s.key === 'us').test.winRate, 0, '23:59 开盘的信号在次日 00:00 确认，归入美盘');
assert.equal(groups.patterns.find((s) => s.key === 'case1').stressR, 1.42, '同笔成交只改扣一次 0.40 美元');
assert.ok(groups.patterns.every((s) => s.interval === null), '样本不足时不展示差异区间');

// 四周内每周两组各 25 笔。两组止损距离一致，净收益之差固定为 2.5R。
const repeated = Array.from({ length: 200 }, (_, i) => {
  const t = bj(6) + Math.floor(i / 50) * 604800 + (i % 50) * 120;
  return order(2 * i, t, i % 2 ? 'loss' : 'win', i % 2 === 0);
});
const report = breakdown(repeated, 0);
const positive = report.patterns.find((s) => s.key === 'win');
assert.ok(positive.test.enough && positive.interval.every((r) => Math.abs(r - 2.5) < 1e-10));
assert.equal(report.sessions[0].interval, null, '没有对照组时不应展示差异区间');
console.log('PASS pattern-breakdown');
