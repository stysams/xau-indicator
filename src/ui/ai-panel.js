import { AI_REASONING_LEVELS, normalizeAiBarCount, normalizeAiConfig, normalizeAiReasoning, resolveAiEndpoint } from '../core/ai-analysis.js';
import { DAY_BARS, buildDayInput, dayIdeaStatus, parseDayPlan } from '../core/ai-day.js';
import { CONTEXT_BARS, MARKET_TFS, buildMarketInput, parseMarketAnalysis } from '../core/ai-market.js';
import { marketPlanStatus, marketStage } from '../core/ai-status.js';
import { px } from '../core/format.js';
import { fmtBj, tzParts } from '../core/session.js';
import { NewsAiError } from '../core/news-ai.js';
import { patternCalendarAt } from '../indicators/pattern-calendar.js';
import { fetchMarketNews, marketErrorText, requestMarketAnalysis } from '../net/ai-market.js';
import { ensureBars } from '../net/kstore.js';
import { barsForChart } from '../net/rest.js';
import { $, mkt, state } from '../state.js';
import { activeAiDrawn } from '../view/ai-overlay.js';
import { drawChart } from '../view/chart.js';
import { bindAiPrompts, customPromptNames, loadAiPrompts } from './ai-prompt.js';
import { copyShot, downloadShot, renderShot } from './ai-shot.js';

const AI_CFG_KEY = 'gold-minute-ai-cfg';
const AI_POS_KEY = 'gold-minute-ai-pos';
const AI_DATA_KEY = 'gold-minute-ai-data';
const REQUEST_TIMEOUT = 300000;
const STATUS_MS = 3000;
const DIR_CLASS = { 偏多: 'is-up', 偏空: 'is-dn' };

let activeAbort = null;
let busyTickTimer = 0;
let busyStartedAt = 0;

const canRelay = () => location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const isMobile = () => window.matchMedia('(max-width: 768px)').matches;

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function loadAiState() {
  const read = (key) => {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
  };
  loadAiPrompts();
  const cfg = read(AI_CFG_KEY);
  if (cfg) state.aiConfig = normalizeAiConfig(cfg);
  const pos = read(AI_POS_KEY);
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) state.aiPos = { x: pos.x, y: pos.y };
  const data = read(AI_DATA_KEY);
  const valid = (packs) => Object.fromEntries(Object.entries(packs || {})
    .filter(([, p]) => p && p.plan && Array.isArray(p.plan.trends) && Array.isArray(p.plan.levels)));
  state.aiByMkt = valid(data && data.byMkt);
  state.aiDrawnByMkt = valid(data && data.drawnByMkt);
}

