import { fmtAxis, fmtClock, px } from '../core/format.js';
import { markPill } from '../indicators/pattern-status.js';
import { getSuperTrend } from '../indicators/supertrend.js';
import { barsForChart } from '../net/rest.js';
import { mkt, state } from '../state.js';
import { bollSt } from '../ui/indicator-menu.js';
import { averageColor } from './legend.js';
import { positionView } from './position.js';
import { chartSlice, chartXScale } from './viewport.js';

// 小窗画面。系统画中画只能放视频画面，所以整张图画在画布上；网页内小窗和桌面小窗也用同一张。
// 以 560 × 315 为基准排版，窗口更宽或更高时多出来的空间给主图
export const MINI_W = 560, MINI_H = 315;

const PAD = 12;
const AXIS_W = 58;
const PANEL_W = 160;
const TF_NAME = { '10s': '10秒', '1m': '1分', '3m': '3分', '5m': '5分', '15m': '15分', '1h': '1时', '4h': '4时', '1d': '1日' };
// 行情推送每 20 秒至少有一次心跳，超过这个时间没消息就标出来
const STALE_MS = 30000;

function theme() {
  const css = getComputedStyle(document.documentElement);
  const get = (name) => css.getPropertyValue(name).trim();
  const t = {
    bg: get('--bg'), panel: get('--panel-2'), border: get('--border'), grid: get('--grid'),
    ink1: get('--ink-1'), ink2: get('--ink-2'), ink3: get('--ink-3'),
    up: get('--up'), down: get('--down'), warn: get('--warn'),
    entry: get('--lv-entry'), sl: get('--lv-sl'), tp: get('--lv-tp'),
    font: get('--font'), onFill: get('--on-fill'),
  };
  t.color = (v) => (/^var\((--[\w-]+)\)$/.test(v) ? get(v.slice(4, -1)) : v);
  // 气泡自带的固定颜色，黑夜模式下同样往白色提亮
  const lift = parseFloat(get('--lift')) / 100 || 0;
  t.lift = (hex) => 'rgb(' + [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(c + (255 - c) * lift);
  }).join(',') + ')';
  return t;
}

function freshness(now) {
  if (state.paused) return '已暂停';
  if (!state.wsOk) return '轮询';
  const quiet = now - state.wsMsgAt;
  return quiet > STALE_MS ? Math.round(quiet / 1000) + ' 秒无更新' : '实时';
}

