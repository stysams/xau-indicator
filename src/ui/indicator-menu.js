import { n } from '../core/format.js';
import { rsi } from '../core/math.js';
import { barsForChart } from '../net/rest.js';
import { normalizeFibMode } from '../indicators/fib.js';
import { POC_BINS, POC_MODES, normalizePocBins, normalizePocMode } from '../indicators/poc.js';
import { normalizePatSrSide, normalizePatSrSource } from '../indicators/pattern-sr.js';
import { normalizeAtrMult, normalizePanelMode } from '../indicators/pattern.js';
import { AVERAGE_KINDS, AVERAGE_TFS, averageLineId, normalizeAverageLines } from '../indicators/moving-average.js';
import { formatManualSr, getManualSr, parseManualSr } from '../indicators/sr.js';
import { $, state } from '../state.js';
import { applyFastPos } from './fast-float.js';
import { applyPatternPos, refreshPatternFeeds, renderPatternPanel } from './pattern-float.js';
import { drawChart, wrap } from '../view/chart.js';
import { renderBollStatus, renderBoxStatus, renderDiv3State, renderHeavy, renderPatSrState, renderPocStatus, renderStState, renderStackBar } from '../view/panels.js';
import { renderFastPanel } from '../view/trade-overlay.js';

export const IND_KEY = 'gold-minute-ind';

export const IND_KEYS = ['boll', 'smc', 'smcSig', 'stack', 'hkld', 'fib', 'hs', 'sr', 'patSr', 'bounce', 'pull', 'trap', 'hold', 'last', 'hl', 'boll1', 'boll2', 'boll3', 'macd', 'rsi', 'usidx', 'vwap', 'fast', 'pattern', 'st', 'box', 'div3', 'poc'];

export const IND_MORE = [
  { k: 'hl', lab: '高低' },
  { k: 'patSr', lab: '形态支撑' },
  { k: 'bounce', lab: '反弹' },
  { k: 'pull', lab: '回踩' },
  { k: 'trap', lab: '诱空诱多' },
  { k: 'hold', lab: '企稳' },
  { k: 'smcSig', lab: 'SMC多空' },
  { k: 'stack', lab: '套轨' },
  { k: 'hkld', lab: '高空低多' },
  { k: 'box', lab: '箱体震荡' },
  { k: 'poc', lab: 'POC筹码' },
  { k: 'fib', lab: '斐波那契' },
  { k: 'st', lab: '超级趋势' },
  { k: 'div3', lab: '三维背离' },
  { k: 'vwap', lab: '日内均价' },
  { k: 'pattern', lab: '形态开单' },
];

export const SR_MODES = ['normal', 'swing', 'pressure', 'manual'];

export function normalizeSrMode(v) {
  return SR_MODES.indexOf(v) >= 0 ? v : 'normal';
}

export function syncManualSrUi(klines, ticker) {
  const text = String(state.manualSrText || '');
  const prices = parseManualSr(text);
  state.manualSr = prices;
  document.querySelectorAll('[data-manual-sr-input]').forEach((inp) => {
    if (typeof document !== 'undefined' && document.activeElement === inp) return;
    if (inp.value !== text) inp.value = text;
  });
  document.querySelectorAll('[data-manual-sr-clear]').forEach((btn) => {
    btn.hidden = !text.trim() && !prices.length;
  });
  const metaEl = $('manualSrMeta');
  if (metaEl) {
    if (!prices.length) {
      metaEl.hidden = true;
      metaEl.innerHTML = '';
    } else {
      const pack = getManualSr(klines || state.klines, ticker !== undefined ? ticker : state.ticker);
      metaEl.hidden = false;
      if (pack.lastPx != null) {
        metaEl.innerHTML =
          '<span class="res">压 ' + pack.resCount + '</span>' +
          '<i class="sep">/</i>' +
          '<span class="sup">支 ' + pack.supCount + '</span>';
      } else {
        metaEl.textContent = prices.length + ' 条';
      }
    }
  }
}

