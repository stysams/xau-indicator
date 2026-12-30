import assert from 'node:assert/strict';
import { qualityFor } from '../src/indicators/pattern-quality.js';
import { QUALITY_DATA } from '../src/indicators/pattern-quality-data.js';

const shape = { code: 'engulf', name: '看涨吞没' };
const regime = { id: 'up', label: '上行趋势' };
const profile = { asOf: 1000, groups: {
  engulf: { n: 250, wins: 120, avgR: -0.05 },
  'engulf/up': { n: 100, wins: 54, avgR: 0.01 },
} };
assert.equal(qualityFor(profile, shape, regime, 999).score, null, '分界前不能读取训练结果');
assert.equal(qualityFor(profile, shape, regime, 1000).score, 54);
assert.equal(qualityFor(profile, shape, { id: 'range' }, 1000).score, 48, '细分样本不足时回退到同形态');
assert.equal(qualityFor(profile, { code: 'absent' }, regime, 1000).score, null);
assert.equal(qualityFor(profile, null).score, null);
profile.groups.engulf.n = 99;
assert.equal(qualityFor(profile, shape, { id: 'range' }, 1000).score, null);
const rows = Object.entries(QUALITY_DATA.groups);
assert.ok(QUALITY_DATA.asOf > QUALITY_DATA.from && QUALITY_DATA.n >= 100);
for (const sub of [true, false]) {
  assert.equal(rows.filter(([k]) => k.includes('/') === sub).reduce((n, [, x]) => n + x.n, 0), QUALITY_DATA.n);
}
for (const [, x] of rows) assert.ok(x.n >= x.wins && x.wins >= 0 && Number.isFinite(x.avgR));
console.log('PASS pattern-quality');
