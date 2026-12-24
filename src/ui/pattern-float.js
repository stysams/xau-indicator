import { pbClosedEnd } from '../core/bars.js';
import { px } from '../core/format.js';
import {
  ATR_MULT, PATTERN_STATS_MIN_N, defaultAtrMults, getH1Signal, getPatternPlan, normalizeAtrMult, normalizePanelMode, panelAtrMult,
} from '../indicators/pattern.js';
import { costLimitView, h1SignalView, patternWording } from '../indicators/pattern-status.js';
import { getPatternLevels, levelLabel, levelTitle } from '../indicators/pattern-level.js';
import { analyzeTrend } from '../indicators/pattern-trend.js';
import { PATTERN_VALIDATION, patternValidationFor } from '../indicators/pattern-validation.js';
import { loadMain } from '../net/loader.js';
import { barsForChart } from '../net/rest.js';
import { $, mkt, state } from '../state.js';

const VERDICT_LABEL = { pass: '通过', fail: '未通过', insufficient: '样本不足' };

function fmtR(v) {
  if (v == null || !Number.isFinite(v)) return '--';
  const s = v.toFixed(2);
  return (v >= 0 ? '+' : '') + (s === '-0.00' ? '0.00' : s) + 'R';
}

function costText() {
  const c = mkt().patternCost || {};
  const parts = [];
  if (c.px) parts.push('点差 ' + c.px);
  if (c.pct) parts.push('手续费 ' + (c.pct * 100).toFixed(2) + '%');
  return parts.length ? parts.join(' + ') : '未计成本';
}

function renderStats(st) {
  const expectEl = $('patExpect');
  const winRateEl = $('patWinRate');
  const has = st && st.total > 0 && st.avgR != null;
  if (expectEl) {
    if (has) {
      const ci = st.rSe != null ? ' ±' + (1.96 * st.rSe).toFixed(2) : '';
      expectEl.textContent = fmtR(st.avgR) + ci + ' · ' + st.total + '笔' + (st.enough ? '' : ' · 样本不足');
      const cls = !st.enough ? 'is-muted' : (st.ciLo > 0 ? 'is-up' : (st.ciHi < 0 ? 'is-dn' : 'is-warn'));
      expectEl.className = 'pat-val num pat-stat ' + cls;
    } else {
      expectEl.textContent = '暂无已平';
      expectEl.className = 'pat-val num pat-stat is-muted';
    }
    expectEl.title = '近端已平仓订单每笔平均净盈亏。R = 初始止损距离；TP1 平半仓，余仓随保本、TP2 或反手离场；' +
      '已扣成本（' + costText() + '）。± 为 95% 区间。少于 ' + PATTERN_STATS_MIN_N + ' 笔时区间太宽，不能据此比较档位或参数。';
  }
  if (winRateEl) {
    if (has) {
      const pct = Math.round(st.winRate * 100);
      winRateEl.textContent = pct + '% (' + st.wins + '/' + st.total + ')';
      winRateEl.className = 'pat-val num ' + (!st.enough ? 'is-muted' : (pct >= 55 ? 'is-up' : (pct < 45 ? 'is-dn' : 'is-amber')));
    } else {
      winRateEl.textContent = '暂无已平';
      winRateEl.className = 'pat-val num is-muted';
    }
    winRateEl.title = '扣成本后净盈利的笔数占比。只看胜率会忽略盈亏幅度，请以「近端期望」为准。';
  }
}

const SHAPE_TITLE = '只看图上已加载的 K 线，不请求接口；展开期间随 K 线自动更新。\n' +
  '均线、高低点、近 20 根、力度各投一票：3 票以上为上涨 / 下跌，2 票为偏涨 / 偏跌，其余为震荡。上方「趋势方向」只看 RF 与 EMA20 / 50，两者可能不同。\n' +
  '描述的是已经走出来的结构，不预测下一步：用最近一年黄金 1 分、5 分回看，结论为上涨或下跌之后，先涨和先跌的机会都接近一半。';

