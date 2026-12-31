// KC 趋势档：双肯特纳通道回拉。进场条件对照原 TradingView 脚本，出场核对移动止损与目标
import { KC, KC_HTF_BARS, KC_MIN_BARS, kcHtfDirs, kcHtfFromBars, kcRule, kcSeries, kcTrail } from '../src/indicators/pattern-kc.js';
import { computePatternPlan, getPatternPlan, liveOrder, normalizePanelMode, stepKcOrder } from '../src/indicators/pattern.js';
import { getTfSignal, signalDepth } from '../src/indicators/pattern-tf.js';
import { state } from '../src/state.js';
import { approx, assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';
state.tf = '5m';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const walk = (seed, n = 1500) => randomWalkOHLC({ n, seed, vol: 2, step: 300 });
// 收盘远低于 / 高于现价的 4 小时线，把大方向固定成多 / 空
const htfAt = (kl, price) => Array.from({ length: 300 }, (_, i) => ({ t: kl[0].t - (300 - i) * 14400, c: price }));
const run = (kl, dir, macd) => computePatternPlan(kl, null, (kl.at(-1).t + 300) * 1000, 'kc', { htf: htfAt(kl, dir > 0 ? 1 : 1e6), kcMacd: macd, kcHtf: true });
const orders = (p) => p.history.concat(p.active || []);

// 1. 进场条件与原脚本逐条一致（这里另写一遍，不调用被测函数）
{
  let longs = 0;
  let shorts = 0;
  let filtered = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const kl = walk(seed);
    const s = kcSeries(kl);
    const want = (dir, macd) => {
      const out = new Set();
      for (let i = KC_MIN_BARS; i < kl.length; i++) {
        if (s.up2[i] <= s.up1[i] || (macd && dir * s.hist[i] <= 0)) continue;
        const ok = dir > 0
          ? (kl[i - 1].l <= s.lo2[i - 1] || kl[i].l <= s.lo2[i]) && kl[i].c > s.lo1[i] && kl[i - 1].c <= s.lo1[i - 1]
          : (kl[i - 1].h >= s.up2[i - 1] || kl[i].h >= s.up2[i]) && kl[i].c < s.up1[i] && kl[i - 1].c >= s.up1[i - 1];
        if (ok) out.add(i);
      }
      return out;
    };
    for (const dir of [1, -1]) {
      for (const macd of [true, false]) {
        const p = run(kl, dir, macd);
        const sig = want(dir, macd);
        const list = orders(p);
        assert(list.every((o) => sig.has(o.i) && o.dir === dir), '每笔都应符合原脚本的进场条件');
        // 没开的信号只能是因为当时有持仓
        const busy = (i) => list.some((o) => o.i < i && (o.exitI < 0 || o.exitI > i));
        assert([...sig].every((i) => list.some((o) => o.i === i) || busy(i)), '空仓时的信号不应漏掉');
        if (macd) { if (dir > 0) longs += list.length; else shorts += list.length; } else filtered += list.length;
      }
    }
  }
  assert(longs > 5 && shorts > 5 && filtered > longs + shorts, '样本应覆盖多空与过滤：' + [longs, shorts, filtered]);
}

// 2. 点位次序、移动止损只向盈利方向、不使用未来数据
{
  let trailed = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const kl = walk(seed);
    const s = kcSeries(kl);
    const full = orders(run(kl, 1, false));
    for (const o of full) {
      approx(o.entry, kl[o.i].c, { label: '按信号收盘价进场' });
      approx(o.origSl, s.lo2[o.i], { label: '止损在外轨' });
      assert(o.origSl < o.entry && o.entry < o.tp1 && o.tp1 < o.tp2, '止损、进场、TP1、TP2 应依次抬高');
      assert(o.sl >= o.origSl, '止损不得后退');
      if (o.status === 'be' && !o.hitTp1) {
        trailed++;
        assert(o.exitPx >= o.entry || kl[o.exitI].o < o.sl, '标为移动止损离场的单，除跳空外不应亏损');
      }
      if (o.status === 'sl') assert(o.sl < o.entry, '记为止损的单应在开仓价下方');
    }
    for (let n = 400; n <= kl.length; n += 97) {
      const part = orders(run(kl.slice(0, n), 1, false)).map((o) => o.id);
      assert(same(part, full.filter((o) => o.i < n).map((o) => o.id)), '不应使用未来数据');
    }
  }
  assert(trailed > 5, '样本里应有过中轨后移动止损离场的单');
}

