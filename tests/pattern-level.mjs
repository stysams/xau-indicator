// 形态开单面板「支压点位」：用手工构造的走势核对找点、归区、破位换边与依据多少
import fs from 'node:fs';
import { LEVEL_MAX_PER_SIDE, LEVEL_MIN_BARS, computePatternLevels, getPatternLevels, levelLabel, levelTitle } from '../src/indicators/pattern-level.js';
import { state } from '../src/state.js';
import { layoutPatternLevels } from '../src/view/overlays.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';
state.tf = '1m';

// 按折线拐点生成 K 线，每根实体等于这一步的位移，上下各留 0.1 影线
function path(points, step) {
  const out = [];
  let prev = points[0];
  for (let p = 1; p < points.length; p++) {
    const n = Math.max(1, Math.round(Math.abs(points[p] - points[p - 1]) / step));
    for (let s = 1; s <= n; s++) {
      const c = points[p - 1] + (points[p] - points[p - 1]) * s / n;
      out.push({ t: 1780000000 + out.length * 60, o: prev, c: c, h: Math.max(prev, c) + 0.1, l: Math.min(prev, c) - 0.1 });
      prev = c;
    }
  }
  return out;
}
const run = (bars, tf) => computePatternLevels(bars, bars.length - 1, tf || '1m');
const near = (list, price) => list.find((z) => Math.abs(z.price - price) <= 0.5);

// 1. 样本不足
assert(run(path([3600, 3610], 1)).ok === false && LEVEL_MIN_BARS === 40, '样本不足时不给点位');

// 2. 双底：两次探 3600，颈线 3612，未越过与已越过
{
  const base = [3625, 3600, 3612, 3600, 3609];
  const wait = near(run(path(base, 1)).sup, 3600);
  assert(wait && wait.name === '双底' && wait.repeat === 2, '两次探底应为双底');
  assert(wait.neck && Math.abs(wait.neck.price - 3612.1) < 0.2 && wait.neck.done === false, '颈线取两底之间高点，未越过时不成立');
  assert(levelTitle(wait).includes('形态未成立'), '说明里写明未成立');
  const doneBars = path([...base, 3618, 3614], 1);
  const pack = run(doneBars);
  const done = near(pack.sup, 3600);
  assert(done && done.neck.done === true, '收盘越过颈线后形态成立');
  const neck = near(pack.sup, 3612);
  assert(neck && neck.flips === 1, '被越过的颈线由压力转为支撑');
  assert(neck.name === '双底颈线', '颈线应单独命名：' + neck.name);
}

// 3. 三重顶，且与双底对称
{
  const top = near(run(path([3580, 3600, 3588, 3600, 3588, 3600, 3591], 1)).res, 3600);
  assert(top && top.name === '三重顶' && top.repeat === 3 && top.role === 'res', '三次触顶应为三重顶');
  const two = near(run(path([3580, 3600, 3588, 3600, 3591], 1)).res, 3600);
  assert(two.name === '双顶' && top.score > two.score, '三重顶的形态依据应多于双顶');
}

// 4. 突破换边：前高 3612 被收盘越过，回踩守住后成为支撑；只有影线越过不算破位
{
  const z = near(run(path([3595, 3612, 3600, 3624, 3612.4, 3622], 1)).sup, 3612);
  assert(z && levelLabel(z) === '支撑 ' + z.price.toFixed(2) + ' 前高转支撑 · 守' + z.holds + '次', '短标签：' + (z && levelLabel(z)));
  assert(z.name === '前高转支撑' && z.flips === 1 && z.holds >= 1, '突破并回踩守住：' + (z && z.name));
  const bars = path([3595, 3612, 3600, 3610, 3602], 1);
  const hi = bars.reduce((m, k, i) => (i > 25 && k.h > bars[m].h ? i : m), 26);
  bars[hi].h = 3615;
  const r = near(run(bars).res, 3612);
  assert(r && r.role === 'res' && r.flips === 0, '影线越过、收盘没越过，仍是压力');
}

// 5. 来回穿越三次以上的位置不再给出
{
  const pack = run(path([3590, 3600, 3585, 3612, 3588, 3614, 3586, 3598], 1));
  assert(!pack.res.concat(pack.sup).some((z) => z.flips >= 3), '反复穿越应失效');
}

