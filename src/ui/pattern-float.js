import { barsMatchTf, pbClosedEnd } from '../core/bars.js';
import { fmtHms, fmtMd, px } from '../core/format.js';
import {
  ATR_MULT, PATTERN_STATS_MIN_N, defaultAtrMults, getPatternPlan, isAlertTf, normalizeAtrMult, normalizePanelMode, panelAtrMult,
} from '../indicators/pattern.js';
import { costLimitView, lossPauseView, patternWording } from '../indicators/pattern-status.js';
import { getPatternLevels, levelLabel, levelTitle } from '../indicators/pattern-level.js';
import { getOrderRange, orderRangeView } from '../indicators/pattern-range.js';
import { getTfSignal, isNewSignal, kcNeedsHtf, signalDepth, signalTfs, tfSignalView } from '../indicators/pattern-tf.js';
import { analyzeTrend } from '../indicators/pattern-trend.js';
import { isZbMode } from '../indicators/pattern-zb.js';
import { PATTERN_VALIDATION, patternValidationFor } from '../indicators/pattern-validation.js';
import { loadMain, loadMtf } from '../net/loader.js';
import { currentPatternNews, syncPatternNews } from '../net/pattern-news.js';
import { syncPatternNewsAi } from './pattern-news-ai.js';
import { bindPatternPages, inspecting, inspectPattern, syncPatternPages } from './pattern-pages.js';
import { barsForChart } from '../net/rest.js';
import { syncPatternFeeds } from '../net/usidx.js';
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

// 「表现」第一行：近端已平仓订单的胜率与每笔净盈亏；指标 1 / 2 / 3 没有止损，只显示胜率
function renderStats(st, enhanced, mode) {
  const el = $('patRecent');
  if (!el) return;
  if (isZbMode(mode)) {
    el.textContent = st && st.total ? '近端 ' + Math.round(st.winRate * 100) + '%（' + st.wins + '/' + st.total + '）' + (st.enough ? '' : '· 样本少') : '近端 暂无已平';
    el.className = 'pat-stat is-muted';
    el.title = '图上已加载 K 线内已平仓的开仓信号，只记胜负：平仓价比开仓价有利、扣成本后仍有盈利算胜（已扣成本：' + costText() + '）。' +
      '反向开仓视为平掉前一笔，加仓不另计，未平仓的不计。少于 ' + PATTERN_STATS_MIN_N + ' 笔时区间太宽，不能据此比较档位。';
    return;
  }
  const scope = enhanced ? '实时观察' : '近端';
  if (!st || !(st.total > 0) || st.avgR == null) {
    el.textContent = enhanced ? '实时观察 暂无已结束信号' : '近端 暂无已平';
    el.className = 'pat-stat is-muted';
    el.title = enhanced ? '只统计已记录实时快照的信号，缺少快照的历史不会补记。' : '';
    return;
  }
  el.textContent = scope + ' ' + Math.round(st.winRate * 100) + '%（' + st.wins + '/' + st.total + '）· ' + fmtR(st.avgR) + (st.enough ? '' : ' · 样本少');
  el.className = 'pat-stat ' + (!st.enough ? 'is-muted' : (st.ciLo > 0 ? 'is-up' : (st.ciHi < 0 ? 'is-dn' : 'is-warn')));
  if (enhanced) {
    el.title = '仅统计图上有实时快照且已结束的观察信号，显示扣除估算成本后的盈利比例和每笔平均净收益。缺少快照的历史不会补记。';
    return;
  }
  el.title = '图上已加载 K 线内已平仓的订单：扣成本后净盈利的笔数占比，和每笔平均净盈亏' +
    (st.rSe != null ? '（95% 区间 ±' + (1.96 * st.rSe).toFixed(2) + '）' : '') + '。R = 初始止损距离；TP1 平半仓，余仓随保本、TP2 或反手离场；' +
    '已扣成本（' + costText() + '）。少于 ' + PATTERN_STATS_MIN_N + ' 笔时区间太宽，不能据此比较档位或参数。';
}

