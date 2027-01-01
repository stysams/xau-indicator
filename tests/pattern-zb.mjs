// 指标 1 / 2 / 3：不用未来数据，窗口长短不影响最新一根；近端胜率按图上画出的信号配对开平仓，只记胜负
import { ZB_MIN_BARS, zbSeries, zbSignalsAt } from '../src/indicators/pattern-zb.js';
import { computePatternPlan } from '../src/indicators/pattern.js';
import { MARKETS, state } from '../src/state.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';
state.tf = '1m';

const MODES = ['zb1', 'zb2', 'zb3'];
const walk = (seed, n) => randomWalkOHLC({ n, seed, vol: 2, step: 60 });
const codes = (s, i) => zbSignalsAt(s, i).map((x) => x.code).join();

for (const mode of MODES) {
  let hits = 0;
  let leak = 0;
  let windowed = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const kl = walk(seed, 900);
    const s = zbSeries(kl, mode);
    for (let i = ZB_MIN_BARS; i < kl.length; i++) hits += zbSignalsAt(s, i).length;
    for (let end = 500; end < kl.length; end += 7) {
      if (codes(zbSeries(kl.slice(0, end + 1), mode), end) !== codes(s, end)) leak++;
      if (codes(zbSeries(kl.slice(end - 359, end + 1), mode), 359) !== codes(s, end)) windowed++;
    }
  }
  assert(hits > 200, mode + ' 样本足够：' + hits);
  assert(leak === 0, mode + ' 截断后续 K 线不改变当根信号');
  assert(windowed <= 2, mode + ' 只加载 360 根与长历史的最新信号一致，不同 ' + windowed);
}

// 近端胜率：只凭 signals 重新配对，指标 3 的换向也算平掉前一笔
const plan = (kl, mode) => computePatternPlan(kl, null, (kl.at(-1).t + 60) * 1000, mode);
let flips = 0;
for (const mode of MODES) {
  let closed = 0;
  let thin = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const pack = plan(walk(seed, 1500), mode);
    let held = null;
    let total = 0;
    let wins = 0;
    const settle = (x) => {
      const gain = (x.entry - held.entry) * held.dir;
      total++;
      if (gain > 0.25) wins++;
      else if (gain > 0) thin++;
      held = null;
    };
    for (const x of pack.signals) {
      const [kind, side] = x.pattern.code.split('_');
      const dir = side === 'long' ? 1 : -1;
      if (kind === 'exit' && held && held.dir === dir) settle(x);
      if (kind !== 'open' || (held && held.dir === dir)) continue;
      if (held) {
        flips++;
        settle(x);
      }
      held = { dir, entry: x.entry };
    }
    const st = pack.stats;
    assert(st.total === total && st.wins === wins && st.losses === total - wins, mode + ' 种子 ' + seed + ' 胜负 ' + st.wins + '/' + st.total + '，应为 ' + wins + '/' + total);
    assert(st.winRate === (total ? wins / total : null) && st.enough === false, mode + ' 胜率与样本标记');
    assert(!!pack.active === !!held, mode + ' 未平仓的单不计入胜负');
    closed += total;
  }
  assert(closed > 20 && (mode === 'zb3' || thin > 0), mode + ' 样本足够：已平 ' + closed + '，不够付成本的 ' + thin);
}
assert(MARKETS.xau.patternCost.px === 0.25, '黄金成本');
assert(flips >= 5, '覆盖到指标 3 的换向：' + flips);
assert(plan(walk(1, 50), 'zb1').stats === null, 'K 线不足时没有统计');

console.log('PASS pattern-zb');
