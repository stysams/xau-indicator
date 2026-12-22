import {
  AI_REASONING_LEVELS,
  buildAiChartLevels,
  isMinuteOptionTf,
  normalizeAiBarCount,
  normalizeAiConfig,
  normalizeAiExtraTfs,
  normalizeAiReasoning,
  resolveSelectedAiTfs,
} from '../core/ai-analysis.js';
import { fmtHms, px } from '../core/format.js';
import { sessSnapshot } from '../core/session.js';
import { requestAiMarketAnalysis } from '../net/ai.js';
import { barsForChart, getJson, klineUrl, mergeLive, parseKlines } from '../net/rest.js';
import { $, MTF_LIMIT, mkt, state, streamTfs } from '../state.js';
import { activeAiDrawn } from '../view/ai-overlay.js';
import { drawChart } from '../view/chart.js';

export const AI_CFG_KEY = 'gold-minute-ai-cfg';
export const AI_POS_KEY = 'gold-minute-ai-pos';
export const AI_DATA_KEY = 'gold-minute-ai-data';

const TF_NAMES = {
  '10s': '10秒',
  '1m': '1分',
  '3m': '3分',
  '5m': '5分',
  '15m': '15分',
  '1h': '1时',
  '4h': '4时',
  '1d': '1日',
};

let activeAbort = null;
let busyTickTimer = 0;
let busyStartedAt = 0;

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function loadAiState() {
  try {
    const rawCfg = JSON.parse(localStorage.getItem(AI_CFG_KEY) || 'null');
    if (rawCfg && typeof rawCfg === 'object') {
      state.aiConfig = normalizeAiConfig(rawCfg);
    }
  } catch (e) {}

  try {
    const rawPos = JSON.parse(localStorage.getItem(AI_POS_KEY) || 'null');
    if (rawPos && Number.isFinite(rawPos.x) && Number.isFinite(rawPos.y)) {
      state.aiPos = { x: rawPos.x, y: rawPos.y };
    }
  } catch (e) {}

  try {
    const rawData = JSON.parse(localStorage.getItem(AI_DATA_KEY) || 'null');
    if (rawData && typeof rawData === 'object') {
      if (rawData.byMkt && typeof rawData.byMkt === 'object') {
        state.aiByMkt = rawData.byMkt;
      }
      if (rawData.drawnByMkt && typeof rawData.drawnByMkt === 'object') {
        state.aiDrawnByMkt = rawData.drawnByMkt;
      }
    }
  } catch (e) {}
}

export function saveAiConfig() {
  try {
    localStorage.setItem(AI_CFG_KEY, JSON.stringify(normalizeAiConfig(state.aiConfig)));
  } catch (e) {}
}

export function saveAiData() {
  try {
    localStorage.setItem(AI_DATA_KEY, JSON.stringify({
      byMkt: state.aiByMkt || {},
      drawnByMkt: state.aiDrawnByMkt || {},
    }));
  } catch (e) {}
}

export function saveAiPos() {
  try {
    if (!state.aiPos) localStorage.removeItem(AI_POS_KEY);
    else localStorage.setItem(AI_POS_KEY, JSON.stringify(state.aiPos));
  } catch (e) {}
}

export function clampAiPos(x, y) {
  const box = $('aiPanel');
  const pad = 8;
  const w = (box && !box.hidden && box.offsetWidth) || 380;
  const h = (box && !box.hidden && Math.min(box.offsetHeight, window.innerHeight - 24)) || 420;
  const maxX = Math.max(pad, window.innerWidth - w - pad);
  const maxY = Math.max(pad, window.innerHeight - Math.min(h, 140) - pad);
  return {
    x: Math.round(Math.min(maxX, Math.max(pad, x))),
    y: Math.round(Math.min(maxY, Math.max(pad, y))),
  };
}

export function defaultAiPos() {
  const box = $('aiPanel');
  const w = (box && !box.hidden && box.offsetWidth) || 380;
  const wrap = $('chartWrap');
  if (wrap) {
    const r = wrap.getBoundingClientRect();
    return clampAiPos(Math.round(r.right - w - 74), Math.max(54, Math.round(r.top + 10)));
  }
  return clampAiPos(window.innerWidth - w - 20, 56);
}