// 密钥默认只留在当前页面，勾选「记住密钥」后才写入浏览器存储。
function saveAiConfig() {
  const cfg = normalizeAiConfig(state.aiConfig);
  if (!cfg.rememberKey) cfg.key = '';
  try { localStorage.setItem(AI_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
}

function saveAiData() {
  try {
    localStorage.setItem(AI_DATA_KEY, JSON.stringify({ byMkt: state.aiByMkt, drawnByMkt: state.aiDrawnByMkt }));
  } catch (e) {}
}

function saveAiPos() {
  try {
    if (!state.aiPos) localStorage.removeItem(AI_POS_KEY);
    else localStorage.setItem(AI_POS_KEY, JSON.stringify(state.aiPos));
  } catch (e) {}
}

function clampAiPos(x, y) {
  const box = $('aiPanel');
  const pad = 8;
  const maxX = Math.max(pad, window.innerWidth - (box.offsetWidth || 400) - pad);
  const maxY = Math.max(pad, window.innerHeight - Math.min(box.offsetHeight || 420, 140) - pad);
  return {
    x: Math.round(Math.min(maxX, Math.max(pad, x))),
    y: Math.round(Math.min(maxY, Math.max(pad, y))),
  };
}

function applyAiPos() {
  const box = $('aiPanel');
  if (!box || box.hidden || state.aiDrag) return;
  box.classList.add('is-placed');
  if (isMobile()) {
    box.removeAttribute('style');
    return;
  }
  const r = $('chartWrap').getBoundingClientRect();
  const next = state.aiPos ? clampAiPos(state.aiPos.x, state.aiPos.y) :
    clampAiPos(r.right - box.offsetWidth - 74, Math.max(54, Math.min(r.top + 10, window.innerHeight * 0.2)));
  box.style.left = next.x + 'px';
  box.style.top = next.y + 'px';
  box.style.right = 'auto';
  // 拖到靠下位置时仍能滚动看到全部内容
  box.style.maxHeight = Math.max(132, window.innerHeight - next.y - 8) + 'px';
}

function setAiMsg(text, kind) {
  const el = $('aiMsg');
  el.hidden = !text;
  el.textContent = text || '';
  el.className = 'ai-msg' + (kind ? ' is-' + kind : '');
}

function syncAiConfigInputs() {
  const cfg = state.aiConfig;
  for (const [id, value] of [['aiUrl', cfg.url], ['aiKey', cfg.key], ['aiModel', cfg.model]]) {
    if (document.activeElement !== $(id)) $(id).value = value;
  }
  $('aiRemember').checked = cfg.rememberKey;
  $('aiRelay').checked = cfg.relay && canRelay();
  $('aiRelayRow').hidden = !canRelay();
  document.querySelectorAll('button[data-ai-reasoning]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.aiReasoning === cfg.reasoning));
  });
  document.querySelectorAll('button[data-ai-bars]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.aiBars) === cfg.barCount));
  });
  const custom = customPromptNames(state.aiPrompts);
  $('aiPromptState').textContent = custom.length ? '已自定义：' + custom.join('、') : '使用默认提示词';
  const ready = !!(cfg.url && cfg.model);
  const summary = $('aiCfgSummary');
  summary.textContent = ready ?
    cfg.model + ' · 推理' + AI_REASONING_LEVELS.find((x) => x.id === cfg.reasoning).label : '待填写接口和模型';
  summary.classList.toggle('is-ready', ready);
  let path = '';
  try { path = cfg.url ? new URL(resolveAiEndpoint(cfg.url).url).pathname : ''; } catch (e) {}
  $('aiRoute').textContent = path ? '请求路径：' + path : '可填根地址或完整接口地址，支持 Chat Completions、Responses 和 Anthropic Messages。';
}

function updateConfig(patch) {
  const next = Object.assign({}, state.aiConfig, patch);
  // 换了接口地址就不再沿用原来的密钥，避免发给另一家服务
  if (patch.url != null && patch.url.trim() !== state.aiConfig.url) {
    next.key = '';
    $('aiKey').value = '';
  }
  state.aiConfig = normalizeAiConfig(next);
  saveAiConfig();
  syncAiConfigInputs();
}

function renderRunButton(hasPlan) {
  const btn = $('btnAiRun');
  btn.textContent = state.aiBusy ?
    '分析中 ' + Math.floor((Date.now() - busyStartedAt) / 1000) + ' 秒 · 取消' : hasPlan ? '重新分析' : '开始分析';
  btn.classList.toggle('is-busy', state.aiBusy);
}

const badge = (dir) => '<span class="ai-dir-badge ' + (DIR_CLASS[dir] || 'is-wait') + '">' + escHtml(dir) + '</span>';
const section = (title, hint, body) => '<section class="ai-sr-sec"><h3 class="ai-sec-head"><span>' + title + '</span>' +
  (hint ? '<span class="ai-sec-hint">' + escHtml(hint) + '</span>' : '') + '</h3>' + body + '</section>';

function levelRow(x, tag, cls, d) {
  const price = x.zone ? px(x.zone[0], d) + '–' + px(x.zone[1], d) : px(x.price, d);
  return '<div class="ai-sr-row ' + cls + '"><span class="ai-sr-tag">' + tag + '</span>' +
    '<b class="ai-sr-px num">' + price + '</b>' +
    '<span class="ai-sr-tags"><span class="ai-sr-str">' + escHtml(x.strength || x.tf + ' 收盘') + '</span>' +
    (x.big ? '<span class="ai-sr-str is-big">大周期</span>' : '') + '</span>' +
    '<p class="ai-sr-note">' + escHtml(x.basis || x.note) +
    '<small class="' + (x.match ? '' : 'is-miss') + '">' + (x.match ? '对应' + escHtml(x.match) + (x.big && x.big !== x.match ? '，与' + escHtml(x.big) + '重合' : '') : '数据中未找到对应点位') +
    (x.zoneEst ? '；区间按 5 分 ATR 估算' : '') + '</small></p></div>';
}

