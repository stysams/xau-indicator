import { pbClosedEnd } from '../core/bars.js';
import { pad2, px } from '../core/format.js';
import { getPatternPlan, normalizePatternMode, panelAtrMult } from '../indicators/pattern.js';
import { LOG_MAX, logId } from '../indicators/pattern-log.js';
import { NOW_HIST_MAX, NOW_MODE_LABEL, NOW_TF_LABEL, barsMatchTf, computeNowSignal, normalizeNowRecord } from '../indicators/pattern-now.js';
import { TREND_MIN_BARS } from '../indicators/pattern-trend.js';
import { barsForChart } from '../net/rest.js';
import { $, isMarketOpen, mkt, state } from '../state.js';
import { clearLogRecords, logRecords, logRowHtml, removeLogRecord } from './pattern-log.js';

const TITLE = '六项投票定方向：均线、高低点、近 20 根、力度、趋势方向、形态单方向；打平时看收盘在 EMA20 哪一侧。\n' +
  '入场取点击时的最新价，止损止盈沿用当前档位的倍数。只存点位，不计入「表现」和模拟交易。\n' +
  '不保证胜率：用黄金历史各周期随机抽 6000 个时点回看，先到 TP1 的比例为 1 分 48%、5 分 50%、15 分 52%、1 小时 51%；' +
  '扣成本后 1 分、5 分每笔为负，其中 1 分不比随机方向好。';

// 记录按品种分开存在本机，与模拟订单的存储互不相干
let store = { mkt: '', list: [] };
let view = { rec: null, mkt: '', msg: '' };
let drawnKey = '';
// 弹窗当前看哪一类：auto 为自动记录的形态信号，now 为点「当前信号」存的点位
let logView = 'auto';
let logKey = '';

const storeKey = () => 'gold-minute-pattern-now-' + state.mkt;

// 改动前用 fresh 重读一遍：同一页面可能开着多个标签，直接写缓存会盖掉别处新存的记录
function records(fresh) {
  if (!fresh && store.mkt === state.mkt) return store.list;
  let list = [];
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey()) || '[]');
    if (Array.isArray(raw)) list = raw.map(normalizeNowRecord).filter(Boolean).slice(-NOW_HIST_MAX);
  } catch (e) { /* 读不到就从空记录开始 */ }
  store = { mkt: state.mkt, list: list };
  return list;
}

function setRecords(list) {
  store = { mkt: state.mkt, list: list.slice(-NOW_HIST_MAX) };
  try {
    localStorage.setItem(storeKey(), JSON.stringify(store.list));
    return true;
  } catch (e) {
    return false;
  }
}

function stamp(ms) {
  const d = new Date(ms);
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

const sideCls = (r) => (r.dir > 0 ? 'up' : 'dn');
const sideText = (r) => (r.dir > 0 ? '做多' : '做空');

function resultHtml(r, note) {
  return '<span class="pat-now-head ' + sideCls(r) + '"><i class="pat-dot ' + sideCls(r) + '" aria-hidden="true"></i>' + sideText(r) +
    '<small>' + r.ups + ' 多 ' + r.dns + ' 空' + (r.ups === r.dns ? ' · 持平' : '') + '</small></span>' +
    '<span class="pat-now-line">入场 ' + px(r.entry) + ' | 止损 <b class="dn">' + px(r.sl) + '</b></span>' +
    '<span class="pat-now-line">TP1 <b class="up">' + px(r.tp1) + '</b> | TP2 <b class="up">' + px(r.tp2) + '</b></span>' +
    '<span class="pat-now-meta">' + stamp(r.at) + ' · ' + (note || '已存点位') + '</span>';
}

function rowHtml(r) {
  return '<tr><td>' + stamp(r.at) + '</td><td class="' + sideCls(r) + '">' + sideText(r) + '</td>' +
    '<td>' + NOW_TF_LABEL[r.tf] + ' · ' + NOW_MODE_LABEL[r.mode] + (r.atr ? ' ×' + r.atr : '') + '</td>' +
    [['入场', r.entry], ['止损', r.sl], ['TP1', r.tp1], ['TP2', r.tp2]]
      .map((x) => '<td data-k="' + x[0] + '">' + px(x[1]) + '</td>').join('') +
    '<td><button type="button" class="log-del" data-now-del="' + r.at + '" title="删除这条记录" aria-label="删除 ' + stamp(r.at) + ' 的记录">×</button></td></tr>';
}

// 休市、暂停或图上还是旧周期数据时，最新价不是现价，存下来的点位没有意义
function blockedReason(klines) {
  if (state.paused) return '已暂停，继续后再点';
  if (!isMarketOpen(state.ticker)) return '休市中，开盘后再点';
  if (!klines.length) return '还没有 K 线，稍后再点';
  if (!barsMatchTf(klines, state.tf)) return '正在切换周期，稍后再点';
  if (pbClosedEnd(klines) + 1 < TREND_MIN_BARS) return 'K 线不足 ' + TREND_MIN_BARS + ' 根';
  return '';
}

// 面板随报价频繁重绘；内容没变就不改 DOM，否则按钮会在按下和抬起之间被换掉，点击失效
export function renderNowSignal() {
  const out = $('patNow');
  if (!out) return;
  const recs = records();
  const autoN = logRecords().length;
  if ($('patLogDlg').open && logKey !== logViewKey()) renderLogDialog();
  // 换了品种、周期、档位或 ATR 倍数后，上一次的结果不再代表当前图，只留在记录里
  const mode = normalizePatternMode(state.patternMode);
  // 手动投票不经过增强档的实时过滤，不能作为该档的信号保存。
  $('btnPatternNow').hidden = mode === 'enhanced';
  if (mode === 'enhanced') view.msg = '';
  const atr = mode === 'classic' ? panelAtrMult(state.tf) : null;
  if (view.rec && (view.mkt !== state.mkt || view.rec.tf !== state.tf || view.rec.mode !== mode || view.rec.atr !== atr)) view.rec = null;
  // 拦下点击的原因解除后（恢复行情、开盘、K 线到齐）提示随之消失
  if (!view.rec && view.msg) view.msg = blockedReason(barsForChart());
  const lastAt = recs.length ? recs[recs.length - 1].at : 0;
  const key = [state.mkt, autoN, recs.length, lastAt, view.rec ? view.rec.at : 0, view.msg].join('|');
  if (key === drawnKey) return;
  drawnKey = key;

  $('patNowRow').hidden = !view.rec && !view.msg;
  out.className = 'pat-val num pat-now' + (view.rec ? '' : ' is-warn');
  out.title = TITLE;
  if (view.rec) out.innerHTML = resultHtml(view.rec, view.msg);
  else out.textContent = view.msg;
  const log = $('btnPatternLog');
  log.textContent = '记录 ' + (autoN + recs.length);
  log.title = '查看当前品种的点位记录：形态信号 ' + autoN + ' 条，自动记录并跟踪先到止损还是 TP1；当前信号 ' + recs.length + ' 条，由点击「当前信号」保存';
}

const LOG_VIEWS = {
  auto: {
    records: logRecords, row: logRowHtml, max: LOG_MAX, note: '按 K 线收盘判断先到止损还是 TP1',
    empty: '还没有记录。形态开单面板打开时，当前持有的单和之后新出的信号会自动存到这里，打开之前的历史信号不补记。',
    clear: '清空当前品种的全部形态信号记录？清空后无法恢复。',
  },
  now: {
    records: records, row: rowHtml, max: NOW_HIST_MAX, note: '不计入任何统计',
    empty: '还没有记录。点形态开单面板里的「当前信号」，点位会存到这里。',
    clear: '清空当前品种的全部「当前信号」记录？清空后无法恢复。',
  },
};

// 弹窗开着时，有新信号或出了结果才重画
function logViewKey() {
  const ids = LOG_VIEWS[logView].records().map((r) => (logView === 'auto' ? logId(r) + r.result + r.gap : r.at));
  return [state.mkt, logView].concat(ids).join('|');
}

function renderLogDialog() {
  const v = LOG_VIEWS[logView];
  const recs = v.records();
  logKey = logViewKey();
  document.querySelectorAll('button[data-log-view]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.logView === logView));
  });
  $('patLogSub').textContent = mkt().name + ' · ' + recs.length + ' 条，最多保留 ' + v.max + ' 条 · ' + v.note;
  $('btnPatternLogClear').disabled = !recs.length;
  $('patLogTable').hidden = !recs.length;
  $('patLogResHead').hidden = logView !== 'auto';
  $('patLogPtsHead').hidden = logView !== 'auto';
  $('patLogEmpty').hidden = recs.length > 0;
  $('patLogEmpty').textContent = v.empty;
  $('patLogList').innerHTML = recs.map(v.row).reverse().join('');
}

