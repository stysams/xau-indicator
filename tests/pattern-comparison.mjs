import assert from 'node:assert/strict';

const data = new Map();
const listeners = [];
let reads = 0, writes = 0, refuse = false;
globalThis.window = { addEventListener(name, fn) { if (name === 'storage') listeners.push(fn); } };
globalThis.localStorage = {
  get length() { return data.size; },
  key(i) { return [...data.keys()][i]; },
  getItem(key) { reads++; return data.get(key) ?? null; },
  setItem(key, value) {
    if (refuse) throw new Error('存储不可用');
    writes++;
    data.set(key, value);
  },
  removeItem(key) { data.delete(key); },
};
const tab = async (name) => (await import('../src/indicators/pattern-comparison.js?' + name)).updateComparison;
const notify = (key) => listeners.forEach((fn) => fn({ key }));
const update = await tab('first');
const base = 1800000000;
const bar = (i, h = 101, l = 99, o = 100, c = 100) => ({ t: base + 60 * i, o, h, l, c });
const sample = (i, group = 'pass', dir = 1, costPx = 0.25) => ({
  group, reason: group === 'pass' ? '' : '过滤原因',
  order: { t: base + 60 * i, dir, entry: 100, atr: 2, origSl: 100 - dir * 4, tp1: 100 + dir * 4,
    tp2: 100 + dir * 8, snapshot: { costPx } },
});
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-10, [x, y].join(' / '));
const signal = sample(0);
const original = structuredClone(signal);
const bars = [bar(0, 111, 88), bar(1, 105), bar(2, 109, 101, 102, 108)];
const first = update(bars, 0, signal);
assert.equal(first.total, 1);
assert.equal(first.saved, true);
assert.equal(first.pending, 1, '入场根和未收盘的下一根都不参与结算');
assert.equal(first.pass.winRate, null);
assert.equal(first.pass.avgR, null);
const oldCalls = [reads, writes];
for (let i = 0; i < 20; i++) assert.strictEqual(update(bars, 0, sample(0, 'trend')), first);
assert.deepEqual([reads, writes], oldCalls, '同一分钟重绘不重复读写，不改变组别');
assert.equal(update(bars, 1, sample(1, 'dxy', -1, 0.5)).pending, 2, '第一目标只平半仓，接受同时跟踪的反向候选');
const reload = await tab('reload');
const settled = reload(bars, 2, null);
assert.equal(settled.pass.total, 1);
assert.equal(settled.pass.wins, 1);
near(settled.pass.avgR, 1.5 - 0.25 / 4);
assert.equal(settled.blocked.total, 1);
assert.equal(settled.blocked.winRate, 0);
assert.deepEqual(settled.recent.map((row) => row.group), ['dxy', 'pass']);
near(settled.recent[0].net, settled.blocked.avgR);
near(settled.groups.dxy.avgR, -1 - 0.5 / 4);
assert.deepEqual(signal, original, '不修改真实策略的持仓');

// 旧标签页的落后进度不覆盖新标签页已结案的订单。
notify([...data.keys()][0]);
assert.deepEqual(update(bars, 1, signal), settled);
const next = [bar(3), bar(4, 105), bar(5, 102, 99, 101), bar(6, 108, 96), bar(7, 111, 105, 107, 106)];
assert.equal(update(next, 0, sample(3, 'cost')).pending, 1);
assert.equal(update(next, 1, null).pending, 1);
const reloaded = await tab('half');
const be = reloaded(next, 2, sample(5, 'trend'));
near(be.groups.cost.avgR, 0.5 + 0.5 * 0.1 / 4 - 0.25 / 4);
const both = reloaded(next, 3, sample(6, 'news', -1));
near(both.groups.trend.avgR, -1 - 0.25 / 4);
const gap = reloaded(next, 4, sample(7, 'calendar'));
near(gap.groups.news.avgR, -7 / 4 - 0.25 / 4);
assert.equal(gap.blocked.total, 4);
assert.equal(gap.blocked.wins, 1);
assert.equal(gap.blocked.winRate, 0.25);
assert.equal(gap.pending, 1);
const missing = reloaded([bar(9, 110)], 0, null);
assert.equal(missing.missing, 1, '一分钟断档不猜先后');
assert.equal(missing.pending, 0);
assert.equal(missing.recent[0].missing, true);
const repaired = reloaded([bar(8), bar(9, 110)], 1, null);
assert.equal(repaired.missing, 0);
assert.equal(repaired.groups.calendar.wins, 1);
assert.equal(repaired.total, repaired.pass.total + repaired.blocked.total);

const bad = sample(10);
delete bad.order.snapshot;
assert.equal(reloaded([bar(10)], 0, sample(11)).total, 6, '不能提前统计尚未收盘的候选');
assert.equal(reloaded([bar(10)], 0, bad).total, 6);
assert.equal(reloaded([bar(10)], 0, sample(10, 'constructor')).total, 6);
assert.equal(reloaded([bar(10)], 0, sample(10, 'pass', 1, NaN)).total, 6);
const [key, saved] = [...data.entries()][0];
data.set(key + 'a', '{');
data.set(key + 'b', saved);
data.set('other-app', saved);
data.set(key, JSON.stringify({ ...JSON.parse(saved), dir: 0 }));
const invalid = await tab('invalid');
assert.equal(invalid([bar(11)], 0, null).total, 5, '校验存储中的字段与记录标识，忽略非法记录');
data.clear();
const limited = await tab('limited');
refuse = true;
const memory = limited([bar(12)], 0, sample(12));
assert.equal(memory.saved, false);
assert.equal(memory.pending, 1);
refuse = false;
assert.equal(limited([bar(13, 109)], 0, null).pass.wins, 1, '写入失败时可在内存继续结算');
assert.equal(data.size, 1);
for (let i = 14; i <= 514; i++) limited([bar(i, 110)], 0, sample(i));
assert.equal(data.size, 500, '只保留最近五百笔');
assert.equal(limited([bar(514)], 0, null).recent.length, 8);
assert.equal((await tab('limitCheck'))([bar(515, 110)], 0, null).pass.total, 500);
data.clear();
const observer = await import('../src/indicators/pattern-comparison.js?research');
assert.equal(observer.updateComparison([bar(520)], 0, null).total, 0);
const received = sample(520);
received.order.pattern = { name: '测试形态' };
(await tab('remote'))([bar(520)], 0, received);
notify(null);
const beforeSnapshot = writes;
const snapshot = observer.comparisonSnapshot();
assert.equal(snapshot.rows[0].pattern, '测试形态');
assert.equal(snapshot.rows[0].net, null);
assert.equal(writes, beforeSnapshot, '研究视图不写入候选');
assert.equal(observer.updateComparison([bar(520)], 0, null).total, 1, '读取研究快照不能消费实时面板的存储刷新');
console.log('PASS pattern-comparison');