function stampBj(ms) {
  const p = tzParts('Asia/Shanghai', new Date(ms));
  return p.mo + '-' + p.d + ' ' + fmtBj(ms);
}

function dayHtml(day) {
  if (!day) return '';
  const hint = '依据 15 分至日线，不看 1 分、5 分';
  if (day.error) return section('日内点位', hint, '<p class="ai-day-note is-miss">没有取得日内点位：' + escHtml(day.error) + '。其他结果不受影响。</p>');
  const plan = day.plan;
  const level = (x) => '<b class="num">' + px(x.price, plan.digits) + '</b> <small class="' + (x.match ? '' : 'is-miss') + '">' +
    escHtml(x.match || '数据中未找到') + '</small>';
  const ideas = plan.ideas.map((x) => '<div class="ai-sr-row ' + (x.side > 0 ? 'is-long' : 'is-short') + '">' +
    '<span class="ai-sr-tag">' + (x.side > 0 ? '做多' : '做空') + '</span>' +
    '<b class="ai-sr-px num">' + px(x.zone[0], plan.digits) + '–' + px(x.zone[1], plan.digits) + '</b>' +
    '<span class="ai-sr-tags"><span class="ai-sr-str">' + x.rank + '</span><span class="ai-sr-str' + (x.ratio < 1 ? ' is-big' : '') +
    '" title="从区间靠近目标的一侧算起，第一目标的距离除以失效价的距离，未计点差">空间比 ' + x.ratio.toFixed(1) + '</span></span>' +
    '<div class="ai-sr-note">' + escHtml(x.basis || '未给出依据') +
    '<small class="' + (x.match ? '' : 'is-miss') + '">' + (x.match ? '对应' + escHtml(x.match) : '数据中未找到对应点位') + '</small>' +
    '<dl class="ai-day-dl"><dt>确认</dt><dd>' + escHtml(x.confirm || '未给出') + '</dd><dt>失效</dt><dd>15 分收盘越过 ' + level(x.invalid) + '</dd>' +
    x.targets.map((t, i) => '<dt>目标' + (i + 1) + '</dt><dd>' + level(t) + '</dd>').join('') + '</dl>' +
    '<div class="ai-status" data-day-side="' + x.side + '"><b></b><span></span></div></div></div>').join('');
  return section('日内点位', hint, '<div class="ai-day-note"><div class="ai-verdict"><b>日内</b>' + badge(plan.dir) +
    '<span class="ai-conf-chip">把握' + escHtml(plan.confidence) + '</span></div>' +
    (plan.summary ? '<p>' + escHtml(plan.summary) + '</p>' : '') +
    (plan.watch ? '<p><small>留意 ' + escHtml(plan.watch) + '</small></p>' : '') + '</div>' +
    (ideas || '<p class="ai-day-note">没有合适的日内点位' + (plan.reason ? '：' + escHtml(plan.reason) : '') + '</p>') +
    (plan.dropped ? '<p class="ai-day-note"><small>已忽略 ' + plan.dropped + ' 个位置不合理的区间</small></p>' : ''));
}