// 3. 收盘过中轨后止损移到中轨；之后触到 TP1 不会把止损放回开仓价
{
  const s = { mid: [100, 104], up1: [110, 112], lo1: [92, 94], up2: [114, 116], lo2: [90, 91] };
  const o = { dir: 1, entry: 93, origSl: 90, sl: 90, tp1: 110, tp2: 114, atr: 2, hitTp1: false, breakeven: false, status: 'open' };
  kcTrail(o, { c: 93.5 }, s, 1);
  assert(o.sl === 91 && !o.breakeven, '未过中轨时跟随外轨');
  kcTrail(o, { c: 101 }, s, 0);
  assert(o.sl === 100 && o.breakeven, '过中轨后移到中轨');
  assert(!stepKcOrder(o, { o: 108, h: 111, l: 107, c: 110.5 }, 1, s) && o.hitTp1 && o.sl === 104, '触到 TP1 后止损仍在中轨');
  const live = liveOrder({ ...o, hitTp1: false, t: 0, i: 0, sl: 104 }, { t: 60, o: 108, h: 111, l: 107, c: 110 }, 110);
  assert(live.hitTp1 && live.sl === 104, '盘中推算同样不放回');
  const short = { dir: -1, entry: 1000, origSl: 1020, sl: 1020, breakeven: false };
  kcTrail(short, { c: 989 }, { mid: [980], up2: [1030], lo2: [930] }, 0);
  assert(short.sl === 1000 && short.breakeven, '做空浮盈到 1% 移到开仓价');
}

// 4. 4 小时方向只用已收盘的线；不够 200 根时不出信号
{
  const kl = walk(3, 400);
  const htf = htfAt(kl, 1);
  const forming = htf.concat({ t: kl[100].t, c: 1e9 });
  const a = kcHtfDirs(kl, '5m', htf, true);
  const b = kcHtfDirs(kl, '5m', forming, true);
  const closeI = kl.findIndex((k) => k.t + 300 >= kl[100].t + 14400);
  assert(a[200] === 1 && same([...a.slice(0, closeI)], [...b.slice(0, closeI)]) && b[closeI] === -1, '未收盘的 4 小时线不参与');
  const short = run(kl, 1).ok && computePatternPlan(kl, null, undefined, 'kc', { htf: htf.slice(-(KC.htfLen - 1)), kcHtf: true });
  assert(short.ok === false && short.label === '等待 4 小时数据' && short.active === null, '4 小时线不足时等待');
  assert(!computePatternPlan(kl.slice(0, KC_MIN_BARS), null, undefined, 'kc', { htf }).ok, '本周期 K 线不足时不出信号');
  state.tf = '1d';
  assert(!computePatternPlan(kl, null, undefined, 'kc', { htf }).ok, '日线不支持');
  state.tf = '5m';
  // 黄金 4 小时线按纽约 17:00 起切：冬令时 UTC 22:00
  const hours = Array.from({ length: 30 }, (_, i) => ({ t: Date.UTC(2026, 11, 1, 20) / 1000 + i * 3600, c: i }));
  assert(kcHtfFromBars(hours, true).every((k, i) => !i || k.t % 14400 === 7200), '黄金切分时刻与 Gate 一致');
  assert(kcHtfFromBars(hours, false).every((k) => k.t % 14400 === 0), '永续按 UTC 整点');
}

// 5. 页面接入：档位保留、4 小时线变化与开关都会重算、关闭过滤后仅观察
{
  assert(normalizePanelMode('kc') === 'kc', '面板应保留 KC 档');
  const kl = walk(5, 400);
  state.ind.pattern = true;
  state.patternMode = 'kc';
  state.mtf = {};
  assert(state.patternKcHtf === false && getPatternPlan(kl, null).ok && signalDepth('4h') < KC_HTF_BARS, '默认不等 4 小时线');
  state.patternKcHtf = true;
  assert(getPatternPlan(kl, null).ok === false, '没有 4 小时线时等待');
  state.mtf['4h'] = htfAt(kl, 1);
  const on = getPatternPlan(kl, null);
  assert(on.ok && on.trendDir === 1 && same(on.kcChanged, ['只顺 4 小时方向']) && on.observeOnly, '4 小时线到了就重算');
  assert(on.cost === null && on.lossPause === null && on.rails.mid[KC_MIN_BARS - 1] === null, '不套用经典档的限制，预热段不画线');
  state.patternKcMacd = false;
  const off = getPatternPlan(kl, null);
  assert(off !== on && off.kcChanged.length === 2 && off.observeOnly === true, '关闭过滤后重算并按仅观察');
  state.patternKcMacd = true;
  state.mtf['15m'] = randomWalkOHLC({ n: 400, seed: 8, vol: 2, step: 900 });
  assert(getTfSignal('15m', null).mode === 'kc', '其他周期也按 KC 计算');
  assert(signalDepth('4h') === KC_HTF_BARS, 'KC 档的 4 小时线要取够');
  state.patternKcHtf = false;
  assert(getPatternPlan(kl, null).kcChanged.length === 0, '默认设置没有改动');
  state.patternMode = 'classic';
  assert(signalDepth('4h') < KC_HTF_BARS && getTfSignal('15m', null).mode === 'classic', '其他档位不受影响');
}