const SHAPE_TITLE = '只看图上已加载的 K 线，不请求接口；展开期间随 K 线自动更新。\n' +
  '均线、高低点、近 20 根、力度各投一票：3 票以上为上涨 / 下跌，2 票为偏涨 / 偏跌，其余为震荡。上方「趋势方向」只看 RF 与 EMA20 / 50，两者可能不同。\n' +
  '描述的是已经走出来的结构，不预测下一步：用最近一年黄金 1 分、5 分回看，结论为上涨或下跌之后，先涨和先跌的机会都接近一半。';

function renderShape(klines, pack) {
  const row = $('patShapeRow');
  const el = $('patShape');
  const btn = $('btnPatternShape');
  if (!row || !el) return;
  const open = inspecting('shape');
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
    const taken = (pack.marks || []).some((m) => m.t === a.pattern.t && m.kind !== 'weak');
    rows.push(line('形态', a.pattern.dir, a.pattern.name + ' · ' + (a.pattern.ago ? a.pattern.ago + ' 根前' : '刚收盘') + ' · ' + (taken ? '已触发' : '未触发')));
  } else {
    rows.push(line('形态', 0, '近 10 根没有'));
  }
  rows.push(line('前高/低', 0, (a.high == null ? '已在高点上方' : px(a.high)) + ' / ' + (a.low == null ? '已在低点下方' : px(a.low))));
  el.innerHTML = '<span class="pat-shape-head ' + cls(a.dir) + '">' + arrow(a.dir) + a.label + '（' + ups + ' 涨 ' + dns + ' 跌）</span>' + rows.join('');
}

// 各周期上次看到的信号时间，只放内存：打开页面时已有的信号不提醒
const seenSignals = new Map();
let tfHtml = '';

// 有没有刚出的新信号；同一周期在「大周期信号」和它自己的图上共用一份记录，切图后不会重复响
function newSignal(tf, plan, now) {
  if (state.paused || !plan || !plan.ok || plan.h1Ready === false) return false;
  return isNewSignal(seenSignals, [state.mkt, tf, plan.mode, plan.atrMult, state.patternCostFree, state.limit].join(':'), tf, plan, now);
}

// 3 分及以上的图上，本周期出新信号或持仓期间的提醒时也响一声；换周期途中、断档未补齐时不判断
function ringOwnSignal(klines, pack) {
  const meta = state.barMeta[state.tf];
  if (!isAlertTf(state.tf) || !meta || !meta.synced || !barsMatchTf(klines, state.tf)) return;
  if (newSignal(state.tf, pack, Date.now())) beepAlert('ready', state.patternBeep);
}

