// 经典档 1m / 5m 的 1 小时开关：开合时刻、不看未来、只影响指定档位、页面与回测同口径
import { computePatternPlan, getH1Signal, getPatternPlan, h1GateDirs, h1GateFor, h1Gated } from '../src/indicators/pattern.js';
import { dailyFromHourly } from '../src/indicators/pattern-h1.js';
import { gateWaitText } from '../src/indicators/pattern-status.js';
import { MARKETS, state } from '../src/state.js';
import { aggregate, runPlan } from '../tools/pattern-backtest/lib.mjs';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';

// 1. 作用范围
assert(h1Gated('1m', 'classic') && h1Gated('5m', 'classic'), '黄金经典档 1m / 5m 受开关约束');
assert(!h1Gated('3m', 'classic') && !h1Gated('15m', 'classic') && !h1Gated('1h', 'classic'), '其它周期不受约束');
assert(!h1Gated('5m', 'safe') && !h1Gated('5m', 'strict') && !h1Gated('1m', 'xaudz'), '其它档位不受约束');
state.mkt = 'eth';
assert(!h1Gated('5m', 'classic'), 'ETH 不受约束');
state.mkt = 'xau';

// 2. 手工行情：1h 空单在 100 开，止损 110，TP1 95，TP2 77
const H = 3600;
const order = { i: 0, t: 0, dir: -1, entry: 100, sl: 110, origSl: 110, tp1: 95, tp2: 77, atr: 4, exitI: -1, status: 'open' };
const flat = (t, p, w = 1) => ({ t, o: p, h: p + w, l: p - w, c: p });
// 每小时 12 根 5m；price(i, m) 给出第 i 小时第 m 根的价格
const build = (hours, price) => {
  const kl = [];
  for (let i = 0; i < hours; i++) for (let m = 0; m < 12; m++) kl.push(flat(i * H + m * 300, price(i, m)));
  return kl;
};
{
  // 第 2 小时第 6 根冲到 111 触发止损
  const kl = build(4, (i, m) => (i === 2 && m === 6 ? 110.5 : 100));
  const h1 = aggregate(kl, H);
  const d = h1GateDirs(kl, h1, [{ ...order, status: 'sl', exitI: 2 }]);
  assert(d.slice(0, 12).every((x) => x === 0), '1h 信号那根收盘之前不放行');
  assert(d.slice(12, 30).every((x) => x === -1), '在场期间放行空单');
  assert(d.slice(30).every((x) => x === 0), '止损那根起立即关闭，不等整点');
}
{
  // 第 1 小时先触 TP1（94），第 2 小时第 3 根回到保本位
  const kl = build(4, (i, m) => (i === 1 && m >= 6 ? 94.5 : (i === 2 && m >= 3 ? 100 : (i >= 2 ? 95 : 98))));
  const h1 = aggregate(kl, H);
  const s = { ...order, status: 'be', exitI: 2 };
  const d = h1GateDirs(kl, h1, [s]);
  assert(d[24 + 2] === -1 && d[24 + 3] === 0, '保本离场后关闭');
  // 图上只加载了后两小时：之前触过 TP1 的状态要带进来，否则会误以为止损还在 110
  const w = h1GateDirs(kl.slice(24), h1, [s]);
  assert(w[2] === -1 && w[3] === 0, '窗口从持仓中途开始时，保本状态不能丢');
}
{
  // 反手：1h 单在第 2 小时收盘时被反向信号平掉
  const kl = build(5, () => 100);
  const d = h1GateDirs(kl, aggregate(kl, H), [{ ...order, status: 'flip', exitI: 2 }, { ...order, i: 2, t: 2 * H, dir: 1, sl: 90, origSl: 90, tp1: 105, tp2: 123 }]);
  assert(d[35] === -1 && d[36] === 1 && d[59] === 1, '反手后切换到新方向');
}

