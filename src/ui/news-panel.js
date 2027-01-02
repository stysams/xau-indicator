// 新闻面板：金十与美联储合并后的唯一新闻列表，以及风险提示、高风险暂停开关与手动 AI 解读。
import { fmtHms, fmtMd } from '../core/format.js';
import { newsProblem, newsRule } from '../indicators/pattern-news.js';
import { currentPatternNews, recheckNews, syncPatternNews } from '../net/pattern-news.js';
import { $, state } from '../state.js';
import { syncPatternNewsAi } from './pattern-news-ai.js';

const VIEW_KEY = 'gold-minute-news-view';
const STATUS_MS = 5000;
const MAX_ROWS = 80;
const view = { kind: 'all', related: false, folded: false, pos: null };
let drag = null;
let lastRisk = '';
let lastList = '';

const isMobile = () => window.matchMedia('(max-width: 768px)').matches;

function loadView() {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}');
    if (Object.hasOwn(KINDS, saved.tab)) view.kind = saved.tab;
    view.related = saved.related === true;
    if (Number.isFinite(saved.pos?.x) && Number.isFinite(saved.pos?.y)) view.pos = { x: saved.pos.x, y: saved.pos.y };
  } catch { /* 记录损坏时使用默认布局 */ }
}

function saveView() {
  try { localStorage.setItem(VIEW_KEY, JSON.stringify({ tab: view.kind, related: view.related, pos: view.pos })); } catch {}
}

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

// 标题来自外部，只作为文本写入。链接仅接受不带凭据的 HTTPS 地址。
function titleNode(item) {
  try {
    const url = new URL(item.url);
    if (url.protocol === 'https:' && !url.username && !url.password) {
      const link = element('a', '', item.title);
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      return link;
    }
  } catch { /* 没有有效地址时只显示标题 */ }
  return element('span', '', item.title || '标题缺失');
}

function fullTime(ms) {
  return Number.isFinite(ms) && ms > 0 ? fmtMd(ms / 1000) + ' ' + fmtHms(ms / 1000) : '未知';
}

function feedRow(item, today, rank) {
  const row = element('li');
  const day = fmtMd(item.publishedAt / 1000);
  const time = element('time', 'num', (day === today ? '' : day + ' ') + fmtHms(item.publishedAt / 1000).slice(0, 5));
  time.dateTime = new Date(item.publishedAt).toISOString();
  time.title = '发布 ' + fullTime(item.publishedAt) + '，本机首次获取 ' + fullTime(item.receivedAt);
  const main = element('div');
  main.append(titleNode(item));
  if (item.text) main.append(element('p', '', item.text));
  const rule = newsRule(item);
  main.append(element('small', rule?.high ? 'is-high' : '', [item.source || '来源未知', rule?.category,
    rule?.high && '高风险事件词', rank && 'AI 解读第 ' + rank + ' 条'].filter(Boolean).join(' · ')));
  row.append(time, main);
  return row;
}

const KINDS = { all: '新闻', flash: '快讯', article: '资讯', fed: '美联储新闻' };
const REPEAT_MS = 3600000;
const itemKey = (item) => item.id || item.source + item.title;

// 金十偶尔把同一条快讯连发两次。一小时内来源和标题都相同的，只留最新一条。
function dropRepeats(items) {
  const last = new Map();
  return items.filter((item) => {
    const key = item.source + item.title;
    const repeat = last.get(key) - item.publishedAt <= REPEAT_MS;
    last.set(key, item.publishedAt);
    return !repeat;
  });
}

// 所有来源只进这一个列表。AI 解读用到的条目直接在列表里标号，不另外列一份。
function renderList(feed) {
  const rank = new Map(currentPatternNews().items.slice(0, 3).map((item, i) => [itemKey(item), i + 1]));
  const all = (Array.isArray(feed?.items) ? feed.items : []).filter((item) => view.kind === 'all' || item.kind === view.kind);
  // 快讯几小时就能占满行数上限。美联储条目很少，始终保留。
  const items = dropRepeats(all.filter((item) => !view.related || newsRule(item)))
    .filter((item, i) => i < MAX_ROWS || item.kind === 'fed' || rank.has(itemKey(item)));
  const today = fmtMd(Date.now() / 1000);
  // 没有新内容时保留原节点，避免滚动位置和键盘焦点丢失。
  const key = JSON.stringify([view.kind, view.related, today,
    items.map((item) => [itemKey(item), item.title, item.text, rank.get(itemKey(item))])]);
  if (key !== lastList) {
    lastList = key;
    $('newsList').replaceChildren(...items.map((item) => feedRow(item, today, rank.get(itemKey(item)))));
  }
  const name = KINDS[view.kind];
  const prefix = { flash: '金十快讯', article: '金十资讯', fed: '美联储' }[view.kind] || '';
  const down = feed?.failed || feed?.sources?.some((s) => !s.ok && s.name.startsWith(prefix));
  $('newsEmpty').hidden = items.length > 0;
  $('newsEmpty').textContent = !feed ? '正在读取新闻…' :
    all.length ? '最近没有与黄金相关的' + name + '，取消「只看相关」可查看全部。' :
    down ? '暂时没有读到' + name + '。' : '暂无' + name + '。';
}

