// 日内点位：输入不含 1 分和 5 分，位置不成立的区间不采用，状态随分析之后的行情推进。
import assert from 'node:assert/strict';
import { DAY_BARS, buildDayInput, dayIdeaStatus, parseDayPlan } from '../src/core/ai-day.js';
import { MARKETS } from '../src/state.js';

const nowMs = Date.UTC(2026, 11, 29, 13, 30, 30);
const SPAN = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const DAY_OPEN = 22 * 3600; // 日线在 UTC 22:00 开盘
function series(tf, count) {
  const span = SPAN[tf];
  const shift = tf === '1d' ? DAY_OPEN : 0;
  const start = Math.floor((nowMs / 1000 - shift) / span) * span + shift;
  return Array.from({ length: count }, (_, i) => {
    const c = 3600 + Math.sin(i / 9) * 12;
    return { t: start - (count - 1 - i) * span, o: c - 0.4, h: c + 4, l: c - 4, c };
  });
}
const bars = Object.fromEntries(Object.keys(SPAN).map((tf) => [tf, series(tf, 361)]));
bars['1m'].forEach((b) => { b.c = 1111.11; });
bars['5m'].forEach((b) => { b.c = 2222.22; });
const build = (patch) => buildDayInput({ market: MARKETS.xau, ticker: { last: 3600, high: 3606, low: 3592 }, bars, feed: null, calendar: '', nowMs, ...patch });

const input = build();
assert.deepEqual([...input.text.matchAll(/^\[(\w+)\] (\d+) 根/gm)].map((x) => [x[1], Number(x[2])]), Object.entries(DAY_BARS));
assert.doesNotMatch(input.text, /\b[15]m\b|1111\.11|2222\.22/, '不得带上 1 分、5 分的数据');
assert.equal((input.text.match(/^time,open/gm) || []).length, 4);
assert.equal(new Date(input.expiresAt).toISOString(), '2026-12-29T22:00:00.000Z', '有效到当天日线收盘');
assert.throws(() => build({ bars: { ...bars, '4h': [] } }), /4h/);
// 不依赖 1 分、5 分也能组织
assert.ok(build({ bars: { ...bars, '1m': [], '5m': [] }, ticker: null }).lastPx > 0);

const ctx = { ...input, refs: [{ price: 3595, label: '1h 摆动低点' }], tol: 1, atrDay: 30, round: 50 };
const long = { side: '做多', rank: '首选', zone: [3594, 3596], confirm: '15m 收回 3596', invalid: 3591, targets: [3612, 3604], basis: '1h 前低' };
const short = { side: '做空', rank: '备选', zone: [3612, 3610], confirm: '15m 收回', invalid: 3615, targets: [3600], basis: '4h 前高' };
const parse = (ideas) => parseDayPlan('```json\n' + JSON.stringify({ dir: '偏多', confidence: '中', summary: 's', ideas }) + '\n```', ctx);
const plan = parse([short, long]);
assert.deepEqual(plan.ideas.map((x) => [x.side, x.rank, x.zone]), [[1, '首选', [3594, 3596]], [-1, '备选', [3610, 3612]]]);
assert.deepEqual(plan.ideas[0].targets.map((x) => x.price), [3604, 3612], '由近到远');
assert.equal(plan.ideas[0].ratio, 8 / 5);
assert.equal(plan.ideas[0].match, '1h 摆动低点');
assert.equal(plan.ideas[1].targets[0].match, '整数关口');
assert.equal(plan.ideas[0].invalid.match, '', '找不到出处的要标明');
for (const [bad, why] of [
  [{ ...long, invalid: 3598 }, '失效价在错误一侧'], [{ ...long, targets: [3590] }, '目标在错误一侧'],
  [{ ...long, zone: [3602, 3604], targets: [3612] }, '追价'], [{ ...long, zone: [3560, 3562], invalid: 3555 }, '当天难以到达'],
  [{ ...long, zone: [3594] }, '区间不完整'], [{ ...long, invalid: null }, '没有失效价'], [{ ...long, side: '观望' }, '没有方向'], [null, '空条目'],
]) {
  const out = parse([bad]);
  assert.deepEqual([out.ideas.length, out.dropped], [0, 1], why);
}
assert.equal(parse([long, long]).ideas.length, 1);
assert.deepEqual(parse([]).ideas, []);
for (const reply of [{ dir: '震荡', summary: 's', ideas: null, reason: '无' }, { dir: '震荡', summary: 's' }, { result: { dir: '震荡', ideas: [] } }]) {
  assert.deepEqual([parseDayPlan(JSON.stringify(reply), ctx).ideas, parseDayPlan(JSON.stringify(reply), ctx).dir], [[], '震荡']);
}
assert.equal(parseDayPlan(JSON.stringify({ dir: '偏多', ideas: long }), ctx).ideas.length, 1, '单个区间没套数组');
assert.throws(() => parseDayPlan('无法分析', ctx), /没有按要求.*没有 JSON，开头是“无法分析”/);
assert.throws(() => parseDayPlan('{"dir":"偏多","ideas":[{"side":', ctx), /JSON 不完整/);
assert.throws(() => parseDayPlan('{"bias":"偏多","trends":[]}', ctx), (e) => /字段不对，收到 bias、trends/.test(e.message) && Array.isArray(e.seen.trends));

// 状态
const T = nowMs + 30 * 1000; // 21:31
const m = (i, l, h) => ({ t: Math.floor(T / 60000) * 60 + i * 60, l, h, c: (l + h) / 2 });
const q = (i, l, h, c) => ({ t: Date.UTC(2026, 11, 29, 13, 45) / 1000 + i * 900, l, h, c });
const p = { ...plan, asOf: T - 1000 };
const state = (minute, quarter, minutes, last, idea = plan.ideas[0]) =>
  dayIdeaStatus(idea, p, { nowMs: T + minutes * 60000, bars: { '1m': minute, '15m': quarter }, last }).label;
assert.equal(state([m(0, 3598, 3601)], [], 1, 3600), '等待回踩');
assert.equal(state([m(0, 3602, 3604)], [], 1, 3611, plan.ideas[1]), '已到区间');
assert.equal(state([m(0, 3602, 3604)], [], 1, 3604, plan.ideas[1]), '等待反弹');
const above = { ...plan.ideas[1], targets: [{ price: 3603 }] };
assert.equal(state([m(0, 3598, 3601)], [], 1, 3600, above), '等待反弹', '目标本来就在现价另一侧，不算走远');
assert.equal(state([m(0, 3598, 3611), m(1, 3601, 3609)], [], 2, 3602, above), '已到第一目标');
assert.equal(state([m(0, 3595, 3601)], [], 1, 3599), '已到区间');
assert.equal(state([m(0, 3595, 3601), m(1, 3600, 3605)], [], 2, 3604), '已到第一目标');
assert.equal(state([m(0, 3599, 3605), m(1, 3594, 3600)], [], 2, 3600), '已走远', '先到目标的不算');
assert.equal(state([m(0, 3589, 3600)], [], 2, 3590), '已到区间', '没有 15 分收盘不算失效');
assert.equal(state([], [q(0, 3588, 3600, 3590)], 32, 3590), '已失效');
assert.equal(state([], [q(0, 3588, 3600, 3590), q(1, 3590, 3606, 3605)], 47, 3605), '已失效', '失效后再到目标不算');
assert.equal(state([], [q(0, 3595, 3600, 3599), q(1, 3599, 3606, 3605)], 47, 3605), '已到第一目标');
assert.equal(state([], [], 600, 3580), '已过期');
console.log('PASS ai-day');