export function setManualSrText(raw, normalize) {
  const str = raw == null ? '' : String(raw);
  const prices = parseManualSr(str);
  const nextText = normalize ? (prices.length ? formatManualSr(prices) : '') : str;
  state.manualSrText = nextText;
  state.manualSr = prices;
  if (!state.manualSrByMkt || typeof state.manualSrByMkt !== 'object') state.manualSrByMkt = {};
  state.manualSrByMkt[state.mkt || 'xau'] = formatManualSr(prices);
  saveInd();
  syncManualSrUi();
  syncIndButtons();
  state.chartScale = null;
  state._srKey = '';
  const klines = barsForChart();
  drawChart(klines, state.ticker, state.hover);
  return prices;
}

export const ST_PERIODS = [7, 10, 14];

export const ST_MULTS = [2, 2.5, 3];

export const BOX_LENS = [60, 120, 180];

export const STACK_DRAW_KEYS = ['1m', '5m', '15m', '1h', 'signal'];

export function parseHexColor(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  return '';
}

const OLD_BOLL_COLORS = { 1: '#4a8f8d', 2: '#176c6b', 3: '#6b7d7c' };

export function defaultBollStyle() {
  return {
    1: { dash: true, line: '#c9a35c', fill: '#c9a35c', fillOn: false },
    2: { dash: false, line: '#d3902f', fill: '#d3902f', fillOn: true },
    3: { dash: true, line: '#8a8fa0', fill: '#8a8fa0', fillOn: false },
  };
}

export function readBollStyle(raw) {
  const next = defaultBollStyle();
  if (!raw || typeof raw !== 'object') return next;
  [1, 2, 3].forEach((n) => {
    const row = raw[n] || raw[String(n)];
    if (!row || typeof row !== 'object') return;
    const line = parseHexColor(row.line);
    const fill = parseHexColor(row.fill);
    if (typeof row.fillOn === 'boolean') next[n].fillOn = row.fillOn;
    // 没改过颜色的旧记录存的是上一版默认色，跟着换成新默认样式
    if (line === OLD_BOLL_COLORS[n] && fill === line) return;
    if (typeof row.dash === 'boolean') next[n].dash = row.dash;
    if (line) next[n].line = line;
    if (fill) next[n].fill = fill;
  });
  return next;
}

export function bollSt(n) {
  const d = defaultBollStyle()[n];
  const cur = state.bollStyle && state.bollStyle[n];
  if (!cur) return d;
  return {
    dash: !!cur.dash,
    line: parseHexColor(cur.line) || d.line,
    fill: parseHexColor(cur.fill) || d.fill,
    fillOn: !!cur.fillOn,
  };
}

export function bollDash(n) {
  if (!bollSt(n).dash) return '';
  return n === 1 ? '2 2' : n === 3 ? '5 4' : '3 3';
}

export function resetBollStyle() {
  state.bollStyle = defaultBollStyle();
  onBollStyleChange();
}

export function applyBollCssVars() {
  document.documentElement.style.setProperty('--boll', bollSt(2).line);
}

export function syncBollStyleUi() {
  applyBollCssVars();
  document.querySelectorAll('[data-boll-track]').forEach((row) => {
    const n = Number(row.dataset.bollTrack);
    const st = bollSt(n);
    const on = n === 1 ? !!state.ind.boll1 : n === 3 ? !!state.ind.boll3 : !!state.ind.boll2;
    row.classList.toggle('is-off', !on);
    row.style.setProperty('--track-line', st.line);
    row.querySelectorAll('[data-boll-line]').forEach((b) => {
      b.setAttribute('aria-pressed', String((b.dataset.bollLine === 'dash') === !!st.dash));
    });
    const lineInp = row.querySelector('input[data-boll-color="line"]');
    const fillInp = row.querySelector('input[data-boll-color="fill"]');
    if (lineInp) lineInp.value = st.line;
    if (fillInp) fillInp.value = st.fill;
    const lineSw = row.querySelector('[data-boll-swatch="line"]');
    const fillSw = row.querySelector('[data-boll-swatch="fill"]');
    if (lineSw) lineSw.style.background = st.line;
    if (fillSw) {
      fillSw.style.background = st.fillOn ? st.fill : 'transparent';
      const face = fillSw.parentElement;
      if (face) face.classList.toggle('is-off', !st.fillOn);
    }
    const tog = row.querySelector('[data-boll-fill-tog]');
    if (tog) tog.setAttribute('aria-pressed', String(!!st.fillOn));
  });
  document.querySelectorAll('[data-boll-chip]').forEach((el) => {
    const n = Number(el.dataset.bollChip);
    el.style.background = bollSt(n).line;
  });
}

