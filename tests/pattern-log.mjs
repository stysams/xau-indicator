// 形态信号点位记录：不补记历史、点位取开仓时的、止损 / TP1 先后与形态计划一致、断档时不乱判
import { computePatternPlan } from '../src/indicators/pattern.js';
import { logId, logPoints, makeLogRecord, normalizeLogRecord, ordersToLog, settleLogRecord } from '../src/indicators/pattern-log.js';
import { state } from '../src/state.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';
state.tf = '1m';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 逐根推进：窗口 180 根，末根为正在走的那根，跟页面看到的一致
function replay(all, from, onStep) {
  let since = null;
  for (let n = from; n <= all.length; n++) {
    const kl = all.slice(Math.max(0, n - 180), n);
    const pack = computePatternPlan(kl, null, kl.at(-1).t * 1000 + 1000, 'classic', { costFree: true });
    const got = ordersToLog(pack, kl, since);
    onStep({ kl, pack, got, since, first: since == null });
    since = kl.at(-2).t;
  }
}

// 1. 开始时只取当前单；之后只取新确认的信号，历史单与窗口滑动重排出来的旧单都不取
{
  let fresh = 0;
  let current = 0;
  let skipped = 0;
  for (let seed = 1; seed <= 12; seed++) {
    replay(randomWalkOHLC({ n: 420, seed, vol: 2, step: 60 }), 200, ({ kl, pack, got, since, first }) => {
      if (first) {
        assert(got.length <= 1 && (!got.length || got[0] === pack.active), '开始记录时只取当前持有的单');
        current += got.length;
        skipped += pack.history.length;
        return;
      }
      assert(got.every((o) => o.t > since && o.t <= kl.at(-2).t), '只取上次之后、已收盘 K 线上的信号');
      fresh += got.length;
    });
  }
  assert(current > 0 && fresh > 20 && skipped > 20, '样本应同时覆盖当前单、新信号和被忽略的历史单：' + [current, fresh, skipped]);
}

// 2. 末根的信号等下一根出现才记，且不会漏
{
  const kl = randomWalkOHLC({ n: 30, seed: 3, vol: 2, step: 60 });
  const last = { t: kl[29].t, dir: 1 };
  const pack = { ok: true, active: last, history: [] };
  assert(ordersToLog(pack, kl, null).length === 0 && ordersToLog(pack, kl, kl[27].t).length === 0, '末根的信号先不记');
  const next = kl.concat({ ...kl[29], t: kl[29].t + 60 });
  assert(ordersToLog(pack, next, kl[28].t)[0] === last, '下一根出现后记下');
  assert(ordersToLog({ ...pack, h1Ready: false }, next, null).length === 0, '日线未就绪不记');
  assert(ordersToLog({ ...pack, ok: false }, next, null).length === 0 && ordersToLog(pack, [], null).length === 0, '计划无效不记');
}

// 3. 结果与形态计划自身的结算一致，逐根判断和一次判断相同
{
  const seen = { sl: 0, tp1: 0, open: 0 };
  for (const tf of ['1m', '15m']) {
    state.tf = tf;
    const step = tf === '1m' ? 60 : 900;
    for (let seed = 1; seed <= 20; seed++) {
      const kl = randomWalkOHLC({ n: 400, seed, vol: 2, step });
      const pack = computePatternPlan(kl, null, kl.at(-1).t * 1000 + 1000, 'classic', { costFree: true });
      for (const o of pack.history.concat(pack.active || [])) {
        const rec = makeLogRecord(o, pack, tf);
        assert(rec && rec.sl === o.origSl && rec.entry === o.entry && rec.tp1 === o.tp1 && rec.tp2 === o.tp2, '点位应为开仓时的');
        const r = settleLogRecord(rec, { [tf]: kl });
        const want = o.hitTp1 ? 'tp1' : (o.status === 'sl' ? 'sl' : '');
        assert(r.result === want && !r.gap, '结果应与计划一致：' + [tf, seed, r.result, want, o.status]);
        if (want) assert(r.doneT === kl[o.hitTp1 ? o.hitTp1I : o.exitI].t + step, '时间应为触到那根的收盘');
        seen[want || 'open']++;
        let walk = rec;
        for (let n = o.i + 2; n <= kl.length; n++) walk = settleLogRecord(walk, { [tf]: kl.slice(Math.max(0, n - 180), n) });
        assert(same(walk, r), '逐根推进与一次判断应相同');
      }
    }
  }
  assert(seen.sl > 20 && seen.tp1 > 20 && seen.open > 0, '三种结果都应出现：' + JSON.stringify(seen));
}

