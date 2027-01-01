import { $, state } from '../state.js';

export const PATTERN_POS_KEY = 'gold-minute-pattern-pos';
const FOLD_KEY = 'gold-minute-pattern-fold-mobile';
// 手机右下角有「浮窗」按钮：收起时与它同一行靠左，展开时停在它上方
const FAB_H = 84, FAB_BOTTOM = 18;
const PAD = 8;
const compact = () => window.matchMedia('(max-width: 768px)').matches;
const sizeKey = (mobile) => 'gold-minute-pattern-size' + (mobile ? '-mobile' : '');
const posKey = (mobile) => PATTERN_POS_KEY + (mobile ? '-mobile' : '');
const variable = (mobile, dim) => '--pat-' + (mobile ? 'mobile-' : '') + dim;
const clamp = (value, min, max) => Math.round(Math.min(max, Math.max(min, value)));
let foldedAt = null;
// 手机与桌面各记各的位置
let mobilePos = null;

function readPos(mobile) {
  try {
    const pos = JSON.parse(localStorage.getItem(posKey(mobile)));
    if (Number.isFinite(pos?.x) && Number.isFinite(pos?.y)) return { x: pos.x, y: pos.y };
  } catch { /* 使用默认位置 */ }
  return null;
}

function setSize(box, mobile, size) {
  for (const dim of ['width', 'height']) {
    const name = variable(mobile, dim);
    if (size) box.style.setProperty(name, size[dim] + 'px');
    else box.style.removeProperty(name);
  }
}

export function loadPatternPos() {
  state.patternPos = readPos(false);
  mobilePos = readPos(true);
  // 手机屏幕小，首次打开只露出标题栏，之后记住收起或展开
  if (compact()) {
    state.patternCollapsed = true;
    try { state.patternCollapsed = localStorage.getItem(FOLD_KEY) !== '0'; } catch { /* 保持收起 */ }
  }
  for (const mobile of [false, true]) {
    try {
      const size = JSON.parse(localStorage.getItem(sizeKey(mobile)));
      if ([size?.width, size?.height].every((v) => Number.isSafeInteger(v) && v > 0)) {
        setSize($('patternBox'), mobile, size);
      }
    } catch { /* 存储不可用时仍可拖动 */ }
  }
}

export function savePatternPos() {
  const mobile = compact();
  const pos = mobile ? mobilePos : state.patternPos;
  try {
    if (!pos) localStorage.removeItem(posKey(mobile));
    else localStorage.setItem(posKey(mobile), JSON.stringify(pos));
  } catch (e) {}
}

function saveSize(mobile, size) {
  try {
    if (size) localStorage.setItem(sizeKey(mobile), JSON.stringify(size));
    else localStorage.removeItem(sizeKey(mobile));
  } catch { /* 仅在当前页生效 */ }
}

export function clampPatternPos(x, y) {
  const box = $('patternBox');
  const root = document.documentElement;
  return {
    x: clamp(x, PAD, Math.max(PAD, root.clientWidth - box.offsetWidth - PAD)),
    y: clamp(y, PAD, Math.max(PAD, root.clientHeight - box.offsetHeight - PAD)),
  };
}

export function defaultPatternPos() {
  const box = $('patternBox');
  const root = document.documentElement;
  if (compact()) return clampPatternPos(PAD, root.clientHeight - (state.patternCollapsed ? FAB_BOTTOM : FAB_H) - box.offsetHeight);
  const r = document.querySelector('.chart-wrap')?.getBoundingClientRect();
  const right = r ? r.right - 74 : document.documentElement.clientWidth - 16;
  const bottom = r ? r.bottom - 28 : document.documentElement.clientHeight - 16;
  return clampPatternPos(right - box.offsetWidth, bottom - box.offsetHeight);
}

export function applyPatternPos(persist) {
  const box = $('patternBox');
  if (!box || box.hidden) return;
  // 窗口暂时变小时只约束显示坐标，保留原来的布局。
  const pos = compact() ? mobilePos : state.patternPos || (state.patternCollapsed && foldedAt);
  const next = pos ? clampPatternPos(pos.x, pos.y) : defaultPatternPos();
  box.style.left = next.x + 'px';
  box.style.top = next.y + 'px';
  box.classList.add('is-placed');
  if (persist) savePatternPos();
}

export function setPatternPos(x, y, persist) {
  const next = clampPatternPos(x, y);
  if (compact()) mobilePos = next;
  else state.patternPos = next;
  applyPatternPos(persist);
}

export function syncPatternFoldUi() {
  const box = $('patternBox');
  const btn = $('btnPatternFold');
  const folded = !!state.patternCollapsed;
  if (box) box.classList.toggle('is-folded', folded);
  if (btn) {
    btn.setAttribute('aria-expanded', String(!folded));
    btn.textContent = folded ? '展开' : '收起';
  }
}