// 大周期信号：每个周期一行，各自独立计算，不限制本周期开单。确认后 10 分钟内高亮，新出时响一声
function renderTfSignals(ticker) {
  const box = $('patTf');
  if (!box) return;
  const tfs = signalTfs();
  const now = Date.now();
  let ring = false;
  const rows = tfs.map((tf) => {
    const plan = getTfSignal(tf, ticker);
    const meta = state.barMeta[tf];
    const loaded = !!meta && meta.asked >= signalDepth(tf);
    if (loaded && newSignal(tf, plan, now)) ring = true;
    return tfSignalView(tf, plan, now, loaded);
  }).filter(Boolean);
  if (ring) beepAlert('ready', state.patternBeep);
  box.hidden = !rows.length;
  const cell = (cls, text) => '<span role="cell" class="' + cls + '">' + text + '</span>';
  const html = '<div class="pat-tf-row pat-tf-head" role="row">' +
    ['周期', '方向', '入场', '止损', 'TP1'].map((x) => '<span role="columnheader">' + x + '</span>').join('') + '</div>' +
    rows.map((v) => {
      // 通过回测检验的才用涨跌色，仅观察的用提醒色
      const cls = !v.dir ? 'flat' : (v.observe ? 'warn' : (v.dir > 0 ? 'up' : 'dn'));
      const lv = v.levels;
      return '<div class="pat-tf-row' + (v.fresh ? ' is-fresh' : '') + '" role="row" title="' + v.label + '：' + (v.title || v.side) + '">' +
        cell('pat-tf-name', v.label) +
        cell('pat-tf-side ' + cls, '<i class="pat-dot ' + cls + '" aria-hidden="true"></i>' + v.side + (v.fresh ? '<b>新</b>' : '')) +
        cell('', lv ? lv.entry : '--') + cell(lv && lv.breakeven ? 'is-hit' : '', lv ? lv.sl : '--') + cell(lv && lv.hitTp1 ? 'is-hit' : '', lv ? lv.tp1 : '--') + '</div>';
    }).join('');
  if (html === tfHtml) return;
  tfHtml = html;
  box.innerHTML = html;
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
  const v = pack.mode === 'enhanced' ? null : costLimitView(pack.cost);
  row.hidden = !v;
  if (!v) return;
  el.className = 'pat-cost ' + (v.warn ? 'is-warn' : '');
  el.textContent = v.head + '\n' + v.nums;
  if (btn) btn.setAttribute('aria-pressed', String(!!state.patternCostFree));
}

// 连损暂停的状态与开关，只有 1 分经典档显示
function renderLossPause(pack) {
  const row = $('patPauseRow');
  const el = $('patPause');
  const btn = $('btnPatternPause');
  if (!row || !el) return;
  const v = pack.mode === 'enhanced' ? null : lossPauseView(pack.lossPause);
  row.hidden = !v;
  if (!v) return;
  el.className = 'pat-cost ' + (v.warn ? 'is-warn' : '');
  el.textContent = v.head + '\n' + v.note;
  if (btn) btn.setAttribute('aria-pressed', String(!!state.patternLossPause));
}

// KC 档的两个开关：MACD 过滤、只顺 4 小时方向
function renderKcSwitches(pack) {
  const row = $('patKcRow');
  const htfRow = $('patKcHtfRow');
  if (!row || !htfRow) return;
  row.hidden = htfRow.hidden = pack.mode !== 'kc';
  if (row.hidden) return;
  $('patKcHtf').textContent = state.patternKcHtf ? '只顺 4 小时\n信号约少一半' : '多空都做\n不等 4 小时方向';
  $('patKcHtf').className = 'pat-cost ' + (state.patternKcHtf ? 'is-warn' : '');
  $('btnPatternKcHtf').setAttribute('aria-pressed', String(!!state.patternKcHtf));
  $('patKc').textContent = (state.patternKcMacd ? '已启用' : '已关闭') + '\n做多要求柱为正，做空为负';
  $('patKc').className = 'pat-cost ' + (state.patternKcMacd ? '' : 'is-warn');
  $('btnPatternKcMacd').setAttribute('aria-pressed', String(!!state.patternKcMacd));
}

// 「支压点位」：这里只列最近的一档，全部点位画在主图上
function renderLevels(klines) {
  const el = $('patLevels');
  const row = $('patLevelsRow');
  const btn = $('btnPatternLevels');
  if (!el || !row) return;
  const on = !!state.patternLevelsOn;
  if (btn) btn.setAttribute('aria-pressed', String(on));
  row.hidden = !on;
  if (!on) return;
  const pack = getPatternLevels(klines);
  el.className = 'pat-val num pat-levels' + (pack.ok ? '' : ' is-muted');
  if (!pack.ok) {
    el.textContent = '至少需要 ' + pack.need + ' 根已收盘 K 线';
    el.title = '';
    return;
  }
  const line = (z, cls, name) => '<span class="' + cls + '">' + (z ? levelLabel(z) : name + ' 已加载范围内没有') + '</span>';
  el.innerHTML = line(pack.res[0], 'dn', '压力') + line(pack.sup[0], 'up', '支撑') +
    '<small>图上共 ' + pack.res.length + ' 个压力、' + pack.sup.length + ' 个支撑</small>';
  el.title = pack.res.slice().reverse().concat(pack.sup).map(levelTitle).join('\n\n') +
    '\n\n描述已走出的价格形态，不预测反转：黄金历史回看，价格到这些点位后先反弹的比例和同距离的随机位置差不多，形态依据多的也不更容易守住。';
}

