import { px } from '../core/format.js';
import { normalizeAtrMult } from '../indicators/pattern.js';
import { patternWording } from '../indicators/pattern-status.js';
import { upsertBar } from '../net/rest.js';
import { $, MARKETS, mkt, state } from '../state.js';
import { createFeed } from './feed.js';
import { PatternOverlay } from './overlay.js';

const { createChart, CandlestickSeries, CrosshairMode } = window.LightweightCharts;
const TFS = [['1m', '1分'], ['3m', '3分'], ['5m', '5分'], ['15m', '15分'], ['1h', '1时'], ['4h', '4时'], ['1d', '1日']];
// 「多周期增强」依赖主页面的报价、美元指数和新闻，这里不提供
const MODES = [['classic', '经典'], ['strict', '稳健'], ['xaudz', 'xaudz'], ['kc', 'KC 趋势']];

// 只读主页面保存的形态设置，让两边信号一致
function readSettings() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem('gold-minute-ind') || 'null'); } catch (e) {}
  if (!raw) return;
  if (MODES.some(([id]) => id === raw.patternMode)) state.patternMode = raw.patternMode;
  ['patternCostFree', 'patternLossPause', 'patternKcMacd', 'patternKcHtf', 'patternRangeOn'].forEach((k) => {
    if (typeof raw[k] === 'boolean') state[k] = raw[k];
  });
  Object.entries(raw.patternAtr || {}).forEach(([k, v]) => {
    const mult = normalizeAtrMult(v);
    if (mult != null) state.patternAtr[k] = mult;
  });
}
readSettings();

const css = getComputedStyle(document.documentElement);
const color = (name) => css.getPropertyValue(name).trim();
const up = color('--up');
const down = color('--down');

const chart = createChart($('trialChart'), {
  autoSize: true,
  layout: {
    background: { color: 'transparent' }, textColor: color('--ink-3'), fontFamily: color('--font-mono'), fontSize: 11,
    // Lightweight Charts 的许可要求注明 TradingView 并附链接，不要关闭
    attributionLogo: true,
  },
  grid: { vertLines: { visible: false }, horzLines: { color: 'rgba(15,35,34,.07)' } },
  crosshair: { mode: CrosshairMode.Normal },
  rightPriceScale: { borderColor: 'rgba(15,35,34,.12)', scaleMargins: { top: 0.08, bottom: 0.08 } },
  timeScale: { borderColor: 'rgba(15,35,34,.12)', timeVisible: true, secondsVisible: false, rightOffset: 30, minBarSpacing: 0.5 },
});
const series = chart.addSeries(CandlestickSeries, {
  upColor: color('--bg'), borderUpColor: up, wickUpColor: up,
  downColor: down, borderDownColor: down, wickDownColor: down,
});

let shown = [];
let tzShift = 0;
let drawMs = 0;
let hoverT = null;

const overlay = new PatternOverlay($('trialUnder'), $('trialOver'), (ms) => { drawMs = ms; });
series.attachPrimitive(overlay);

// 图表库按 UTC 显示时间，整体平移成本地时间
const toPoint = (k) => ({ time: k.t + tzShift, open: k.o, high: k.h, low: k.l, close: k.c });

// 上涨蜡烛是空心的，现价标签若沿用实体色会和背景融在一起
function paintLastPrice() {
  const k = shown[shown.length - 1];
  if (k) series.applyOptions({ priceLineColor: k.c >= k.o ? up : down });
}

function resetView() {
  const width = Math.min(shown.length, 130);
  chart.priceScale('right').applyOptions({ autoScale: true });
  chart.timeScale().setVisibleLogicalRange({ from: shown.length - width, to: shown.length + 30 });
}

function renderInfo() {
  const k = shown.find((b) => b.t === hoverT) || shown[shown.length - 1];
  $('trialOhlc').textContent = k ? '开 ' + px(k.o) + '  高 ' + px(k.h) + '  低 ' + px(k.l) + '  收 ' + px(k.c) : '';
  const pack = overlay.pack;
  $('trialPlan').textContent = pack && pack.ok ? (pack.observeOnly ? '仅观察 · ' : '') + patternWording(pack.label, pack.observeOnly) : '';
}

function status(text, bad) {
  $('trialStatus').textContent = text;
  $('trialStatus').classList.toggle('is-bad', !!bad);
}

const feed = createFeed({
  onHistory(bars) {
    const first = !shown.length;
    const merged = new Map(shown.concat(bars).map((k) => [k.t, k]));
    shown = [...merged.values()].sort((a, b) => a.t - b.t);
    if (first) tzShift = -new Date(shown[shown.length - 1].t * 1000).getTimezoneOffset() * 60;
    series.setData(shown.map(toPoint));
    overlay.setBars(shown);
    paintLastPrice();
    if (first) resetView();
    status(state.wsOk ? '实时推送' : '历史已加载，正在连接推送', false);
    renderInfo();
  },
  onBar(bar) {
    // 历史未到，或推送里混入更早的 K 线时跳过，等仓库补拉
    if (!shown.length || bar.t < shown[shown.length - 1].t) return;
    shown = upsertBar(shown, bar, Infinity);
    series.update(toPoint(bar));
    paintLastPrice();
    overlay.setBars(shown);
    renderInfo();
  },
  onStatus: status,
});

function clear() {
  shown = [];
  hoverT = null;
  series.applyOptions({ priceFormat: { type: 'price', precision: mkt().digits, minMove: mkt().tick } });
  series.setData([]);
  overlay.setBars(shown);
  status('正在读取行情', false);
  renderInfo();
}

function bindGroup(id, items, get, set) {
  const sync = () => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === get())));
  const box = $(id);
  items.forEach(([value, label]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = value;
    b.textContent = label;
    b.addEventListener('click', () => {
      if (value === get()) return;
      set(value);
      sync();
    });
    box.appendChild(b);
  });
  sync();
}

bindGroup('trialMkt', Object.values(MARKETS).map((m) => [m.id, m.name]), () => state.mkt, (id) => {
  state.mkt = id;
  state.reqId += 1;
  state.mtf = {};
  state.barMeta = {};
  clear();
  feed.connect();
  feed.load();
});
bindGroup('trialTf', TFS, () => state.tf, (tf) => {
  state.tf = tf;
  clear();
  feed.load();
});
bindGroup('trialMode', MODES, () => state.patternMode, (mode) => {
  state.patternMode = mode;
  overlay.setBars(shown);
  renderInfo();
  feed.load();
});
$('trialReset').addEventListener('click', resetView);

chart.subscribeCrosshairMove((e) => {
  hoverT = e.time == null ? null : e.time - tzShift;
  renderInfo();
  const text = overlay.hit(e.point);
  const tip = $('trialTip');
  tip.hidden = !text;
  if (!text) return;
  tip.textContent = text;
  const stage = $('trialStage');
  tip.style.left = Math.max(4, Math.min(e.point.x + 14, stage.clientWidth - tip.offsetWidth - 4)) + 'px';
  tip.style.top = Math.max(4, Math.min(e.point.y + 14, stage.clientHeight - tip.offsetHeight - 4)) + 'px';
});

clear();
feed.connect();
feed.load();

window.__trial = { chart, series, overlay, state, bars: () => shown, drawMs: () => drawMs };