export function loadInd() {
  try {
    const raw = JSON.parse(localStorage.getItem(IND_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return;
    IND_KEYS.forEach((k) => {
      if (typeof raw[k] === 'boolean') state.ind[k] = raw[k];
    });
    if (raw.bollN === 10 || raw.bollN === 20 || raw.bollN === 30) state.bollN = raw.bollN;
    if (raw.bollK === 1.5 || raw.bollK === 2 || raw.bollK === 2.5) state.bollK = raw.bollK;
    if (typeof raw.srMode === 'string') state.srMode = normalizeSrMode(raw.srMode);
    else if (raw.srSwing === true) state.srMode = 'swing';
    if (typeof raw.patSrSource === 'string') state.patSrSource = normalizePatSrSource(raw.patSrSource);
    if (typeof raw.patSrSide === 'string') state.patSrSide = normalizePatSrSide(raw.patSrSide);
    if (raw.manualSrByMkt && typeof raw.manualSrByMkt === 'object') {
      const map = {};
      Object.keys(raw.manualSrByMkt).forEach((k) => {
        if (typeof raw.manualSrByMkt[k] === 'string') {
          map[k] = formatManualSr(raw.manualSrByMkt[k]);
        }
      });
      state.manualSrByMkt = map;
    }
    const savedManual = (state.manualSrByMkt && typeof state.manualSrByMkt[state.mkt] === 'string')
      ? state.manualSrByMkt[state.mkt]
      : (typeof raw.manualSrText === 'string' ? raw.manualSrText : '');
    state.manualSr = parseManualSr(savedManual);
    state.manualSrText = formatManualSr(state.manualSr);
    if (raw.rsiN === 6 || raw.rsiN === 9 || raw.rsiN === 14) state.rsiN = raw.rsiN;
    const legacyLines = [];
    if (Array.isArray(raw.maPeriods)) raw.maPeriods.forEach((period) => legacyLines.push({ kind: 'ma', period: period, tf: '1m' }));
    if (Array.isArray(raw.emaPeriods)) raw.emaPeriods.forEach((period) => legacyLines.push({ kind: 'ema', period: period, tf: '1m' }));
    if (raw.ma100 === true) legacyLines.push({ kind: 'ma', period: 100, tf: '1m' });
    if (raw.ema9 === true) legacyLines.push({ kind: 'ema', period: 9, tf: '1m' });
    if (raw.ema21 === true) legacyLines.push({ kind: 'ema', period: 21, tf: '1m' });
    if (raw.ema100 === true) legacyLines.push({ kind: 'ema', period: 100, tf: '1m' });
    state.averageLines = normalizeAverageLines(Array.isArray(raw.averageLines) ? raw.averageLines : legacyLines);
    if (raw.averageVisibility && typeof raw.averageVisibility === 'object') {
      if (typeof raw.averageVisibility.ma === 'boolean') state.averageVisibility.ma = raw.averageVisibility.ma;
      if (typeof raw.averageVisibility.ema === 'boolean') state.averageVisibility.ema = raw.averageVisibility.ema;
    }
    if (AVERAGE_KINDS.indexOf(raw.averageKind) >= 0) state.averageKind = raw.averageKind;
    if (AVERAGE_TFS.indexOf(raw.averageTf) >= 0) state.averageTf = raw.averageTf;
    if (ST_PERIODS.indexOf(raw.stN) >= 0) state.stN = raw.stN;
    if (ST_MULTS.indexOf(raw.stK) >= 0) state.stK = raw.stK;
    if (BOX_LENS.indexOf(raw.boxLen) >= 0) state.boxLen = raw.boxLen;
    if (POC_MODES.indexOf(String(raw.pocMode)) >= 0) state.pocMode = normalizePocMode(raw.pocMode);
    if (POC_BINS.indexOf(Number(raw.pocBins)) >= 0) state.pocBins = normalizePocBins(raw.pocBins);
    if (typeof raw.stackCollapsed === 'boolean') state.stackCollapsed = raw.stackCollapsed;
    if (raw.stackDraw && typeof raw.stackDraw === 'object') {
      STACK_DRAW_KEYS.forEach((k) => {
        if (typeof raw.stackDraw[k] === 'boolean') state.stackDraw[k] = raw.stackDraw[k];
      });
    }
    if (typeof raw.fibMode === 'string') state.fibMode = normalizeFibMode(raw.fibMode);
    if (typeof raw.fibExt === 'boolean') state.fibExt = raw.fibExt;
    if (typeof raw.patternMode === 'string') state.patternMode = normalizePanelMode(raw.patternMode);
    if (typeof raw.patternCostFree === 'boolean') state.patternCostFree = raw.patternCostFree;
    if (typeof raw.patternLossPause === 'boolean') state.patternLossPause = raw.patternLossPause;
    if (typeof raw.patternKcMacd === 'boolean') state.patternKcMacd = raw.patternKcMacd;
    if (typeof raw.patternKcHtf === 'boolean') state.patternKcHtf = raw.patternKcHtf;
    if (typeof raw.patternBeep === 'boolean') state.patternBeep = raw.patternBeep;
    if (raw.patternAtr && typeof raw.patternAtr === 'object') {
      state.patternAtr = {};
      Object.keys(raw.patternAtr).forEach((k) => {
        const v = normalizeAtrMult(raw.patternAtr[k]);
        if (v != null) state.patternAtr[k] = v;
      });
    }
    if (typeof raw.patternLevelsOn === 'boolean') state.patternLevelsOn = raw.patternLevelsOn;
    if (typeof raw.patternRangeOn === 'boolean') state.patternRangeOn = raw.patternRangeOn;
    if (typeof raw.fastBeep === 'boolean') state.fastBeep = raw.fastBeep;
    state.bollStyle = readBollStyle(raw.bollStyle);
  } catch (e) { /* 沿用默认 */ }
}

export function saveInd() {
  try {
    localStorage.setItem(IND_KEY, JSON.stringify(Object.assign({}, state.ind, {
      bollN: state.bollN, bollK: state.bollK, rsiN: state.rsiN, fastBeep: state.fastBeep,
      stN: state.stN, stK: state.stK, boxLen: state.boxLen,
      pocMode: normalizePocMode(state.pocMode), pocBins: normalizePocBins(state.pocBins),
      averageKind: state.averageKind, averageTf: state.averageTf,
      averageLines: normalizeAverageLines(state.averageLines),
      averageVisibility: Object.assign({}, state.averageVisibility),
      stackCollapsed: !!state.stackCollapsed,
      stackDraw: Object.assign({}, state.stackDraw),
      fibMode: normalizeFibMode(state.fibMode), fibExt: !!state.fibExt,
      patternMode: normalizePanelMode(state.patternMode),
      patternCostFree: !!state.patternCostFree,
      patternLossPause: !!state.patternLossPause,
      patternKcMacd: !!state.patternKcMacd,
      patternKcHtf: !!state.patternKcHtf,
      patternBeep: !!state.patternBeep,
      patternAtr: Object.assign({}, state.patternAtr),
      patternLevelsOn: !!state.patternLevelsOn,
      patternRangeOn: !!state.patternRangeOn,
      srMode: state.srMode,
      patSrSource: normalizePatSrSource(state.patSrSource),
      patSrSide: normalizePatSrSide(state.patSrSide),
      manualSrText: formatManualSr(state.manualSr),
      manualSrByMkt: Object.assign({}, state.manualSrByMkt || {}, {
        [state.mkt || 'xau']: formatManualSr(state.manualSr),
      }),
      bollStyle: state.bollStyle,
    })));
  } catch (e) {}
}

export function syncIndButtons() {
  document.querySelectorAll('[data-ind]').forEach((b) => {
    const on = !!state.ind[b.dataset.ind];
    b.setAttribute('aria-pressed', String(on));
    if (b.getAttribute('role') === 'menuitemcheckbox') b.setAttribute('aria-checked', String(on));
  });
  document.querySelectorAll('[data-leg]').forEach((el) => {
    el.hidden = !state.ind[el.dataset.leg];
  });
  const bar = $('bollBar');
  const st = $('bollStatus');
  if (bar) bar.hidden = !state.ind.boll;
  if (st) st.hidden = !state.ind.boll;
  if (!state.ind.boll) closeBollStyleMenu();
  syncBollStyleUi();
  const stackEl = $('stackBar');
  if (stackEl) stackEl.hidden = !state.ind.stack;
  const stackDrawEl = $('stackDrawBar');
  if (stackDrawEl) stackDrawEl.hidden = !state.ind.stack;
  document.querySelectorAll('button[data-stack-draw]').forEach((b) => {
    b.setAttribute('aria-pressed', String(state.stackDraw[b.dataset.stackDraw] !== false));
  });
  document.querySelectorAll('button[data-boll-n]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.bollN) === state.bollN));
  });
  document.querySelectorAll('button[data-boll-k]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.bollK) === state.bollK));
  });
  const rsiBar = $('rsiBar');
  if (rsiBar) rsiBar.hidden = !state.ind.rsi;
  const usidxBar = $('usidxBar');
  if (usidxBar) usidxBar.hidden = !state.ind.usidx;
  document.querySelectorAll('button[data-rsi-n]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.rsiN) === state.rsiN));
  });
  const stBar = $('stBar');
  if (stBar) stBar.hidden = !state.ind.st;
  document.querySelectorAll('button[data-st-n]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.stN) === state.stN));
  });
  document.querySelectorAll('button[data-st-k]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.stK) === state.stK));
  });
  const boxBar = $('boxBar');
  if (boxBar) boxBar.hidden = !state.ind.box;
  const div3Bar = $('div3Bar');
  if (div3Bar) div3Bar.hidden = !state.ind.div3;
  document.querySelectorAll('button[data-box-len]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.boxLen) === state.boxLen));
  });
  document.querySelectorAll('button[data-average-kind]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.averageKind === state.averageKind));
  });
  document.querySelectorAll('button[data-average-toggle]').forEach((b) => {
    const key = b.dataset.averageToggle;
    b.setAttribute('aria-pressed', String(state.averageVisibility[key] !== false));
    b.setAttribute('aria-checked', String(state.averageVisibility[key] !== false));
  });
  const averageToolbar = $('averageToolbar');
  if (averageToolbar) {
    const visibility = state.averageVisibility || {};
    averageToolbar.hidden = visibility.ma === false && visibility.ema === false;
  }
  document.querySelectorAll('button[data-average-tf]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.averageTf === state.averageTf));
  });
  document.querySelectorAll('button[data-average-period]').forEach((b) => {
    const line = { kind: state.averageKind, tf: state.averageTf, period: Number(b.dataset.averagePeriod) };
    const on = normalizeAverageLines(state.averageLines).some((x) => averageLineId(x) === averageLineId(line));
    b.setAttribute('aria-pressed', String(on));
  });
  const boxStatus = $('boxStatus');
  if (boxStatus) boxStatus.hidden = !state.ind.box;
  const pocBar = $('pocBar');
  if (pocBar) pocBar.hidden = !state.ind.poc;
  const pocStatus = $('pocStatus');
  if (pocStatus) pocStatus.hidden = !state.ind.poc;
  const pocMode = normalizePocMode(state.pocMode);
  document.querySelectorAll('button[data-poc-mode]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.pocMode === pocMode));
  });
  const pocBins = normalizePocBins(state.pocBins);
  document.querySelectorAll('button[data-poc-bins]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.pocBins) === pocBins));
  });
  const fibBar = $('fibBar');
  if (fibBar) fibBar.hidden = !state.ind.fib;
  document.querySelectorAll('button[data-fib-mode]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.fibMode === normalizeFibMode(state.fibMode)));
  });
  const fibExt = $('btnFibExt');
  if (fibExt) fibExt.setAttribute('aria-pressed', String(!!state.fibExt));
  const srBar = $('srBar');
  if (srBar) srBar.hidden = !state.ind.sr;
  document.querySelectorAll('button[data-sr-mode]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.srMode === state.srMode));
  });
  const patSrBar = $('patSrBar');
  if (patSrBar) patSrBar.hidden = !state.ind.patSr;
  const patSrSource = normalizePatSrSource(state.patSrSource);
  document.querySelectorAll('button[data-pat-sr-source]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.patSrSource === patSrSource));
  });
  const patSrSide = normalizePatSrSide(state.patSrSide);
  document.querySelectorAll('button[data-pat-sr-side]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.patSrSide === patSrSide));
  });
  syncManualSrUi();
  const beep = $('btnFastBeep');
  if (beep) beep.setAttribute('aria-pressed', String(!!state.fastBeep));
  const fastBox = $('fastBox');
  if (fastBox) {
    fastBox.hidden = !state.ind.fast;
    if (!state.ind.fast) fastBox.classList.remove('is-placed');
    else if (!state.fastDrag) applyFastPos(false);
  }
  const patternBox = $('patternBox');
  if (patternBox) {
    patternBox.hidden = !state.ind.pattern;
    if (!state.ind.pattern) patternBox.classList.remove('is-placed');
    else if (!state.patternDrag) applyPatternPos(false);
  }
  const patMode = normalizePanelMode(state.patternMode);
  document.querySelectorAll('button[data-pattern-mode]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.patternMode === patMode));
  });
  const caret = $('btnIndMore');
  if (caret) {
    const opened = IND_MORE.filter((x) => !!state.ind[x.k]).map((x) => x.lab);
    caret.setAttribute('aria-pressed', String(opened.length > 0));
    caret.title = opened.length ? ('已开：' + opened.join('、')) : ('更多指标：' + IND_MORE.map((x) => x.lab).join('、'));
  }
  const mobileSummary = $('mobileIndSummary');
  if (mobileSummary) {
    const active = IND_KEYS.filter((k) => !!state.ind[k]).length + normalizeAverageLines(state.averageLines).length;
    mobileSummary.textContent = active ? ('已开 ' + active + ' 项') : '全部关闭';
  }
}