// 「震荡区间」：由形态单反推，出现时才占一行，上下沿画在主图上
function renderRange(klines, pack) {
  const row = $('patRangeRow');
  const el = $('patRange');
  const btn = $('btnPatternRange');
  if (btn) btn.setAttribute('aria-pressed', String(!!state.patternRangeOn));
  if (!row || !el) return;
  const r = state.patternRangeOn ? getOrderRange(klines, pack) : null;
  row.hidden = !r;
  if (!r) return;
  const v = orderRangeView(r);
  el.innerHTML = '<span>' + v.prices + '</span><span class="is-muted">' + v.status + ' · 仅图示</span><span class="is-muted">' + v.note + '</span>';
  el.title = v.title + '\n黄金 1 分经典档两年回看 577 次：约八成在 2 小时内破位；碰到边沿后先反弹的约 45%，同距离的随机位置约 48%。';
}

// 「表现」第二行：离线回测结论
function renderVerdict(mode, pack) {
  const el = $('patVerdict');
  if (!el) return;
  const show = (text, cls, title) => {
    el.textContent = '回测 ' + text;
    el.className = 'pat-stat ' + cls;
    el.title = title;
  };
  if (mode === 'enhanced') {
    if (state.mkt !== 'xau' || state.tf !== '1m') {
      show('不适用', 'is-muted', '多周期增强档仅支持黄金一分钟图。');
      return;
    }
    show('未计入实时过滤条件', 'is-muted',
      '离线回测使用固定成本，不包含实时点差、美元指数和新闻。');
    return;
  }
  if (isZbMode(mode)) {
    show('未检验', 'is-muted', '由 TradingHero 指标移植，没有做过离线回测，一律按仅观察显示。');
    return;
  }
  if (pack.overCost > 0) {
    show('不适用 · 含 ' + pack.overCost + ' 笔成本超限', 'is-muted',
      '离线回测按有成本限制的规则计算。放开限制后图上多出成本超限的单，回测结论不适用，全部按仅观察显示。');
    return;
  }
  if (pack.atrMult != null) {
    show('不适用 · ATR 已改为 ×' + pack.atrMult, 'is-muted',
      '离线回测按默认倍数 ×' + defaultAtrMults(state.tf).join(' / ×') + ' 计算。拉动 ATR 滑杆后回测结论不适用，全部按仅观察显示；在「设置」里点「默认」恢复。');
    return;
  }
  if (pack.lossPause && pack.lossPause.on) {
    show('不适用 · 已启用连损暂停', 'is-muted', '离线回测按不暂停的规则计算。启用连损暂停后回测结论不适用，全部按仅观察显示。');
    return;
  }
  if (pack.kcChanged && pack.kcChanged.length) {
    show('不适用 · ' + pack.kcChanged.join('、'), 'is-muted', '离线回测按默认设置计算：启用 MACD 过滤、多空都做。改动后回测结论不适用，全部按仅观察显示。');
    return;
  }
  const v = patternValidationFor(state.mkt, state.tf, mode);
  if (!v) {
    show('未检验', 'is-muted', '该品种、周期、档位没有离线回测结果。运行 tools/pattern-backtest 后可生成。');
    return;
  }
  show((VERDICT_LABEL[v.verdict] || v.verdict) + ' · 每笔 ' + fmtR(v.avgR), v.verdict === 'pass' ? 'is-up' : (v.verdict === 'fail' ? 'is-dn' : 'is-muted'),
    '离线回测（' + PATTERN_VALIDATION.generatedAt + ' 生成）。测试段 ' + v.from + ' 至 ' + v.to + '：' + v.n + ' 笔，每笔净 ' +
    fmtR(v.avgR) + '（±' + (1.96 * v.se).toFixed(2) + '），同段随机入场 ' + fmtR(v.baseR) + '；训练段 ' + v.trainN + ' 笔，每笔净 ' +
    fmtR(v.trainR) + '，随机 ' + fmtR(v.trainBaseR) + '。\n通过标准：' + PATTERN_VALIDATION.rule + '。');
}

