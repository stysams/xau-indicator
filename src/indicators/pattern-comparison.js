import { BE_CUSHION_ATR, stepOrder, tradeR } from './pattern.js';

// 逐笔对照只评价候选本身。两组都允许时间重叠，均不因后续反向信号提前平仓。
const PREFIX = 'gold-minute-pattern-comparison-v1-xau-1m-';
const LIMIT = 500;
const GROUPS = ['pass', 'calendar', 'news', 'trend', 'cost', 'dxy'];
const rows = new Map();
const dirty = new Set();
let reload = true;
let cache;

// 各笔独立保存，标签页之间不会因覆盖整张表丢失另一笔记录。
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('storage', (event) => {
    if (event.key == null || event.key.startsWith(PREFIX)) reload = true;
  });
}

const positive = (x) => Number.isFinite(x) && x > 0;
const timestamp = (t) => Number.isSafeInteger(t) && t >= 0 && t < 1e11;

// 仅存推进和复算净 R 所需的字段。不能信任存储中的胜负、净收益或滚动窗口下标。
function normalize(raw) {
  if (!raw || !GROUPS.includes(raw.group)) return null;
  const { t, dir, entry, origSl, tp1, tp2, atr, costPx, group, nextT, hitTp1, exitPx } = raw;
  if (!timestamp(t) || !timestamp(nextT) || nextT <= t || (nextT - t) % 60 !== 0 ||
      ![1, -1].includes(dir) || ![entry, origSl, tp1, tp2, atr, costPx].every(positive) ||
      dir * (entry - origSl) <= 0 || dir * (tp1 - entry) <= 0 || dir * (tp2 - tp1) <= 0 ||
      typeof hitTp1 !== 'boolean' || (exitPx !== null && !positive(exitPx)) ||
      ((hitTp1 || exitPx !== null) && nextT < t + 120)) return null;
  const reason = typeof raw.reason === 'string' ? raw.reason.replace(/[<>&"']/g, '').slice(0, 100) : '';
  const row = { t, dir, entry, origSl, tp1, tp2, atr, costPx, group, reason, nextT, hitTp1, exitPx };
  if (typeof raw.patternName === 'string') row.patternName = raw.patternName.slice(0, 40);
  return exitPx === null || Number.isFinite(tradeR(row, costPx)) ? row : null;
}

function readRow(key) {
  const text = localStorage.getItem(key);
  if (!text) return null;
  try {
    const row = normalize(JSON.parse(text));
    return row && key === PREFIX + row.t ? row : null;
  } catch { return null; }
}

function storedRows() {
  const stored = new Map();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const row = readRow(key);
    if (row) stored.set(row.t, row);
  }
  for (const t of dirty) {
    if (rows.has(t)) stored.set(t, rows.get(t));
    else stored.delete(t);
  }
  return stored;
}

function restore() {
  const stored = storedRows();
  rows.clear();
  for (const [t, row] of stored) rows.set(t, row);
  reload = false;
}

function persist() {
  // 先淘汰超出上限的旧记录，避免存储接近配额时连新记录也无法写入。
  for (const t of dirty) {
    if (rows.has(t)) continue;
    localStorage.removeItem(PREFIX + t);
    dirty.delete(t);
  }
  for (const t of dirty) {
    const key = PREFIX + t;
    const row = rows.get(t);
    // 写前再读：另一标签页可能先确认了不同报价，或已推进到更新的收盘时刻。
    const other = readRow(key);
    if (other && (other.nextT >= row.nextT || other.exitPx !== null ||
        ['group', 'dir', 'entry', 'origSl', 'tp1', 'tp2', 'atr', 'costPx'].some((k) => other[k] !== row[k]))) {
      rows.set(t, other);
    } else {
      localStorage.setItem(key, JSON.stringify(row));
    }
    dirty.delete(t);
  }
}

function advance(row, byTime) {
  const order = {
    ...row, breakeven: row.hitTp1,
    sl: row.hitTp1 ? row.entry + row.dir * row.atr * BE_CUSHION_ATR : row.origSl,
  };
  // 只接受恰好接续的已收盘一分钟线。中途断档时保留游标，等完整数据补齐。
  while (byTime.has(order.nextT)) {
    const bar = byTime.get(order.nextT);
    if (![bar.o, bar.h, bar.l, bar.c].every(positive) ||
        bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c)) break;
    order.nextT += 60;
    if (stepOrder(order, bar, (bar.t - row.t) / 60, row.atr * BE_CUSHION_ATR)) break;
  }
  if (order.nextT === row.nextT) return;
  row.hitTp1 = order.hitTp1;
  row.exitPx = order.exitPx;
  row.nextT = order.nextT;
  dirty.add(row.t);
}

