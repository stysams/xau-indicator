// 形态开单面板「震荡区间」：用手工构造的订单核对触发、取值、破位与重新计数，以及不影响开单
import fs from 'node:fs';
import { computePatternPlan } from '../src/indicators/pattern.js';
import { RANGE_KEEP_BARS, findOrderRanges, getOrderRange, orderRangeView } from '../src/indicators/pattern-range.js';
import { state } from '../src/state.js';
import { layoutOrderRange } from '../src/view/overlays.js';
import { assert } from './_lib/assert.mjs';
import { randomWalkOHLC } from './_lib/rw.mjs';

state.mkt = 'xau';
state.tf = '1m';

// 平盘 3600，每根高低各 1 美元（ATR 为 2，破位缓冲 0.5），set 里改个别 K 线
function flat(n, set) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ t: 1780000000 + i * 60, o: 3600, h: 3601, l: 3599, c: 3600, ...((set || {})[i] || {}) });
  return out;
}
const ord = (i, exitI, dir, status) => ({ i, exitI, dir, status: status || 'sl', hitTp1: status === 'tp2' || status === 'be' });
const find = (hist, bars) => findOrderRanges(hist, bars, bars.length - 1, 0.4);

// 1. 三笔以上连续止损且多空都有才给；缺一不可
{
  const bars = flat(120, { 25: { h: 3606 }, 45: { l: 3593 }, 10: { h: 3650 }, 70: { h: 3608 } });
  const r = find([ord(20, 30, 1), ord(32, 40, 1), ord(42, 60, -1)], bars);
  assert(r.length === 1 && r[0].top === 3606 && r[0].bot === 3593, '取第一笔开仓到确认那根的最高最低，不含之前和之后');
  assert(r[0].startI === 20 && r[0].confirmI === 60 && r[0].longs === 2 && r[0].shorts === 1, '起点、确认点与多空笔数');
  assert(!find([ord(20, 30, 1), ord(32, 40, 1), ord(42, 60, 1)], bars).length, '只有一个方向止损不算');
  assert(!find([ord(20, 30, 1), ord(32, 40, -1)], bars).length, '两笔不够');
  assert(!find([ord(20, 30, 1), ord(32, 40, 1, 'be'), ord(42, 60, -1), ord(62, 70, 1)], bars).length, '中间触过 TP1 要重新数');
  assert(!find([ord(20, 30, 1), ord(32, 40, 1, 'flip'), ord(42, 60, -1), ord(62, 70, 1)], bars).length, '反手离场不算先到止损');
  assert(find([ord(20, 30, 1), ord(32, 40, 1), ord(42, 60, -1), ord(62, 70, 1), ord(72, 80, -1)], bars).length === 1, '同一段只给一次，之后不改');
}

// 2. 相隔太久不算同一段
{
  const bars = flat(400);
  assert(!find([ord(20, 30, 1), ord(32, 40, -1), ord(300, 310, 1)], bars).length, '间隔超过 240 根重新数');
}

// 3. 只认收盘破位，且要越过缓冲；破位后新开的单重新计数
{
  const hist = [ord(20, 30, 1), ord(32, 40, 1), ord(42, 60, -1)];
  assert(find(hist, flat(120, { 80: { h: 3620 } }))[0].breakI === -1, '影线越过不算破位');
  assert(find(hist, flat(120, { 80: { h: 3602, c: 3601.4 } }))[0].breakI === -1, '收盘没越过缓冲不算');
  const up = find(hist, flat(120, { 80: { h: 3603, c: 3602 } }))[0];
  assert(up.breakI === 80 && up.breakDir === 1, '收盘上破');
  const bars = flat(160, { 80: { l: 3590, c: 3591 } });
  assert(find(hist, bars)[0].breakDir === -1, '收盘下破');
  const more = hist.concat([ord(70, 82, 1), ord(90, 95, 1), ord(97, 105, -1), ord(107, 112, 1)]);
  const two = find(more, bars);
  assert(two.length === 2 && two[1].startI === 90 && two[1].confirmI === 112, '破位前开的单不计入下一段');
}

// 4. 当时能看到的结果不受后面 K 线影响
for (const seed of [3, 17, 42, 99]) {
  const bars = randomWalkOHLC({ n: 480, seed, vol: 2.4, step: 60 });
  const now = (bars[479].t + 3600) * 1000;
  const hist = computePatternPlan(bars, null, now, 'classic', { costFree: true }).history;
  const all = findOrderRanges(hist, bars, 479, 0.4);
  for (let end = 60; end < 480; end += 7) {
    const live = findOrderRanges(hist, bars.slice(0, end + 1), end, 0.4);
    const want = all.filter((r) => r.confirmI <= end);
    assert(live.length === want.length && live.every((r, i) => r.top === want[i].top && r.bot === want[i].bot &&
      r.breakI === (want[i].breakI <= end ? want[i].breakI : -1)), '不能用到后面的 K 线');
  }
}