function initialBounds(box, edge) {
  const rect = box.getBoundingClientRect();
  const mobile = compact();
  const root = document.documentElement;
  const style = getComputedStyle(box);
  return {
    rect, edge, mobile,
    minW: parseFloat(style.getPropertyValue('--pat-min-width')),
    minH: parseFloat(style.getPropertyValue('--pat-min-height')),
    maxW: edge.includes('w') ? rect.right - PAD : root.clientWidth - rect.left - PAD,
    maxH: edge.includes('n') ? rect.bottom - PAD : root.clientHeight - rect.top - PAD,
  };
}

function resize(box, start, dx, dy) {
  const { rect, edge, mobile, minW, minH, maxW, maxH } = start;
  const left = edge.includes('w'), top = edge.includes('n');
  const width = clamp(rect.width + (left ? -dx : edge.includes('e') ? dx : 0), minW, maxW);
  const height = clamp(rect.height + (top ? -dy : edge.includes('s') ? dy : 0), minH, maxH);
  if (width === rect.width && height === rect.height && !start.size) return;
  start.size = { width, height };
  setSize(box, mobile, start.size);
  // 从上边或左边缩放时固定对边，禁止行情重绘把面板移回默认角落。
  setPatternPos(left ? rect.right - width : rect.left, top ? rect.bottom - height : rect.top, false);
  $('patSizeHint').textContent = width + ' × ' + height;
}

function finish(drag) {
  if (drag.size) saveSize(drag.mobile, drag.size);
  savePatternPos();
}

function endDrag(e) {
  const drag = state.patternDrag;
  if (!drag || (e?.pointerId != null && e.pointerId !== drag.id)) return;
  state.patternDrag = null;
  if (drag.handle.hasPointerCapture(drag.id)) drag.handle.releasePointerCapture(drag.id);
  $('patternBox').classList.remove('is-dragging', 'is-resizing');
  document.body.classList.remove('is-float-drag', 'is-pattern-resize');
  document.body.style.removeProperty('--pat-cursor');
  finish(drag);
}

function bindHandle(box, handle, edge) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || state.patternDrag || !e.isPrimary) return;
    if (edge ? state.patternCollapsed : e.target.closest('button')) return;
    e.preventDefault();
    const drag = initialBounds(box, edge);
    state.patternDrag = Object.assign(drag, { id: e.pointerId, handle, x: e.clientX, y: e.clientY });
    handle.setPointerCapture(e.pointerId);
    box.classList.add(edge ? 'is-resizing' : 'is-dragging');
    document.body.classList.add(edge ? 'is-pattern-resize' : 'is-float-drag');
    if (edge) {
      document.body.style.setProperty('--pat-cursor', edge + '-resize');
      $('patSizeHint').textContent = box.offsetWidth + ' × ' + box.offsetHeight;
    }
  });
  handle.addEventListener('pointermove', (e) => {
    const drag = state.patternDrag;
    if (!drag || drag.id !== e.pointerId || drag.handle !== handle) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (edge) resize(box, drag, dx, dy);
    else setPatternPos(drag.rect.left + dx, drag.rect.top + dy, false);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(event, endDrag);
}

export function bindPatternLayout() {
  const box = $('patternBox');
  const title = $('patternDrag');
  const reset = () => {
    const mobile = compact();
    setSize(box, mobile, null);
    saveSize(mobile, null);
    if (mobile) mobilePos = null;
    else state.patternPos = foldedAt = null;
    applyPatternPos(true);
  };
  $('btnPatternResetLayout').addEventListener('click', reset);
  $('btnPatternFold').addEventListener('click', () => {
    if (state.patternDrag) return;
    foldedAt = !state.patternCollapsed && !compact() ? { x: box.offsetLeft, y: box.offsetTop } : null;
    state.patternCollapsed = !state.patternCollapsed;
    if (compact()) try { localStorage.setItem(FOLD_KEY, state.patternCollapsed ? '1' : '0'); } catch { /* 仅在当前页生效 */ }
    syncPatternFoldUi();
    applyPatternPos(false);
  });
  bindHandle(box, title, '');
  title.addEventListener('dblclick', (e) => {
    if (!e.target.closest('button')) reset();
  });
  for (const handle of box.querySelectorAll('[data-pat-resize]')) {
    bindHandle(box, handle, handle.dataset.patResize);
  }
  const grip = $('patSizeGrip');
  grip.addEventListener('keydown', (e) => {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
    if (!delta || state.patternDrag) return;
    e.preventDefault();
    const step = e.shiftKey ? 1 : 10;
    const start = initialBounds(box, 'se');
    resize(box, start, delta[0] * step, delta[1] * step);
    finish(start);
  });
  window.addEventListener('blur', endDrag);
  window.addEventListener('resize', () => {
    endDrag();
    applyPatternPos(false);
  });
  applyPatternPos(false);
}