function summarize(last, saved) {
  const empty = () => ({ total: 0, wins: 0, avgR: null, winRate: null });
  const groups = Object.fromEntries(GROUPS.map((g) => [g, empty()]));
  const blocked = empty();
  let pending = 0, missing = 0;
  for (const row of rows.values()) {
    if (row.exitPx === null) {
      if (row.nextT <= last) missing++;
      else pending++;
      continue;
    }
    const r = tradeR(row, row.costPx);
    const add = (stats) => {
      stats.total++;
      if (r > 0) stats.wins++;
      stats.avgR = (stats.avgR ?? 0) + r;
    };
    add(groups[row.group]);
    if (row.group !== 'pass') add(blocked);
  }
  for (const stats of [...Object.values(groups), blocked]) {
    if (!stats.total) continue;
    stats.avgR /= stats.total;
    stats.winRate = stats.wins / stats.total;
  }
  const recent = [...rows.values()].sort((a, b) => b.t - a.t).slice(0, 8).map((row) => ({
    t: row.t, dir: row.dir, group: row.group, reason: row.reason, entry: row.entry,
    net: row.exitPx === null ? null : tradeR(row, row.costPx),
    missing: row.exitPx === null && row.nextT <= last,
  }));
  return { pass: groups.pass, blocked, groups, pending, missing, total: rows.size, saved, recent };
}

export function updateComparison(bars, end, sample) {
  const last = bars?.[end]?.t ?? -1;
  const first = bars?.[0]?.t;
  const order = sample?.order;
  const fresh = !!order?.snapshot && order.t <= last && !rows.has(order.t);
  // 同一根的报价、图表和悬停重绘无需反复读写存储或重算历史。
  if (!reload && !fresh && cache && cache.first === first && cache.last === last && cache.end === end) {
    return cache.stats;
  }
  let saved = true;
  try { if (reload || !cache?.stats.saved) restore(); } catch { saved = false; reload = false; }
  if (fresh && !rows.has(order.t)) {
    const row = normalize({ ...order, patternName: order.pattern?.name, group: sample.group, reason: sample.reason, costPx: order.snapshot.costPx,
      nextT: order.t + 60, hitTp1: false, exitPx: null });
    if (row) {
      rows.set(row.t, row);
      dirty.add(row.t);
    }
  }
  if (rows.size > LIMIT) {
    for (const t of [...rows.keys()].sort((a, b) => b - a).slice(LIMIT)) {
      rows.delete(t);
      dirty.add(t);
    }
  }
  let byTime;
  for (const row of rows.values()) {
    if (row.exitPx !== null || row.nextT > last) continue;
    byTime ??= new Map(bars.slice(0, end + 1).map((b) => [b.t, b]));
    advance(row, byTime);
  }
  try { if (saved) persist(); } catch { saved = false; }
  const stats = summarize(last, saved);
  cache = { first, last, end, stats };
  return stats;
}

// 研究面板只读已留存的候选，不能用空行情推进游标、回补历史或重置活动持仓。
export function comparisonSnapshot() {
  let saved = cache?.stats.saved ?? true;
  let view = rows;
  if (reload) {
    // 不消费实时面板的跨标签页刷新标记。即使行情没有前进，它仍需合并新记录。
    try { view = storedRows(); } catch { saved = false; }
  }
  return {
    saved,
    rows: [...view.values()].sort((a, b) => a.t - b.t).slice(-LIMIT).map((r) => ({
      open: r.t + 60, close: r.exitPx === null ? null : r.nextT,
      dir: r.dir, entry: r.entry, exit: r.exitPx, pattern: r.patternName || '未记录形态',
      cost: r.costPx, group: r.group, reason: r.reason,
      net: r.exitPx === null ? null : tradeR(r, r.costPx),
      missing: r.exitPx === null && r.nextT <= (cache?.last ?? -1),
    })),
  };
}
