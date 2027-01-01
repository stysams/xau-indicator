import { formatManualSr, parseManualSr } from '../indicators/sr.js';
import { loadMain, loadMtf } from '../net/loader.js';
import { barsForChart, liveEndFor } from '../net/rest.js';
import { clearUsidx, syncPatternFeeds } from '../net/usidx.js';
import { connectWs, disconnectWs } from '../net/ws.js';
import { $, MARKETS, MIN_BARS, MKT_KEY, PAD, W, mkt, state } from '../state.js';
import { fastNeeded, loadFast } from '../trade/fast.js';
import { loadSim, refreshSimUi, saveSim } from '../trade/sim.js';
import { renderAiPanel } from './ai-panel.js';
import { syncManualSrUi } from './indicator-menu.js';
import { applySessChrome } from './session-rail.js';
import { drawChart, hideCrosshair, refreshCrosshair, wrap } from '../view/chart.js';
import { banner } from '../view/panels.js';
import {
  CHART_MAGNIFY_MAX, CHART_MAGNIFY_MIN, CHART_MAGNIFY_STEP,
  applyView, chartSlice, maxViewCount, normalizeChartMagnify, resetZoom, updateZoomLabel,
} from '../view/viewport.js';

export function syncMarketChrome() {
  const m = mkt();
  document.title = m.title + ' · ' + m.symbol;
  if ($('pageTitle')) $('pageTitle').textContent = m.title;
  if ($('pageSub')) $('pageSub').textContent = m.sub;
  document.querySelectorAll('[data-mkt]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.mkt === m.id));
  });
  if ($('remainLab')) $('remainLab').textContent = m.hasSession ? '本时段剩余' : '下次资金费';
  if ($('openLab')) $('openLab').textContent = m.hasSession ? '今开 / 昨收' : '24h开 / 参考昨收';
  applySessChrome();
  if ($('chartEmpty') && (!state.klines || !state.klines.length)) {
    $('chartEmpty').textContent = '正在拉取 ' + m.symbol + ' K 线';
  }
  const svg = $('chart');
  if (svg) svg.setAttribute('aria-label', m.name + ' K 线，滚轮调整可见根数，左侧按钮调整蜡烛高度，左键拖动平移时间与价格视窗');
  renderAiPanel();
}

export function clearMarketData() {
  state.ticker = null;
  state.klines = [];
  state.mtf = {};
  state.barMeta = {};
  state.tickerLive = false;
  state.fast = [];
  state.fastTrade = null;
  state.fastWatch = null;
  state.fastLast = null;
  state.fastHist = [];
  state.fastMarks = [];
  state.fastReplay = false;
  state.fastLastEvalT = 0;
  state.fastCoolUntil = 0;
  state._bmKey = '';
  state._hsKey = '';
  state._srKey = '';
  state._smcKey = '';
  state._pbKey = '';
  state._trapKey = '';
  state._holdKey = '';
  state._pocKey = '';
  state._poc = null;
  state._patternKey = '';
  state._pattern = null;
  clearUsidx();
  state.simOrders = [];
  state.simLastClose = null;
  state.hover = -1;
  state.barClosed = false;
  resetZoom();
}

export function switchMarket(id) {
  if (!MARKETS[id] || state.mkt === id) return;
  saveSim();
  disconnectWs();
  state.reqId += 1;
  state.inflight = false;
  state.restRoute = '';
  state.restHost = '';
  state.backoff = 1000;
  state.mkt = id;
  try { localStorage.setItem(MKT_KEY, id); } catch (e) {}
  clearMarketData();
  const mSr = (state.manualSrByMkt && typeof state.manualSrByMkt[id] === 'string') ? state.manualSrByMkt[id] : '';
  state.manualSr = parseManualSr(mSr);
  state.manualSrText = state.manualSr.length ? formatManualSr(state.manualSr) : '';
  syncManualSrUi();
  loadSim();
  refreshSimUi();
  syncMarketChrome();
  hideCrosshair();
  banner('', false);
  if ($('chartEmpty')) {
    $('chartEmpty').textContent = '正在拉取 ' + mkt().symbol + ' K 线';
    $('chartEmpty').style.display = 'grid';
  }
  if ($('lastPx')) $('lastPx').textContent = '--';
  loadMain();
  loadMtf();
  if (fastNeeded()) loadFast();
  syncPatternFeeds().then((ok) => { if (ok) drawChart(barsForChart(), state.ticker, state.hover); });
  if (!state.paused) connectWs();
}