function renderShape(klines, pack) {
  const row = $('patShapeRow');
  const el = $('patShape');
  const btn = $('btnPatternShape');
  if (!row || !el) return;
  const open = !!state.patternShapeOpen;
  row.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', String(open));
  if (!open) return;
  el.title = SHAPE_TITLE;
  const a = analyzeTrend(klines, pbClosedEnd(klines), state.tf);
  if (!a.ok) {
    el.innerHTML = '<span class="pat-shape-head flat">K 线不足 ' + a.need + ' 根</span>';
    return;
  }
  const cls = (v) => (v > 0 ? 'up' : (v < 0 ? 'dn' : 'flat'));
  const arrow = (v) => (v > 0 ? '↑ ' : (v < 0 ? '↓ ' : '→ '));
  const line = (k, v, text) => '<span class="pat-shape-k">' + k + '</span><span class="' + cls(v) + '">' + text + '</span>';
  const ups = a.items.filter((x) => x.vote > 0).length;
  const dns = a.items.filter((x) => x.vote < 0).length;
  const rows = a.items.map((x) => line(x.name, x.vote, arrow(x.vote) + x.text));
  if (a.current) {
    const m = a.current.move;
    rows.push(line('本根', m, (m > 0 ? '涨 ' : (m < 0 ? '跌 ' : '平 ')) + px(Math.abs(m)) + '（' + a.current.atr.toFixed(1) + ' ATR，未收盘）'));
  }
  if (a.pattern) {
    // 同一根上有开单标记才算触发；识别到形态不等于满足档位条件
    const taken = (pack.marks || []).some((m) => m.t === a.pattern.t);
    rows.push(line('形态', a.pattern.dir, a.pattern.name + ' · ' + (a.pattern.ago ? a.pattern.ago + ' 根前' : '刚收盘') + ' · ' + (taken ? '已触发' : '未触发')));
  } else {
    rows.push(line('形态', 0, '近 10 根没有'));
  }
  rows.push(line('前高/低', 0, (a.high == null ? '已在高点上方' : px(a.high)) + ' / ' + (a.low == null ? '已在低点下方' : px(a.low))));
  el.innerHTML = '<span class="pat-shape-head ' + cls(a.dir) + '">' + arrow(a.dir) + a.label + '（' + ups + ' 涨 ' + dns + ' 跌）</span>' + rows.join('');
}

// 1 分、5 分图上附带显示 1 小时信号供参考（不限制本周期开单）；其它周期、没有 1h 规则的品种不显示这一行
function renderH1Signal(ticker) {
  const row = $('patH1Row');
  const el = $('patH1');
  if (!row || !el) return;
  const cfg = mkt().patternH1;
  const v = cfg && (state.tf === '1m' || state.tf === '5m') ? h1SignalView(getH1Signal(ticker)) : null;
  row.hidden = !v;
  if (!v) return;
  const lv = v.levels;
  const on = v.dir !== 0 && !v.observe;
  el.className = 'pat-val num pat-h1 ' + (on ? (v.dir > 0 ? 'is-up' : 'is-dn') : (v.dir ? 'is-warn' : 'is-muted'));
  el.innerHTML = '<span class="pat-h1-head"><i class="pat-dot ' + (on ? (v.dir > 0 ? 'up' : 'dn') : 'flat') + '" aria-hidden="true"></i>' + v.head + '</span>' +
    (lv ? '<span class="pat-h1-line">入场 ' + lv.entry + ' | 止损 ' + lv.sl + '</span>' +
      '<span class="pat-h1-line"><span class="' + (lv.hitTp1 ? 'pat-tp-hit' : '') + '">TP1 ' + lv.tp1 + '</span> | TP2 ' + lv.tp2 + '</span>' : '');
  el.title = (lv ? '北京时间 ' + v.when + ' 收盘确认，价位按当时计算，现价可能已经走远。\n' : '') +
    '黄金 1 小时形态开单（仅供参考，不限制本周期开单），档位跟随当前选择（xaudz 按经典）。下方是本周期独立计算的订单和点位。';
}