export function applyAiPos(persist) {
  const box = $('aiPanel');
  if (!box || box.hidden) return;
  if (window.matchMedia('(max-width: 768px)').matches) {
    box.style.removeProperty('left');
    box.style.removeProperty('top');
    box.style.removeProperty('right');
    box.style.removeProperty('bottom');
    box.classList.add('is-placed');
    return;
  }
  const next = state.aiPos ? clampAiPos(state.aiPos.x, state.aiPos.y) : defaultAiPos();
  if (state.aiPos) state.aiPos = next;
  box.style.left = next.x + 'px';
  box.style.top = next.y + 'px';
  box.style.right = 'auto';
  box.style.bottom = 'auto';
  box.classList.add('is-placed');
  if (persist) saveAiPos();
}

function setAiMsg(text, kind) {
  const el = $('aiMsg');
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'ai-msg';
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.className = 'ai-msg' + (kind ? ' ' + kind : '');
}

function reasoningLabel(id) {
  const hit = AI_REASONING_LEVELS.find((x) => x.id === id);
  return hit ? hit.label : '默认';
}

function syncAiConfigInputs() {
  const cfg = normalizeAiConfig(state.aiConfig);
  const urlInp = $('aiUrl');
  const keyInp = $('aiKey');
  const modelInp = $('aiModel');
  const barInp = $('aiBarCount');
  if (urlInp && document.activeElement !== urlInp) urlInp.value = cfg.url;
  if (keyInp && document.activeElement !== keyInp) keyInp.value = cfg.key;
  if (modelInp && document.activeElement !== modelInp) modelInp.value = cfg.model;
  if (barInp && document.activeElement !== barInp) barInp.value = String(cfg.barCount);

  document.querySelectorAll('button[data-ai-reasoning]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.aiReasoning === cfg.reasoning));
  });

  document.querySelectorAll('button[data-ai-bars]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.aiBars) === cfg.barCount));
  });

  const extraSet = new Set(cfg.extraTfs || []);
  document.querySelectorAll('button[data-ai-extra-tf]').forEach((btn) => {
    const on = extraSet.has(btn.dataset.aiExtraTf);
    btn.setAttribute('aria-pressed', String(on));
  });

  const mainTfBtn = $('btnAiMainTf');
  const tfGrid = $('aiTfGrid');
  const showMainBtn = !isMinuteOptionTf(state.tf);
  if (mainTfBtn) {
    mainTfBtn.hidden = !showMainBtn;
    if (showMainBtn) {
      mainTfBtn.textContent = TF_NAMES[state.tf] || state.tf;
      mainTfBtn.setAttribute('aria-pressed', String(cfg.includeMainTf !== false));
    }
  }
  if (tfGrid) {
    tfGrid.classList.toggle('has-main-tf', showMainBtn);
  }

  const summary = $('aiCfgSummary');
  if (summary) {
    if (cfg.url && cfg.model) {
      summary.textContent = cfg.model + ' · 推理:' + reasoningLabel(cfg.reasoning);
      summary.classList.add('is-ready');
    } else {
      summary.textContent = '待填写 URL / 模型';
      summary.classList.remove('is-ready');
    }
  }
}

function readConfigFromInputs() {
  const urlInp = $('aiUrl');
  const keyInp = $('aiKey');
  const modelInp = $('aiModel');
  const barInp = $('aiBarCount');
  state.aiConfig = normalizeAiConfig({
    url: urlInp ? urlInp.value : state.aiConfig.url,
    key: keyInp ? keyInp.value : state.aiConfig.key,
    model: modelInp ? modelInp.value : state.aiConfig.model,
    reasoning: state.aiConfig.reasoning,
    barCount: barInp ? barInp.value : state.aiConfig.barCount,
    extraTfs: state.aiConfig.extraTfs,
    includeMainTf: state.aiConfig.includeMainTf !== false,
  });
  saveAiConfig();
  syncAiConfigInputs();
  return state.aiConfig;
}

function isSameDrawn(curPack, drawnPack) {
  if (!curPack || !drawnPack || !curPack.plan || !drawnPack.plan) return false;
  return curPack.updatedAt && drawnPack.sourceAt && curPack.updatedAt === drawnPack.sourceAt;
}

