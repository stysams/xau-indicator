import { $, chartBox, state } from '../state.js';
import { MINI_H, MINI_W, drawMini } from '../view/mini-canvas.js';
import { paintMainChart } from '../view/mini-mirror.js';
import { onMarketData } from '../view/panels.js';

// 浮窗有三种形式，按浏览器支持情况选择：
// doc   桌面 Chrome / Edge 的文档画中画，可自由缩放，始终置顶
// video 系统画中画：画布转成视频画面，切到其它应用后仍显示（iPhone、iPad、Android、桌面 Safari）
// page  以上都不支持时，在网页内显示可拖动的小窗
const DRAW_GAP_MS = 250;
// 主图有变化（信号、缩放、平移）时跟着重画的最小间隔
const FOLLOW_GAP_MS = 150;
// 页面在后台时间隔放宽以省电
const HIDDEN_GAP_MS = 1000;
const NOTE = '仅本页内显示，可拖动缩放';
const WIDTH_KEY = 'gold-minute-mini-w';
const MIN_WIDTH = 240;

let mode = '';
let canvas = null;
let video = null;
let docWin = null;
let stopTimer = null;
let drawnAt = 0;
let opening = false;
let followTimer = 0;

// 手机端小窗的图表区照搬主图；宽屏主图缩小后看不清，仍用简化画法
const mirroring = () => mode !== 'doc' && chartBox.narrow && state.klines.length > 0;

const follower = new MutationObserver(() => {
  if (followTimer || !mirroring()) return;
  followTimer = setTimeout(() => {
    followTimer = 0;
    if (mode) draw();
  }, Math.max(0, FOLLOW_GAP_MS - (Date.now() - drawnAt)));
});

const docApi = () => window.documentPictureInPicture;
const webkitPip = (v) => typeof v.webkitSetPresentationMode === 'function' &&
  typeof v.webkitSupportsPresentationMode === 'function' && v.webkitSupportsPresentationMode('picture-in-picture');

function videoPipSupported() {
  if (typeof HTMLCanvasElement.prototype.captureStream !== 'function') return false;
  const v = video || document.createElement('video');
  return webkitPip(v) || (!!document.pictureInPictureEnabled && typeof v.requestPictureInPicture === 'function');
}

function ensureCanvas() {
  if (canvas) return canvas;
  canvas = document.createElement('canvas');
  canvas.className = 'mini-canvas';
  canvas.width = MINI_W * 2;
  canvas.height = MINI_H * 2;
  $('miniStage').append(canvas);
  return canvas;
}

function draw() {
  drawnAt = Date.now();
  // 视频画面中途改尺寸会断流，固定用两倍基准尺寸；另两种按窗口实际大小绘制
  if (mode === 'doc' || mode === 'page') {
    const view = mode === 'doc' ? docWin : window;
    const ratio = Math.max(1, view.devicePixelRatio || 1);
    const w = Math.round((mode === 'doc' ? docWin.innerWidth : canvas.clientWidth) * ratio);
    const h = Math.round((mode === 'doc' ? docWin.innerHeight : canvas.clientHeight) * ratio);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }
  drawMini(canvas.getContext('2d'), canvas.width, canvas.height, mirroring() ? paintMainChart : null);
  // 抄画时主图被临时重画过，不算主图有变化
  follower.takeRecords();
  drawnAt = Date.now();
}

// 切到后台后 requestAnimationFrame 会停，由行情推送和定时器驱动重绘
function onData() {
  if (!mode || Date.now() - drawnAt < (document.hidden ? HIDDEN_GAP_MS : DRAW_GAP_MS)) return;
  draw();
}

function start(next) {
  mode = next;
  const host = next === 'doc' ? docWin : window;
  const id = host.setInterval(onData, 1000);
  follower.observe($('chart'), { childList: true, subtree: true, attributes: true });
  stopTimer = () => {
    host.clearInterval(id);
    follower.disconnect();
  };
  draw();
  syncButtons();
}

function finish() {
  if (!mode) return;
  if (stopTimer) stopTimer();
  stopTimer = null;
  mode = '';
  docWin = null;
  $('miniPage').hidden = true;
  $('miniStage').append(canvas);
  canvas.width = MINI_W * 2;
  canvas.height = MINI_H * 2;
  syncButtons();
}

function syncButtons() {
  document.querySelectorAll('[data-mini]').forEach((b) => {
    b.setAttribute('aria-pressed', String(!!mode));
    b.querySelector('span').textContent = mode ? '关闭浮窗' : '浮窗';
  });
}

async function openDoc() {
  docWin = await docApi().requestWindow({ width: 560, height: 315 });
  const doc = docWin.document;
  doc.title = document.title;
  doc.documentElement.lang = 'zh-CN';
  doc.body.style.cssText = 'margin:0;overflow:hidden;background:' + getComputedStyle(document.documentElement).getPropertyValue('--bg');
  canvas.remove();
  canvas.style.cssText = 'display:block;width:100vw;height:100vh';
  doc.body.append(canvas);
  docWin.addEventListener('resize', draw);
  docWin.addEventListener('pagehide', () => {
    canvas.style.cssText = '';
    finish();
  });
  start('doc');
}