// ATR 滑杆只给经典档：稳健的回测结论只对默认倍数成立，xaudz 有自己的止损算法，都不显示这一行
function renderAtrSlider(mode) {
  const row = $('patAtrRow');
  const input = $('patAtr');
  const out = $('patAtrVal');
  const reset = $('btnPatternAtrReset');
  if (!row || !input || !out || !reset) return;
  row.hidden = mode !== 'classic';
  if (row.hidden) return;
  const picked = panelAtrMult(state.tf);
  const defs = defaultAtrMults(state.tf);
  const text = '×' + (picked != null ? String(picked) : defs.join('/'));
  input.min = String(ATR_MULT.min);
  input.max = String(ATR_MULT.max);
  input.step = String(ATR_MULT.step);
  input.value = String(picked != null ? picked : defs[0]);
  input.setAttribute('aria-valuetext', (picked != null ? '' : '默认 ') + text);
  out.textContent = text;
  out.className = 'num' + (picked != null ? ' is-custom' : '');
  reset.disabled = picked == null;
  reset.title = '恢复默认 ×' + defs.join(' / ×');
}

// 按「品种:周期」分别记；回到默认倍数时删掉记录，以后默认值调整能跟着变
function setPanelAtr(v) {
  const key = state.mkt + ':' + state.tf;
  const mult = normalizeAtrMult(v);
  state.patternAtr = Object.assign({}, state.patternAtr, { [key]: mult });
  if (panelAtrMult(state.tf) == null) delete state.patternAtr[key];
  state.chartScale = null;
  const klines = barsForChart();
  drawChart(klines, state.ticker, state.hover);
  renderPatternPanel(klines, state.ticker);
}

// 成本限制的状态与开关；1 小时、永续和 xaudz 没有这项限制，不显示这一行
function renderCostLimit(pack) {
  const row = $('patCostRow');
  const el = $('patCost');
  const btn = $('btnPatternCost');
  if (!row || !el) return;
  const v = costLimitView(pack.cost);
  row.hidden = !v;
  if (!v) return;
  el.className = 'pat-cost ' + (v.warn ? 'is-warn' : '');
  el.textContent = v.head + '\n' + v.nums;
  if (btn) btn.setAttribute('aria-pressed', String(!!state.patternCostFree));
}

// 「支压点位」：这里只列最近的一档，全部点位画在主图上
function renderLevels(klines) {
  const el = $('patLevels');
  const btn = $('btnPatternLevels');
  if (!el) return;
  const on = !!state.patternLevelsOn;
  if (btn) btn.setAttribute('aria-pressed', String(on));
  const pack = on ? getPatternLevels(klines) : null;
  el.className = 'pat-val num pat-levels' + (pack && pack.ok ? '' : ' is-muted');
  if (!pack || !pack.ok) {
    el.textContent = on ? '至少需要 ' + pack.need + ' 根已收盘 K 线' : '点左侧按钮，在图上标出支撑和压力';
    el.title = '';
    return;
  }
  const line = (z, cls, name) => '<span class="' + cls + '">' + (z ? levelLabel(z) : name + ' 已加载范围内没有') + '</span>';
  el.innerHTML = line(pack.res[0], 'dn', '压力') + line(pack.sup[0], 'up', '支撑') +
    '<small>图上共 ' + pack.res.length + ' 个压力、' + pack.sup.length + ' 个支撑</small>';
  el.title = pack.res.slice().reverse().concat(pack.sup).map(levelTitle).join('\n\n') +
    '\n\n描述已走出的价格形态，不预测反转：黄金历史回看，价格到这些点位后先反弹的比例和同距离的随机位置差不多，形态依据多的也不更容易守住。';
}

