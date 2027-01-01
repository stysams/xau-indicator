// 3 分及以上周期：持仓期间的同向、反向新信号和反向形态只提醒，不改动持仓
import { REPEAT_GAP, computePatternPlan, isAlertTf, tradeCostPx } from '../src/indicators/pattern.js';
import { markNotice, markPill, markText } from '../src/indicators/pattern-status.js';
import { FRESH_MS, isNewSignal, tfSignalView } from '../src/indicators/pattern-tf.js';
import { ema } from '../src/core/math.js';
import { mkt, state } from '../src/state.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

const SPAN = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '4h': 14400 };
const T0 = 1700006400;
const walk = (tf, seed, n = 1500) => randomWalkOHLC({ n, seed, vol: 3, start: 3600, step: SPAN[tf], t0: T0 });
// 全部按已收盘处理；放开成本限制，让随机行情里有足够多的单
const planOf = (kl, tf, mode, atrMult) => {
  state.tf = tf;
  return computePatternPlan(kl, null, (kl[kl.length - 1].t + SPAN[tf] * 2) * 1000, mode, { costFree: true, atrMult });
};
state.mkt = 'xau';

// 1. 适用周期
assert(!isAlertTf('10s') && !isAlertTf('1m'), '1 分与 10 秒不提醒');
assert(['3m', '5m', '15m', '1h', '4h', '1d'].every(isAlertTf), '3 分及以上提醒');

// 2. 提醒不改动持仓：只按原止损、保本、TP2 离场，到 TP1 之后才反手；每条提醒都对得上当时的持仓
{
  const seen = { open: 0, repeat: 0, counter: 0, weak: 0 };
  for (const tf of ['3m', '5m', '15m', '4h']) {
    // 8 倍 ATR 止损持仓更久，才会等到趋势完全反过来的反向信号
    for (const [mode, mult] of [['classic'], ['classic', 8], ['strict']]) {
      for (const seed of [3, 11, 29, 41, 53]) {
        const kl = walk(tf, seed);
        const p = planOf(kl, tf, mode, mult);
        const e20 = ema(kl.map((k) => k.c), 20);
        const all = p.history.concat(p.active || []);
        p.history.forEach((o) => {
          assert(['sl', 'be', 'tp2', 'flip'].includes(o.status), '离场原因：' + o.status);
          assert(o.hitTp1 || o.status === 'sl', '未到 TP1 只能止损离场');
        });
        if (p.active && !p.active.hitTp1) assert(p.active.sl === p.active.origSl, '未到 TP1 不移动止损');
        const lastAt = new Map();
        p.marks.forEach((m) => {
          seen[m.kind || 'open']++;
          if (!m.kind) {
            assert(all.some((o) => o.i === m.i && o.dir === m.dir), '开单标记对应一笔订单');
            lastAt.clear();
            return;
          }
          const held = all.find((o) => o.i < m.i && (o.exitI < 0 || o.exitI > m.i));
          assert(held, '提醒只在持仓期间出现');
          assert((m.dir === held.dir) === (m.kind === 'repeat'), '提醒方向与持仓相符');
          if (m.kind !== 'repeat') assert(!(held.hitTp1 && held.hitTp1I <= m.i), '到 TP1 后反向信号直接反手');
          if (m.kind === 'weak') {
            assert(m.dir * (kl[m.i].c - e20[m.i]) > 0, '反向形态须收盘越过 EMA20');
            assert(m.gain === held.dir * (kl[m.i].c - held.entry) > tradeCostPx(held.entry, mkt()), '浮盈浮亏');
          } else assert(Number.isFinite(m.sl) && Number.isFinite(m.tp1) && Number.isFinite(m.tp2), '新信号带自己的点位');
          if (lastAt.has(m.kind)) assert(m.i - lastAt.get(m.kind) > REPEAT_GAP, '同类提醒要隔开');
          lastAt.set(m.kind, m.i);
        });
      }
    }
  }
  assert(Object.values(seen).every((v) => v > 0), '样本应覆盖各种提醒：' + JSON.stringify(seen));
}

// 3. 无未来函数：截到任意一根，已平仓的单和已给出的提醒都不变
{
  const kl = walk('5m', 17, 700);
  const full = planOf(kl, '5m', 'classic');
  const from = full.marks[0].i;
  for (let n = 200; n < kl.length; n += 37) {
    const cut = planOf(kl.slice(0, n), '5m', 'classic');
    assert(JSON.stringify(cut.history) === JSON.stringify(full.history.filter((o) => o.exitI < n)), '截到第 ' + n + ' 根时历史单应一致');
    assert(JSON.stringify(cut.marks.filter((m) => m.i >= from)) === JSON.stringify(full.marks.filter((m) => m.i < n)), '提醒应一致');
  }
}

// 4. 1 分图没有提醒标记
for (const mode of ['classic', 'strict']) {
  const p = planOf(walk('1m', 5), '1m', mode);
  assert(p.history.length > 3 && p.marks.every((m) => !m.kind) && p.notice === '', '1 分没有提醒标记');
}

// 5. 文字与提醒
{
  const mark = (kind, dir = -1, more = {}) => ({ i: 50, t: T0, dir, entry: 3600, pattern: { name: '看跌吞没' }, ...(kind ? { kind } : {}), ...more });
  assert(markText(mark('weak', -1, { gain: false })) === '反向形态 · 看跌吞没，浮亏中，留意止损', '浮亏时的文字');
  assert(markText(mark('weak', -1, { gain: true })).endsWith('浮盈中，留意保本'), '浮盈时的文字');
  assert(markText(mark('repeat')) === '同向新信号 · 看跌吞没，参考 3600.00' && markText(mark('counter')).startsWith('反向新信号'), '新信号的文字');
  assert(markText(mark()) === '' && markPill(mark()) === '', '普通开单标记不受影响');
  assert([mark('repeat', 1), mark('counter'), mark('weak')].map(markPill).join() === '续多,反空,留意', '气泡文字');
  assert(markNotice(mark('weak'), 52) && !markNotice(mark('weak'), 53) && !markNotice(undefined, 9), '状态行只保留 2 根');

  const at = (T0 + 300) * 1000;
  const active = { dir: 1, t: T0 - 9000, entry: 3590, sl: 3570, tp1: 3610, tp2: 3636, hitTp1: false, breakeven: false, status: 'open', pattern: { name: '锤子线' } };
  const view = (kind, now) => tfSignalView('5m', { ok: true, observeOnly: true, active, forming: null, marks: [mark(kind)] }, now);
  for (const kind of ['repeat', 'counter', 'weak']) {
    const v = view(kind, at);
    assert(v.fresh && v.dir === 1 && v.levels.entry === '3590.00' && v.title.includes(markText(mark(kind))), kind + ' 高亮，点位仍是原持仓');
    assert(!view(kind, at + FRESH_MS).fresh, '满 10 分钟后不再高亮');
    const seen = new Map();
    isNewSignal(seen, 'k', '5m', { ok: true, marks: [{ t: T0 - 9000 }] }, at);
    assert(isNewSignal(seen, 'k', '5m', { ok: true, marks: [{ t: T0 - 9000 }, mark(kind)] }, at), kind + ' 也响一声');
  }
}

console.log('PASS pattern-alerts');