// 提前把画面接到视频上：iOS 只允许在点击的当下进入画中画，不能等视频加载
function prepareVideo() {
  if (video) return;
  ensureCanvas();
  draw();
  video = document.createElement('video');
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('muted', '');
  video.srcObject = canvas.captureStream(10);
  $('miniStage').append(video);
  video.addEventListener('leavepictureinpicture', () => { if (mode === 'video') finish(); });
  video.addEventListener('webkitpresentationmodechanged', () => {
    if (mode === 'video' && video.webkitPresentationMode !== 'picture-in-picture') finish();
  });
  // 系统小窗上的暂停键只会让画面停住，行情图不需要暂停
  video.addEventListener('pause', () => { if (mode === 'video') video.play().catch(() => {}); });
  video.play().catch(() => {});
  setTimeout(draw, 200);
}

function waitMetadata() {
  if (video.readyState >= 1) return null;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('小窗画面未就绪')), 1500);
    video.addEventListener('loadedmetadata', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

async function openVideo() {
  prepareVideo();
  draw();
  const playing = video.play();
  if (playing) playing.catch(() => {});
  const wait = waitMetadata();
  if (wait) await wait;
  if (webkitPip(video)) {
    video.webkitSetPresentationMode('picture-in-picture');
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (video.webkitPresentationMode !== 'picture-in-picture') throw new Error('系统没有打开画中画');
  } else {
    await video.requestPictureInPicture();
  }
  start('video');
}

function openPage() {
  const box = $('miniPage');
  box.hidden = false;
  $('miniNote').textContent = NOTE;
  $('miniPageBody').append(canvas);
  start('page');
  let saved = 0;
  try { saved = Number(localStorage.getItem(WIDTH_KEY)); } catch (e) {}
  setWidth(saved || 360);
  place(window.innerWidth, window.innerHeight - 84 - box.offsetHeight);
}

// 网页内小窗改宽度，高度按画面比例跟着变，随后按新尺寸重画
function setWidth(width) {
  const box = $('miniPage');
  const ratio = canvas.clientHeight / (canvas.clientWidth || 1);
  const head = box.offsetHeight - canvas.clientHeight;
  const max = Math.min(document.documentElement.clientWidth - 16, (window.innerHeight - 16 - head) / (ratio || 1));
  box.style.width = Math.round(Math.max(MIN_WIDTH, Math.min(max, width))) + 'px';
  place(box.offsetLeft, box.offsetTop);
  draw();
}

async function openMini() {
  if (opening) return;
  opening = true;
  ensureCanvas();
  try {
    if (docApi()) await openDoc();
    else if (videoPipSupported()) await openVideo();
    else openPage();
  } catch (err) {
    console.warn('系统小窗打开失败，改用网页内小窗', err);
    docWin = null;
    openPage();
  } finally {
    opening = false;
  }
}

function closeMini() {
  if (mode === 'doc') docWin.close();
  else if (mode === 'video') {
    if (webkitPip(video)) video.webkitSetPresentationMode('inline');
    else document.exitPictureInPicture().catch(() => {});
  } else finish();
}

function place(x, y) {
  const box = $('miniPage');
  const max = (size, own) => Math.max(8, size - own - 8);
  box.style.right = box.style.bottom = 'auto';
  box.style.left = Math.min(max(document.documentElement.clientWidth, box.offsetWidth), Math.max(8, x)) + 'px';
  box.style.top = Math.min(max(window.innerHeight, box.offsetHeight), Math.max(8, y)) + 'px';
}

function bindDrag() {
  const box = $('miniPage');
  let drag = null;
  let scale = null;
  const points = new Map();
  const gap = () => {
    const [a, b] = [...points.values()];
    return Math.max(20, Math.hypot(a.x - b.x, a.y - b.y));
  };
  box.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    box.setPointerCapture(e.pointerId);
    // 右下角拖动或双指张合都能缩放
    if (points.size === 2) {
      drag = null;
      scale = { dist: gap(), width: box.offsetWidth };
      return;
    }
    if (points.size > 2) return;
    if (e.target.closest('#miniGrip')) {
      scale = { x: e.clientX, width: box.offsetWidth };
      return;
    }
    drag = { id: e.pointerId, dx: e.clientX - box.offsetLeft, dy: e.clientY - box.offsetTop };
  });
  box.addEventListener('pointermove', (e) => {
    const point = points.get(e.pointerId);
    if (!point) return;
    point.x = e.clientX;
    point.y = e.clientY;
    if (scale) setWidth(scale.dist ? scale.width * gap() / scale.dist : scale.width + e.clientX - scale.x);
    else if (drag && e.pointerId === drag.id) place(e.clientX - drag.dx, e.clientY - drag.dy);
  });
  const end = (e) => {
    if (!points.delete(e.pointerId)) return;
    if (scale) try { localStorage.setItem(WIDTH_KEY, String(box.offsetWidth)); } catch (err) {}
    drag = scale = null;
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  window.addEventListener('resize', () => {
    if (mode !== 'page') return;
    draw();
    setWidth(box.offsetWidth);
  });
}

export function bindMiniWindow() {
  document.querySelectorAll('[data-mini]').forEach((b) => {
    b.addEventListener('click', () => { if (mode) closeMini(); else openMini(); });
  });
  $('btnMiniClose').addEventListener('click', closeMini);
  bindDrag();
  document.addEventListener('themechange', () => { if (mode) draw(); });
  onMarketData(() => {
    if (!docApi() && !video && state.klines.length && videoPipSupported()) prepareVideo();
    onData();
  });
}

// 供测试读取
export function miniState() { return { mode, canvas, video }; }
