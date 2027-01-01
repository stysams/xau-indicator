import { px } from '../core/format.js';
import { bollSt } from '../ui/indicator-menu.js';
import { $, state } from '../state.js';

const AVERAGE_COLORS = ['var(--accent)', 'var(--warn)', 'var(--accent-2)', 'var(--ink-1)', 'var(--up)', 'var(--down)', 'var(--ink-2)'];

export function averageColor(i) { return AVERAGE_COLORS[i % AVERAGE_COLORS.length]; }

const lastOf = (arr) => (arr && arr.length ? arr[arr.length - 1] : null);

// 已开指标在最后一根可见 K 线上的读数，主图上方和小窗共用
export function legendItems(view, st, lastIndex) {
  const items = [];
  const add = (text, color) => items.push({ text, color });
  if (state.ind.st && st && st.ok && st.st[lastIndex] != null) {
    add('超级趋势(' + st.period + ',' + st.mult + ') ' + px(st.st[lastIndex]), st.dir[lastIndex] > 0 ? 'var(--up)' : 'var(--down)');
  }
  if (state.ind.boll && lastOf(view.bollMid) != null) {
    const color = bollSt(2).line;
    add('BOLL(' + (state.bollN || 20) + ',' + (state.bollK || 2) + ')', color);
    if (state.ind.boll2) add('上 ' + px(lastOf(view.bollUp)), color);
    add('中 ' + px(lastOf(view.bollMid)), color);
    if (state.ind.boll2) add('下 ' + px(lastOf(view.bollDn)), color);
  }
  (view.averageSeries || []).forEach((line, i) => {
    const v = lastOf(line.values);
    if (v != null) add(line.label + ' ' + px(v), averageColor(i));
  });
  if (state.ind.vwap && lastOf(view.vwap) != null) add('日内均价 ' + px(lastOf(view.vwap)), 'var(--accent-2)');
  return items;
}

let shown = '';

export function renderChartLegend(view, st, lastIndex) {
  const el = $('chartLegend');
  if (!el) return;
  const items = view ? legendItems(view, st, lastIndex) : [];
  const key = JSON.stringify(items);
  if (key === shown) return;
  shown = key;
  el.hidden = !items.length;
  el.replaceChildren(...items.map((item) => {
    const span = document.createElement('span');
    span.textContent = item.text;
    span.style.color = item.color;
    return span;
  }));
}