function renderVerdict(mode, pack) {
  const el = $('patVerdict');
  if (!el) return;
  if (pack.overCost > 0) {
    el.textContent = '不适用 · 含 ' + pack.overCost + ' 笔成本超限';
    el.className = 'pat-val pat-stat is-muted';
    el.title = '离线回测按有成本限制的规则计算。放开限制后图上多出成本超限的单，回测结论不适用，全部按仅观察显示。';
    return;
  }
  if (pack.atrMult != null) {
    el.textContent = '不适用 · ATR 已改为 ×' + pack.atrMult;
    el.className = 'pat-val pat-stat is-muted';
    el.title = '离线回测按默认倍数 ×' + defaultAtrMults(state.tf).join(' / ×') + ' 计算。拉动 ATR 滑杆后回测结论不适用，全部按仅观察显示；点「默认」恢复。';
    return;
  }
  const v = patternValidationFor(state.mkt, state.tf, mode);
  if (!v) {
    el.textContent = '未检验';
    el.className = 'pat-val pat-stat is-muted';
    el.title = '该品种、周期、档位没有离线回测结果。运行 tools/pattern-backtest 后可生成。';
    return;
  }
  el.textContent = (VERDICT_LABEL[v.verdict] || v.verdict) + ' · ' + fmtR(v.avgR) + ' / 随机 ' + fmtR(v.baseR);
  el.className = 'pat-val num pat-stat ' + (v.verdict === 'pass' ? 'is-up' : (v.verdict === 'fail' ? 'is-dn' : 'is-muted'));
  el.title = '离线回测（' + PATTERN_VALIDATION.generatedAt + ' 生成）。测试段 ' + v.from + ' 至 ' + v.to + '：' + v.n + ' 笔，每笔净 ' +
    fmtR(v.avgR) + '（±' + (1.96 * v.se).toFixed(2) + '），同段随机入场 ' + fmtR(v.baseR) + '；训练段 ' + v.trainN + ' 笔，每笔净 ' +
    fmtR(v.trainR) + '，随机 ' + fmtR(v.trainBaseR) + '。\n通过标准：' + PATTERN_VALIDATION.rule + '。';
}
import { drawChart } from '../view/chart.js';
import { refreshAfterInd, saveInd } from './indicator-menu.js';
import { recordPatternSignals, settlePatternLog } from './pattern-log.js';
import { bindNowSignal, renderNowSignal } from './pattern-now.js';

export const PATTERN_POS_KEY = 'gold-minute-pattern-pos';

export function loadPatternPos() {
  try {
    const raw = JSON.parse(localStorage.getItem(PATTERN_POS_KEY) || 'null');
    if (raw && typeof raw.x === 'number' && typeof raw.y === 'number' && isFinite(raw.x) && isFinite(raw.y)) {
      state.patternPos = { x: raw.x, y: raw.y };
    }
  } catch (e) { /* 用默认位置 */ }
}

export function savePatternPos() {
  try {
    if (!state.patternPos) localStorage.removeItem(PATTERN_POS_KEY);
    else localStorage.setItem(PATTERN_POS_KEY, JSON.stringify(state.patternPos));
  } catch (e) {}
}

export function clampPatternPos(x, y) {
  const box = $('patternBox');
  const pad = 8;
  const w = (box && !box.hidden && box.offsetWidth) || 320;
  const h = (box && !box.hidden && box.offsetHeight) || 290;
  const maxX = Math.max(pad, window.innerWidth - w - pad);
  const maxY = Math.max(pad, window.innerHeight - h - pad);
  return {
    x: Math.round(Math.min(maxX, Math.max(pad, x))),
    y: Math.round(Math.min(maxY, Math.max(pad, y))),
  };
}

export function defaultPatternPos() {
  const box = $('patternBox');
  const w = (box && !box.hidden && box.offsetWidth) || 320;
  const h = (box && !box.hidden && box.offsetHeight) || 290;
  const pad = 16;
  const wrap = document.querySelector('.chart-wrap');
  if (wrap) {
    const r = wrap.getBoundingClientRect();
    // 默认贴主图右下角（与示例图一致，同时避开左上角 fastBox）
    const x = Math.round(r.right - w - 74);
    const y = Math.round(r.bottom - h - 28);
    return clampPatternPos(x, y);
  }
  return clampPatternPos(window.innerWidth - w - pad, window.innerHeight - h - pad);
}

export function applyPatternPos(persist) {
  const box = $('patternBox');
  if (!box || box.hidden) return;
  if (window.matchMedia('(max-width: 768px)').matches) {
    box.style.removeProperty('left');
    box.style.removeProperty('top');
    box.style.removeProperty('right');
    box.style.removeProperty('bottom');
    box.classList.add('is-placed');
    return;
  }
  const next = state.patternPos ? clampPatternPos(state.patternPos.x, state.patternPos.y) : defaultPatternPos();
  if (state.patternPos) state.patternPos = next;
  box.style.left = next.x + 'px';
  box.style.top = next.y + 'px';
  box.style.right = 'auto';
  box.style.bottom = 'auto';
  box.classList.add('is-placed');
  if (persist) savePatternPos();
}

export function setPatternPos(x, y, persist) {
  state.patternPos = clampPatternPos(x, y);
  applyPatternPos(persist);
}