// 6. 黄金 1 分专用规则：触轨后 10 根内收回都算，止损在触轨极值外，成本超过止损 8% 的不开；其他品种与周期不变
{
  assert(kcRule('xau', '1m').swing && !kcRule('xau', '5m').swing && !kcRule('eth', '1m').swing, '只有黄金 1 分用专用规则');
  state.tf = '1m';
  const rule = kcRule('xau', '1m');
  let late = 0;
  let wide = 0;
  let costly = 0;
  for (let seed = 1; seed <= 60; seed++) {
    // 波动取小一些，让一部分单落在成本限制之外
    const kl = randomWalkOHLC({ n: 1500, seed, vol: seed % 2 ? 2 : 0.5, step: 60 });
    const s = kcSeries(kl, rule);
    const p = computePatternPlan(kl, null, (kl.at(-1).t + 60) * 1000, 'kc', { htf: htfAt(kl, 1), kcMacd: false, kcHtf: true });
    const list = orders(p);
    for (const o of list) {
      const span = kl.slice(o.i - rule.back, o.i + 1);
      const low = Math.min(...span.map((k) => k.l));
      approx(o.origSl, Math.min(s.lo2[o.i], low), { label: '止损取外轨与触轨极值中较低的' });
      assert(span.some((k, j) => k.l <= s.lo2[o.i - rule.back + j]), '10 根内应触过外轨');
      assert(0.25 <= rule.maxCostR * (o.entry - o.origSl), '成本占比不得超限');
      assert(kl[o.i - 1].c <= s.lo1[o.i - 1] && o.entry > s.lo1[o.i], '收盘站回内轨才进场');
      if (![o.i, o.i - 1].some((i) => kl[i].l <= s.lo2[i])) late++;
      if (low < s.lo2[o.i]) wide++;
    }
    for (let i = KC_MIN_BARS; i < kl.length; i++) {
      const sl = Math.min(s.lo2[i], ...kl.slice(i - rule.back, i + 1).map((k) => k.l));
      const back = kl[i - 1].c <= s.lo1[i - 1] && kl[i].c > s.lo1[i] && kl.slice(i - rule.back, i + 1).some((k, j) => k.l <= s.lo2[i - rule.back + j]);
      if (back && 0.25 > rule.maxCostR * (kl[i].c - sl)) costly++;
    }
    const cut = 900 + seed;
    const part = computePatternPlan(kl.slice(0, cut), null, (kl[cut - 1].t + 60) * 1000, 'kc', { htf: htfAt(kl, 1), kcMacd: false, kcHtf: true });
    assert(same(orders(part).map((o) => o.id), list.filter((o) => o.i < cut).map((o) => o.id)), '不应使用未来数据');
  }
  assert(late > 5 && wide > 5 && costly > 5, '样本应覆盖慢收回、极值止损与成本拦截：' + [late, wide, costly]);
  state.tf = '5m';
}

// 7. 默认多空都做：两侧信号都出，每个信号与单侧规则算出的一致
{
  let long = 0;
  let short = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const kl = walk(seed);
    const at = (kl.at(-1).t + 300) * 1000;
    const list = orders(computePatternPlan(kl, null, at, 'kc'));
    const s = kcSeries(kl);
    for (const o of list) {
      if (o.dir > 0) long++; else short++;
      const d = o.dir;
      assert(d > 0 ? o.entry > s.lo1[o.i] && kl[o.i - 1].c <= s.lo1[o.i - 1] : o.entry < s.up1[o.i] && kl[o.i - 1].c >= s.up1[o.i - 1], '收盘站回内轨才进场');
      assert(d * s.hist[o.i] > 0 && d * (o.entry - o.origSl) > 0 && d * (o.tp1 - o.entry) > 0, 'MACD 与点位方向一致');
    }
    const cut = 700 + seed * 13;
    assert(same(orders(computePatternPlan(kl.slice(0, cut), null, at, 'kc')).map((o) => o.id), list.filter((o) => o.i < cut).map((o) => o.id)), '不应使用未来数据');
  }
  assert(long > 3 && short > 3, '多空都应出现：' + [long, short]);
}

console.log('PASS pattern-kc');