export function renderAiTopButton() {
  const btn = $('btnAi');
  const dot = $('aiLiveDot');
  const drawn = activeAiDrawn();
  if (btn) {
    btn.setAttribute('aria-pressed', String(!!state.aiOpen));
  }
  if (dot) {
    dot.hidden = !drawn;
  }
}

export function renderAiPanel() {
  renderAiTopButton();
  const box = $('aiPanel');
  if (!box) return;
  if (!state.aiOpen) {
    box.hidden = true;
    box.classList.remove('is-placed');
    return;
  }
  box.hidden = false;

  const folded = !!state.aiCollapsed;
  box.classList.toggle('is-folded', folded);
  const foldBtn = $('btnAiFold');
  if (foldBtn) {
    foldBtn.setAttribute('aria-expanded', String(!folded));
    foldBtn.textContent = folded ? '展开' : '收起';
  }

  const m = mkt();
  const ctxChip = $('aiCtxChip');
  if (ctxChip) {
    ctxChip.textContent = m.symbol + ' · ' + (TF_NAMES[state.tf] || state.tf);
  }

  syncAiConfigInputs();

  const curPack = state.aiByMkt && state.aiByMkt[m.id];
  const drawnPack = state.aiDrawnByMkt && state.aiDrawnByMkt[m.id];
  const hasPlan = !!(curPack && curPack.plan);
  const hasDrawn = !!(drawnPack && drawnPack.plan);
  const matchedDraw = isSameDrawn(curPack, drawnPack);

  const runBtn = $('btnAiRun');
  if (runBtn) {
    if (state.aiBusy) {
      const sec = Math.max(0, Math.floor((Date.now() - busyStartedAt) / 1000));
      runBtn.textContent = '分析中 ' + (sec > 0 ? sec + 's · ' : '') + '取消';
      runBtn.classList.add('is-busy');
    } else {
      runBtn.textContent = hasPlan ? '重新分析' : '开始分析';
      runBtn.classList.remove('is-busy');
    }
  }

  const drawBtn = $('btnAiDraw');
  if (drawBtn) {
    drawBtn.disabled = !hasPlan;
    drawBtn.setAttribute('aria-pressed', String(matchedDraw));
    drawBtn.textContent = matchedDraw ? '已绘制' : '绘制';
  }

  const clearBtn = $('btnAiClear');
  if (clearBtn) {
    clearBtn.hidden = !hasDrawn;
  }

  const emptyEl = $('aiEmpty');
  const resEl = $('aiResult');
  if (!hasPlan) {
    if (emptyEl) emptyEl.hidden = false;
    if (resEl) resEl.hidden = true;
    if (!state.aiDrag) applyAiPos(false);
    return;
  }

  if (emptyEl) emptyEl.hidden = true;
  if (resEl) resEl.hidden = false;

  const plan = curPack.plan;
  const d = m.digits;

  const dirBadge = $('aiDirBadge');
  if (dirBadge) {
    dirBadge.textContent = plan.directionLabel || '观望';
    dirBadge.className = 'ai-dir-badge ' + (
      plan.direction === 'long' ? 'is-up' : (plan.direction === 'short' ? 'is-dn' : 'is-wait')
    );
  }

  const typeEl = $('aiOrderType');
  if (typeEl) typeEl.textContent = plan.orderType || '--';

  const confEl = $('aiConfidence');
  if (confEl) {
    if (plan.confidence != null) {
      confEl.hidden = false;
      confEl.textContent = '置信 ' + plan.confidence + '%';
    } else {
      confEl.hidden = true;
    }
  }

  const metaEl = $('aiMeta');
  if (metaEl) {
    const timeStr = curPack.updatedAt ? fmtHms(Math.floor(curPack.updatedAt / 1000)) : '';
    const sentTfs = Array.isArray(plan.selectedTfs) ? plan.selectedTfs : [];
    const tfDesc = sentTfs.length
      ? (sentTfs.map((t) => TF_NAMES[t] || t).join('/') + (plan.barCount ? ('(' + plan.barCount + '根)') : ''))
      : '仅盘口报价';
    metaEl.textContent = [m.symbol, tfDesc, timeStr].filter(Boolean).join(' · ');
  }

  const entryEl = $('aiEntryVal');
  const entrySub = $('aiEntrySub');
  if (entryEl) entryEl.textContent = plan.entry != null ? px(plan.entry, d) : '--';
  if (entrySub) {
    if (plan.entryZone && plan.entryZone.length === 2) {
      entrySub.textContent = '区间 ' + px(plan.entryZone[0], d) + '–' + px(plan.entryZone[1], d);
      entrySub.hidden = false;
    } else {
      entrySub.textContent = '';
      entrySub.hidden = true;
    }
  }

  const slEl = $('aiSlVal');
  const slSub = $('aiSlSub');
  if (slEl) slEl.textContent = plan.sl != null ? px(plan.sl, d) : '--';
  if (slSub) {
    if (plan.entry != null && plan.sl != null) {
      const dist = Math.abs(plan.entry - plan.sl);
      slSub.textContent = '风控距离 ' + px(dist, d);
      slSub.hidden = false;
    } else {
      slSub.textContent = '';
      slSub.hidden = true;
    }
  }

  const tpEl = $('aiTpVal');
  const tpSub = $('aiTpSub');
  if (tpEl) {
    tpEl.textContent = plan.tp1 != null ? ('TP1 ' + px(plan.tp1, d)) : '--';
  }
  if (tpSub) {
    if (plan.tp2 != null) {
      tpSub.textContent = 'TP2 ' + px(plan.tp2, d);
      tpSub.hidden = false;
    } else {
      tpSub.textContent = '';
      tpSub.hidden = true;
    }
  }

  const rrEl = $('aiRrVal');
  const trendEl = $('aiTrendSub');
  if (rrEl) rrEl.textContent = plan.rr || '--';
  if (trendEl) {
    trendEl.textContent = plan.trend || '';
    trendEl.hidden = !plan.trend;
  }

  // 压力位（从高到低排在上方，贴合盘口阶梯直觉）与支撑位（从高到低排在下方）
  const srListEl = $('aiSrList');
  if (srListEl) {
    const rows = [];
    const resDesc = (plan.resistances || []).slice().map((r, i) => ({
      tag: 'R' + (i + 1),
      cls: 'is-res',
      price: r.price,
      strength: r.strength || '中',
      note: r.note || '压力位',
    })).reverse();

    resDesc.forEach((r) => {
      rows.push(
        '<div class="ai-sr-row is-res">' +
          '<span class="ai-sr-tag">' + escHtml(r.tag) + '</span>' +
          '<b class="ai-sr-px num">' + escHtml(px(r.price, d)) + '</b>' +
          '<span class="ai-sr-str">' + escHtml(r.strength) + '</span>' +
          '<span class="ai-sr-note" title="' + escHtml(r.note) + '">' + escHtml(r.note) + '</span>' +
        '</div>'
      );
    });

    (plan.supports || []).forEach((s, i) => {
      const note = s.note || '支撑位';
      rows.push(
        '<div class="ai-sr-row is-sup">' +
          '<span class="ai-sr-tag">S' + (i + 1) + '</span>' +
          '<b class="ai-sr-px num">' + escHtml(px(s.price, d)) + '</b>' +
          '<span class="ai-sr-str">' + escHtml(s.strength || '中') + '</span>' +
          '<span class="ai-sr-note" title="' + escHtml(note) + '">' + escHtml(note) + '</span>' +
        '</div>'
      );
    });

    srListEl.innerHTML = rows.length
      ? rows.join('')
      : '<div class="ai-sr-empty">本次未返回独立支撑压力列表</div>';
  }

  const trigWrap = $('aiTriggerRow');
  const trigText = $('aiTriggerText');
  if (trigWrap && trigText) {
    trigWrap.hidden = !plan.trigger;
    trigText.textContent = plan.trigger || '';
  }

  const sumWrap = $('aiSummaryRow');
  const sumText = $('aiSummaryText');
  if (sumWrap && sumText) {
    sumWrap.hidden = !plan.summary;
    sumText.textContent = plan.summary || '';
  }

  if (!state.aiDrag) applyAiPos(false);
}

