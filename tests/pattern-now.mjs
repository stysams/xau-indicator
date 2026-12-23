// 「当前信号」：总能给出多或空、点位倍数与档位一致、镜像对称、不改动形态计划与统计
import { computePatternPlan } from '../src/indicators/pattern.js';
import { barsMatchTf, computeNowSignal, normalizeNowRecord } from '../src/indicators/pattern-now.js';
import { TREND_MIN_BARS } from '../src/indicators/pattern-trend.js';
import { state } from '../src/state.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';
const near = (a, b) => Math.abs(a - b) < 1e-9;
const plan = (kl, mode) => computePatternPlan(kl, null, (kl.at(-1).t + 86400) * 1000, mode);

// 1. 任何行情、周期、档位都给出多或空，且止损止盈在正确的一侧、倍数与计划一致
for (const tf of ['1m', '5m', '15m', '4h']) {
  state.tf = tf;
  for (const mode of ['classic', 'safe', 'strict', 'xaudz']) {
    for (let seed = 1; seed <= 25; seed++) {
      const kl = randomWalkOHLC({ n: 180, seed, vol: 2, step: 60 });
      const pack = plan(kl, mode);
      const s = computeNowSignal(kl, 179, pack, null, tf);
      assert(s.ok && (s.dir === 1 || s.dir === -1), '应给出多或空');
      assert(s.ups === s.dns || Math.sign(s.ups - s.dns) === s.dir, '票多的一方为方向');
      const risk = s.dir * (s.entry - s.sl);
      assert(risk > 0 && near(s.dir * (s.tp1 - s.entry) / risk, pack.session.tp1Mult / pack.session.slMult) &&
        near(s.dir * (s.tp2 - s.entry) / risk, pack.session.tp2Mult / pack.session.slMult), '点位应沿用当前档位倍数');
    }
  }
}

// 2. 上下镜像的行情得到相反方向
state.tf = '1m';
for (let seed = 1; seed <= 25; seed++) {
  const kl = randomWalkOHLC({ n: 180, seed, vol: 2, step: 60 });
  const flip = kl.map((k) => ({ t: k.t, o: 9000 - k.o, h: 9000 - k.l, l: 9000 - k.h, c: 9000 - k.c }));
  const a = computeNowSignal(kl, 179, plan(kl, 'safe'), null, '1m');
  const b = computeNowSignal(flip, 179, plan(flip, 'safe'), null, '1m');
  assert(a.dir === -b.dir && a.ups === b.dns, '镜像行情方向应相反，seed ' + seed);
}

// 3. 入场用最新价；没有报价时用末根收盘
{
  const kl = randomWalkOHLC({ n: 180, seed: 5, vol: 2, step: 60 });
  const pack = plan(kl, 'classic');
  const before = JSON.stringify([pack.stats, pack.history, pack.marks, pack.active]);
  assert(computeNowSignal(kl, 179, pack, 3700.5, '1m').entry === 3700.5, '入场应为最新价');
  assert(computeNowSignal(kl, 179, pack, null, '1m').entry === kl[179].c, '没有报价时用末根收盘');
  assert(JSON.stringify([pack.stats, pack.history, pack.marks, pack.active]) === before, '不得改动形态计划与统计');
  assert(computeNowSignal(kl.slice(0, TREND_MIN_BARS - 1), TREND_MIN_BARS - 2, pack, null, '1m').ok === false, '不足 60 根不给信号');
}

// 4. 切换周期途中图上仍是旧周期数据时能认出来
{
  const kl = randomWalkOHLC({ n: 60, seed: 5, vol: 2, step: 60 });
  assert(barsMatchTf(kl, '1m') && !barsMatchTf(kl, '5m') && !barsMatchTf(kl, '10s') && !barsMatchTf([], '1m'), '应按间隔判断周期');
}

// 5. 本机记录校验
{
  const good = { at: 1, tf: '1m', mode: 'safe', atr: 3, dir: -1, ups: 1, dns: 4, entry: 10, sl: 12, tp1: 8, tp2: 6 };
  assert(JSON.stringify(normalizeNowRecord({ ...good, extra: 1 })) === JSON.stringify(good), '合格记录原样保留，多余字段去掉');
  for (const bad of [null, 'x', { ...good, dir: 0 }, { ...good, sl: null }, { ...good, entry: '10' }, { ...good, tf: '<b>' }, { ...good, tf: 'constructor' }]) {
    assert(normalizeNowRecord(bad) === null, '不合格记录应丢弃：' + JSON.stringify(bad));
  }
  assert(normalizeNowRecord({ ...good, mode: 'zzz' }).mode === 'classic', '未知档位按经典');
  assert(normalizeNowRecord({ ...good, atr: undefined }).atr === null, '没有 ATR 倍数的旧记录按默认');
}

console.log('PASS pattern-now');
