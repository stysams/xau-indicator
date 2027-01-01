import { px } from '../core/format.js';
import { getOrderRange } from '../indicators/pattern-range.js';
import { getPatternPlan } from '../indicators/pattern.js';
import { patternWording } from '../indicators/pattern-status.js';
import { PAD, state } from '../state.js';
import { drawOrderRange, drawPatternPlan } from '../view/overlays.js';
import { lineSegD, svgEl } from '../view/svg.js';

// 形态单随 K 线窗口变化。只用最近 360 根计算，才能与主页面默认根数给出相同信号
export const PLAN_BARS = 360;
const RAILS = [
  ['mid', 'var(--ink-3)', ''], ['up1', 'var(--accent)', ''], ['lo1', 'var(--accent)', ''],
  ['up2', 'var(--warn)', '2 3'], ['lo2', 'var(--warn)', '2 3'],
];

// 把现有的 SVG 标注函数接到 Lightweight Charts 上。
// 作为 series primitive 挂载：图表每次重画主画布时同步调用 draw，标注与蜡烛落在同一帧
export class PatternOverlay {
  constructor(under, over, onDraw) {
    this.under = under;
    this.over = over;
    this.onDraw = onDraw;
    this.bars = [];
    this.offset = 0;
    this.pack = null;
    this.layout = null;
    const renderer = { draw: () => this.draw() };
    this.views = [{ zOrder: () => 'normal', renderer: () => renderer }];
  }

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  paneViews() { return this.views; }

  setBars(all) {
    this.bars = all.slice(-PLAN_BARS);
    this.offset = all.length - this.bars.length;
    this.pack = this.bars.length ? getPatternPlan(this.bars, null) : null;
    this.range = state.patternRangeOn ? getOrderRange(this.bars, this.pack) : null;
    if (this.requestUpdate) this.requestUpdate();
  }

  // 自动价格轴纳入订单点位与 KC 通道；点位离可见 K 线太远时不纳入，避免压扁蜡烛
  autoscaleInfo(from, to) {
    const { pack } = this;
    if (!pack || !pack.ok) return null;
    const i0 = Math.max(0, Math.floor(from - this.offset));
    const i1 = Math.min(this.bars.length, Math.ceil(to - this.offset) + 1);
    const vis = this.bars.slice(i0, i1);
    if (!vis.length) return null;
    const lo = Math.min(...vis.map((k) => k.l));
    const hi = Math.max(...vis.map((k) => k.h));
    const cap = (hi - lo) * 1.5;
    const o = pack.active;
    const near = (o ? [o.entry, o.sl, o.tp1, o.tp2] : []).filter((v) => Number.isFinite(v) && v > lo - cap && v < hi + cap);
    const rails = pack.rails ? RAILS.flatMap(([key]) => pack.rails[key].slice(i0, i1)).filter((v) => v != null) : [];
    const all = [lo, hi, ...near, ...rails];
    return { priceRange: { minValue: Math.min(...all), maxValue: Math.max(...all) } };
  }

  draw() {
    const t0 = performance.now();
    const { chart, series, bars, offset, pack, under, over } = this;
    const scale = chart.timeScale();
    const w = scale.width();
    const h = chart.panes()[0].getHeight();
    [under, over].forEach((el) => {
      el.setAttribute('width', w);
      el.setAttribute('height', h);
    });
    under.replaceChildren();
    over.replaceChildren();
    this.layout = null;
    const seen = scale.getVisibleLogicalRange();
    if (pack && pack.ok && seen) {
      const slot = scale.options().barSpacing;
      const xi = (i) => scale.logicalToCoordinate(i + offset);
      const y = (v) => series.priceToCoordinate(v);
      const start = Math.max(0, Math.floor(seen.from - offset));
      const vis = bars.slice(start, Math.max(start, Math.ceil(seen.to - offset) + 1));
      const x = (i) => xi(i + start);
      const vx = (i) => Math.max(PAD.l, Math.min(w, xi(i)));
      const view = { start, count: (w - PAD.l) / slot };
      // 标注函数会把水平线、区间底色插到 #ck-candles 之前，借此分出蜡烛下方的一层
      const candles = svgEl('g', { id: 'ck-candles' });
      over.appendChild(candles);
      if (pack.rails) {
        RAILS.forEach(([key, stroke, dash]) => {
          const d = lineSegD(pack.rails[key].slice(start, start + vis.length), x, y);
          if (d) over.appendChild(svgEl('path', { d, fill: 'none', stroke, 'stroke-width': '1.3', 'stroke-dasharray': dash, opacity: '.75' }));
        });
      }
      this.layout = drawPatternPlan(over, pack, vis, view, x, vx, y, w, 0, h);
      drawOrderRange(over, this.range, xi, y, w, 0, h, this.layout);
      while (over.firstChild !== candles) under.appendChild(over.firstChild);
      candles.remove();
    }
    this.onDraw(performance.now() - t0);
  }

  // SVG 不接收指针事件，气泡说明改由十字线位置命中
  hit(point) {
    const item = point && this.layout && this.layout.marks.find(({ box: b }) =>
      point.x >= b.x1 && point.x <= b.x2 && point.y >= b.y1 && point.y <= b.y2);
    if (!item) return null;
    const { mk } = item;
    const watch = this.pack.observeOnly;
    return (watch ? '仅观察 · ' : '') + patternWording(mk.dir > 0 ? '做多信号' : '做空信号', watch) + ' · ' + mk.pattern.name +
      '\n' + (watch ? '参考 ' : '开仓 ') + px(mk.entry) + '  止损 ' + px(mk.sl) +
      '\nTP1 ' + px(mk.tp1) + '  TP2 ' + px(mk.tp2);
  }
}