export function setIndMenu(open) {
  const menu = $('indMoreMenu');
  const caret = $('btnIndMore');
  const wrap = $('indMore');
  if (!menu || !caret) return;
  // 指标控件常驻展开；保留 API 以兼容旧的键盘/点击绑定。
  const next = true;
  menu.hidden = false;
  caret.setAttribute('aria-expanded', String(next));
  if (wrap) wrap.classList.toggle('is-open', false);
}

export function closeIndMenu() { setIndMenu(false); }

export function toggleIndMenu() {
  const menu = $('indMoreMenu');
  setIndMenu(menu ? menu.hidden : true);
}

export function setBollStyleMenu(open) {
  const panel = $('bollStylePanel');
  const btn = $('btnBollStyle');
  const wrap = $('bollStyleWrap');
  if (!panel || !btn) return;
  const next = !!open;
  panel.hidden = !next;
  btn.setAttribute('aria-expanded', String(next));
  if (wrap) wrap.classList.toggle('is-open', next);
}

export function closeBollStyleMenu() { setBollStyleMenu(false); }

export function toggleBollStyleMenu() {
  const panel = $('bollStylePanel');
  setBollStyleMenu(panel ? panel.hidden : true);
}

export function indMenuItems() {
  const menu = $('indMoreMenu');
  return menu ? Array.prototype.slice.call(menu.querySelectorAll('button')) : [];
}