// paintChart 给定时图表区由它来画（手机端照搬主图），否则用这里的简化画法
export function drawMini(ctx, width, height, paintChart) {
  const s = Math.min(width / MINI_W, height / MINI_H);
  const w = width / s, h = height / s;
  const t = theme();
  ctx.setTransform(s, 0, 0, s, 0, 0);
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  ctx.fillStyle = t.bg;
  ctx.fillRect(0, 0, w, h);

  const text = (str, x, y, size, color, opt = {}) => {
    ctx.font = (opt.weight || 500) + ' ' + size + 'px ' + t.font;
    ctx.fillStyle = color;
    ctx.textAlign = opt.align || 'left';
    ctx.textBaseline = opt.base || 'alphabetic';
    ctx.fillText(str, x, y, opt.max);
    return ctx.measureText(str).width;
  };
  const roundRect = (x, y, rw, rh, r) => {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, rw, rh, r);
    else ctx.rect(x, y, rw, rh);
  };
  const tones = { up: t.up, down: t.down, warn: t.warn, flat: t.ink1, entry: t.ink1, sl: t.sl, tp: t.tp, muted: t.ink3 };

  const klines = barsForChart();
  const tk = state.ticker;
  const view = klines.length ? positionView(klines) : null;
  text(mkt().name + ' · ' + (view ? view.title : mkt().symbol), PAD, 30, 18, t.ink1, { weight: 700 });
  text(freshness(Date.now()) + ' · ' + (TF_NAME[state.tf] || state.tf) + ' · ' + fmtClock(), w - PAD - 4, 29, 13, t.ink3, { align: 'right' });
  const last = tk && tk.last != null ? tk.last : klines.length ? klines[klines.length - 1].c : null;
  const chg = tk ? tk.chg : null;
  const priceW = text(px(last), PAD, 62, 30, chg == null ? t.ink1 : chg >= 0 ? t.up : t.down, { weight: 800 });
  if (chg != null) text((chg >= 0 ? '+' : '') + chg.toFixed(2) + '%', PAD + priceW + 12, 61, 15, chg >= 0 ? t.up : t.down, { weight: 700 });
  if (!klines.length) {
    text('正在加载 ' + mkt().symbol, w / 2, h / 2 + 20, 16, t.ink3, { align: 'center' });
    return;
  }

  // 右侧点位
  const panelX = w - PAD - PANEL_W;
  const top = 74;
  const panelH = h - top - 10;
  ctx.fillStyle = t.panel;
  roundRect(panelX, top, PANEL_W, panelH, 10);
  ctx.fill();
  ctx.strokeStyle = t.border;
  ctx.lineWidth = 1;
  ctx.stroke();
  text(view.head, panelX + 12, top + 27, 18, tones[view.tone] || t.ink1, { weight: 800, max: PANEL_W - 24 });
  text(view.sub, panelX + 12, top + 47, 12, t.ink2, { max: PANEL_W - 24 });
  const rows = view.cells.slice();
  if (view.pnl) rows.push({ name: '浮盈', value: view.pnl.short, tone: view.pnl.tone });
  const step = Math.min(34, (panelH - 62) / Math.max(1, rows.length));
  rows.forEach((row, i) => {
    const y = top + 62 + step * (i + 0.5);
    text(row.name, panelX + 12, y, 13.5, t.ink2, { base: 'middle' });
    text(row.value, panelX + PANEL_W - 12, y, 16, tones[row.tone] || t.ink1, { base: 'middle', align: 'right', weight: 700 });
  });

  if (paintChart) {
    paintChart(ctx, 6, top - 6, panelX - 12, h - top - 14);
    text('仅行情分析，不下单', PAD, h - 7, 11, t.ink3);
    return;
  }

  // 主图
  const left = PAD, right = panelX - 8 - AXIS_W;
  const macdH = state.ind.macd ? 38 : 0;
  const bottom = h - 36 - (macdH ? macdH + 8 : 0);
  const count = Math.max(20, Math.floor((right - left) / 7));
  const v = chartSlice(klines, { count: count, end: klines.length + 1 });
  const scale = chartXScale(v, left, right);
  const x = scale.local;
  const i0 = Math.max(0, v.start);
  let lo = Infinity, hi = -Infinity;
  const fit = (arr) => arr.forEach((p) => { if (p != null) { lo = Math.min(lo, p); hi = Math.max(hi, p); } });
  fit(v.bars.map((b) => b.l));
  fit(v.bars.map((b) => b.h));
  const span = hi - lo || 1;
  const baseLo = lo, baseHi = hi;
  const lines = [];
  if (state.ind.boll) {
    const color = bollSt(2).line;
    if (state.ind.boll2) lines.push([v.bollUp, color, 1.2], [v.bollDn, color, 1.2]);
    lines.push([v.bollMid, color, 1]);
  }
  v.averageSeries.forEach((line, i) => lines.push([line.values, t.color(averageColor(i)), 1.2]));
  if (state.ind.vwap) lines.push([v.vwap, t.color('var(--accent-2)'), 1.2]);
  const st = state.ind.st ? getSuperTrend(klines) : null;
  const stPart = (arr) => arr.slice(i0, i0 + v.bars.length);
  if (st && st.ok) lines.push([stPart(st.up), t.up, 2], [stPart(st.dn), t.down, 2]);
  lines.forEach((line) => fit(line[0]));
  // 离得太远的点位只在右侧列出，不为它压扁 K 线
  const levels = view.levels.filter((lv) => lv.price != null && lv.price > baseLo - span * 0.7 && lv.price < baseHi + span * 0.7);
  fit(levels.map((lv) => lv.price));
  const gap = (hi - lo) * 0.07 || 1;
  lo -= gap;
  hi += gap;
  const y = (p) => top + 4 + (hi - p) / (hi - lo) * (bottom - top - 4);

  ctx.lineWidth = 1;
  for (let i = 0; i < 5; i++) {
    const p = lo + (hi - lo) * i / 4;
    ctx.strokeStyle = t.grid;
    ctx.beginPath();
    ctx.moveTo(left, y(p));
    ctx.lineTo(right, y(p));
    ctx.stroke();
    if (last == null || Math.abs(y(p) - y(last)) > 14) text(px(p), right + 5, y(p), 11.5, t.ink3, { base: 'middle', max: AXIS_W - 4 });
  }
  const marksX = Math.max(1, Math.round(v.bars.length / 4));
  for (let i = Math.floor(marksX / 2); i < v.bars.length; i += marksX) {
    text(fmtAxis(v.bars[i].t), x(i), bottom + 15, 11.5, t.ink3, { align: 'center' });
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, right - left, bottom - top + 2);
  ctx.clip();
  const path = (arr, yOf) => {
    ctx.beginPath();
    let on = false;
    arr.forEach((p, i) => {
      if (p == null) { on = false; return; }
      if (on) ctx.lineTo(x(i), yOf(p));
      else ctx.moveTo(x(i), yOf(p));
      on = true;
    });
    ctx.stroke();
  };
  levels.forEach((lv) => {
    ctx.strokeStyle = t[lv.tone];
    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(left, y(lv.price));
    ctx.lineTo(right, y(lv.price));
    ctx.stroke();
  });
  ctx.setLineDash([]);
  const body = Math.max(1.5, Math.min(9, scale.slotW * 0.66));
  v.bars.forEach((b, i) => {
    ctx.strokeStyle = ctx.fillStyle = b.c >= b.o ? t.up : t.down;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x(i), y(b.h));
    ctx.lineTo(x(i), y(b.l));
    ctx.stroke();
    const yo = y(Math.max(b.o, b.c));
    ctx.fillRect(x(i) - body / 2, yo, body, Math.max(1.2, y(Math.min(b.o, b.c)) - yo));
  });
  lines.forEach(([arr, color, lw]) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    path(arr, y);
  });

  const pill = (str, cx, cy, color, hollow) => {
    ctx.font = '700 11.5px ' + t.font;
    const pw = ctx.measureText(str).width + 10;
    const bx = Math.max(left + 1, Math.min(right - pw - 1, cx - pw / 2));
    const by = Math.max(top + 1, Math.min(bottom - 18, cy - 8.5));
    ctx.fillStyle = hollow ? t.bg : color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    roundRect(bx, by, pw, 17, 4);
    ctx.fill();
    ctx.stroke();
    text(str, bx + pw / 2, by + 9, 11.5, hollow ? color : t.onFill, { align: 'center', base: 'middle', weight: 700 });
  };
  view.marks.forEach((mk) => {
    const i = mk.i - i0;
    if (i < 0 || i >= v.bars.length) return;
    const below = mk.below != null ? mk.below : mk.dir > 0;
    const color = mk.color ? t.lift(mk.color) : (mk.kind === 'weak' ? t.warn : mk.dir > 0 ? t.up : t.down);
    const label = mk.text || markPill(mk) || (view.observe ? '偏' : '开') + (mk.dir > 0 ? '多' : '空');
    pill(label, x(i), below ? y(v.bars[i].l) + 15 : y(v.bars[i].h) - 15, color, view.observe);
  });
  let lastTag = -Infinity;
  levels.slice().sort((a, b) => y(a.price) - y(b.price)).forEach((lv) => {
    lastTag = Math.max(y(lv.price), lastTag + 19);
    pill(lv.name + ' ' + px(lv.price), left, lastTag, t[lv.tone], view.observe);
  });
  ctx.restore();

  if (last != null && last >= lo && last <= hi) {
    ctx.fillStyle = t.ink1;
    roundRect(right + 2, y(last) - 9, AXIS_W, 18, 4);
    ctx.fill();
    text(px(last), right + 2 + AXIS_W / 2, y(last) + 0.5, 11.5, t.bg, { align: 'center', base: 'middle', weight: 700, max: AXIS_W - 6 });
  }

  if (macdH) {
    const mTop = bottom + 21;
    const all = v.macdHist.concat(v.macdDif, v.macdDea).filter((p) => p != null);
    const max = Math.max(1e-9, ...all.map(Math.abs));
    const yM = (p) => mTop + macdH / 2 - p / max * macdH / 2;
    v.macdHist.forEach((p, i) => {
      if (p == null) return;
      ctx.fillStyle = p >= 0 ? t.up : t.down;
      ctx.globalAlpha = 0.5;
      ctx.fillRect(x(i) - body / 2, Math.min(yM(0), yM(p)), body, Math.max(1, Math.abs(yM(p) - yM(0))));
    });
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = t.color('var(--macd-dif)');
    path(v.macdDif, yM);
    ctx.strokeStyle = t.color('var(--macd-dea)');
    path(v.macdDea, yM);
    text('MACD', right + 5, mTop + macdH / 2, 11.5, t.ink3, { base: 'middle' });
  }
  text('仅行情分析，不下单', left + 2, h - 7, 11, t.ink3);
}