function collectExtraStructureContext() {
  const out = {};
  try {
    if (mkt().hasSession) {
      const sess = sessSnapshot(Date.now());
      if (sess && sess.summary) out.tradingSession = sess.summary;
    }
  } catch (e) {}
  return out;
}

async function prepareKlinesForAi(cfg) {
  const reqId = state.reqId;
  const chartBars = barsForChart();
  if ((!chartBars || !chartBars.length) && !(state.ticker && state.ticker.last != null)) {
    throw new Error('当前尚未加载行情数据，请稍候重试');
  }

  const wantedCount = normalizeAiBarCount(cfg.barCount);
  const selectedTfs = resolveSelectedAiTfs({
    tf: state.tf,
    extraTfs: cfg.extraTfs,
    includeMainTf: cfg.includeMainTf !== false,
  });

  if (!selectedTfs.length) {
    return {
      selectedTfs: [],
      extraKlines: {},
    };
  }

  const livePx = state.ticker && state.ticker.last;
  const tasks = [];
  const extraKlines = {};

  selectedTfs.forEach((tfId) => {
    if (tfId === state.tf && chartBars && chartBars.length) {
      extraKlines[tfId] = chartBars;
      if (!state.paused && chartBars.length < wantedCount) {
        tasks.push(
          getJson(klineUrl(tfId, wantedCount))
            .then((raw) => {
              const parsed = parseKlines(raw);
              if (parsed && parsed.length > chartBars.length) {
                extraKlines[tfId] = (state.wsOk && streamTfs().indexOf(tfId) >= 0)
                  ? parsed
                  : mergeLive(parsed, livePx);
              }
            })
            .catch(() => {})
        );
      }
      return;
    }

    const cached = Array.isArray(state.mtf[tfId]) ? state.mtf[tfId] : [];
    if (cached.length) {
      extraKlines[tfId] = mergeLive(cached, livePx);
    }
    if (!state.paused && cached.length < wantedCount) {
      const fetchLim = Math.max(MTF_LIMIT, wantedCount);
      tasks.push(
        getJson(klineUrl(tfId, fetchLim))
          .then((raw) => {
            const parsed = parseKlines(raw);
            if (parsed && parsed.length) {
              if (reqId === state.reqId && parsed.length >= (state.mtf[tfId] || []).length) {
                state.mtf[tfId] = parsed;
              }
              extraKlines[tfId] = mergeLive(parsed, livePx);
            }
          })
          .catch(() => {})
      );
    }
  });

  if (tasks.length) {
    await Promise.all(tasks);
  }

  return {
    selectedTfs: selectedTfs,
    extraKlines: extraKlines,
  };
}

