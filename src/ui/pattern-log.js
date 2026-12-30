import { tfSpanMs } from '../core/bars.js';
import { fmtHm, fmtHms, fmtMd, px } from '../core/format.js';
import { LOG_MAX, logCutoff, logId, logPoints, makeLogRecord, normalizeLogRecord, ordersToLog, settleLogRecord } from '../indicators/pattern-log.js';
import { NOW_MODE_LABEL, NOW_TF_LABEL, barsMatchTf } from '../indicators/pattern-now.js';
import { state } from '../state.js';

// 形态信号的点位记录，按品种分开存在本机，与「当前信号」的手动记录分开放
let store = { mkt: '', list: [] };
// 各「品种:周期:档位」看到哪一根了。只放内存：重新打开页面算重新开始，关闭期间的信号不补记
const seen = new Map();

const storeKey = () => 'gold-minute-pattern-log-' + state.mkt;

// fresh 为真时重读：可能同时开着多个标签，直接写缓存会盖掉别处新存的记录
export function logRecords(fresh) {
  if (!fresh && store.mkt === state.mkt) return store.list;
  let list = [];
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey()) || '[]');
    if (Array.isArray(raw)) list = raw.map(normalizeLogRecord).filter(Boolean).slice(-LOG_MAX);
  } catch (e) { /* 读不到就从空记录开始 */ }
  store = { mkt: state.mkt, list: list };
  return list;
}

function save(list) {
  store = { mkt: state.mkt, list: list.slice(-LOG_MAX) };
  try { localStorage.setItem(storeKey(), JSON.stringify(store.list)); } catch (e) { /* 存不下时本次打开期间仍可查看 */ }
}

export function removeLogRecord(id) {
  save(logRecords(true).filter((r) => logId(r) !== id));
}

export function clearLogRecords() {
  save([]);
}

const synced = (tf) => !!(state.barMeta[tf] && state.barMeta[tf].synced);

// 断过档还没补齐的周期不能用来判断，否则会漏掉中间触到的点位。
// 常驻的几个周期没到齐时返回 null，免得有细的不用、先拿粗的下结论
function settleSources() {
  if (!['1m', '5m', '15m', '1h'].every(synced)) return null;
  const out = {};
  Object.keys(state.mtf).filter(synced).forEach((tf) => { out[tf] = state.mtf[tf]; });
  if (state.tf === '10s') {
    if (!barsMatchTf(state.klines, '10s')) return null;
    out['10s'] = state.klines;
  }
  return out;
}

// 还有单没结束的周期，加载多周期时要带上
export function openLogTfs() {
  return [...new Set(logRecords().filter((r) => !r.result && r.tf !== '10s').map((r) => r.tf))];
}

// 面板关着也照常判断已记下的单
export function settlePatternLog() {
  if (state.paused || !logRecords().some((r) => !r.result)) return;
  const src = settleSources();
  if (!src) return;
  const step = (list) => list.map((r) => settleLogRecord(r, src));
  const changed = (r, i) => {
    const old = store.list[i];
    return r.nextT !== old.nextT || r.result !== old.result || r.gap !== old.gap;
  };
  if (step(store.list).some(changed)) save(step(logRecords(true)));
}

// 面板每次算出计划后调用；换周期途中、断档未补齐时先不记
export function recordPatternSignals(klines, pack) {
  if (state.paused || !pack || !pack.ok || pack.h1Ready === false || !barsMatchTf(klines, state.tf)) return;
  if (state.tf !== '10s' && !synced(state.tf)) return;
  const key = [state.mkt, state.tf, pack.mode].join(':');
  const since = seen.has(key) ? seen.get(key) : null;
  const cut = logCutoff(klines);
  if (since != null && cut <= since) return;
  // 收盘后的首个双边报价可能迟到。等快照齐全再推进记录游标，只接收刚收盘的这一根。
  const enhanced = pack.mode === 'enhanced';
  if (enhanced && (!pack.active?.snapshot || pack.active.t !== cut)) return;
  seen.set(key, cut);
  const orders = enhanced ? [pack.active] : ordersToLog(pack, klines, since);
  const recs = orders.map((o) => makeLogRecord(o, pack, state.tf)).filter(Boolean);
  if (!recs.length) return;
  const list = logRecords(true);
  const have = new Set(list.map(logId));
  const add = recs.filter((r) => !have.has(logId(r)));
  if (!add.length) return;
  save(list.concat(add));
  settlePatternLog();
}

