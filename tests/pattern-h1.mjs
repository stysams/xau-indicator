// 黄金 1 小时形态开单：日线切日口径、只顺日线、固定止损倍数、无未来函数、缺日线不出信号
import { computePatternPlan, getPatternPlan, liveOrder, patternH1Cfg } from '../src/indicators/pattern.js';
import { getTfSignal } from '../src/indicators/pattern-tf.js';
import { H1_DAILY_MIN, dailyFromHourly, dailyTrendDirs, detectH1Breakout, isHourlyBars, nyDayOpen } from '../src/indicators/pattern-h1.js';
import { MARKETS, state } from '../src/state.js';
import { approx, assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

const sec = (...a) => Date.UTC(...a) / 1000;

// 1. 纽约 17:00 切日，夏令时为 UTC 21 点、冬令时为 UTC 22 点
assert(nyDayOpen(sec(2026, 6, 1, 20)) === sec(2026, 5, 30, 21), '夏令时 UTC 20 点仍属前一交易日');
assert(nyDayOpen(sec(2026, 6, 1, 21)) === sec(2026, 6, 1, 21), '夏令时 UTC 21 点开新交易日');
assert(nyDayOpen(sec(2026, 11, 1, 21)) === sec(2026, 10, 30, 22), '冬令时 UTC 21 点仍属前一交易日');
assert(nyDayOpen(sec(2026, 11, 1, 22, 30)) === sec(2026, 11, 1, 22), '冬令时 UTC 22 点开新交易日');

// 2. 合成日线的开高低收
{
  const t0 = sec(2026, 6, 1, 19);
  const kl = [[10, 12, 9, 11], [11, 13, 10, 12], [12, 12.5, 8, 9], [9, 9.5, 7, 8]]
    .map(([o, h, l, c], i) => ({ t: t0 + i * 3600, o, h, l, c }));
  const d = dailyFromHourly(kl);
  assert(d.length === 2, '跨 21 点应切成两根日线');
  assert(d[0].o === 10 && d[0].h === 13 && d[0].l === 9 && d[0].c === 12, '第一根日线 OHLC');
  assert(d[1].o === 12 && d[1].h === 12.5 && d[1].l === 7 && d[1].c === 8, '第二根日线 OHLC');
}

// 3. 只用已收盘日线：改动尚未收盘那根日线不影响方向
{
  const T = sec(2026, 0, 5, 22);
  const daily = [];
  for (let i = 0; i < 80; i++) daily.push({ t: T + i * 86400, o: 3000 + i * 10, h: 3012 + i * 10, l: 2998 + i * 10, c: 3010 + i * 10 });
  const kl = [];
  for (let i = 0; i < 24; i++) kl.push({ t: T + 79 * 86400 + i * 3600, o: 1, h: 1, l: 1, c: 1 });
  const a = dailyTrendDirs(kl, daily);
  const crash = daily.slice();
  crash[79] = { ...crash[79], c: 100 };
  const b = dailyTrendDirs(kl, crash);
  assert(a[0] === 1 && a[22] === 1, '持续上涨应判日线向上');
  assert(b[22] === 1, '日线未收盘时其收盘价不得影响方向');
  assert(b[23] !== 1, '日线收盘的那一刻才生效');
  assert(dailyTrendDirs(kl, daily.slice(0, H1_DAILY_MIN - 1)) === null, '日线不足应返回 null');
}

// 4. 突破识别只看前 20 根
{
  const kl = [];
  for (let i = 0; i < 25; i++) kl.push({ t: i * 3600, o: 100, h: 101, l: 99, c: 100 });
  assert(detectH1Breakout(kl, 24) === null, '区间内不算突破');
  kl[24].c = 101.5;
  assert(detectH1Breakout(kl, 24).dir === 1, '收盘越过前高为上破');
  kl[24].c = 98.5;
  assert(detectH1Breakout(kl, 24).dir === -1, '收盘跌破前低为下破');
  assert(detectH1Breakout(kl, 19) === null, '不足 20 根不判断');
}

// 5. 成交约束与无未来函数
const cfg = MARKETS.xau.patternH1;
const bars = randomWalkOHLC({ n: 9000, seed: 20261222, vol: 9, start: 4000, step: 3600, t0: sec(2025, 0, 6, 0) });
const nowOf = (b) => (b[b.length - 1].t + 86400) * 1000;
state.mkt = 'xau';
state.tf = '1h';
{
  const dirs = dailyTrendDirs(bars, null);
  for (const mode of ['classic', 'safe', 'strict']) {
    const full = computePatternPlan(bars, null, nowOf(bars), mode).history;
    assert(full.length > 20, mode + ' 应有足够成交：' + full.length);
    full.forEach((o) => {
      const brk = o.pattern.code === 'h1_break_up' || o.pattern.code === 'h1_break_dn';
      const risk = Math.abs(o.entry - o.origSl);
      assert(dirs[o.i] === o.dir, mode + ' 只应顺日线方向开单');
      approx(risk / o.atr, brk ? cfg.brkSl : cfg.revSl, { tol: 1e-9, label: mode + ' 止损 ATR 倍数' });
      approx(Math.abs(o.tp1 - o.entry) / risk, cfg.tp1R, { tol: 1e-9, label: mode + ' TP1' });
      approx(Math.abs(o.tp2 - o.entry) / risk, cfg.tp2R, { tol: 1e-9, label: mode + ' TP2' });
      if (mode === 'safe') assert(!brk, '防追顶档不做突破');
      if (mode === 'strict') assert(brk, '稳健档只做突破');
    });
    const cut = 6000;
    const pre = computePatternPlan(bars.slice(0, cut), null, nowOf(bars.slice(0, cut)), mode).history;
    const same = full.filter((o) => o.exitI < cut);
    assert(pre.length === same.length && pre.every((o, i) => o.id === same[i].id && o.exitPx === same[i].exitPx), mode + ' 前缀回放应与全量一致');
  }
}

// 6. 页面场景：只有 180 根又没有日线时不出信号，补上日线后恢复
{
  const tail = bars.slice(-180);
  const none = computePatternPlan(tail, null, nowOf(tail), 'classic', { daily: [] });
  assert(none.ok && !none.active && !none.history.length && !none.watch && !none.forming, '缺日线不应出任何信号');
  assert(none.rfSignal === '等待日线数据', '缺日线应说明原因：' + none.rfSignal);
  const daily = dailyFromHourly(bars).slice(-240);
  let n = 0;
  for (let e = 3000; e <= bars.length; e += 500) {
    const w = bars.slice(e - 180, e);
    const p = computePatternPlan(w, null, nowOf(w), 'classic', { daily: dailyFromHourly(bars.slice(0, e)).slice(-240) });
    n += p.history.length;
  }
  assert(daily.length === 240 && n > 0, '有日线时 180 根窗口应能出信号');
}

// 7. 切到 1 小时的瞬间图上仍是旧周期 K 线：不得当成 1 小时数据出信号
{
  const daily = dailyFromHourly(bars).slice(-240);
  const lastT = bars[bars.length - 1].t;
  for (const step of [60, 300, 900, 14400, 86400]) {
    const old = randomWalkOHLC({ n: 480, seed: 5, vol: 9, start: 4000, step, t0: lastT - 479 * step });
    const p = computePatternPlan(old, null, nowOf(old), 'classic', { daily });
    assert(!p.active && !p.history.length && !p.watch && !p.forming, step + ' 秒 K 线不应出 1h 信号');
  }
  assert(isHourlyBars(bars.slice(-30)), '1 小时 K 线应能识别');
}

// 8. 在 1 分钟图上读取 1 小时信号：与直接在 1h 图上算的一致，且不改动当前周期
{
  const daily = dailyFromHourly(bars).slice(-240);
  const h1 = bars.slice(-240);
  state.mtf = { '1h': h1, '1d': daily };
  for (const mode of ['classic', 'safe', 'strict', 'xaudz']) {
    state.patternMode = mode;
    state.tf = '1h';
    const want = computePatternPlan(h1, null, Date.now(), mode === 'xaudz' ? 'classic' : mode, { daily });
    state.tf = '1m';
    const got = getTfSignal('1h', null);
    assert(state.tf === '1m', '读取后应还原当前周期');
    assert(got.history.length === want.history.length && (got.active && got.active.id) === (want.active && want.active.id), mode + ' 应与 1h 图一致');
    assert(got.history.length > 0, mode + ' 应有历史单可比');
  }
  state.patternMode = 'classic';
  assert(getTfSignal('1h', null) === getTfSignal('1h', null), '输入不变时应复用缓存');
  state.mtf = { '1h': h1, '1d': [] };
  assert(getTfSignal('1h', null).rfSignal === '等待日线数据', '日线未到时说明原因');
  state.mtf = {};
  assert(getTfSignal('1h', null).ok === false && state.tf === '1m', '1h 未到时不报错');
  state.mkt = 'eth';
  assert(getTfSignal('1h', null) === null, 'ETH 没有 1h 规则');
  state.mkt = 'xau';
}

// 9. 盘中推进：正在走的那根 K 线触及价位时立即反映，且不改动原订单
{
  const base = { dir: -1, i: 5, t: 0, entry: 100, sl: 110, origSl: 110, tp1: 95, tp2: 77, atr: 4, hitTp1: false, breakeven: false, status: 'open' };
  const k = (o, h, l, c) => ({ t: 3600, o, h, l, c });
  assert(liveOrder(base, k(100, 104, 98, 101), 101).status === 'open', '未触及任何价位仍为持仓');
  assert(liveOrder(base, k(100, 104, 98, 101), 110.5).status === 'sl', '现价越过止损即视为止损');
  const t1 = liveOrder(base, k(100, 101, 94, 94.5), 94.5);
  assert(t1.status === 'open' && t1.hitTp1 && Math.abs(t1.sl - 99.8) < 1e-9, '触 TP1 后移到保本位');
  const held = { ...base, hitTp1: true, breakeven: true, sl: 99.8 };
  assert(liveOrder(held, k(96, 100.5, 95, 100), 100).status === 'be', '回到保本位即视为保本离场');
  assert(liveOrder(held, k(90, 92, 76, 78), 78).status === 'tp2', '触 TP2');
  assert(base.status === 'open' && base.sl === 110 && !base.hitTp1, '原订单不应被改动');
  assert(liveOrder(base, { ...k(100, 120, 90, 100), t: 0 }, 100) === base, '开仓那根自身不参与推进');
  assert(liveOrder(null, k(1, 1, 1, 1), 1) === null, '空仓返回 null');
}

// 10. 只作用于黄金 1 小时
assert(patternH1Cfg('1h') === cfg && patternH1Cfg('4h') === null && patternH1Cfg('15m') === null, '只对 1h 生效');
state.mkt = 'eth';
assert(patternH1Cfg('1h') === null, 'ETH 不启用');
state.mkt = 'xau';

// 11. 1m / 5m 形态开单独立计算，不与 1 小时信号绑定（即使没有 1h / 日线数据也正常出信号）
{
  const t0 = Date.UTC(2026, 0, 5, 0) / 1000;
  for (const [tf, step] of [['1m', 60], ['5m', 300]]) {
    const kl = randomWalkOHLC({ n: 2000, seed: 31, vol: 3.2, start: 4000, step, t0 });
    state.mkt = 'xau';
    state.tf = tf;
    state.patternMode = 'classic';
    state.mtf = {};
    state._patternKey = '';
    state._pattern = null;
    const pEmpty = getPatternPlan(kl, null);
    assert(pEmpty.ok && (pEmpty.history.length > 0 || pEmpty.active), tf + ' 缺少 1h 数据时仍应独立出信号');
    assert(pEmpty.rfSignal !== '等待 1 小时数据' && pEmpty.rfSignal !== '等待 1 小时信号', tf + ' 不应等待 1 小时信号');
    const daily = dailyFromHourly(bars).slice(-240);
    state.mtf = { '1h': bars.slice(-240), '1d': daily };
    state._patternKey = '';
    state._pattern = null;
    const pWithH1 = getPatternPlan(kl, null);
    assert(pWithH1.history.length === pEmpty.history.length && (pWithH1.active && pWithH1.active.id) === (pEmpty.active && pEmpty.active.id),
      tf + ' 结果不应受 1h 数据有无影响');
  }
}

console.log('PASS pattern-h1');