function endPatternDrag(e) {
  if (!state.patternDrag) return;
  if (e && state.patternDrag.id != null && e.pointerId != null && e.pointerId !== state.patternDrag.id) return;
  const drag = state.patternDrag;
  state.patternDrag = null;
  const box = $('patternBox');
  const handle = $('patternDrag');
  try { if (handle && drag.id != null) handle.releasePointerCapture(drag.id); } catch (err) {}
  if (box) box.classList.remove('is-dragging');
  document.body.classList.remove('is-float-drag');
  savePatternPos();
}

function syncPatternFoldUi() {
  const box = $('patternBox');
  const btn = $('btnPatternFold');
  const folded = !!state.patternCollapsed;
  if (box) box.classList.toggle('is-folded', folded);
  if (btn) {
    btn.setAttribute('aria-expanded', String(!folded));
    btn.textContent = folded ? '展开' : '收起';
  }
}

export function renderPatternPanel(klines, ticker) {
  const box = $('patternBox');
  if (!box) return;
  settlePatternLog();
  if (!state.ind.pattern) {
    box.hidden = true;
    box.classList.remove('is-placed');
    return;
  }
  box.hidden = false;
  syncPatternFoldUi();

  const pack = getPatternPlan(klines || state.klines || [], ticker !== undefined ? ticker : state.ticker);
  recordPatternSignals(klines || state.klines || [], pack);
  const active = pack.active;
  // 未通过回测检验的组合不显示成订单，只标方向
  const observe = !!pack.observeOnly;
  const watch = !active ? pack.watch : null;
  const curMode = normalizePanelMode(state.patternMode);
  const isXaudz = curMode === 'xaudz';
  document.querySelectorAll('button[data-pattern-mode]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.patternMode === curMode));
  });
  const orderEl = $('patOrder');
  const sessEl = $('patSession');
  const trendEl = $('patTrend');
  const patEl = $('patName');
  const entryEl = $('patEntry');
  const slEl = $('patSl');
  const tpEl = $('patTp');
  const multEl = $('patMult');
  const pnlEl = $('patPnl');
  const rfEl = $('patRf');
  const rfLabelEl = $('patRfLabel');

  box.classList.remove('is-long', 'is-short', 'is-flat');
  if (active && !observe) box.classList.add(active.dir > 0 ? 'is-long' : 'is-short');
  else box.classList.add('is-flat');

  if (orderEl) {
    orderEl.title = observe ? '该品种、周期、档位未通过离线回测检验，只作结构观察，不作开单信号。详见「回测检验」。' : '';
    if (observe && (active || pack.forming || watch)) {
      const dir = (active || pack.forming || watch).dir;
      const lab = active ? '' : (pack.forming ? '预备' : (watch.kind === 'rev' ? '极值' : (dir > 0 ? '待回踩' : '待反抽')));
      orderEl.className = 'pat-val is-warn';
      orderEl.innerHTML = '<i class="pat-dot flat" aria-hidden="true"></i>仅观察 · ' + lab + (dir > 0 ? '偏多' : '偏空');
    } else if (active) {
      const isLong = active.dir > 0;
      orderEl.className = 'pat-val ' + (isLong ? 'is-up' : 'is-dn');
      orderEl.innerHTML = '<i class="pat-dot ' + (isLong ? 'up' : 'dn') + '" aria-hidden="true"></i>' +
        (isLong ? '多头订单' : '空头订单');
    } else if (pack.forming) {
      const isLong = pack.forming.dir > 0;
      orderEl.className = 'pat-val is-warn';
      orderEl.innerHTML = '<i class="pat-dot warn" aria-hidden="true"></i>' +
        (isLong ? '预备多单' : '预备空单');
    } else if (watch) {
      const isLong = watch.dir > 0;
      const lab = watch.kind === 'rev'
        ? (isLong ? '极值低多参考' : '极值高空参考')
        : (isLong ? '待回踩做多' : '待反抽做空');
      orderEl.className = 'pat-val is-warn';
      orderEl.innerHTML = '<i class="pat-dot warn" aria-hidden="true"></i>' + lab;
    } else {
      orderEl.className = 'pat-val is-muted';
      orderEl.innerHTML = '<i class="pat-dot flat" aria-hidden="true"></i>观望中';
    }
  }

  if (sessEl) {
    sessEl.textContent = (pack.session && pack.session.name) || '亚盘';
  }

  if (trendEl) {
    trendEl.textContent = pack.trendLab || (isXaudz ? '--' : '震荡整理');
    trendEl.className = 'pat-val ' + (pack.trendDir > 0 ? 'is-up' : (pack.trendDir < 0 ? 'is-dn' : 'is-muted'));
  }

  if (patEl) {
    if (active && active.pattern) {
      patEl.textContent = active.pattern.name;
      patEl.className = 'pat-val ' + (active.dir > 0 ? 'is-up' : 'is-dn');
    } else if (pack.forming) {
      patEl.textContent = pack.forming.name + '（形成中）';
      patEl.className = 'pat-val is-warn';
    } else {
      patEl.textContent = '等待形态';
      patEl.className = 'pat-val is-muted';
    }
  }

  const planLv = active || watch;
  if (entryEl) {
    entryEl.textContent = planLv ? ((watch || observe ? '参考 ' : '') + px(planLv.entry)) : '--';
  }

  if (slEl) {
    if (active) {
      slEl.textContent = px(active.sl) + (active.breakeven ? '（已保本）' : '');
      slEl.className = 'pat-val num ' + (active.breakeven ? 'is-up' : 'is-dn');
    } else if (watch) {
      slEl.textContent = px(watch.sl);
      slEl.className = 'pat-val num is-dn';
    } else {
      slEl.textContent = '--';
      slEl.className = 'pat-val num is-dn';
    }
  }

  if (tpEl) {
    if (planLv) {
      const tp1Cls = active && active.hitTp1 ? 'pat-tp-hit' : '';
      tpEl.innerHTML =
        '<span class="pat-tp-item ' + tp1Cls + '">🎯 TP1: ' + px(planLv.tp1) + '</span>' +
        '<span class="pat-tp-sep">|</span>' +
        '<span class="pat-tp-item">🎯 TP2: ' + px(planLv.tp2) + '</span>';
    } else {
      tpEl.textContent = '--';
    }
  }

  if (multEl) {
    multEl.textContent = pack.multText || (isXaudz ? '--' : 'SL×1.5 | TP1×1.5 | TP2×3.45');
  }

  renderShape(klines || state.klines || [], pack);
  renderLevels(klines || state.klines || []);
  renderH1Signal(ticker !== undefined ? ticker : state.ticker);
  renderStats(pack.stats);
  renderAtrSlider(curMode);
  renderCostLimit(pack);
  renderVerdict(curMode, pack);
  renderNowSignal();

  if (pnlEl) {
    if (active && pack.pnlPct != null && pack.pnlPts != null) {
      const pct = pack.pnlPct;
      const pts = pack.pnlPts;
      const nearZero = Math.abs(pct) < 0.005;
      pnlEl.className = 'pat-val num ' + (pts > 0 ? 'is-up' : (pts < 0 ? 'is-dn' : 'is-up'));
      if (nearZero) {
        pnlEl.textContent = '0%';
      } else {
        const sign = pct > 0 ? '+' : '';
        const ptSign = pts > 0 ? '+' : '';
        pnlEl.textContent = sign + pct.toFixed(2) + '% (' + ptSign + px(pts) + ')';
      }
    } else {
      pnlEl.className = 'pat-val num is-muted';
      pnlEl.textContent = '0%';
    }
  }

  if (rfLabelEl) {
    rfLabelEl.textContent = isXaudz ? '反推版状态' : 'RF 信号';
  }
  if (rfEl) {
    rfEl.textContent = patternWording(
      isXaudz ? (pack.rfSignal || pack.label || '观望等待') : (pack.rfSignal || '观望等待'), observe);
    rfEl.title = isXaudz ? (pack.why || '') : '';
    rfEl.className = 'pat-val ' + (
      active && active.hitTp1 ? 'is-up'
        : (pack.forming ? 'is-warn' : 'is-muted')
    );
  }

  if (!state.patternDrag) applyPatternPos(false);
}