function resultHtml(pack) {
  const plan = pack.plan;
  const d = plan.digits;
  const trends = plan.trends.map((x) => '<div class="ai-trend-row"><b>' + x.name + '</b>' + badge(x.dir) +
    '<p>' + escHtml(x.basis || '未给出依据') +
    (x.invalid != null ? '<small>失效 ' + px(x.invalid, d) + '</small>' : '') + '</p></div>').join('');
  const rows = [
    ...plan.resistances.map((x, i) => levelRow(x, 'R' + (i + 1), 'is-res', d)).reverse(),
    '<div class="ai-now-row">分析时价格 <b class="num">' + px(plan.lastPx, d) + '</b></div>',
    ...plan.supports.map((x, i) => levelRow(x, 'S' + (i + 1), 'is-sup', d)),
  ].join('');
  const turns = (plan.turnLong ? levelRow(plan.turnLong, '转多', 'is-long', d) : '') +
    (plan.turnShort ? levelRow(plan.turnShort, '转空', 'is-short', d) : '');
  const news = plan.news.map((x) => '<li>' + badge(x.impact) + '<div>' +
    (x.url ? '<a href="' + escHtml(x.url) + '" target="_blank" rel="noopener noreferrer">' + escHtml(x.title) + '</a>' : escHtml(x.title)) +
    '<small>' + escHtml(x.source) + ' · ' + stampBj(x.publishedAt) + (x.note ? ' · ' + escHtml(x.note) : '') + '</small></div></li>').join('');
  const scenarios = plan.scenarios.map((x) => '<div class="ai-note-row"><span class="ai-note-k">' + escHtml(x.name) + '</span><dl>' +
    [['触发', x.trigger], ['目标', x.target], ['失效', x.invalid]].filter(([, v]) => v)
      .map(([k, v]) => '<dt>' + k + '</dt><dd>' + escHtml(v) + '</dd>').join('') + '</dl></div>').join('');
  const gaps = [
    pack.custom?.length ? '使用了自定义提示词：' + pack.custom.join('、') : '',
    ...plan.notes,
    plan.newsOk ? '' : '新闻服务不可用，本次没有消息面数据',
    plan.badSources.length ? '未能读取的新闻源：' + plan.badSources.join('、') : '',
    plan.missing.length ? '缺少背景周期：' + plan.missing.join('、') : '',
  ].filter(Boolean);
  const range = plan.turnLong && plan.turnShort ? '震荡区间 ' + px(plan.turnShort.price, d) + '–' + px(plan.turnLong.price, d) : '';

  return '<div class="ai-verdict">' + (plan.biasLabel ? '<b>' + escHtml(plan.biasLabel) + '</b>' : '') + badge(plan.bias) +
    '<span class="ai-stage" hidden></span>' +
    '<span class="ai-conf-chip">把握' + escHtml(plan.confidence) + '</span>' +
    '<span class="ai-meta">' + stampBj(pack.updatedAt) + ' · ' + escHtml(pack.model) + '</span></div>' +
    '<div class="ai-status" role="status"><b></b><span></span></div>' +
    (plan.summary ? '<p class="ai-summary">' + escHtml(plan.summary) + '</p>' : '') +
    section('趋势', '', trends) +
    section('支撑与压力', '', rows) +
    (turns ? section('多空转折', range, turns) : '') +
    dayHtml(pack.day) +
    section('消息面', '仅依据标题', '<div class="ai-news">' +
      (plan.newsView ? '<p>' + escHtml(plan.newsView) + '</p>' : '') +
      (news ? '<ul>' + news + '</ul>' : '<p class="ai-sr-empty">没有列出相关新闻</p>') + '</div>') +
    (scenarios ? '<div class="ai-notes">' + scenarios + '</div>' : '') +
    (plan.risks.length ? '<div class="ai-note-row"><span class="ai-note-k">可能出错的原因</span><ul>' +
      plan.risks.map((x) => '<li>' + escHtml(x) + '</li>').join('') + '</ul></div>' : '') +
    (gaps.length ? '<div class="ai-note-row"><span class="ai-note-k">数据说明</span><ul>' +
      gaps.map((x) => '<li>' + escHtml(x) + '</li>').join('') + '</ul></div>' : '');
}

const planStatus = (pack, at, nowMs) => marketPlanStatus(pack.plan, {
  asOf: pack.plan.asOf || at, nowMs, bars: state.mtf, last: state.ticker?.last,
});

function setStatusRow(row, kind, label, text) {
  row.className = 'ai-status is-' + kind;
  if (row.firstChild.textContent !== label) row.firstChild.textContent = label;
  if (row.lastChild.textContent !== text) row.lastChild.textContent = text;
}

