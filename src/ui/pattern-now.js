import { pbClosedEnd } from '../core/bars.js';
import { pad2, px } from '../core/format.js';
import { getPatternPlan, normalizePatternMode, panelAtrMult } from '../indicators/pattern.js';
import { NOW_HIST_MAX, NOW_TF_LABEL, barsMatchTf, computeNowSignal, normalizeNowRecord } from '../indicators/pattern-now.js';
import { TREND_MIN_BARS } from '../indicators/pattern-trend.js';
import { barsForChart } from '../net/rest.js';
import { $, isMarketOpen, mkt, state } from '../state.js';

const MODE_LABEL = { classic: '经典', safe: '防追顶', strict: '稳健', xaudz: 'xaudz' };
const HINT = '点左侧按钮，按当前盘面给出多空方向';
const TITLE = '六项投票定方向：均线、高低点、近 20 根、力度、趋势方向、形态单方向；打平时看收盘在 EMA20 哪一侧。\n' +
  '入场取点击时的最新价，止损止盈沿用当前档位的倍数。只存点位，不计入近端期望、近端胜率和模拟交易。\n' +
  '不保证胜率：用黄金历史各周期随机抽 6000 个时点回看，先到 TP1 的比例为 1 分 48%、5 分 50%、15 分 52%、1 小时 51%；' +
  '扣成本后 1 分、5 分每笔为负，其中 1 分不比随机方向好。';

// 记录按品种分开存在本机，与模拟订单的存储互不相干
let store = { mkt: '', list: [] };
let view = { rec: null, mkt: '', msg: '' };
let drawnKey = '';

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
    '<td>' + NOW_TF_LABEL[r.tf] + ' · ' + MODE_LABEL[r.mode] + (r.atr ? ' ×' + r.atr : '') + '</td>' +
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
  // 换了品种、周期、档位或 ATR 倍数后，上一次的结果不再代表当前图，只留在记录里
  const mode = normalizePatternMode(state.patternMode);
  const atr = mode === 'classic' ? panelAtrMult(state.tf) : null;
  if (view.rec && (view.mkt !== state.mkt || view.rec.tf !== state.tf || view.rec.mode !== mode || view.rec.atr !== atr)) view.rec = null;
  // 拦下点击的原因解除后（恢复行情、开盘、K 线到齐）提示随之消失
  if (!view.rec && view.msg) view.msg = blockedReason(barsForChart());
  const lastAt = recs.length ? recs[recs.length - 1].at : 0;
  const key = [state.mkt, recs.length, lastAt, view.rec ? view.rec.at : 0, view.msg].join('|');
  if (key === drawnKey) return;
  drawnKey = key;

  out.className = 'pat-val num pat-now' + (view.rec ? '' : (view.msg ? ' is-warn' : ' is-muted'));
  out.title = TITLE;
  if (view.rec) out.innerHTML = resultHtml(view.rec, view.msg);
  else out.textContent = view.msg || HINT;
  $('patLogCount').textContent = recs.length + ' 条';
}

function renderLogDialog() {
  const recs = records();
  $('patLogSub').textContent = mkt().name + ' · ' + recs.length + ' 条，最多保留 ' + NOW_HIST_MAX + ' 条 · 不计入任何统计';
  $('btnPatternLogClear').disabled = !recs.length;
  $('patLogTable').hidden = !recs.length;
  $('patLogEmpty').hidden = recs.length > 0;
  $('patLogList').innerHTML = recs.map(rowHtml).reverse().join('');
}

function takeNowSignal() {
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

export function bindNowSignal() {
  const dlg = $('patLogDlg');
  const refreshLog = () => {
    renderNowSignal();
    renderLogDialog();
  };
  $('btnPatternNow').addEventListener('click', () => {
    takeNowSignal();
    renderNowSignal();
  });
  $('btnPatternLog').addEventListener('click', () => {
    records(true);
    refreshLog();
    dlg.showModal();
  });
  $('btnPatternLogClose').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  $('btnPatternLogClear').addEventListener('click', () => {
    if (!window.confirm('清空当前品种的全部点位记录？清空后无法恢复。')) return;
    setRecords([]);
    view.rec = null;
    refreshLog();
    $('btnPatternLogClose').focus();
  });
  $('patLogList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-now-del]');
    if (!btn) return;
    const at = Number(btn.dataset.nowDel);
    const row = btn.closest('tr').rowIndex - 1;
    setRecords(records(true).filter((r) => r.at !== at));
    if (view.rec && view.rec.at === at) view.rec = null;
    refreshLog();
    // 整表重画后焦点会丢，移到补上来的那一行，方便连续删除
    const left = $('patLogList').querySelectorAll('[data-now-del]');
    (left[Math.min(row, left.length - 1)] || $('btnPatternLogClose')).focus();
  });
}