function takeNowSignal() {
  if (state.patternMode === 'enhanced') return;
  const klines = barsForChart();
  view.rec = null;
  view.msg = blockedReason(klines);
  if (view.msg) return;
  const pack = getPatternPlan(klines, state.ticker);
  const sig = computeNowSignal(klines, pbClosedEnd(klines), pack, state.ticker && state.ticker.last, state.tf);
  const rec = normalizeNowRecord({ ...sig, at: Date.now(), tf: state.tf, mode: state.patternMode, atr: pack.atrMult });
  view.rec = rec;
  view.mkt = state.mkt;
  view.msg = setRecords(records(true).concat(rec)) ? '' : '未能存到本机';
}

// onResize：结果行出现或收起后调用，让面板重新对齐
export function bindNowSignal(onResize) {
  const dlg = $('patLogDlg');
  const refreshLog = () => {
    renderNowSignal();
    renderLogDialog();
  };
  $('btnPatternNow').addEventListener('click', () => {
    takeNowSignal();
    renderNowSignal();
    onResize();
  });
  $('btnPatternNowHide').addEventListener('click', () => {
    view.rec = null;
    view.msg = '';
    renderNowSignal();
    onResize();
  });
  $('btnPatternLog').addEventListener('click', () => {
    records(true);
    logRecords(true);
    refreshLog();
    dlg.showModal();
  });
  $('btnPatternLogClose').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  document.querySelectorAll('button[data-log-view]').forEach((b) => {
    b.addEventListener('click', () => {
      logView = b.dataset.logView;
      renderLogDialog();
    });
  });
  $('btnPatternLogClear').addEventListener('click', () => {
    if (!window.confirm(LOG_VIEWS[logView].clear)) return;
    if (logView === 'auto') clearLogRecords();
    else {
      setRecords([]);
      view.rec = null;
    }
    refreshLog();
    $('btnPatternLogClose').focus();
  });
  $('patLogList').addEventListener('click', (e) => {
    const btn = e.target.closest('.log-del');
    if (!btn) return;
    const row = btn.closest('tr').rowIndex - 1;
    if (btn.dataset.logDel) removeLogRecord(btn.dataset.logDel);
    else {
      const at = Number(btn.dataset.nowDel);
      setRecords(records(true).filter((r) => r.at !== at));
      if (view.rec && view.rec.at === at) view.rec = null;
    }
    refreshLog();
    // 整表重画后焦点会丢，移到补上来的那一行，方便连续删除
    const left = $('patLogList').querySelectorAll('.log-del');
    (left[Math.min(row, left.length - 1)] || $('btnPatternLogClose')).focus();
  });
}