// 用最新 K 线核对结论是否还成立。只改状态文字，不重画整个结果，避免打断滚动和选字
function refreshAiStatus() {
  const nowMs = Date.now();
  const id = mkt().id;
  const drawn = activeAiDrawn() && state.aiDrawnByMkt[id];
  const dot = $('aiLiveDot');
  const drawnStatus = drawn && planStatus(drawn, drawn.sourceAt, nowMs);
  const expired = !!drawnStatus && ['broken', 'old'].includes(drawnStatus.kind);
  dot.hidden = !drawn;
  dot.classList.toggle('is-warn', expired);
  dot.title = expired ? '图上的 AI 点位' + drawnStatus.label + '：' + drawnStatus.text : '';

  const pack = state.aiByMkt[id];
  const box = $('aiResult');
  const row = box.querySelector('.ai-status[role]');
  if (!pack || !state.aiOpen || !row) return;
  const status = planStatus(pack, pack.updatedAt, nowMs);
  const stage = status.kind === 'broken' ? null : marketStage(pack.plan, { nowMs, bars: state.mtf });
  box.classList.toggle('is-broken', status.kind === 'broken');
  setStatusRow(row, status.kind, status.label, status.text + (stage ? '。' + stage.text : ''));
  for (const el of box.querySelectorAll('[data-day-side]')) {
    const idea = pack.day.plan.ideas.find((x) => String(x.side) === el.dataset.daySide);
    const step = dayIdeaStatus(idea, pack.day.plan, { nowMs, bars: state.mtf, last: state.ticker?.last });
    setStatusRow(el, step.kind, step.label, step.text);
  }
  const chip = box.querySelector('.ai-stage');
  chip.hidden = !stage;
  chip.className = 'ai-stage' + (stage ? ' is-' + stage.kind : '');
  if (chip.textContent !== (stage?.label || '')) chip.textContent = stage?.label || '';
}

export function renderAiPanel() {
  const box = $('aiPanel');
  const btn = $('btnAi');
  if (!box || !btn) return;
  btn.setAttribute('aria-pressed', String(state.aiOpen));
  box.hidden = !state.aiOpen;
  if (!state.aiOpen) {
    refreshAiStatus();
    return;
  }

  const folded = state.aiCollapsed;
  box.classList.toggle('is-folded', folded);
  $('btnAiFold').setAttribute('aria-expanded', String(!folded));
  $('btnAiFold').textContent = folded ? '展开' : '收起';
  const m = mkt();
  $('aiCtxChip').textContent = m.symbol;
  syncAiConfigInputs();

  const pack = state.aiByMkt[m.id];
  const drawn = state.aiDrawnByMkt[m.id];
  const same = !!(pack && drawn && pack.updatedAt === drawn.sourceAt);
  renderRunButton(!!pack);
  $('btnAiDraw').disabled = !pack;
  $('btnAiDraw').setAttribute('aria-pressed', String(same));
  $('btnAiDraw').textContent = same ? '已标到图上' : '标到图上';
  $('btnAiClear').hidden = !drawn;
  $('aiEmpty').hidden = !!pack;
  $('aiResult').hidden = !pack;
  $('aiShare').hidden = !pack;
  $('aiResult').innerHTML = pack ? resultHtml(pack) : '';
  refreshAiStatus();
  applyAiPos();
}

async function collectInput(cfg, signal) {
  const market = mkt();
  const reqId = state.reqId;
  const bars = {};
  const tfs = [...MARKET_TFS, ...Object.keys(CONTEXT_BARS)];
  const [feed] = await Promise.all([
    fetchMarketNews(signal),
    // 多取一根，去掉未收盘的那根后仍够数
    ...tfs.map((tf) => ensureBars(tf, Math.max(CONTEXT_BARS[tf] || cfg.barCount, DAY_BARS[tf] || 0) + 1)
      .then((list) => { bars[tf] = list; }, () => {})),
  ]);
  if (reqId !== state.reqId || market !== mkt()) throw new Error('分析期间切换了品种，请重新分析');
  const nowMs = Date.now();
  const calendar = patternCalendarAt(nowMs / 1000);
  const common = {
    market, bars, feed, nowMs, ticker: state.ticker, barCount: cfg.barCount,
    calendar: [calendar.event && '正在公布：' + calendar.event, calendar.next && '下一次：' + calendar.next].filter(Boolean).join('；'),
  };
  const input = buildMarketInput(common);
  try {
    return { input, dayInput: buildDayInput(common) };
  } catch (error) {
    return { input, dayError: error.message };
  }
}

// 日内点位出错时只影响它自己的板块
async function requestDay(cfg, { dayInput, dayError }, guide, signal) {
  if (!dayInput) return { error: dayError };
  try {
    return { plan: parseDayPlan((await requestMarketAnalysis(cfg, dayInput.text, signal, { kind: 'day', guide })).text, dayInput) };
  } catch (error) {
    // 旧版本机服务不认识日内请求，会套用短线提示词，返回的是短线格式
    if (cfg.relay && Array.isArray(error.seen?.trends)) error = new NewsAiError('outdated');
    return { error: marketErrorText(error).replace(/。$/, '') };
  }
}

