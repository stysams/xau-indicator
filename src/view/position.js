import { px } from '../core/format.js';
import { NOW_MODE_LABEL } from '../indicators/pattern-now.js';
import { getPatternPlan } from '../indicators/pattern.js';
import { judge } from '../judge/judge.js';
import { mtfBias } from '../judge/votes.js';
import { $, state } from '../state.js';
import { markPrice } from '../trade/fast.js';
import { openSignalView } from './trade-overlay.js';

// 持仓卡片与小窗共用的摘要。优先级：形态开单 → 开单信号 → 分钟辅助判断。
// tone：up / down 为涨跌色，warn 为待确认，flat 为中性；levels 供小窗画水平线
const side = (dir) => (dir > 0 ? '多' : '空');
const toneOf = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
const signed = (v) => (v > 0 ? '+' : '') + px(v);

function pnlOf(pts, risk) {
  if (pts == null || !Number.isFinite(pts)) return null;
  const r = risk > 0 ? pts / risk : null;
  return { text: signed(pts) + ' 点' + (r == null ? '' : ' / ' + (r > 0 ? '+' : '') + r.toFixed(2) + 'R'), short: signed(pts) + ' 点', tone: toneOf(pts) };
}

function levelsOf(entryName, lv, slName) {
  return [
    { key: 'entry', name: entryName, price: lv && lv.entry, tone: 'entry' },
    { key: 'sl', name: slName, price: lv && lv.sl, tone: 'sl' },
    { key: 'tp1', name: lv && lv.hitTp1 ? 'TP1 已达' : 'TP1', price: lv && lv.tp1, tone: 'tp' },
    { key: 'tp2', name: 'TP2', price: lv && lv.tp2, tone: 'tp' },
  ];
}

const cellsOf = (levels) => levels.map((x) => ({ name: x.name, value: px(x.price), tone: x.price == null ? 'muted' : x.tone }));

function patternView(klines) {
  const pack = getPatternPlan(klines, state.ticker);
  const observe = !!pack.observeOnly;
  const mode = NOW_MODE_LABEL[pack.mode || state.patternMode] || '';
  const o = pack.ok ? pack.active : null;
  const ref = o || (pack.ok && (pack.forming || pack.watch)) || null;
  const lv = o || (pack.ok && pack.watch) || null;
  const slName = o && o.breakeven ? (pack.mode === 'kc' ? '移动止损' : '保本止损') : '止损';
  const levels = levelsOf(o && !observe ? '入场' : '参考价', lv, slName);
  let head = '观望中', tone = 'flat', sub = pack.trendLab || pack.why || '等待行情';
  if (o) {
    head = (observe ? '仅观察 · 偏' : '持仓 · ') + side(o.dir);
    tone = toneOf(o.dir);
    sub = o.pattern ? o.pattern.name : '';
  } else if (ref) {
    head = (observe ? '仅观察 · 偏' : '预备 · ') + side(ref.dir);
    tone = 'warn';
    sub = pack.forming ? pack.forming.name + ' 形成中' : pack.watch.kind === 'rev' ? '极值反转观察' : ref.dir > 0 ? '等待回踩' : '等待反抽';
  }
  return {
    kind: 'pattern', title: '形态开单', head, tone, sub: [mode, sub].filter(Boolean).join(' · '),
    pnl: o ? pnlOf(pack.pnlPts, Math.abs(o.entry - o.origSl)) : null,
    levels: o ? levels : [], cells: cellsOf(levels), marks: pack.ok ? pack.signals || pack.marks || [] : [], observe,
  };
}

function fastView() {
  const sig = openSignalView();
  const t = sig.show;
  const open = sig.mode === 'open';
  const levels = [
    { key: 'entry', name: '入场', price: t && t.entry, tone: 'entry' },
    { key: 'sl', name: '止损', price: t && t.sl, tone: 'sl' },
    { key: 'tp1', name: '止盈', price: t && t.tp, tone: 'tp' },
  ];
  const now = open ? markPrice(t.dir, state.ticker) : null;
  return {
    kind: 'fast', title: '开单信号', head: sig.title, tone: sig.mode === 'armed' ? 'warn' : toneOf(sig.mode === 'done' ? t.pnl : sig.dir),
    sub: sig.why || '1 分、5 分定方向，10 秒触发',
    pnl: now == null ? null : pnlOf(t.dir * (now - t.entry), Math.abs(t.entry - t.sl)),
    levels: open ? levels : [], cells: cellsOf(levels), marks: [], observe: false,
  };
}

const BIAS_TFS = [['1m', '1分'], ['5m', '5分'], ['15m', '15分'], ['1h', '1小时']];

function biasView(klines, known) {
  const j = known || judge(klines, state.ticker, state.mtf);
  return {
    kind: 'bias', title: '分钟判断', head: j.dir, tone: j.cls === 'bull' ? 'up' : j.cls === 'bear' ? 'down' : 'flat', sub: j.agree || '', pnl: null, levels: [],
    cells: BIAS_TFS.map(([tf, name]) => {
      const b = mtfBias(tf === state.tf ? klines : state.mtf[tf]);
      return { name, value: b.label, tone: b.vote ? toneOf(b.vote) : 'muted' };
    }),
    marks: [], observe: false,
  };
}

export function positionView(klines, judged) {
  if (!klines || !klines.length) return null;
  if (state.ind.pattern) return patternView(klines);
  if (state.ind.fast) return fastView();
  return biasView(klines, judged);
}

function put(el, tag, cls, text) {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  el.appendChild(node);
}

let shown = '';

// 手机端主图下方的卡片；宽屏由左侧栏和浮动面板显示，样式里隐藏
export function renderPositionCard(klines, judged) {
  const box = $('posCard');
  if (!box) return;
  const v = positionView(klines, judged);
  const key = v ? JSON.stringify([v.kind, v.head, v.tone, v.sub, v.pnl, v.cells]) : '';
  if (!v || key === shown) return;
  shown = key;
  $('posHead').textContent = v.head;
  $('posHead').className = 'pos-head is-' + v.tone;
  $('posSub').textContent = v.sub;
  $('posPnl').textContent = v.pnl ? v.pnl.text : '';
  $('posPnl').className = 'pos-pnl num is-' + (v.pnl ? v.pnl.tone : 'flat');
  $('btnPosPattern').hidden = v.kind !== 'bias';
  const grid = $('posCells');
  grid.replaceChildren();
  v.cells.forEach((c) => {
    const cell = document.createElement('div');
    cell.className = 'is-' + c.tone;
    put(cell, 'dt', '', c.name);
    put(cell, 'dd', 'num', c.value);
    grid.appendChild(cell);
  });
}