export async function runAiAnalysis() {
  if (state.aiBusy && activeAbort) {
    activeAbort.abort();
    return;
  }

  const cfg = readConfigFromInputs();
  const baseKlines = barsForChart();
  if ((!baseKlines || !baseKlines.length) && !(state.ticker && state.ticker.last != null)) {
    setAiMsg('当前尚未加载行情数据，请稍候重试', 'err');
    return;
  }

  const m = mkt();
  const tf = state.tf;
  const plannedTfs = resolveSelectedAiTfs({
    tf: tf,
    extraTfs: cfg.extraTfs,
    includeMainTf: cfg.includeMainTf !== false,
  });
  const ctrl = new AbortController();
  activeAbort = ctrl;
  state.aiBusy = true;
  busyStartedAt = Date.now();
  const prepDesc = plannedTfs.length
    ? (plannedTfs.map((t) => TF_NAMES[t] || t).join('/') + '（各 ' + cfg.barCount + ' 根 K 线）')
    : '实时盘口报价（未附带 K 线）';
  setAiMsg('正在准备 ' + prepDesc + '并请求 AI 分析…', '');
  renderAiPanel();

  if (busyTickTimer) clearInterval(busyTickTimer);
  busyTickTimer = setInterval(() => {
    if (!state.aiBusy) return;
    renderAiPanel();
  }, 1000);

  try {
    const prepared = await prepareKlinesForAi(cfg);
    if (ctrl.signal.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const plan = await requestAiMarketAnalysis(
      cfg,
      {
        market: m,
        tf: tf,
        ticker: state.ticker || (baseKlines && baseKlines.length ? { last: baseKlines[baseKlines.length - 1].c } : null),
        klines: [],
        mtf: {},
        extraKlines: prepared.extraKlines,
        barCount: cfg.barCount,
        extraTfs: cfg.extraTfs,
        includeMainTf: cfg.includeMainTf !== false,
        extra: collectExtraStructureContext(),
      },
      { signal: ctrl.signal }
    );

    const now = Date.now();
    if (!state.aiByMkt || typeof state.aiByMkt !== 'object') state.aiByMkt = {};
    state.aiByMkt[m.id] = {
      plan: plan,
      tf: tf,
      updatedAt: now,
      model: plan.model || cfg.model,
    };
    saveAiData();

    // 分析成功后自动收起配置栏，聚焦展示价位与绘制按钮
    const cfgDetails = $('aiCfgDetails');
    if (cfgDetails && cfgDetails.open) {
      cfgDetails.open = false;
    }

    const sentCounts = plan.sentBarCounts || {};
    const sentKeys = Object.keys(sentCounts);
    const sentDesc = sentKeys.length
      ? ('已传递 ' + sentKeys.map((k) => (TF_NAMES[k] || k) + ' ' + sentCounts[k] + '根').join('、'))
      : '仅传递实时盘口报价，未附带 K 线';
    const note = plan.downgradedReasoning
      ? '分析完成（默认推理模式 · ' + sentDesc + '）。点击「绘制」可在 K 线图标记价格。'
      : '分析完成（' + sentDesc + '），共识别 ' + plan.levels.length + ' 个关键价位，点击「绘制」标记到 K 线图。';
    setAiMsg(note, 'ok');
  } catch (err) {
    if (err && err.name === 'AbortError') {
      setAiMsg('已取消本次 AI 分析', '');
    } else {
      setAiMsg((err && err.message) ? err.message : String(err), 'err');
    }
  } finally {
    if (busyTickTimer) {
      clearInterval(busyTickTimer);
      busyTickTimer = 0;
    }
    if (activeAbort === ctrl) activeAbort = null;
    state.aiBusy = false;
    renderAiPanel();
  }
}

export function drawAiLevelsOnChart() {
  const m = mkt();
  const curPack = state.aiByMkt && state.aiByMkt[m.id];
  if (!curPack || !curPack.plan) {
    setAiMsg('请先运行 AI 分析获取价位后再绘制', 'err');
    return false;
  }

  const levels = buildAiChartLevels(curPack.plan, m.digits);
  if (!levels.length) {
    setAiMsg('当前分析结果中没有可绘制的价位', 'err');
    return false;
  }

  const planCopy = Object.assign({}, curPack.plan, { levels: levels });
  if (!state.aiDrawnByMkt || typeof state.aiDrawnByMkt !== 'object') state.aiDrawnByMkt = {};
  state.aiDrawnByMkt[m.id] = {
    plan: planCopy,
    tf: curPack.tf || state.tf,
    drawnAt: Date.now(),
    sourceAt: curPack.updatedAt || Date.now(),
  };
  saveAiData();

  // 复位纵向价格拖拽偏移并刷新主图比例，确保标记价位立刻清晰呈现
  state.priceOffset = 0;
  state.chartScale = null;
  const klines = barsForChart();
  drawChart(klines, state.ticker, state.hover);
  setAiMsg('已在 ' + m.symbol + ' K 线图上标记 ' + levels.length + ' 条 AI 价位线', 'ok');
  renderAiPanel();
  return true;
}

export function clearAiLevelsFromChart() {
  const m = mkt();
  if (state.aiDrawnByMkt && state.aiDrawnByMkt[m.id]) {
    delete state.aiDrawnByMkt[m.id];
    saveAiData();
  }
  state.chartScale = null;
  const klines = barsForChart();
  drawChart(klines, state.ticker, state.hover);
  setAiMsg('已清除 K 线图上的 AI 价格标记', '');
  renderAiPanel();
}

export function toggleAiPanel(forceOpen) {
  state.aiOpen = typeof forceOpen === 'boolean' ? forceOpen : !state.aiOpen;
  if (state.aiOpen) {
    const cfg = normalizeAiConfig(state.aiConfig);
    const hasCurPlan = !!(state.aiByMkt && state.aiByMkt[mkt().id] && state.aiByMkt[mkt().id].plan);
    const cfgDetails = $('aiCfgDetails');
    if (cfgDetails) {
      cfgDetails.open = !(cfg.url && cfg.model && hasCurPlan);
    }
  }
  renderAiPanel();
}

function endAiDrag(e) {
  if (!state.aiDrag) return;
  if (e && state.aiDrag.id != null && e.pointerId != null && e.pointerId !== state.aiDrag.id) return;
  const drag = state.aiDrag;
  state.aiDrag = null;
  const box = $('aiPanel');
  const handle = $('aiDrag');
  try { if (handle && drag.id != null) handle.releasePointerCapture(drag.id); } catch (err) {}
  if (box) box.classList.remove('is-dragging');
  document.body.classList.remove('is-float-drag');
  saveAiPos();
}

export function bindAiPanel() {
  const topBtn = $('btnAi');
  const box = $('aiPanel');
  const handle = $('aiDrag');
  const foldBtn = $('btnAiFold');
  const closeBtn = $('btnAiClose');
  const runBtn = $('btnAiRun');
  const drawBtn = $('btnAiDraw');
  const clearBtn = $('btnAiClear');
  const keyVisBtn = $('btnAiKeyVis');
  const keyInp = $('aiKey');

  if (topBtn) {
    topBtn.addEventListener('click', () => toggleAiPanel());
  }

  if (foldBtn) {
    foldBtn.addEventListener('click', () => {
      state.aiCollapsed = !state.aiCollapsed;
      renderAiPanel();
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => toggleAiPanel(false));
  }

  ['aiUrl', 'aiKey', 'aiModel', 'aiBarCount'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('change', () => readConfigFromInputs());
    el.addEventListener('blur', () => readConfigFromInputs());
  });

  document.querySelectorAll('button[data-ai-bars]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.aiConfig.barCount = normalizeAiBarCount(btn.dataset.aiBars);
      const barInp = $('aiBarCount');
      if (barInp) barInp.value = String(state.aiConfig.barCount);
      saveAiConfig();
      syncAiConfigInputs();
    });
  });

  const mainTfBtn = $('btnAiMainTf');
  if (mainTfBtn) {
    mainTfBtn.addEventListener('click', () => {
      state.aiConfig.includeMainTf = state.aiConfig.includeMainTf === false;
      saveAiConfig();
      syncAiConfigInputs();
    });
  }

  document.querySelectorAll('button[data-ai-extra-tf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tfId = btn.dataset.aiExtraTf;
      const cur = new Set(normalizeAiExtraTfs(state.aiConfig.extraTfs));
      if (cur.has(tfId)) cur.delete(tfId);
      else cur.add(tfId);
      state.aiConfig.extraTfs = normalizeAiExtraTfs(Array.from(cur));
      saveAiConfig();
      syncAiConfigInputs();
    });
  });

  if (keyVisBtn && keyInp) {
    keyVisBtn.addEventListener('click', () => {
      const show = keyInp.type === 'password';
      keyInp.type = show ? 'text' : 'password';
      keyVisBtn.setAttribute('aria-pressed', String(show));
      keyVisBtn.textContent = show ? '隐藏' : '显示';
    });
  }

  document.querySelectorAll('button[data-ai-reasoning]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.aiConfig.reasoning = normalizeAiReasoning(btn.dataset.aiReasoning);
      saveAiConfig();
      syncAiConfigInputs();
    });
  });

  if (runBtn) {
    runBtn.addEventListener('click', () => runAiAnalysis());
  }

  if (drawBtn) {
    drawBtn.addEventListener('click', () => drawAiLevelsOnChart());
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => clearAiLevelsFromChart());
  }

  if (handle && box) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (window.matchMedia('(max-width: 768px)').matches) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      e.preventDefault();
      const r = box.getBoundingClientRect();
      state.aiDrag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
      box.classList.add('is-dragging');
      document.body.classList.add('is-float-drag');
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    });
    handle.addEventListener('pointermove', (e) => {
      if (!state.aiDrag || e.pointerId !== state.aiDrag.id) return;
      state.aiPos = clampAiPos(e.clientX - state.aiDrag.dx, e.clientY - state.aiDrag.dy);
      applyAiPos(false);
    });
    handle.addEventListener('pointerup', endAiDrag);
    handle.addEventListener('pointercancel', endAiDrag);
    handle.addEventListener('dblclick', (e) => {
      if (window.matchMedia('(max-width: 768px)').matches) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      e.preventDefault();
      state.aiPos = null;
      applyAiPos(true);
    });
  }

  window.addEventListener('resize', () => {
    if (state.aiDrag) return;
    applyAiPos(false);
  });

  renderAiPanel();
}