export async function runAiAnalysis() {
  if (state.aiBusy) {
    activeAbort?.abort();
    return;
  }
  const cfg = Object.assign({}, state.aiConfig, { relay: state.aiConfig.relay && canRelay() });
  if (!cfg.url || !cfg.model) {
    $('aiCfgDetails').open = true;
    setAiMsg('请先填写接口地址和模型名称', 'err');
    return;
  }
  const m = mkt();
  const guides = { ...state.aiPrompts };
  const ctrl = new AbortController();
  const dayCtrl = new AbortController();
  activeAbort = ctrl;
  state.aiBusy = true;
  busyStartedAt = Date.now();
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; ctrl.abort(); }, REQUEST_TIMEOUT);
  busyTickTimer = setInterval(() => renderRunButton(false), 1000);
  setAiMsg('正在读取 K 线和新闻…', '');
  renderAiPanel();

  try {
    const pack = await collectInput(cfg, ctrl.signal);
    const { input } = pack;
    ctrl.signal.throwIfAborted();
    setAiMsg('已发送 ' + Object.keys(input.sent).map((tf) => tf + ' ' + input.sent[tf] + ' 根').join('、') +
      (input.context.length ? '、' + input.context.join('/') + ' 摘要' : '') +
      ' 和 ' + input.news.length + ' 条新闻标题' + (pack.dayInput ? '，日内点位另发一份 15 分至日线' : '') + '，等待模型回复…', '');
    const dayJob = requestDay(cfg, pack, guides.day, AbortSignal.any([ctrl.signal, dayCtrl.signal]));
    const answer = await requestMarketAnalysis(cfg, input.text, ctrl.signal, { kind: 'market', guide: guides.market });
    ctrl.signal.throwIfAborted();
    const plan = parseMarketAnalysis(answer.text, input);
    const day = await dayJob;
    ctrl.signal.throwIfAborted();
    state.aiByMkt[m.id] = { plan, day, custom: customPromptNames(guides), updatedAt: Date.now(), model: cfg.model };
    saveAiData();
    $('aiCfgDetails').open = false;
    setAiMsg('分析完成' + (answer.downgraded ? '。该模型不支持所选推理强度，已按默认设置分析' : ''), 'ok');
  } catch (error) {
    if (ctrl.signal.aborted) setAiMsg(timedOut ? '分析超时。可降低推理强度或减少 K 线根数' : '已取消本次分析', timedOut ? 'err' : '');
    else setAiMsg(marketErrorText(error), 'err');
  } finally {
    dayCtrl.abort();
    clearTimeout(timeout);
    clearInterval(busyTickTimer);
    activeAbort = null;
    state.aiBusy = false;
    renderAiPanel();
  }
}

function redraw() {
  state.chartScale = null;
  drawChart(barsForChart(), state.ticker, state.hover);
  renderAiPanel();
}

export function drawAiLevelsOnChart() {
  const id = mkt().id;
  const pack = state.aiByMkt[id];
  if (!pack) return false;
  state.aiDrawnByMkt[id] = { plan: pack.plan, sourceAt: pack.updatedAt, drawnAt: Date.now() };
  saveAiData();
  // 复位纵向拖拽偏移，确保标记价位在视野内
  state.priceOffset = 0;
  redraw();
  return true;
}

export function clearAiLevelsFromChart() {
  delete state.aiDrawnByMkt[mkt().id];
  saveAiData();
  redraw();
}