export const COLOR_KEY = 'gold-minute-color';

export function applyColor(mode) {
  const next = mode === 'cn' ? 'cn' : 'us';
  document.documentElement.setAttribute('data-color', next);
  document.querySelectorAll('button[data-color]').forEach((x) => {
    x.setAttribute('aria-pressed', String(x.dataset.color === next));
  });
  try { localStorage.setItem(COLOR_KEY, next); } catch (e) {}
}

const THEME_KEY = 'gold-minute-theme';

function applyTheme(mode) {
  const dark = mode === 'dark';
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  const next = dark ? '白天模式' : '黑夜模式';
  $('btnTheme').setAttribute('aria-label', '切换到' + next);
  $('btnTheme').title = '切换到' + next;
  // 手机浏览器地址栏跟随页面底色
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  document.dispatchEvent(new Event('themechange'));
}

// 初始值由 gold-minute.html 开头的脚本在首次绘制前定好。没手动选过时跟随系统
export function bindTheme() {
  const now = () => document.documentElement.getAttribute('data-theme');
  const saved = () => { try { return localStorage.getItem(THEME_KEY); } catch (e) { return null; } };
  applyTheme(now());
  $('btnTheme').addEventListener('click', () => {
    const next = now() === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!saved()) applyTheme(e.matches ? 'dark' : 'light');
  });
}

export function zoomAt(clientX, factor) {
  const klines = barsForChart();
  const total = klines.length;
  if (total < 2) return;
  const view = chartSlice(klines);
  const svg = $('chart');
  const box = svg.getBoundingClientRect();
  const mx = (clientX - box.left) / box.width * W;
  const plotW = W - PAD.l - PAD.r;
  const xPlot = Math.min(1, Math.max(0, (mx - PAD.l) / plotW));
  const pivot = view.start + xPlot * Math.max(0, view.count - 1);
  const nextCount = Math.min(maxViewCount(total), Math.max(MIN_BARS, Math.round(view.count * factor)));
  if (nextCount !== view.count) state.priceOffset = 0;
  let newStart = Math.round(pivot - xPlot * Math.max(0, nextCount - 1));
  newStart = Math.max(0, Math.min(total - 1, newStart));
  if (state.followLive) applyView(nextCount, liveEndFor(total, nextCount), total);
  else applyView(nextCount, newStart + nextCount, total);
  drawChart(klines, state.ticker, state.hover);
  updateZoomLabel();
  refreshCrosshair();
}

export function setChartMagnify(value) {
  const next = normalizeChartMagnify(value);
  state.chartMagnify = next;
  const lab = $('chartMagnifyLab');
  const zoomIn = $('btnChartMagnifyIn');
  const zoomOut = $('btnChartMagnifyOut');
  if (lab) lab.textContent = Math.round(next * 100) + '%';
  if (zoomIn) zoomIn.disabled = next >= CHART_MAGNIFY_MAX;
  if (zoomOut) zoomOut.disabled = next <= CHART_MAGNIFY_MIN;
  if ($('tip')) $('tip').classList.remove('show');
  hideCrosshair();
  const klines = barsForChart();
  if (klines.length) drawChart(klines, state.ticker, state.hover);
  requestAnimationFrame(refreshCrosshair);
}

export function stepChartMagnify(direction) {
  setChartMagnify((state.chartMagnify || 1) + (direction > 0 ? CHART_MAGNIFY_STEP : -CHART_MAGNIFY_STEP));
}

export function endDrag() {
  if (!state.drag) return;
  const wrap = $('chartWrap');
  try { wrap.releasePointerCapture(state.drag.id); } catch (err) {}
  state.drag = null;
  wrap.classList.remove('is-drag');
  refreshCrosshair();
}
