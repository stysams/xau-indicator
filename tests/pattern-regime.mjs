import { classifyRegime, REGIME_LABELS } from '../src/indicators/pattern-regime.js';
import { assert } from './_lib/assert.mjs';

// 每分钟的真实波幅固定为 1，收盘价的方向和速度可以单独变化。
function fixture(step) {
  let c = 3000;
  return Array.from({ length: 35 }, (_, i) => {
    const o = c;
    c += step(i);
    const mid = (o + c) / 2;
    return { t: 1700000040 + i * 60, o, c, h: mid + 0.5, l: mid - 0.5 };
  });
}
const atr = new Float64Array(35).fill(1);
function check(id, bars, values = atr) {
  const r = classifyRegime(bars, 34, values);
  assert(r.id === id && r.label === REGIME_LABELS[id] && r.why, '环境应为' + REGIME_LABELS[id] + '，实际为' + r.label);
}

for (const dir of [1, -1]) {
  check(dir > 0 ? 'up' : 'down', fixture(() => dir * 0.25));
  check(dir > 0 ? 'accelerating_up' : 'accelerating_down', fixture((i) => dir * (i <= 29 ? 0.25 : 0.75)));
}
check('range', fixture((i) => i % 2 ? 0.5 : -0.5));
check('range', fixture(() => 0.05)); // 方向一致但净位移很小。
const shock = fixture(() => 0);
shock[34].h += 2;
check('shock', shock, [...atr.slice(0, 34), 16 / 14]);

const quiet = fixture(() => 0);
const shrinking = atr.slice();
for (let i = 15; i <= 34; i++) {
  quiet[i].h = quiet[i].l = quiet[i].c;
  shrinking[i] = shrinking[i - 1] * 13 / 14;
}
check('quiet', quiet, shrinking);

const trend = fixture(() => 0.25);
assert(classifyRegime(trend, 33, atr).id === 'unknown', 'ATR 未预热时不能分类');
check('unknown', trend, atr.slice(0, 34));
check('unknown', trend, [...atr.slice(0, 34), NaN]);
check('up', [...trend, { t: trend[34].t + 60, c: 0 }], [...atr, 1000]);
trend[24].t -= 60;
check('unknown', trend);

console.log('PASS pattern-regime');
