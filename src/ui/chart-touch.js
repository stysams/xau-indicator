import { barsForChart } from '../net/rest.js';
import { $, state } from '../state.js';
import { drawChart, hideCrosshair, showTip, wrap } from '../view/chart.js';
import { chartSlice } from '../view/viewport.js';
import { endDrag, zoomAt } from './chrome.js';

// 触屏手势：双指缩放，长按显示十字线与开高低收。单指左右平移沿用主图的拖动逻辑，上下滑动滚动页面
const HOLD_MS = 320;
const HOLD_SLOP = 8;

const points = new Map();
let pinch = null;
let hold = null;
let inspecting = false;

export function touchBusy() { return !!pinch || inspecting; }

function gap() {
  const [a, b] = [...points.values()];
  return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: (a.x + b.x) / 2 };
}

function dropHold() {
  if (hold) clearTimeout(hold.timer);
  hold = null;
}

function stopInspect() {
  if (!inspecting) return;
  inspecting = false;
  state.hover = -1;
  state.pointer = null;
  $('tip').classList.remove('show');
  hideCrosshair();
  drawChart(barsForChart(), state.ticker, -1);
}

function inspect(point) {
  const klines = barsForChart();
  if (!klines.length) return;
  state.pointer = { clientX: point.x, clientY: point.y };
  showTip(state.pointer, klines);
}

function down(e) {
  if (e.pointerType !== 'touch') return;
  const point = { x: e.clientX, y: e.clientY };
  points.set(e.pointerId, point);
  dropHold();
  if (points.size === 2) {
    endDrag();
    stopInspect();
    pinch = { dist: Math.max(20, gap().dist), count: chartSlice(barsForChart()).count };
    return;
  }
  if (points.size > 2) return;
  hold = {
    x: point.x, y: point.y,
    timer: setTimeout(() => {
      hold = null;
      endDrag();
      inspecting = true;
      inspect(point);
    }, HOLD_MS),
  };
}

function move(e) {
  const point = points.get(e.pointerId);
  if (!point) return;
  point.x = e.clientX;
  point.y = e.clientY;
  if (hold && Math.hypot(point.x - hold.x, point.y - hold.y) > HOLD_SLOP) dropHold();
  if (pinch && points.size === 2) {
    const now = gap();
    const count = chartSlice(barsForChart()).count;
    const target = pinch.count * pinch.dist / Math.max(20, now.dist);
    if (Math.abs(target - count) >= 1) zoomAt(now.mid, target / count);
  } else if (inspecting) inspect(point);
}

function up(e) {
  if (!points.delete(e.pointerId)) return;
  dropHold();
  if (points.size < 2) pinch = null;
  if (!points.size) stopInspect();
}

export function bindChartTouch() {
  wrap.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  // 双指和长按期间不让页面跟着滚动
  const block = (e) => { if (e.cancelable && (e.touches.length > 1 || inspecting)) e.preventDefault(); };
  wrap.addEventListener('touchstart', block, { passive: false });
  wrap.addEventListener('touchmove', block, { passive: false });
  wrap.addEventListener('contextmenu', (e) => { if (points.size || inspecting) e.preventDefault(); });
}
