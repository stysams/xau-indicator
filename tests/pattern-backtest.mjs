// 形态开单回测口径：保守成交、净 R 统计、无未来函数，以及纯噪声上不得判为「通过」。
import {
  PATTERN_STATS_MIN_N,
  stepOrder,
  summarizeTrades,
  tradeCostPx,
  tradeR,
} from '../src/indicators/pattern.js';
import { MARKETS, state } from '../src/state.js';
import { aggregate, evaluate, randomBaseline, runPlan, verdictOf } from '../tools/pattern-backtest/lib.mjs';
import { approx, assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

function order(dir, entry, risk) {
  return {
    dir, entry, i: 0,
    sl: entry - dir * risk, origSl: entry - dir * risk,
    tp1: entry + dir * risk, tp2: entry + dir * risk * 2.3,
    hitTp1: false, hitTp1I: -1, breakeven: false, status: 'open', exitI: -1, exitPx: null,
  };
}
const bar = (o, h, l, c) => ({ t: 0, o, h, l, c });

// 1. 成交假设
{
  // 跳空越过止损：按开盘价成交
  const o1 = order(1, 100, 2);
  assert(stepOrder(o1, bar(97, 97.5, 96.5, 97.2), 1, 0.1) && o1.status === 'sl', '跳空止损应平仓');
  approx(o1.exitPx, 97, { label: '跳空止损按开盘价成交' });

  // 阴线：开→高→低→收，先到 TP1 再回落到保本，同根离场
  const o2 = order(1, 100, 2);
  assert(stepOrder(o2, bar(100.5, 102.2, 99.9, 100.0), 1, 0.1) && o2.status === 'be', '阴线先触 TP1 再回落到保本应离场');
  approx(o2.exitPx, 100.1, { label: '保本离场价含盈利侧缓冲' });

  // 阳线：开→低→高→收，低点在 TP1 之前，不算保本离场
  const o3 = order(1, 100, 2);
  assert(!stepOrder(o3, bar(100.2, 102.2, 99.8, 102.0), 1, 0.1) && o3.hitTp1 && o3.breakeven, '阳线低点在 TP1 之前，继续持有');
  approx(o3.sl, 100.1, { label: '触达 TP1 后止损移至保本' });

  // 空单镜像：阳线先到 TP1（低点）再上冲到保本
  const o4 = order(-1, 100, 2);
  assert(stepOrder(o4, bar(99.5, 100.2, 97.8, 100.0), 1, 0.1) && o4.status === 'be', '空单阳线先触 TP1 再上冲保本应离场');

  // 跳空越过 TP2：按开盘价成交（对持仓有利，也照实计）
  const o5 = order(1, 100, 2);
  o5.hitTp1 = true; o5.breakeven = true; o5.sl = 100.1;
  assert(stepOrder(o5, bar(105.5, 106, 105, 105.8), 1, 0.1) && o5.status === 'tp2', '跳空越过 TP2 应平仓');
  approx(o5.exitPx, 105.5, { label: '跳空 TP2 按开盘价成交' });

  // 同根既破原止损又到 TP1：仍先算止损
  const o6 = order(1, 100, 2);
  assert(stepOrder(o6, bar(100, 102.5, 97.5, 101), 1, 0.1) && o6.status === 'sl', '原止损与 TP1 同根时先算止损');
}

// 2. 净 R 口径：TP1 平半仓，余仓随保本 / TP2，扣往返成本
{
  const sl = { ...order(1, 100, 2), status: 'sl', exitPx: 98 };
  approx(tradeR(sl, 0), -1, { label: '止损 -1R' });
  approx(tradeR(sl, 0.5), -1.25, { label: '成本按止损距离折算' });
  const tp2 = { ...order(1, 100, 2), hitTp1: true, status: 'tp2', exitPx: 104.6 };
  approx(tradeR(tp2, 0), 0.5 * 1 + 0.5 * 2.3, { label: 'TP2 = 半仓 1R + 半仓 2.3R' });
  const be = { ...order(-1, 100, 2), hitTp1: true, status: 'be', exitPx: 99.9 };
  approx(tradeR(be, 0), 0.5 + 0.5 * 0.05, { label: '保本 = 半仓 1R + 半仓缓冲' });

  approx(tradeCostPx(3600, MARKETS.xau), 0.25, { label: 'XAU 按固定点差计成本' });
  approx(tradeCostPx(2000, MARKETS.eth), 3, { label: '永续按价格比例计手续费' });

  // XAU：保本单扣点差后仍为正，止损单为负
  const st = summarizeTrades([sl, tp2, be], MARKETS.xau);
  assert(st.total === 3 && st.wins === 2 && st.losses === 1, '胜负按扣成本后净 R 判定');
  approx(st.avgR, ((-1 - 0.125) + (1.65 - 0.125) + (0.525 - 0.125)) / 3, { label: '每笔净 R 期望' });
  assert(st.ciLo < st.avgR && st.avgR < st.ciHi, '95% 区间包住均值');
  assert(st.enough === false && st.minN === PATTERN_STATS_MIN_N, '样本不足时标记 enough=false');

  // 永续：手续费大于半仓 TP1 时，保本单也是亏损
  const ethBe = { ...order(1, 2000, 2), hitTp1: true, status: 'be', exitPx: 2000.1 };
  assert(summarizeTrades([ethBe], MARKETS.eth).wins === 0, '手续费吃掉保本单利润时不计胜');
}

// 3. 合成周期
{
  const src = [0, 60, 120, 180, 240].map((t, k) => ({ t, o: 10 + k, h: 11 + k, l: 9 + k, c: 10.5 + k }));
  const m3 = aggregate(src, 180);
  assert(m3.length === 2 && m3[0].t === 0 && m3[1].t === 180, '3m 合成分桶');
  assert(m3[0].o === 10 && m3[0].h === 13 && m3[0].l === 9 && m3[0].c === 12.5, '3m 合成 OHLC');
}

// 4. 无未来函数：只看前缀与看全量时，前缀内已平仓的订单必须完全一致
{
  const bars = randomWalkOHLC({ n: 4000, seed: 20261201, vol: 0.6, step: 60 });
  for (const mode of ['classic', 'safe', 'strict']) {
    const cut = 2600;
    const pre = runPlan(bars.slice(0, cut), 'xau', '1m', mode).history;
    const full = runPlan(bars, 'xau', '1m', mode).history.filter((t) => t.exitI <= cut - 1);
    assert(pre.length > 10, mode + ' 前缀应有足够的已平仓订单');
    const key = (t) => [t.i, t.dir, t.status, t.exitI, t.exitPx.toFixed(6)].join('|');
    assert(pre.length === full.length && pre.every((t, k) => key(t) === key(full[k])), mode + ' 前缀回放与全量回放不一致，存在未来函数');
  }
}

// 5. 纯噪声上几乎不得判为「通过」（单次误判约 1%，12 次里至多容忍 1 次），随机基线（不计成本）应接近 0
{
  const noCost = { ...MARKETS.xau, patternCost: {} };
  let passes = 0;
  let bars = null;
  for (const seed of [7, 11, 23, 42]) {
    bars = randomWalkOHLC({ n: 16000, seed, vol: 0.6, step: 60 });
    for (const mode of ['classic', 'safe', 'strict']) {
      const r = evaluate(bars, 'xau', '1m', mode, { market: noCost, draws: 3000 });
      assert(r.ok, mode + ' 随机漫步回测应能运行');
      if (r.verdict === 'pass') passes++;
      assert(Math.abs(r.base.avgR) < 3 * r.base.rSe + 0.02, mode + ' 随机基线在无成本随机漫步上应接近 0：' + r.base.avgR);
    }
  }
  assert(passes <= 1, '随机漫步上有 ' + passes + ' / 12 次判为通过，检验口径有误');
  // 门槛函数本身
  const big = { total: 400, avgR: 0.3, rSe: 0.05 };
  const base = { avgR: 0, rSe: 0.02 };
  assert(verdictOf(big, big, base, base) === 'pass', '两段都显著优于随机应判通过');
  assert(verdictOf({ ...big, avgR: -0.1 }, big, base, base) === 'fail', '训练段为负应判未通过');
  assert(verdictOf(big, { ...big, total: 50 }, base, base) === 'insufficient', '测试段不足 100 笔应判样本不足');
  assert(randomBaseline(bars, [], noCost, {}).total === 0, '没有模板时基线为空');
}

state.mkt = 'xau';
state.tf = '1m';
console.log('PASS pattern-backtest');