// 「当前订单」：方向、形态与浮动盈亏
function renderOrder(pack, observe) {
  const el = $('patOrder');
  if (!el) return;
  $('patOrderTitle').textContent = pack.mode === 'enhanced' ? '观察信号' : '当前订单';
  const o = pack.active;
  const watch = o ? null : pack.watch;
  const ref = o || pack.forming || watch;
  el.title = pack.mode === 'enhanced' ? '多周期增强档只记录通过实时过滤的观察信号。'
    : observe ? '该品种、周期、档位未通过离线回测检验，只作结构观察，不作开单信号。展开总览底部的统计可查看回测说明。' : '';
  if (!ref) {
    el.className = 'pat-val is-muted';
    el.innerHTML = '<i class="pat-dot flat" aria-hidden="true"></i>' + (pack.mode === 'enhanced' ? '仅观察' : '观望中');
    return;
  }
  const up = ref.dir > 0;
  const lead = o ? '' : (pack.forming ? '预备' : (watch.kind === 'rev' ? '极值' : (up ? '待回踩' : '待反抽')));
  const name = o ? o.pattern.name : (pack.forming ? pack.forming.name : '');
  const solid = o && !observe;
  el.className = 'pat-val ' + (solid ? (up ? 'is-up' : 'is-dn') : 'is-warn');
  let pnl = '';
  if (o && pack.pnlPts != null) {
    const pts = pack.pnlPts;
    pnl = '<span class="num ' + (pts > 0 ? 'is-up' : (pts < 0 ? 'is-dn' : 'is-muted')) + '">' + (pts > 0 ? '+' : '') + px(pts) + '</span>';
  }
  el.innerHTML = '<i class="pat-dot ' + (solid ? (up ? 'up' : 'dn') : (observe ? 'flat' : 'warn')) + '" aria-hidden="true"></i>' +
    (observe ? '仅观察 · ' : '') + lead + (observe ? (up ? '偏多' : '偏空') : (up ? '做多' : '做空')) + (name ? ' · ' + name : '') + pnl;
}

// 点位采用固定列序，等待信号时不沿用上一笔的价格。
function renderPoints(pack, observe) {
  const el = $('patPoints');
  if (!el) return;
  const o = pack.active;
  const lv = o || pack.watch;
  el.title = isZbMode(pack.mode) ? pack.multText : pack.mode === 'kc' ? pack.multText + '\n止盈取开单时的轨道位置，止损随收盘移动，只向盈利方向移'
    : (pack.session ? pack.session.name + '时段，' : '') + '止损与止盈为 ATR 的倍数：' + (pack.multText || '--');
  const point = (title, value, cls = '') => '<div><dt>' + title + '</dt><dd class="' +
    (value != null ? cls : 'no-price') + '">' + (value != null ? px(value) : '—') + '</dd></div>';
  const html = point(o && !observe ? '入场' : '参考价', lv?.entry) +
    point(o?.breakeven ? (pack.mode === 'kc' ? '移动止损' : '保本止损') : '止损', lv?.sl, 'is-dn') +
    point(o?.hitTp1 ? 'TP1 已达' : 'TP1', lv?.tp1, 'is-up') + point('TP2', lv?.tp2, 'is-up');
  if (el.innerHTML !== html) el.innerHTML = html;
}

