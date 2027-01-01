import { barsForChart } from '../net/rest.js';
import { $, H, W, state } from '../state.js';
import { drawChart } from './chart.js';

// 手机端小窗的图表区：让主图按小窗里的长方形尺寸画一遍，逐个图形抄到画布上，再恢复主图。
// 主图上有什么这里就有什么，缩放和平移也一致，不必为每个指标另写一份画法
const SKIP = new Set(['title', 'defs', 'clipPath']);
const TAGS = '#fastEntryTag, #fastTpTag, #fastSlTag, #simTags > *, #lastTag';

export function mirrorSize() { return { w: W, h: HEAD_H + H + FOOT_H }; }

const blank = (c) => !c || c === 'none' || c === 'transparent' || c === 'rgba(0, 0, 0, 0)';
const num = (el, name) => parseFloat(el.getAttribute(name)) || 0;

function shapeOf(el, tag) {
  const p = new Path2D();
  if (tag === 'path') return new Path2D(el.getAttribute('d') || '');
  if (tag === 'line') {
    p.moveTo(num(el, 'x1'), num(el, 'y1'));
    p.lineTo(num(el, 'x2'), num(el, 'y2'));
  } else if (tag === 'rect') {
    const box = [num(el, 'x'), num(el, 'y'), num(el, 'width'), num(el, 'height')];
    const r = num(el, 'rx');
    if (r && p.roundRect) p.roundRect(...box, r);
    else p.rect(...box);
  } else if (tag === 'circle') {
    p.arc(num(el, 'cx'), num(el, 'cy'), num(el, 'r'), 0, Math.PI * 2);
  } else if (tag === 'polygon' || tag === 'polyline') {
    const at = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
    for (let i = 0; i + 1 < at.length; i += 2) p.lineTo(at[i], at[i + 1]);
    if (tag === 'polygon') p.closePath();
  } else return null;
  return p;
}

function setStroke(ctx, css, alpha) {
  ctx.globalAlpha = alpha * parseFloat(css.strokeOpacity);
  ctx.strokeStyle = css.stroke;
  ctx.lineWidth = parseFloat(css.strokeWidth) || 1;
  ctx.lineCap = css.strokeLinecap;
  ctx.lineJoin = css.strokeLinejoin;
  ctx.setLineDash(css.strokeDasharray === 'none' ? [] : css.strokeDasharray.split(/[\s,]+/).map(parseFloat));
}

function paintText(ctx, el, css, alpha) {
  const str = el.textContent;
  if (!str) return;
  ctx.font = css.fontStyle + ' ' + css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily;
  ctx.textAlign = css.textAnchor === 'middle' ? 'center' : css.textAnchor === 'end' ? 'right' : 'left';
  ctx.textBaseline = /middle|central/.test(css.dominantBaseline) ? 'middle' : css.dominantBaseline === 'hanging' ? 'hanging' : 'alphabetic';
  const x = num(el, 'x') + num(el, 'dx'), y = num(el, 'y') + num(el, 'dy');
  // 文字的描边是衬底，要先画
  if (!blank(css.stroke) && parseFloat(css.strokeWidth) > 0) {
    setStroke(ctx, css, alpha);
    ctx.strokeText(str, x, y);
  }
  if (blank(css.fill)) return;
  ctx.globalAlpha = alpha * parseFloat(css.fillOpacity);
  ctx.fillStyle = css.fill;
  ctx.fillText(str, x, y);
}

function paint(ctx, el, alpha) {
  const tag = el.localName;
  // 自动支压位的文字在小窗里会挤成一片盖住 K 线，只留线
  if (SKIP.has(tag) || el.classList.contains('mini-skip')) return;
  const css = getComputedStyle(el);
  if (css.display === 'none') return;
  const a = alpha * parseFloat(css.opacity);
  if (!a) return;
  if (tag === 'g' || tag === 'svg') {
    ctx.save();
    const clip = tag === 'g' && /#([\w-]+)/.exec(el.getAttribute('clip-path') || '');
    const src = clip && document.getElementById(clip[1]);
    if (src) {
      const area = new Path2D();
      [...src.children].forEach((c) => area.addPath(shapeOf(c, c.localName)));
      ctx.clip(area);
    }
    const move = tag === 'g' && el.transform.baseVal.numberOfItems ? el.transform.baseVal.consolidate().matrix : null;
    if (move) ctx.transform(move.a, move.b, move.c, move.d, move.e, move.f);
    for (const child of el.children) paint(ctx, child, a);
    ctx.restore();
    return;
  }
  if (css.visibility === 'hidden') return;
  if (tag === 'text') { paintText(ctx, el, css, a); return; }
  const shape = shapeOf(el, tag);
  if (!shape) return;
  if (tag !== 'line' && !blank(css.fill)) {
    ctx.globalAlpha = a * parseFloat(css.fillOpacity);
    ctx.fillStyle = css.fill;
    ctx.fill(shape);
  }
  if (!blank(css.stroke) && parseFloat(css.strokeWidth) > 0) {
    setStroke(ctx, css, a);
    ctx.stroke(shape);
  }
}

// 现价、入场止损等标签是叠在主图上的网页元素，不在图形里。它们靠右排，纵向按比例换算
function paintTags(ctx) {
  const base = $('chart').getBoundingClientRect();
  if (!base.height) return;
  document.querySelectorAll(TAGS).forEach((el) => {
    const css = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (!box.width || css.visibility === 'hidden' || !el.textContent) return;
    const w = box.width, h = box.height;
    const x = W - (base.right - box.right) - w;
    const y = ((box.top + box.bottom) / 2 - base.top) / base.height * H - h / 2;
    const p = new Path2D();
    if (p.roundRect) p.roundRect(x, y, w, h, Math.min(h / 2, parseFloat(css.borderTopLeftRadius) || 0));
    else p.rect(x, y, w, h);
    ctx.globalAlpha = parseFloat(css.opacity);
    if (!blank(css.backgroundColor)) { ctx.fillStyle = css.backgroundColor; ctx.fill(p); }
    if (parseFloat(css.borderTopWidth) > 0) {
      ctx.setLineDash([]);
      ctx.strokeStyle = css.borderTopColor;
      ctx.lineWidth = parseFloat(css.borderTopWidth);
      ctx.stroke(p);
    }
    ctx.font = css.fontWeight + ' ' + css.fontSize + ' ' + css.fontFamily;
    ctx.fillStyle = css.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(el.textContent.trim(), x + w / 2, y + h / 2 + 0.5, w);
  });
}

export function paintMainChart(ctx, x, y, width, height) {
  const klines = barsForChart();
  drawChart(klines, state.ticker, -1, { width, height });
  try {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    paint(ctx, $('chart'), 1);
    paintTags(ctx);
  } finally {
    ctx.restore();
    drawChart(klines, state.ticker, state.hover);
  }
}
