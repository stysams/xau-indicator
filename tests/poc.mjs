import {
  POC_BINS,
  POC_MODES,
  VA_RATIO,
  computePoc,
  getPoc,
  normalizePocBins,
  normalizePocMode,
} from '../src/indicators/poc.js';
import { state } from '../src/state.js';
import { approx, assert, assertNull } from './_lib/assert.mjs';

function bar(t, o, h, l, c, v) {
  return { t: t, o: o, h: h, l: l, c: c, v: v };
}

function resetCache() {
  state._pocKey = '';
  state._poc = null;
}

// 1) 参数归一化与不足 3 根 K 线兜底
{
  assert(normalizePocMode('day') === 'day', 'normalizePocMode day');
  assert(normalizePocMode('unknown') === 'vis', 'normalizePocMode fallback vis');
  assert(normalizePocBins(48) === 48, 'normalizePocBins 48');
  assert(normalizePocBins(99) === 24, 'normalizePocBins fallback 24');
  assert(POC_MODES.length === 5 && POC_BINS.length === 2, 'POC constants exported');

  const shortRes = computePoc([bar(60, 2600, 2602, 2599, 2601, 10), bar(120, 2601, 2603, 2600, 2602, 12)]);
  assert(shortRes.ok === false, '不足 3 根时返回 ok=false');
  assertNull(shortRes.poc, '不足 3 根时 poc 为 null');
}

// 2) 有成交量模式（ETH / BTC 永续）：权重守恒、POC 定位与 70% 价值区
{
  const bars = [
    bar(60, 100, 110, 100, 108, 100),
    bar(120, 108, 120, 110, 118, 100),
    // 在 104..106 集中注入巨量成交，确保 POC 精确落在该密集带
    bar(180, 104.2, 106, 104, 105.6, 1200),
    bar(240, 105.6, 106, 104, 104.4, 800),
    bar(300, 104.4, 115, 103, 114, 150),
  ];
  const res = computePoc(bars, { mode: 'vis', bins: 24 });
  assert(res.ok === true, 'Volume POC ok');
  assert(res.weightMode === 'volume', '有正成交量时使用 volume 口径');
  approx(res.totalWeight, 2350, { label: '总成交量精确守恒', abs: 1e-6 });

  const sumBins = res.bins.reduce((acc, b) => acc + b.weight, 0);
  approx(sumBins, res.totalWeight, { label: '分桶权重之和等于总成交量', abs: 1e-6 });
  res.bins.forEach((b, idx) => {
    approx(b.upWeight + b.dnWeight, b.weight, { label: '多空分桶之和守恒 #' + idx, abs: 1e-9 });
  });

  assert(res.poc >= 104 && res.poc <= 106, 'POC 落在高量密集带 104..106 内');
  assert(res.val <= res.poc && res.poc <= res.vah, 'VAL <= POC <= VAH');
  assert(res.vaShare >= VA_RATIO - 1e-9, '价值区间覆盖率不低于 70%');
  assert(res.status === 'aboveVa' && res.dir === 1, '尾根收盘 114 位于价值区上方');
}

// 3) 无成交量自动退化为 TPO 模式（黄金 XAUUSD CFD 场景）
{
  const goldBars = [];
  // 前 4 根快速拉升经过 2630..2660，后 12 根长时间在 2644..2646 窄幅横盘（无 v 字段）
  for (let i = 0; i < 4; i++) {
    const base = 2630 + i * 7.5;
    goldBars.push(bar(60 * (i + 1), base, base + 7.5, base, base + 6, null));
  }
  for (let j = 0; j < 12; j++) {
    goldBars.push(bar(60 * (j + 5), 2644.6, 2646, 2644, 2645.1, 0));
  }
  const res = computePoc(goldBars, { mode: 'vis', bins: 24 });
  assert(res.ok === true, 'XAUUSD TPO POC ok');
  assert(res.weightMode === 'tpo', '无量 K 线自动退化为 tpo 口径');
  approx(res.totalWeight, goldBars.length, { label: 'TPO 总权重等于有效 K 线根数', abs: 1e-9 });
  assert(res.poc >= 2643.5 && res.poc <= 2646.5, 'TPO POC 落在停留最久的 2644..2646 横盘带');
  assert(res.status === 'atPoc', '收盘在横盘中心时状态为贴近 POC');
}