function newsTime(ms) {
  return Number.isFinite(ms) && ms > 0 ? fmtMd(ms / 1000) + ' ' + fmtHms(ms / 1000) : '未知';
}

function newsItem(item, index) {
  const row = document.createElement('li');
  const source = document.createElement('small');
  source.textContent = '第 ' + (index + 1) + ' 条 · ' + (item.source || '来源未知') + ' · ' + (item.category || '未分类');
  const title = document.createElement('a');
  title.textContent = item.title || '标题缺失';
  try {
    const url = new URL(item.url);
    if (url.protocol === 'https:' && !url.username && !url.password) {
      title.href = url.href;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
    }
  } catch { /* 地址无效时仅展示标题 */ }
  const times = document.createElement('small');
  const seconds = Math.floor((item.receivedAt - item.publishedAt) / 1000);
  const delay = seconds < 60 ? seconds + ' 秒' : seconds < 3600 ? Math.floor(seconds / 60) + ' 分钟' :
    Math.floor(seconds / 3600) + ' 小时 ' + Math.floor(seconds % 3600 / 60) + ' 分钟';
  times.textContent = '发布 ' + newsTime(item.publishedAt) + ' · 服务端首次获取 ' + newsTime(item.receivedAt) +
    '（相隔 ' + delay + '）';
  row.append(source, title, times);
  return row;
}

let lastNewsItems = '';

// 行情尚未就绪时也要显示解读按钮读取的标题，避免解读引用列表中不存在的编号。
function renderContext({ regime, quality, news = currentPatternNews() }) {
  $('patRegime').textContent = regime?.label || '等待数据';
  $('patRegimeWhy').textContent = regime?.why || '等待足够的已收盘行情。';
  $('patQuality').textContent = quality?.label || '等待形态';
  $('patQualityWhy').textContent = quality?.why || '暂时没有可评分的形态。';
  $('patNews').textContent = news?.label || '等待刷新';
  $('patNews').classList.toggle('is-warn', news?.level !== 'normal');
  $('patNewsWhy').textContent = news?.why || '尚未取得新闻数据。';
  $('patNewsChecked').textContent = news?.checkedAt ? fmtHms(news.checkedAt / 1000) + ' 检查' : '尚未检查';
  // 行情每秒重绘数次。没有新标题时保留原节点，方便点开新闻和键盘导航。
  const items = (news?.items || []).slice(0, 3);
  const key = JSON.stringify(items);
  if (key !== lastNewsItems) {
    $('patNewsList').replaceChildren(...items.map(newsItem));
    syncPatternNewsAi();
    lastNewsItems = key;
  }
}

// 「状态」：趋势与持仓进展；不开单的原因（波动不足、连损暂停）收起设置后也看得到
function renderStatus(pack, observe, mode) {
  const el = $('patStatus');
  if (!el) return;
  const filters = mode === 'enhanced' && pack.enhanced;
  $('patFilters').hidden = !filters;
  $('patCalendarRow').hidden = !filters || !filters.next;
  if (mode === 'enhanced') {
    if (filters) {
      $('patTrend15').textContent = filters.trend;
      $('patLiveCost').textContent = filters.cost;
      $('patDxy').textContent = filters.dxy;
      $('patCalendar').textContent = filters.calendar;
      $('patCalendar').title = filters.next || '';
      $('patCalendarNext').textContent = (filters.next || '').replace(' · 北京时间', '\n北京时间');
      renderContext(filters);
    } else renderContext({});
    el.className = 'pat-val pat-lines' + (!pack.ok || filters?.blocked ? ' is-warn' : '');
    el.title = pack.why || '';
    const progress = pack.active && patternWording(pack.rfSignal, true);
    el.textContent = [progress, filters?.reason || pack.why || '等待实时行情'].filter(Boolean).join(' · ');
    return;
  }
  const isXaudz = mode === 'xaudz';
  // 预备与参考位在「当前订单」里已写明，这里不重复
  const rf = pack.active || (!pack.forming && !pack.watch) ? patternWording(pack.rfSignal || pack.label || '观望等待', observe) : '';
  const trend = isXaudz || isZbMode(mode) ? '' : (pack.trendLab || '震荡整理');
  const cost = costLimitView(pack.cost);
  const pause = lossPauseView(pack.lossPause);
  const notes = [];
  if (pack.notice) notes.push(pack.notice);
  if (cost && cost.warn && !pack.cost.free && !pack.active) notes.push(cost.head);
  if (pause && pause.warn) notes.push(pause.head + '，' + pause.note);
  el.className = 'pat-val pat-lines';
  el.title = isXaudz ? (pack.why || '') : '';
  el.innerHTML = '<span>' + (trend ? '<b class="' + (pack.trendDir > 0 ? 'is-up' : (pack.trendDir < 0 ? 'is-dn' : 'is-muted')) + '">' + trend + '</b>' : '') +
    (trend && rf ? ' · ' : '') + rf + '</span>' + notes.map((x) => '<span class="is-warn">' + x + '</span>').join('');
}

