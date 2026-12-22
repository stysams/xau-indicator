// 「形态分析」：涨跌判断、对称性、只看已收盘 K 线、不发请求
import { TREND_MIN_BARS, analyzeTrend, trendLabel } from '../src/indicators/pattern-trend.js';
import { state } from '../src/state.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

let calls = 0;
globalThis.fetch = () => { calls++; throw new Error('形态分析不应请求接口'); };

state.mkt = 'xau';
state.tf = '1m';

// 台阶式行情：每 12 根里推进 8 根、回撤 4 根，能形成确认的高低点
function stairs(n, dir) {
  const out = [];
  let p = 3600;
  for (let i = 0; i < n; i++) {
    const step = dir * (i % 12 < 8 ? 1.2 : -1.0);
    const o = p;
    const c = o + step;
    out.push({ t: i * 60, o, c, h: Math.max(o, c) + 0.3, l: Math.min(o, c) - 0.3 });
    p = c;
  }
  return out;
}

// 1. 结论档位
assert([4, 3, 2, 1, 0, -1, -2, -3, -4].map(trendLabel).join() === '上涨,上涨,偏涨,震荡,震荡,震荡,偏跌,下跌,下跌', '票数到结论的映射');

// 2. 单边上涨与下跌（末根落在推进段末尾）
const up = analyzeTrend(stairs(176, 1), 175, '1m');
const dn = analyzeTrend(stairs(176, -1), 175, '1m');
assert(up.ok && up.dir === 1 && up.score >= 3 && up.label === '上涨', '台阶上涨应判上涨：' + JSON.stringify(up.items));
assert(dn.dir === -1 && dn.score === -up.score && dn.label === '下跌', '镜像行情应得到相反结论');
assert(up.items.length === 4 && up.items.every((x) => [-1, 0, 1].includes(x.vote) && x.text), '四项都应给出票数和说明');
assert(up.low < stairs(176, 1)[175].c && (up.high == null || up.high > stairs(176, 1)[175].c), '前低在现价下方、前高在现价上方');

// 3. 来回震荡
{
  const kl = [];
  for (let i = 0; i < 180; i++) {
    const o = 3600 + 3 * Math.sin(i / 4);
    const c = 3600 + 3 * Math.sin((i + 1) / 4);
    kl.push({ t: i * 60, o, c, h: Math.max(o, c) + 0.2, l: Math.min(o, c) - 0.2 });
  }
  // 整段周期内多数时刻应为震荡，不应长期判成单边
  let flat = 0;
  let all = 0;
  for (let e = 100; e < 180; e++) { all++; if (Math.abs(analyzeTrend(kl, e, '1m').score) < 3) flat++; }
  assert(flat / all > 0.6, '横盘行情不应经常判为单边：' + flat + '/' + all);
}

// 4. 正在走的那根只列出涨跌，不影响结论
{
  const kl = randomWalkOHLC({ n: 180, seed: 9, vol: 2, step: 60 });
  const a = analyzeTrend(kl, 178, '1m');
  const wild = kl.slice();
  wild[179] = { ...wild[179], c: wild[179].o + 50, h: wild[179].o + 51 };
  const b = analyzeTrend(wild, 178, '1m');
  assert(a.score === b.score && JSON.stringify(a.items) === JSON.stringify(b.items) && a.high === b.high && a.low === b.low, '未收盘 K 线不得改变结论');
  assert(Math.abs(b.current.move - 50) < 1e-9 && b.current.atr > 0, '应列出本根涨跌');
  assert(analyzeTrend(kl.slice(0, 179), 178, '1m').current === null, '没有未收盘 K 线时不列本根');
}

// 5. 边界
assert(analyzeTrend([], -1, '1m').ok === false && analyzeTrend(null, 0, '1m').ok === false, '空数据不报错');
assert(analyzeTrend(stairs(TREND_MIN_BARS, 1), TREND_MIN_BARS - 2, '1m').ok === false, '不足 60 根不给结论');
assert(analyzeTrend(stairs(TREND_MIN_BARS, 1), TREND_MIN_BARS - 1, '1m').ok === true, '满 60 根即可');
for (const tf of ['10s', '3m', '5m', '15m', '1h', '1d']) {
  assert(analyzeTrend(randomWalkOHLC({ n: 180, seed: 3, vol: 2 }), 178, tf).ok, tf + ' 应能分析');
}

assert(calls === 0, '全程不得请求接口');
console.log('PASS pattern-trend');