// 5. 破位太久后不再显示；文字写明状态与仅图示；不改动传入的订单
{
  const hist = [ord(20, 30, 1), ord(32, 40, 1), ord(42, 60, -1)];
  const pack = { ok: true, history: hist };
  const before = JSON.stringify(pack);
  const set = { 80: { h: 3603, c: 3602 } };
  const live = orderRangeView(getOrderRange(flat(70), pack));
  assert(live.prices === '3599.00 – 3601.00' && live.status === '震荡中' && live.note.endsWith('确认 · 2 多 1 空止损'), '面板文字：' + JSON.stringify(live));
  assert(live.title.includes('仅图示'), '说明写明仅图示');
  assert(orderRangeView(getOrderRange(flat(120, set), pack)).status.endsWith('收盘上破'), '破位后写明方向');
  assert(getOrderRange(flat(81 + RANGE_KEEP_BARS, set), pack) && !getOrderRange(flat(82 + RANGE_KEEP_BARS, set), pack), '破位超过保留根数后隐藏');
  assert(getOrderRange(flat(70), { ok: false }) === null && getOrderRange([], pack) === null, '没有计划或 K 线时不给');
  assert(JSON.stringify(pack) === before, '不改动订单');
  state.tf = '1h';
  assert(/^\d\d-\d\d \d\d:\d\d 确认/.test(orderRangeView(getOrderRange(flat(70), pack)).note), '大周期时间带日期');
  state.tf = '1m';
}

// 6. 主图文字不出边、避开订单文字；价格轴外的边沿不画，滚出画面时不画
{
  const r = { startI: 10, confirmI: 60, breakI: -1, top: 3610, bot: 3590 };
  const xi = (i) => 10 + i * 5;
  const y = (v) => 20 + (3620 - v) / 40 * 400;
  const free = layoutOrderRange(r, xi, y, 890, 20, 420, []);
  assert(free.edges.length === 2 && free.x1 === 60 && free.x2 === 890, '未破位时画到右侧');
  assert(free.edges[0].labY < free.edges[0].y && free.edges[1].labY > free.edges[1].y, '文字放在边沿外侧');
  const block = { x1: 60, x2: 260, y1: y(3610) - 20, y2: y(3610) };
  const moved = layoutOrderRange(r, xi, y, 890, 20, 420, [block]);
  assert(moved.edges[0].labX >= block.x2, '避开已有文字');
  assert(moved.edges.every((e) => e.labX >= 10 && e.labX + e.w <= 890), '文字不出边');
  assert(layoutOrderRange({ ...r, top: 3700 }, xi, y, 890, 20, 420, []).edges.length === 1, '价格轴外的边沿不画');
  assert(layoutOrderRange({ ...r, breakI: 80 }, xi, y, 890, 20, 420, []).x2 === 410, '破位后画到破位那根');
  assert(layoutOrderRange({ ...r, breakI: 80 }, (i) => xi(i) - 900, y, 890, 20, 420, []) === null, '滚出画面不画');
}

// 7. 盘中窗口逐根滑动：形态单会重排，但给出的区间不变动、不提前消失、不事后冒出
{
  let shown = 0;
  let loose = 0;
  state.barMeta['1m'] = { asked: 360, synced: true, at: 0 };
  for (let seed = 1; seed <= 6; seed++) {
    const bars = randomWalkOHLC({ n: 1500, seed, vol: 2.4, step: 60 }).map((k) => ({ ...k, t: k.t + seed * 1e6 }));
    let prev = null;
    let old = null;
    for (let e = 360; e <= bars.length; e++) {
      const win = bars.slice(e - 360, e);
      const last = win[359].t + 60;
      const pack = computePatternPlan(win, null, last * 1000 + 1000, 'classic', { costFree: true });
      const r = getOrderRange(win, pack);
      const raw = findOrderRanges(pack.history, win, 359, 0.4).pop();
      const key = raw ? raw.top + ':' + raw.bot : '';
      if (old != null && key !== old && !(raw && raw.confirmI === 359)) loose++;
      old = key;
      if (r) shown++;
      if (e > 360) {
        const fresh = r && r.confirmT === last;
        if (r && !fresh) {
          assert(prev && r.confirmT === prev.confirmT && r.top === prev.top && r.bot === prev.bot, '不能事后冒出或变动，seed ' + seed);
          assert(prev.breakT == null || r.breakT === prev.breakT, '破位时间不能改');
        }
        if (prev && !r) assert(prev.breakT != null && last - prev.breakT > RANGE_KEEP_BARS * 60, '不能提前消失，seed ' + seed);
      }
      prev = r;
    }
  }
  assert(shown > 100 && loose > 0, '样本里应有区间，且逐窗重算确实会变动');
  delete state.barMeta['1m'];
}

// 8. 只作图示：开单、点位记录与离线回测都不能引用
for (const f of ['src/indicators/pattern.js', 'src/indicators/pattern-log.js', 'src/indicators/pattern-tf.js', 'src/ui/pattern-log.js', 'tools/pattern-backtest/lib.mjs']) {
  assert(!fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8').includes('pattern-range'), f + ' 不应引用震荡区间');
}

console.log('PASS pattern-range');