// 「设置」：有改动时标签上带点，悬停说明改了什么
function renderSettings(pack, mode) {
  const box = $('patSetBox');
  const btn = $('btnPatternSet');
  if (!box || !btn) return;
  const changed = [];
  if (mode === 'classic' && panelAtrMult(state.tf) != null) changed.push('ATR ×' + panelAtrMult(state.tf));
  if (mode !== 'enhanced' && pack.cost && state.patternCostFree) changed.push('已放开成本限制');
  if (mode !== 'enhanced' && pack.lossPause && pack.lossPause.on) changed.push('已启用连损暂停');
  if (pack.kcChanged) changed.push(...pack.kcChanged);
  btn.classList.toggle('is-custom', changed.length > 0);
  btn.title = mode === 'enhanced' || isZbMode(mode) ? '震荡区间和提示音'
    : (mode === 'kc' ? 'MACD 过滤、4 小时方向和提示音' : 'ATR 档位、成本限制、连损暂停和提示音') + (changed.length ? '\n当前改动：' + changed.join('、') : '');
  const beep = $('btnPatternBeep');
  if (beep) beep.setAttribute('aria-pressed', String(!!state.patternBeep));
  renderAtrSlider(mode);
  renderCostLimit(pack);
  renderLossPause(pack);
  renderKcSwitches(pack);
}
import { beepAlert } from '../trade/fast.js';
import { drawChart } from '../view/chart.js';
import { refreshAfterInd, saveInd } from './indicator-menu.js';
import { recordPatternSignals, settlePatternLog } from './pattern-log.js';
import { bindNowSignal, renderNowSignal } from './pattern-now.js';

import { applyPatternPos, bindPatternLayout, syncPatternFoldUi } from './pattern-layout.js';
export { PATTERN_POS_KEY, applyPatternPos, clampPatternPos, defaultPatternPos, loadPatternPos, savePatternPos, setPatternPos } from './pattern-layout.js';

export function renderPatternPanel(klines, ticker) {
  const box = $('patternBox');
  if (!box) return;
  syncPatternNews();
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
  // 未通过回测检验的组合不显示成订单，只标方向
  const observe = !!pack.observeOnly;
  const curMode = normalizePanelMode(state.patternMode);
  box.classList.toggle('is-enhanced', curMode === 'enhanced');
  document.querySelectorAll('button[data-pattern-mode]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.patternMode === curMode));
  });
  box.classList.remove('is-long', 'is-short', 'is-flat');
  box.classList.add(pack.active && !observe ? (pack.active.dir > 0 ? 'is-long' : 'is-short') : 'is-flat');

  renderOrder(pack, observe);
  renderPoints(pack, observe);
  renderStatus(pack, observe, curMode);
  renderRange(klines || state.klines || [], pack);
  renderStats(pack.stats, curMode === 'enhanced', curMode);
  renderVerdict(curMode, pack);
  renderTfSignals(ticker !== undefined ? ticker : state.ticker);
  ringOwnSignal(klines || state.klines || [], pack);
  renderNowSignal();
  renderLevels(klines || state.klines || []);
  renderShape(klines || state.klines || [], pack);
  renderSettings(pack, curMode);
  syncPatternPages(curMode, pack, klines || state.klines || []);

  if (!state.patternDrag) applyPatternPos(false);
}