function renderStatus() {
  const news = currentPatternNews();
  const high = news.level === 'high' || news.recent;
  $('btnNews').setAttribute('aria-pressed', String(state.newsOpen));
  $('btnNews').setAttribute('aria-label', high ? '新闻，有高风险提示' : '新闻');
  $('newsDot').hidden = !high;
  if (!state.newsOpen) return;
  $('patNews').textContent = state.paused ? '已暂停更新' : news.label;
  $('patNews').classList.toggle('is-warn', news.level !== 'normal' || news.recent);
  $('patNewsWhy').textContent = state.paused ? '行情处于暂停状态，点击顶栏「继续」后恢复读取新闻。' : news.why;
  $('patNewsChecked').textContent = news.checkedAt ? fmtHms(news.checkedAt / 1000) + ' 检查' : '尚未检查';
  $('patPauseState').textContent = state.patternNewsPause ? '已开启' : '已关闭';
  $('newsSetup').hidden = !['token', 'auth'].includes(newsProblem(state.patternNews));
  const items = news.items.slice(0, 3);
  const key = JSON.stringify(items);
  if (key !== lastRisk) {
    lastRisk = key;
    syncPatternNewsAi();
  }
}

function applyPos() {
  const box = $('newsPanel');
  if (box.hidden || drag) return;
  box.classList.add('is-placed');
  if (isMobile()) {
    box.removeAttribute('style');
    return;
  }
  const chart = $('chartWrap').getBoundingClientRect();
  const want = view.pos || { x: chart.left + 14, y: Math.max(54, Math.min(chart.top + 10, window.innerHeight * 0.2)) };
  const x = Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, want.x));
  const y = Math.max(8, Math.min(window.innerHeight - 148, want.y));
  Object.assign(box.style, { left: x + 'px', top: y + 'px', right: 'auto', maxHeight: window.innerHeight - y - 8 + 'px' });
}

export function renderNewsPanel() {
  const box = $('newsPanel');
  box.hidden = !state.newsOpen;
  renderStatus();
  if (!state.newsOpen) return;
  box.classList.toggle('is-folded', view.folded);
  $('btnNewsFold').textContent = view.folded ? '展开' : '收起';
  $('btnNewsFold').setAttribute('aria-expanded', String(!view.folded));
  document.querySelectorAll('button[data-news-kind]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.newsKind === view.kind));
  });
  $('newsRelated').checked = view.related;
  renderList(state.patternNews);
  applyPos();
}

function setOpen(open) {
  state.newsOpen = open;
  renderNewsPanel();
  syncPatternNews();
}

function bindDrag() {
  const box = $('newsPanel');
  const handle = $('newsDrag');
  const end = (e) => {
    if (e.pointerId !== drag?.id) return;
    const moved = drag.moved;
    drag = null;
    box.classList.remove('is-dragging');
    document.body.classList.remove('is-float-drag');
    if (moved) {
      const r = box.getBoundingClientRect();
      view.pos = { x: Math.round(r.left), y: Math.round(r.top) };
      saveView();
    }
    applyPos();
  };
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || isMobile() || e.target.closest('button')) return;
    e.preventDefault();
    const r = box.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
    box.classList.add('is-dragging');
    document.body.classList.add('is-float-drag');
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (e.pointerId !== drag?.id) return;
    drag.moved = true;
    box.style.left = Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, e.clientX - drag.dx)) + 'px';
    box.style.top = Math.max(8, Math.min(window.innerHeight - 148, e.clientY - drag.dy)) + 'px';
  });
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('dblclick', (e) => {
    if (isMobile() || e.target.closest('button')) return;
    view.pos = null;
    saveView();
    applyPos();
  });
  window.addEventListener('resize', applyPos);
}

export function bindNewsPanel() {
  loadView();
  $('btnNews').addEventListener('click', () => {
    setOpen(!state.newsOpen);
    if (state.newsOpen && isMobile()) $('newsPanel').scrollIntoView({ block: 'start' });
  });
  $('btnNewsClose').addEventListener('click', () => {
    setOpen(false);
    $('btnNews').focus();
  });
  $('btnNewsFold').addEventListener('click', () => {
    view.folded = !view.folded;
    renderNewsPanel();
  });
  document.querySelectorAll('button[data-news-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      view.kind = btn.dataset.newsKind;
      saveView();
      renderNewsPanel();
    });
  });
  $('newsRelated').addEventListener('change', (e) => {
    view.related = e.target.checked;
    saveView();
    renderNewsPanel();
  });
  $('btnNewsRecheck').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '正在检查…';
    await recheckNews();
    btn.disabled = false;
    btn.textContent = '重新检查';
  });
  // 解读结果按编号引用，切回全部来源，保证对应条目看得到。
  $('patNewsAi').addEventListener('click', () => {
    view.kind = 'all';
    view.related = false;
    renderNewsPanel();
  });
  bindDrag();
  renderNewsPanel();
  // 高风险提示按发布时间到期，没有新消息时也要更新。
  setInterval(() => {
    renderStatus();
    if (state.newsOpen) renderList(state.patternNews);
  }, STATUS_MS);
}