const RESULT = {
  tp1: { text: 'TP1', cls: 'up', title: '先触到 TP1。时间为触到那根 K 线的收盘时刻' },
  sl: { text: '止损', cls: 'dn', title: '先触到止损；同一根 K 线内两边都触到时按止损计。时间为触到那根 K 线的收盘时刻' },
  open: { text: '进行中', cls: 'is-open', title: '止损和 TP1 都还没触到' },
  gap: { text: '未跟踪到', cls: 'is-open', title: '页面关闭或断线太久，已加载的 K 线分不清先到哪一边' },
};

const PTS_TITLE = '入场到先触及的 TP1 或止损的价差，盈利为正、止损为负。未扣点差成本，也不算 TP1 之后余仓的盈亏';

const stamp = (sec, tf) => fmtMd(sec) + ' ' + (tf === '10s' ? fmtHms(sec) : fmtHm(sec));

function snapshotField(label, value) {
  if (typeof value !== 'string' || !value) return '';
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return '\n' + label + ' ' + value.replace(/[&<>"']/g, (c) => entities[c]);
}

function snapshotTitle(s) {
  if (!s || ![s.bid, s.ask, s.costPx, s.bookAt].every(Number.isFinite)) return '';
  const dxy = s.dxyVote === 1 ? '偏多' : s.dxyVote === -1 ? '偏空' : '中性';
  const time = Number.isFinite(s.bookReceivedAt) ? '接收时间 ' + stamp(s.bookReceivedAt / 1000, '10s') : '报价时间 ' + stamp(s.bookAt / 1000, '10s');
  return ' title="' + time + '（本地时间）\n买价 ' + px(s.bid) +
    ' · 卖价 ' + px(s.ask) + '\n估算往返成本 ' + px(s.costPx) + ' · 美元指数判断黄金' + dxy +
    snapshotField('行情环境', s.regime) + snapshotField('历史评分', s.quality) + snapshotField('新闻风险', s.news) + '"';
}

export function logRowHtml(r) {
  const at = stamp(r.t + tfSpanMs(r.tf) / 1000, r.tf);
  const side = r.dir > 0 ? (r.observe ? '偏多' : '做多') : (r.observe ? '偏空' : '做空');
  const res = RESULT[r.result || (r.gap ? 'gap' : 'open')];
  const pts = logPoints(r);
  return '<tr' + snapshotTitle(r.snapshot) + '><td title="' + stamp(r.t, r.tf) + ' 开盘的 K 线，收盘时确认">' + at + '</td>' +
    '<td class="' + (r.dir > 0 ? 'up' : 'dn') + '"' + (r.observe ? ' title="该信号仅供观察"' : '') + '>' + side + '</td>' +
    '<td>' + NOW_TF_LABEL[r.tf] + ' · ' + NOW_MODE_LABEL[r.mode] + (r.atr ? ' ×' + r.atr : '') + '<small>' + r.name + '</small></td>' +
    [['入场', r.entry], ['止损', r.sl], ['TP1', r.tp1], ['TP2', r.tp2]]
      .map((x) => '<td data-k="' + x[0] + '">' + px(x[1]) + '</td>').join('') +
    '<td class="log-res ' + res.cls + '" data-k="结果" title="' + res.title + '">' + res.text +
      (r.doneT ? '<small>' + stamp(r.doneT, r.tf) + '</small>' : '') + '</td>' +
    '<td class="log-pts' + (pts == null ? '' : (pts > 0 ? ' up' : ' dn')) + '" data-k="盈利/止损" title="' + PTS_TITLE + '">' +
      (pts == null ? '--' : (pts > 0 ? '+' : '') + px(pts)) + '</td>' +
    '<td><button type="button" class="log-del" data-log-del="' + logId(r) + '" title="删除这条记录" aria-label="删除 ' + at + ' 的记录">×</button></td></tr>';
}