let recalcTimer = 0;

// 打开、关闭面板和切换档位共用同一套订阅逻辑。异步数据返回时可能已经退出增强档。
export function refreshPatternFeeds() {
  syncPatternFeeds().then((changed) => {
    if (!changed || !state.ind.pattern || state.patternMode !== 'enhanced' || state.paused) return;
    state._patternKey = '';
    const klines = barsForChart();
    drawChart(klines, state.ticker, state.hover);
    renderPatternPanel(klines, state.ticker);
  });
}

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
  const recalcBtn = $('btnPatternRecalc');
  const closeBtn = $('btnPatternClose');

  if (recalcBtn) {
    recalcBtn.addEventListener('click', () => {
      recalcPatternPlan({ fetch: true });
    });
  }

  bindPatternPages();
  const shapeBtn = $('btnPatternShape');
  if (shapeBtn) {
    shapeBtn.addEventListener('click', () => {
      inspectPattern(inspecting('shape') ? null : 'shape');
      renderPatternPanel(barsForChart(), state.ticker);
    });
  }

  bindNowSignal(() => {
    inspectPattern($('patNowRow').hidden ? null : 'now');
    applyPatternPos(false);
  });

  document.querySelectorAll('button[data-pattern-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = normalizePanelMode(btn.dataset.patternMode);
      if (state.patternMode === next) return;
      const syncFeeds = state.patternMode === 'enhanced' || next === 'enhanced';
      state.patternMode = next;
      saveInd();
      if (syncFeeds) refreshPatternFeeds();
      // 「只顺 4 小时」启用时补拉 4 小时线，到齐后自动重画
      if (kcNeedsHtf()) loadMtf();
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
      inspectPattern(state.patternLevelsOn ? 'levels' : null);
      saveInd();
      state.chartScale = null;
      const klines = barsForChart();
      drawChart(klines, state.ticker, state.hover);
      renderPatternPanel(klines, state.ticker);
    });
  }

  const rangeBtn = $('btnPatternRange');
  if (rangeBtn) {
    rangeBtn.addEventListener('click', () => {
      state.patternRangeOn = !state.patternRangeOn;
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

  const beepBtn = $('btnPatternBeep');
  if (beepBtn) {
    beepBtn.addEventListener('click', () => {
      state.patternBeep = !state.patternBeep;
      saveInd();
      renderPatternPanel(barsForChart(), state.ticker);
      beepAlert('ready', state.patternBeep);
    });
  }

  const pauseBtn = $('btnPatternPause');
  if (pauseBtn) {
    pauseBtn.addEventListener('click', () => {
      state.patternLossPause = !state.patternLossPause;
      saveInd();
      recalcPatternPlan({ fetch: false });
    });
  }

  const kcBtn = $('btnPatternKcMacd');
  if (kcBtn) {
    kcBtn.addEventListener('click', () => {
      state.patternKcMacd = !state.patternKcMacd;
      saveInd();
      recalcPatternPlan({ fetch: false });
    });
  }

  const kcHtfBtn = $('btnPatternKcHtf');
  if (kcHtfBtn) {
    kcHtfBtn.addEventListener('click', () => {
      state.patternKcHtf = !state.patternKcHtf;
      saveInd();
      if (kcNeedsHtf()) loadMtf();
      recalcPatternPlan({ fetch: false });
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      if (!state.ind.pattern) return;
      state.ind.pattern = false;
      refreshAfterInd('pattern');
    });
  }

  bindPatternLayout();
}