// 3. 随机行情：不看未来，且开关真正约束了每一单
{
  const t0 = Date.UTC(2026, 0, 5, 0) / 1000;
  const kl = randomWalkOHLC({ n: 40000, seed: 31, vol: 3.2, start: 4000, step: 300, t0 });
  const h1 = aggregate(kl, H);
  const now = (kl[kl.length - 1].t + 86400) * 1000;
  const full = h1GateFor(kl, h1, now);
  assert(full.ready, '日线足够时应就绪');
  const on = full.dirs.filter((x) => x).length;
  assert(on > 500 && on < kl.length * 0.9, '开关应有开有合：' + on);
  // 截在小时中间：当时 1h K 线还没走完，只能看到已走出的部分
  for (const cut of [30007, 34011]) {
    const a = kl.slice(0, cut);
    const g = h1GateFor(a, aggregate(a, H).slice(0, -1), now);
    let diff = 0;
    for (let i = 0; i < cut; i++) if (g.dirs[i] !== full.dirs[i]) diff++;
    assert(diff === 0, '截到第 ' + cut + ' 根时，之前每根的开关都应与全量一致，差异 ' + diff);
  }
  const gated = runPlan(kl, 'xau', '5m', 'classic', h1).history;
  const plain = runPlan(kl, 'xau', '5m', 'classic').history;
  assert(gated.length > 20 && gated.length < plain.length, '加开关后单数应减少：' + gated.length + ' / ' + plain.length);
  assert(gated.every((o) => full.dirs[o.i] === o.dir), '每一单都应与当时的开关同向');
  assert(runPlan(kl, 'xau', '5m', 'safe', h1).history.length === runPlan(kl, 'xau', '5m', 'safe').history.length, '防追顶档不受影响');

  // 4. 页面口径：240 根 1h + 日线 + 180 根 5m，与回测逐单一致
  const daily = dailyFromHourly(h1);
  state.tf = '5m';
  state.patternMode = 'classic';
  let seen = 0;
  for (let e = 24000; e < kl.length; e += 1500) {
    const end = Math.floor(e / 12) * 12;
    const win = kl.slice(end - 180, end);
    const hEnd = h1.findIndex((x) => x.t >= kl[end].t);
    state.mtf = { '1h': h1.slice(hEnd - 240, hEnd), '1d': daily.filter((x) => x.t <= kl[end - 1].t).slice(-240) };
    state._patternKey = '';
    state._h1SignalKey = '';
    const p = getPatternPlan(win, null);
    assert(state.tf === '5m', '算完应还原当前周期');
    assert(p.gate && p.gate.ready, '页面数据齐全时应就绪');
    const sig = getH1Signal(null).liveActive;
    assert(p.gate.dir === (sig && sig.status === 'open' ? sig.dir : 0), '开关应与「1小时信号」一致');
    p.history.concat(p.active ? [p.active] : []).forEach((o) => {
      seen++;
      assert(full.dirs[end - 180 + o.i] === o.dir, '页面上的单应符合回测里的开关');
    });
  }
  assert(seen > 0, '页面抽样应包含成交');
  state.mtf = {};
  state._patternKey = '';
  const none = getPatternPlan(kl.slice(-180), null);
  assert(!none.active && !none.history.length && !none.watch && !none.forming && none.rfSignal === '等待 1 小时数据', '1h 数据未到时不得出信号');
  assert(computePatternPlan(kl.slice(-180), null, now, 'classic').gate === null, '不传开关时按原规则计算');
}

// 5. 文案
assert(gateWaitText({ ready: false, dir: 0 }) === '等待 1 小时数据', '数据未到');
assert(gateWaitText({ ready: true, dir: 0 }) === '等待 1 小时信号', '没有 1h 单');
assert(gateWaitText({ ready: true, dir: 1 }) === '等待做多形态' && gateWaitText({ ready: true, dir: -1 }) === '等待做空形态', '有 1h 单');
assert(MARKETS.xau.patternH1.gateTfs.join() === '1m,5m', '开关周期');

console.log('PASS pattern-gate');