export function refreshAfterInd(key) {
  saveInd();
  syncIndButtons();
  if (key === 'pattern' && state.patternMode === 'enhanced') refreshPatternFeeds();
  state.chartScale = null;
  state._bmKey = '';
  state._hsKey = '';
  state._srKey = '';
  state._patSrKey = '';
  state._smcKey = '';
  state._pbKey = '';
  state._trapKey = '';
  state._holdKey = '';
  state._stackKey = '';
  state._hkldKey = '';
  state._fibKey = '';
  state._stKey = '';
  state._boxKey = '';
  state._pocKey = '';
  state._div3Key = '';
  state._patternKey = '';
  const klines = barsForChart();
  drawChart(klines, state.ticker, state.hover);
  renderBollStatus(klines);
  renderStackBar();
  renderStState(klines);
  renderBoxStatus(klines);
  renderPocStatus(klines);
  renderDiv3State(klines);
  renderPatSrState(klines);
  renderPatternPanel(klines, state.ticker);
  if (key === 'fast') renderFastPanel();
  if (key === 'rsi') renderHeavy(klines);
}

export function onBollStyleChange() {
  if (!state.bollStyle) state.bollStyle = defaultBollStyle();
  saveInd();
  syncBollStyleUi();
  state.chartScale = null;
  const klines = barsForChart();
  drawChart(klines, state.ticker, state.hover);
  renderBollStatus(klines);
}