// 4) 可视视窗 (vis) 与固定回看 (60 / 120) 切换以及 getPoc 缓存失效
{
  resetCache();
  const bars = [];
  // 前 70 根密集在 2600..2602，后 70 根迁移并密集在 2650..2652
  for (let i = 0; i < 70; i++) {
    bars.push(bar(60 * (i + 1), 2600.5, 2602, 2600, 2601.2, null));
  }
  for (let i = 70; i < 140; i++) {
    bars.push(bar(60 * (i + 1), 2650.5, 2652, 2650, 2651.2, null));
  }

  state.pocMode = '60';
  state.pocBins = 24;
  resetCache();
  const near60 = getPoc(bars);
  assert(near60.ok && near60.poc > 2648, '近 60 根 POC 跟随新平台 2650..2652');

  state.pocMode = 'vis';
  resetCache();
  const leftView = getPoc(bars, { start: 0, end: 65 });
  assert(leftView.ok && leftView.poc < 2605, '可视视窗切到左半段时 POC 回到旧平台 2600..2602');
  const rightView = getPoc(bars, { start: 75, end: 140 });
  assert(rightView.ok && rightView.poc > 2648, '可视视窗平移到右半段时缓存自动失效并更新 POC');
}

// 5) 日内模式 (day)：跨日切分、前日 POC 与未回测 Naked POC 判定
{
  const day1Base = Date.UTC(2026, 11, 13, 10, 0, 0) / 1000;
  const day2Base = Date.UTC(2026, 11, 14, 1, 0, 0) / 1000;
  const multiDay = [];
  // 昨日在 2620..2622 密集成交
  for (let i = 0; i < 10; i++) {
    multiDay.push(bar(day1Base + i * 300, 2620.5, 2622, 2620, 2621, 500));
  }
  multiDay.push(bar(day1Base + 10 * 300, 2621, 2630, 2615, 2628, 80));

  // 今日高开在 2640..2644 运行，完全未触及昨日 2620..2622 POC
  for (let j = 0; j < 8; j++) {
    multiDay.push(bar(day2Base + j * 300, 2641, 2644, 2640, 2642.5, 300));
  }

  const nakedRes = computePoc(multiDay, { mode: 'day', bins: 24 });
  assert(nakedRes.ok === true, '日内 POC ok');
  approx(nakedRes.barCount, 8, { label: '日内模式只统计今日 8 根 K 线' });
  assert(nakedRes.poc >= 2640 && nakedRes.poc <= 2644, '今日 POC 位于 2640..2644');
  assert(nakedRes.prevPoc != null && nakedRes.prevPoc >= 2619.5 && nakedRes.prevPoc <= 2622.5, '准确提取昨日 POC');
  assert(nakedRes.prevNaked === true, '今日未回踩昨日 POC 时标记 prevNaked=true');

  // 追加一根下影线刺入 2621 回测昨日 POC
  const touchedBars = multiDay.concat([bar(day2Base + 8 * 300, 2642, 2643, 2620.8, 2639, 400)]);
  const touchedRes = computePoc(touchedBars, { mode: 'day', bins: 24 });
  assert(touchedRes.prevNaked === false, '下影线触及昨日 POC 分桶后 prevNaked 转为 false');
}

// 6) 极端一字横盘（h === l）零除保护
{
  const flatBars = [
    bar(60, 2650, 2650, 2650, 2650, 0),
    bar(120, 2650, 2650, 2650, 2650, 0),
    bar(180, 2650, 2650, 2650, 2650, 0),
  ];
  const flatRes = computePoc(flatBars, { mode: 'vis', bins: 24 });
  assert(flatRes.ok === true, '一字线不报错');
  approx(flatRes.poc, 2650, { label: '一字线 POC 仍为 2650', abs: 0.05 });
}

state.pocMode = 'vis';
state.pocBins = 24;
resetCache();
console.log('poc ok');