let recalcTimer = 0;

export function recalcPatternPlan(opts) {
  opts = opts || {};
  state._patternKey = '';
  state._pattern = null;
  state.chartScale = null;
  const klines = barsForChart();
  drawChart(klines, state.ticker, state.hover);
  renderPatternPanel(klines, state.ticker);

  const btn = $('btnPatternRecalc');
  const finishFeedback = () => {
    if (!btn) return;
    btn.classList.remove('is-busy');
    btn.classList.add('is-done');
    btn.textContent = '已算';
    if (recalcTimer) clearTimeout(recalcTimer);
    recalcTimer = setTimeout(() => {
      btn.classList.remove('is-done');
      btn.textContent = '重算';
      recalcTimer = 0;
    }, 700);
  };

  if (opts.fetch !== false && !state.paused) {
    if (btn) {
      btn.classList.remove('is-done');
      btn.classList.add('is-busy');
      btn.textContent = '重算中';
    }
    Promise.resolve(loadMain()).finally(() => {
      state._patternKey = '';
      state._pattern = null;
      const latest = barsForChart();
      drawChart(latest, state.ticker, state.hover);
      renderPatternPanel(latest, state.ticker);
      finishFeedback();
    });
  } else {
    finishFeedback();
  }
}

export function bindPatternFloat() {
  const box = $('patternBox');
  const handle = $('patternDrag');
  const recalcBtn = $('btnPatternRecalc');
  const foldBtn = $('btnPatternFold');
  const closeBtn = $('btnPatternClose');

  if (recalcBtn) {
    recalcBtn.addEventListener('click', () => {
      recalcPatternPlan({ fetch: true });
    });
  }

  const shapeBtn = $('btnPatternShape');
  if (shapeBtn) {
    shapeBtn.addEventListener('click', () => {
      // 面板收起时点击视为想看分析，直接展开
      state.patternShapeOpen = state.patternCollapsed ? true : !state.patternShapeOpen;
      state.patternCollapsed = false;
      renderPatternPanel(barsForChart(), state.ticker);
    });
  }

  bindNowSignal();

  document.querySelectorAll('button[data-pattern-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = normalizePanelMode(btn.dataset.patternMode);
      if (state.patternMode === next) return;
      state.patternMode = next;
      saveInd();
      recalcPatternPlan({ fetch: false });
    });
  });

  const atrInput = $('patAtr');
  const atrReset = $('btnPatternAtrReset');
  if (atrInput && atrReset) {
    // 拖动中逐格重算，松手才写入本机
    atrInput.addEventListener('input', () => setPanelAtr(Number(atrInput.value)));
    atrInput.addEventListener('change', saveInd);
    atrReset.addEventListener('click', () => {
      setPanelAtr(null);
      saveInd();
    });
  }

  const levelsBtn = $('btnPatternLevels');
  if (levelsBtn) {
    levelsBtn.addEventListener('click', () => {
      state.patternLevelsOn = !state.patternLevelsOn;
      saveInd();
      state.chartScale = null;
      const klines = barsForChart();
      drawChart(klines, state.ticker, state.hover);
      renderPatternPanel(klines, state.ticker);
    });
  }

  const costBtn = $('btnPatternCost');
  if (costBtn) {
    costBtn.addEventListener('click', () => {
      state.patternCostFree = !state.patternCostFree;
      saveInd();
      recalcPatternPlan({ fetch: false });
    });
  }

  if (foldBtn) {
    foldBtn.addEventListener('click', () => {
      state.patternCollapsed = !state.patternCollapsed;
      syncPatternFoldUi();
      if (!state.patternDrag) applyPatternPos(false);
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      if (!state.ind.pattern) return;
      state.ind.pattern = false;
      refreshAfterInd('pattern');
    });
  }

  if (handle && box) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (window.matchMedia('(max-width: 768px)').matches) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      e.preventDefault();
      const r = box.getBoundingClientRect();
      state.patternDrag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
      box.classList.add('is-dragging');
      document.body.classList.add('is-float-drag');
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    });
    handle.addEventListener('pointermove', (e) => {
      if (!state.patternDrag || e.pointerId !== state.patternDrag.id) return;
      setPatternPos(e.clientX - state.patternDrag.dx, e.clientY - state.patternDrag.dy, false);
    });
    handle.addEventListener('pointerup', endPatternDrag);
    handle.addEventListener('pointercancel', endPatternDrag);
    handle.addEventListener('dblclick', (e) => {
      if (window.matchMedia('(max-width: 768px)').matches) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      e.preventDefault();
      state.patternPos = null;
      applyPatternPos(true);
    });
  }

  window.addEventListener('resize', () => {
    if (state.patternDrag) return;
    applyPatternPos(false);
  });
  applyPatternPos(false);
}
