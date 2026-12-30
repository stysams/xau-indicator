import { beijing } from './metrics.js';

export function drawCurve(root, points) {
  if (!points.length) return;
  const width = 920;
  const x = (i) => +(i * width / points.length).toFixed(2);
  let low = 0, high = 0, deepest = 0;
  points.forEach((p) => {
    low = Math.min(low, p.sum);
    high = Math.max(high, p.sum);
    deepest = Math.min(deepest, p.draw);
  });
  const scale = Math.max(high - low, 0.00001);
  const top = (n) => +(8 + 146 * (high - n) / scale).toFixed(2);
  const bottom = (n) => +(178 + 52 * n / (deepest || -1)).toFixed(2);
  const path = (key, y) => 'M0 ' + y(0) + points.map((p, i) => 'L' + x(i + 1) + ' ' + y(p[key])).join('');
  const equity = path('sum', top);
  const underwater = path('draw', bottom);
  const labels = [0, .25, .5, .75, 1].map((p) => {
    const at = Math.round(p * (points.length - 1));
    return '<span>' + beijing(points[at].t, false).slice(2).replaceAll('-', '/') + '</span>';
  }).join('');
  const tick = (v) => v.toFixed(1) + 'R';
  root.innerHTML = '<div class="rs-legend"><span>累计净收益</span><span>回撤</span><output></output></div>' +
    '<div class="rs-plot" role="slider" tabindex="0" aria-label="按平仓顺序查看累计净收益和回撤" aria-valuemin="1" aria-valuemax="' + points.length + '">' +
    '<div class="rs-axis"><span>' + tick(high) + '</span><span>' + tick(low) + '</span><span>0R</span><span>' + tick(deepest) + '</span></div>' +
    '<div class="rs-curves"><svg viewBox="0 0 920 238" preserveAspectRatio="none" aria-hidden="true">' +
    '<defs><linearGradient id="rsFill" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient></defs>' +
    '<path class="rs-grid" d="M0 8H920 M0 81H920 M0 154H920 M0 178H920 M0 230H920 M230 0V238 M460 0V238 M690 0V238"/>' +
    '<path class="rs-zero" d="M0 ' + top(0) + 'H920"/>' +
    '<path d="' + equity + 'L920 ' + top(0) + 'H0Z" fill="url(#rsFill)"/><path class="rs-sum" d="' + equity + '"/>' +
    '<path class="rs-drawdown" d="' + underwater + 'L920 178H0Z"/>' +
    '</svg><span class="rs-cursor"><i></i></span></div></div><div class="rs-dates">' + labels + '</div>';
  const plot = root.querySelector('.rs-plot');
  const curves = root.querySelector('.rs-curves');
  const cursor = root.querySelector('.rs-cursor');
  const output = root.querySelector('output');
  let active = -1;
  function show(i) {
    const next = Math.min(points.length - 1, Math.max(i, 0));
    if (active === next) return;
    active = next;
    const p = points[active];
    cursor.style.left = (active + 1) * 100 / points.length + '%';
    cursor.firstChild.style.top = top(p.sum) * 100 / 238 + '%';
    output.textContent = beijing(p.t) + '  ·  ' + p.sum.toFixed(2) + 'R  /  ' + p.draw.toFixed(2) + 'R';
    plot.setAttribute('aria-valuenow', String(active + 1));
    plot.setAttribute('aria-valuetext', output.textContent);
  }
  function point(e) {
    const b = curves.getBoundingClientRect();
    show(Math.round((e.clientX - b.left) * points.length / b.width) - 1);
  }
  curves.addEventListener('pointermove', point);
  curves.addEventListener('pointerdown', point);
  plot.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 1;
    const actions = { ArrowLeft: active - step, ArrowRight: active + step, Home: 0, End: points.length - 1 };
    if (!Object.hasOwn(actions, e.key)) return;
    e.preventDefault();
    show(actions[e.key]);
  });
  show(points.length - 1);
}