async function exportShot(copy) {
  const m = mkt();
  const pack = state.aiByMkt[m.id];
  if (!pack) return;
  const buttons = [$('btnAiCopy'), $('btnAiSave')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    refreshAiStatus();
    const shot = renderShot('AI 行情分析 · ' + m.symbol, $('aiResult'),
      document.querySelector('#aiBody > .ai-foot').textContent + ' 图片生成于 ' + stampBj(Date.now()));
    if (copy) {
      await copyShot(shot);
      setAiMsg('图片已复制，可直接粘贴', 'ok');
    } else {
      const p = tzParts('Asia/Shanghai', new Date(pack.updatedAt));
      const stamp = [p.y, p.mo, p.d].map((v) => String(v).padStart(2, '0')).join('') + '-' + fmtBj(pack.updatedAt).replace(':', '');
      downloadShot(await shot, 'AI行情分析-' + m.symbol + '-' + stamp + '.png');
      setAiMsg('图片已开始下载', 'ok');
    }
  } catch (error) {
    setAiMsg(error.name === 'NotAllowedError' ? '浏览器拒绝写入剪贴板，请允许剪贴板权限，或改用「下载图片」' :
      '图片导出失败：' + error.message, 'err');
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

function endAiDrag(e) {
  if (!state.aiDrag || e.pointerId !== state.aiDrag.id) return;
  state.aiDrag = null;
  $('aiPanel').classList.remove('is-dragging');
  document.body.classList.remove('is-float-drag');
  saveAiPos();
  applyAiPos();
}

function bindDrag() {
  const box = $('aiPanel');
  const handle = $('aiDrag');
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || isMobile() || e.target.closest('button')) return;
    e.preventDefault();
    const r = box.getBoundingClientRect();
    state.aiDrag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    box.classList.add('is-dragging');
    document.body.classList.add('is-float-drag');
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!state.aiDrag || e.pointerId !== state.aiDrag.id) return;
    state.aiPos = clampAiPos(e.clientX - state.aiDrag.dx, e.clientY - state.aiDrag.dy);
    box.style.left = state.aiPos.x + 'px';
    box.style.top = state.aiPos.y + 'px';
  });
  handle.addEventListener('pointerup', endAiDrag);
  handle.addEventListener('pointercancel', endAiDrag);
  handle.addEventListener('dblclick', (e) => {
    if (isMobile() || e.target.closest('button')) return;
    state.aiPos = null;
    saveAiPos();
    applyAiPos();
  });
  window.addEventListener('resize', applyAiPos);
}

export function bindAiPanel() {
  $('btnAi').addEventListener('click', () => {
    state.aiOpen = !state.aiOpen;
    if (state.aiOpen) $('aiCfgDetails').open = !(state.aiConfig.url && state.aiConfig.model);
    renderAiPanel();
    if (state.aiOpen && isMobile()) $('aiPanel').scrollIntoView({ block: 'start' });
  });
  $('btnAiClose').addEventListener('click', () => {
    state.aiOpen = false;
    renderAiPanel();
    $('btnAi').focus();
  });
  $('btnAiFold').addEventListener('click', () => {
    state.aiCollapsed = !state.aiCollapsed;
    renderAiPanel();
  });
  $('aiUrl').addEventListener('change', (e) => updateConfig({ url: e.target.value }));
  $('aiKey').addEventListener('change', (e) => updateConfig({ key: e.target.value }));
  $('aiModel').addEventListener('change', (e) => updateConfig({ model: e.target.value }));
  $('aiRemember').addEventListener('change', (e) => updateConfig({ rememberKey: e.target.checked }));
  $('aiRelay').addEventListener('change', (e) => updateConfig({ relay: e.target.checked }));
  document.querySelectorAll('button[data-ai-bars]').forEach((btn) => {
    btn.addEventListener('click', () => updateConfig({ barCount: normalizeAiBarCount(btn.dataset.aiBars) }));
  });
  document.querySelectorAll('button[data-ai-reasoning]').forEach((btn) => {
    btn.addEventListener('click', () => updateConfig({ reasoning: normalizeAiReasoning(btn.dataset.aiReasoning) }));
  });
  $('btnAiRun').addEventListener('click', runAiAnalysis);
  $('btnAiDraw').addEventListener('click', drawAiLevelsOnChart);
  $('btnAiClear').addEventListener('click', clearAiLevelsFromChart);
  $('btnAiCopy').addEventListener('click', () => exportShot(true));
  $('btnAiSave').addEventListener('click', () => exportShot(false));
  bindAiPrompts((stored) => {
    syncAiConfigInputs();
    setAiMsg(stored ? '提示词已保存，下次分析时生效' : '提示词仅在当前页面有效，浏览器没有允许保存', stored ? 'ok' : 'err');
  });
  bindDrag();
  renderAiPanel();
  setInterval(refreshAiStatus, STATUS_MS);
}