// 4. 手工构造：两边同根触到按止损、空单镜像、正在走的那根不算
const bar = (t, h, l) => ({ t, o: 100, h, l, c: 100 });
const base = { t: 0, tf: '1m', mode: 'classic', dir: 1, name: '测试', entry: 100, sl: 98, tp1: 102, tp2: 104, nextT: 60 };
const long = normalizeLogRecord(base);
const short = normalizeLogRecord({ ...base, dir: -1, sl: 102, tp1: 98, tp2: 96 });
{
  const kl = [bar(0, 103, 97), bar(60, 101, 99), bar(120, 103, 97), bar(180, 101, 99)];
  assert(settleLogRecord(long, { '1m': kl }).result === 'sl' && settleLogRecord(short, { '1m': kl }).result === 'sl', '同根两边都触到按止损');
  const up = [bar(0, 101, 99), bar(60, 102, 99), bar(120, 101, 90)];
  assert(settleLogRecord(long, { '1m': up }).result === 'tp1' && settleLogRecord(short, { '1m': up }).result === 'sl', '多空方向');
  const live = settleLogRecord(long, { '1m': [bar(0, 103, 97), bar(60, 101, 99), bar(120, 103, 97)] });
  assert(live.result === '' && live.nextT === 120, '信号根本身与正在走的那根不参与判断');
  const done = settleLogRecord(long, { '1m': up });
  assert(settleLogRecord(done, { '1m': kl }) === done, '出了结果不再改');
}

// 5. 页面关了一段时间：本周期够不到时用大周期接上；横跨的那根触到点位则不下结论
{
  const late = [bar(3600, 101, 99), bar(3660, 101, 97), bar(3720, 101, 99)];
  const m5 = (h0, hits) => Array.from({ length: 13 }, (_, i) => bar(i * 300, i === 0 ? h0 : (i === hits ? 103 : 101), 99));
  assert(settleLogRecord(long, { '1m': late }).gap === true, '没有能覆盖的数据时标未跟踪到');
  assert(settleLogRecord(long, { '1m': late, '5m': m5(101, 6) }).result === 'tp1', '用 5 分线接上，先到 TP1');
  const back = settleLogRecord(long, { '1m': late, '5m': m5(101, -1) });
  assert(back.result === 'sl' && back.doneT === 3720 && !back.gap, '5 分线没触到，再由 1 分线判到止损');
  const vague = settleLogRecord(long, { '1m': late, '5m': m5(103, -1) });
  assert(vague.gap && !vague.result && vague.nextT === 60, '横跨信号时刻的 5 分线触到点位，分不清先后');
  assert(settleLogRecord(vague, { '1m': [bar(0, 101, 99), bar(60, 103, 99), bar(120, 101, 99)] }).result === 'tp1', '之后有更细的数据可以补判');
  assert(settleLogRecord(long, { '5m': m5(101, 6) }) === long, '本周期还没加载时先等');
  assert(settleLogRecord({ ...long, tf: '10s', nextT: 10 }, { '1m': [bar(0, 101, 99), bar(60, 103, 99), bar(120, 101, 99)] }).result === 'tp1', '10 秒线由 1 分线接着判');
}

// 6. 本机记录校验
{
  assert(same(normalizeLogRecord(JSON.parse(JSON.stringify(long))), long), '存取后不变');
  assert(logId(long) === '1m:classic:0:1' && normalizeLogRecord({ ...base, name: '<b>"x' }).name === 'bx', '名称去掉标记字符');
  for (const bad of [null, 'x', { ...base, dir: 0 }, { ...base, sl: null }, { ...base, tf: 'constructor' }, { ...base, mode: 'zzz' }, { ...base, nextT: '60' }]) {
    assert(normalizeLogRecord(bad) === null, '不合格记录应丢弃：' + JSON.stringify(bad));
  }
  assert(normalizeLogRecord({ ...base, result: 'win', doneT: 1 }).result === '' && normalizeLogRecord({ ...base, result: 'sl' }).result === '', '结果不合格按未结束处理');
}

// 7. 盈利 / 止损的价差：正负随结果，不随多空方向；没出结果不给数
{
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const done = (r, result) => ({ ...r, result, doneT: 120 });
  assert(near(logPoints(done(long, 'tp1')), 2) && near(logPoints(done(long, 'sl')), -2), '多单');
  assert(near(logPoints(done(short, 'tp1')), 2) && near(logPoints(done(short, 'sl')), -2), '空单');
  assert(logPoints(long) === null && logPoints({ ...long, gap: true }) === null, '进行中和未跟踪到不给数');
  assert(near(logPoints({ ...done(long, 'tp1'), entry: 100.004, tp1: 102.006 }), 2.01), '按显示的价位相减');
}

console.log('PASS pattern-log');
