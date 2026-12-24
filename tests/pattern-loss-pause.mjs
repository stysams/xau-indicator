// 「连损暂停」开关：同向连损 2 笔后该方向停 60 根，只作用于 1 分经典档，默认关闭
import { LOSS_PAUSE, computePatternPlan, getPatternPlan, lossPauseLeft } from '../src/indicators/pattern.js';
import { lossPauseView } from '../src/indicators/pattern-status.js';
import { state } from '../src/state.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';
state.tf = '1m';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const run = (kl, on, mode) => computePatternPlan(kl, null, (kl.at(-1).t + 60) * 1000 + 1000, mode || 'classic', { costFree: true, lossPause: on });
const orders = (p) => p.history.concat(p.active || []);

// 1. 计数与边界
{
  const sl = (dir, exitI) => ({ dir, exitI, status: 'sl' });
  const two = [sl(1, 80), sl(1, 100)];
  assert(lossPauseLeft([], 1, 5) === 0 && lossPauseLeft([sl(1, 100)], 1, 101) === 0, '不足 2 笔不停');
  assert(lossPauseLeft(two, 1, 101) === LOSS_PAUSE.bars, '止损后的下一根起停 60 根');
  assert(lossPauseLeft(two, 1, 160) === 1 && lossPauseLeft(two, 1, 161) === 0, '第 60 根仍停，第 61 根放行');
  assert(lossPauseLeft(two, -1, 101) === 0, '只停连损的方向');
  assert(lossPauseLeft([sl(1, 60), sl(-1, 80), sl(1, 100)], 1, 101) === 0, '中间有反向单就重新数');
  assert(lossPauseLeft([sl(1, 60), { dir: 1, exitI: 80, status: 'be' }, sl(1, 100)], 1, 101) === 0, '先到 TP1 的单不算连损');
}

// 2. 启用后暂停期内不再开该方向，也不预备、不给参考位；关闭时与原来一致
{
  let blocked = 0;
  let paused = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const kl = randomWalkOHLC({ n: 480, seed, vol: 2, step: 60 });
    const off = run(kl, false);
    assert(same(off, computePatternPlan(kl, null, (kl.at(-1).t + 60) * 1000 + 1000, 'classic', { costFree: true })), '不传与关闭一致');
    assert(off.lossPause.on === false && off.lossPause.dir === 0, '关闭时不暂停');
    const on = run(kl, true);
    const early = (p) => orders(p).filter((o, k) => lossPauseLeft(p.history.slice(0, k), o.dir, o.i) > 0).length;
    blocked += early(off);
    assert(early(on) === 0, '暂停期内不应再开该方向，seed ' + seed);
    // 逐根截断：已出的单不因后面的 K 线改变
    for (let n = 200; n <= kl.length; n += 7) {
      const p = run(kl.slice(0, n), true);
      const full = orders(on).filter((o) => o.i < n).map((o) => o.id);
      assert(same(orders(p).map((o) => o.id), full), '不应使用未来数据');
      const d = p.lossPause.dir;
      if (!d) continue;
      paused++;
      assert(p.lossPause.left >= 1 && p.lossPause.left <= LOSS_PAUSE.bars, '剩余根数在 1 至 60 之间');
      assert((!p.forming || p.forming.dir !== d) && (!p.watch || p.watch.dir !== d), '暂停的方向不预备、不给参考位');
    }
  }
  assert(blocked > 0 && paused > 0, '样本里应出现过连损暂停：' + blocked + ' / ' + paused);
}

// 3. 其它档位与周期不受影响
{
  const kl = randomWalkOHLC({ n: 480, seed: 5, vol: 2, step: 60 });
  ['strict', 'safe', 'xaudz'].forEach((m) => {
    assert(run(kl, true, m).lossPause === null && same(run(kl, true, m), run(kl, false, m)), m + ' 档不受影响');
  });
  state.tf = '5m';
  assert(run(kl, true).lossPause === null && same(run(kl, true), run(kl, false)), '5 分不受影响');
  state.tf = '1m';
}

// 4. 页面开关：默认关闭，切换立即重算，启用后一律仅观察
{
  const kl = randomWalkOHLC({ n: 480, seed: 5, vol: 2, step: 60 });
  state.patternMode = 'classic';
  assert(state.patternLossPause === false, '默认关闭');
  const off = getPatternPlan(kl, null);
  state.patternLossPause = true;
  const on = getPatternPlan(kl, null);
  assert(on !== off && on.lossPause.on && on.observeOnly === true, '切换后不沿用缓存，并按仅观察');
  state.patternLossPause = false;
  assert(getPatternPlan(kl, null).lossPause.on === false, '关闭后恢复');
}

// 5. 面板文字
{
  const p = { on: false, dir: 0, left: 0, ...LOSS_PAUSE };
  assert(lossPauseView(null) === null, '没有这个开关时不显示');
  assert(lossPauseView(p).head === '未启用' && lossPauseView(p).note === '同向连损 2 次停 60 根', '未启用');
  assert(lossPauseView({ ...p, on: true }).head === '已启用', '已启用');
  const v = lossPauseView({ ...p, on: true, dir: -1, left: 37 });
  assert(v.warn && v.head === '偏空暂停中' && v.note === '还剩 37 根', '暂停中');
}

console.log('PASS pattern-loss-pause');