// 6. 随机走势上的通用约束，以及只用当时已收盘的 K 线
for (const seed of [3, 17, 42, 99]) {
  const bars = randomWalkOHLC({ n: 480, seed, vol: 2.4, step: 60 });
  for (const tf of ['1m', '5m', '1h']) {
    const p = run(bars, tf);
    const all = p.res.concat(p.sup);
    assert(p.res.length <= LEVEL_MAX_PER_SIDE && p.sup.length <= LEVEL_MAX_PER_SIDE, '每侧数量上限');
    assert(p.res.every((z) => p.close <= z.hi + 0.25 * p.unit + 1e-9), '压力不能已被收盘越过');
    assert(p.sup.every((z) => p.close >= z.lo - 0.25 * p.unit - 1e-9), '支撑不能已被收盘跌破');
    assert(p.res.every((z, i) => !i || z.dist >= p.res[i - 1].dist), '由近到远');
    all.forEach((a, i) => all.forEach((b, j) => assert(i === j || Math.abs(a.price - b.price) >= 0.7 * p.unit - 1e-9, '点位之间不能挤在一起')));
    assert(all.every((z) => z.lo <= z.price && z.price <= z.hi && z.points.length > 0 && ['多', '中', '少'].includes(z.grade)), '字段完整');
  }
  const cut = 300;
  const a = computePatternLevels(bars, cut, '1m');
  const b = computePatternLevels(bars.slice(0, cut + 1), cut, '1m');
  assert(a.sig === b.sig, '后面的 K 线不能影响当时的结果');
}

// 7. 正在走的那根不参与；换周期不沿用缓存
{
  const bars = randomWalkOHLC({ n: 200, seed: 8, vol: 2.4, step: 60 });
  const shift = Math.floor(Date.now() / 60000) * 60 - bars[bars.length - 1].t;
  bars.forEach((k) => { k.t += shift; });
  const first = getPatternLevels(bars);
  const live = bars.slice(0, -1).concat({ ...bars[199], h: bars[199].h + 50, l: bars[199].l - 50, c: bars[199].c + 40 });
  const second = getPatternLevels(live);
  if (Date.now() < (bars[199].t + 59) * 1000) assert(first.sig === second.sig, '未收盘 K 线不应改变点位');
  state.tf = '1h';
  assert(getPatternLevels(bars) !== second, '换周期应重算');
  state.tf = '1m';
}

// 8. 标签按价格从高到低排列、互不重叠、不出边，超出价格轴的标箭头，并避开订单文字
{
  const mk = (role, price) => ({ role, price, lo: price - 0.2, hi: price + 0.2, name: role === 'res' ? '前高' : '前低', holds: 1, dist: Math.abs(price - 3600) });
  const pack = { res: [mk('res', 3627), mk('res', 3634), mk('res', 3648)], sup: [mk('sup', 3583), mk('sup', 3582), mk('sup', 3500)] };
  const y = (v) => 20 + (3638 - v) / 100 * 400;
  const order = { x1: 700, x2: 798, y1: y(3627) - 7, y2: y(3627) + 7 };
  const rows = layoutPatternLevels(pack, y, 800, 20, 420, [order]);
  assert(rows.map((r) => r.z.price).join() === '3648,3634,3627,3583,3582,3500', '标签顺序与价格一致');
  assert(rows.every((r, i) => !i || r.labY - rows[i - 1].labY >= 14 - 1e-9), '标签不重叠');
  assert(rows.every((r) => r.labY >= 27 && r.labY <= 413), '标签不出绘图区');
  assert(rows[0].off && rows[0].text.startsWith('↑ ') && rows[5].text.startsWith('↓ ') && !rows[2].off, '超出价格轴的标箭头');
  assert(rows.every((r) => r.labX + r.w <= order.x1 || r.labY + 7 <= order.y1 || r.labY - 7 >= order.y2), '不压住订单文字');
}

// 9. 独立于其它指标：只允许引用 core、state 与形态开单自身的识别
{
  const src = fs.readFileSync(new URL('../src/indicators/pattern-level.js', import.meta.url), 'utf8');
  const from = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert(from.every((f) => ['../core/bars.js', '../core/format.js', '../state.js', './pattern.js'].includes(f)), '不得引用其它指标：' + from.join());
}

console.log('PASS pattern-level');
