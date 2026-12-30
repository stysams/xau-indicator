import { $, mkt, state } from '../state.js';
import { fmtMd, fmtHms, px } from '../core/format.js';
import { updateComparison } from '../indicators/pattern-comparison.js';

let tabs = [];
let active;
let currentChart = '';

function selectTab(tab, focus = false) {
  if (tab.hidden) tab = $('btnPatternSignal');
  const changed = active !== tab;
  active = tab;
  for (const item of tabs) {
    const selected = item === tab;
    item.tabIndex = selected ? 0 : -1;
    item.setAttribute('aria-selected', String(selected));
    const pane = $(item.getAttribute('aria-controls'));
    pane.hidden = !selected;
    if (selected && changed) pane.scrollTop = 0;
  }
  const inspection = $('patInspection');
  inspection.hidden = true;
  inspection.dataset.tool = '';
  $('patOverview').hidden = false;
  $('btnPatternShape').setAttribute('aria-expanded', 'false');
  $('patSignalPage').scrollTop = 0;
  if (focus) tab.focus({ preventScroll: true });
}

export function inspecting(tool) {
  return $('patInspection').dataset.tool === tool;
}

export function inspectPattern(tool) {
  selectTab($('btnPatternSignal'));
  if (!tool) return;
  $('patInspection').dataset.tool = tool;
  $('patInspection').hidden = false;
  $('patOverview').hidden = true;
  $('btnPatternShape').setAttribute('aria-expanded', String(tool === 'shape'));
}

export function bindPatternPages() {
  tabs = Array.from($('patternBox').querySelectorAll('[role="tab"]'));
  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (e) => {
      const visible = tabs.filter((item) => !item.hidden);
      const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      if (!delta && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      const index = e.key === 'Home' ? 0 : e.key === 'End' ? visible.length - 1 :
        (visible.indexOf(tab) + delta + visible.length) % visible.length;
      selectTab(visible[index], true);
    });
  }
  $('patFilterLink').addEventListener('click', () => selectTab($('btnPatternFilters'), true));
  $('patBack').addEventListener('click', () => selectTab($('btnPatternSignal'), true));
  // 小面板展开统计详情时只滚动总览内容，图表和页面保持原位。
  const stats = $('patStats');
  stats.addEventListener('toggle', () => {
    if (!stats.open || !stats.offsetHeight) return;
    const pane = $('patSignalPage');
    const rect = stats.getBoundingClientRect(), visible = pane.getBoundingClientRect();
    const shift = Math.min(rect.top - visible.top, rect.bottom - visible.bottom);
    if (shift > 0) pane.scrollTop += shift;
  });
  selectTab($('btnPatternSignal'));
}

export function syncPatternPages(mode, pack, bars) {
  const enhanced = mode === 'enhanced' && state.mkt === 'xau' && state.tf === '1m';
  const chart = [state.mkt, state.tf, mode].join('/');
  if (currentChart !== chart) {
    currentChart = chart;
    $('patInstrument').textContent = mkt().name + ' · ' + state.tf;
    $('btnPatternFilters').hidden = $('btnPatternNews').hidden = !enhanced;
    selectTab($('btnPatternSignal'));
  }
  if (inspecting('now') && $('patNowRow').hidden) inspectPattern(null);
  const info = pack.enhanced;
  $('patFilterWait').hidden = !!info;
  $('patFilterLink').hidden = !info || !!pack.active;
  if (info) $('patBackdrop').textContent = '15 分钟' + info.trend + ' · 1 分钟' + info.regime.label;
  const high = info?.news?.level === 'high';
  $('patPauseState').textContent = state.patternNewsPause ? '已开启' : '已关闭';
  $('btnPatternNews').classList.toggle('has-alert', high);
  $('btnPatternNews').setAttribute('aria-label', high ? '新闻，有高风险提示' : '新闻');
  $('btnPatternSignal').classList.toggle('has-alert', !!$('patTf').querySelector('.is-fresh'));
  $('patPeriodNote').hidden = !$('patTf').hidden;
  $('patVerdictDetail').textContent = enhanced ? '' : $('patVerdict').title;
  $('patComparison').hidden = !enhanced;
  if (enhanced) {
    const data = pack.comparison;
    if (data) comparison = updateComparison(bars, data.end, data.sample);
    else comparison ??= updateComparison([], -1, null);
    showComparison(comparison, !!data);
  }
}

let comparison = null;
let lastDrawn;
let lastReady;
const groups = { pass: '通过', blocked: '拦截', calendar: '经济日历', news: '新闻', trend: '趋势', cost: '成本', dxy: '美元指数' };

function showComparison(data, ready) {
  if (lastDrawn === data && lastReady === ready) return;
  lastDrawn = data;
  lastReady = ready;
  $('patCompareCounts').textContent = data ? '共 ' + data.total + ' 笔 · 跟踪中 ' + data.pending + ' · 缺行情 ' + data.missing : '';
  const rows = [];
  for (const [key, title] of Object.entries(groups)) {
    const subgroup = key !== 'pass' && key !== 'blocked';
    const stats = subgroup ? data?.groups[key] : data?.[key];
    if (subgroup && !stats?.total) continue;
    const row = document.createElement('tr');
    if (subgroup) row.className = 'pat-breakdown';
    const values = [title, String(stats?.total || 0), stats?.total ? (stats.winRate * 100).toFixed(1) + '%' : '—',
      stats?.total ? (stats.avgR > 0 ? '+' : '') + stats.avgR.toFixed(3) + 'R' : '—'];
    for (const [i, text] of values.entries()) {
      const cell = document.createElement(i ? 'td' : 'th');
      if (!i) cell.scope = 'row';
      cell.textContent = text;
      row.append(cell);
    }
    rows.push(row);
  }
  $('patCompareRows').replaceChildren(...rows);
  $('patRecentSamples').hidden = !data?.recent.length;
  $('patSampleList').replaceChildren(...(data?.recent || []).map((row) => {
    const item = document.createElement('li');
    const result = document.createElement('span');
    const note = document.createElement('small');
    const time = row.t + 60;
    item.append(fmtMd(time) + ' ' + fmtHms(time).slice(0, 5) + (row.dir > 0 ? ' 偏多' : ' 偏空') + ' · ' + px(row.entry));
    result.textContent = row.net == null ? (row.missing ? '缺行情' : '跟踪中') :
      (row.net > 0 ? '+' : '') + row.net.toFixed(3) + 'R';
    note.textContent = row.reason ? groups[row.group] + '拦截 · ' + row.reason : '通过过滤';
    item.append(result, note);
    return item;
  }));
  $('patCompareNote').textContent = [
    !ready ? '等待实时行情同步。' : !data?.total ? '等待首个具备完整报价的候选信号。' : '两组独立跟踪，结果不代表组合收益。',
    data && !data.saved ? '当前无法保存到本机。' : '',
  ].join('');
}
