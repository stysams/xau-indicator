import { comparisonSnapshot } from '../indicators/pattern-comparison.js';
import { REGIME_LABELS } from '../indicators/pattern-regime.js';
import { beijing, breakEvenCost, COST_SCENARIOS, csvText, dateLimits, decodeSeries, entryImpact, EXITS, FILTERS, groupTrades, measure,
  SESSIONS, SESSION_HOURS, selectTrades, sessionAt } from './metrics.js';
import { drawCurve } from './curve.js';
import { ENTRY_RULES, ENTRY_REASONS } from './entry.js';
import { pairedDifference } from './paired.js';

import { html, pct, amount, colored, nfmt, empty, row, table, kpis, summaryHeads, statsCells, statsCsv } from './format.js';
import { walkView } from './walk-view.js';
import { checkSources } from './sources.js';
import { healthView, sourceView } from './source-view.js';

const $ = (id) => document.getElementById(id);

function historyRow(o, patterns) {
  return row(beijing(o.open), html(patterns[o.pattern]), o.dir > 0 ? '偏多' : '偏空',
    amount(o.entry), amount(o.exit), EXITS[o.status], colored(o.net, 3));
}

function tradeCsv(trades, patterns, label) {
  return [['方案', '信号确认（北京时间）', '入场（北京时间）', '结算（北京时间）', '形态', '方向', '时段', '环境',
    '信号收盘价', '等待分钟', '入场价', '最后退出价', '初始风险', '往返成本', '结果', '扣费后净收益（R）'],
  ...trades.map((o) => [label, beijing(o.time), beijing(o.open), beijing(o.close), patterns[o.pattern],
    o.dir > 0 ? '偏多' : '偏空', SESSIONS[o.session], REGIME_LABELS[o.regime],
    o.signalPrice, (o.open - o.time) / 60, o.entry, o.exit, o.risk, o.cost, EXITS[o.status], +o.net.toFixed(8)])];
}

function costView(snapshot, selected, opts, id) {
  const label = snapshot.series[id].label;
  const limit = breakEvenCost(selected(id));
  const csv = [['方案', '计算方式', '往返成本（美元）', ...summaryHeads, '成本拦截数', '原成交盈亏平衡成本（美元）']];
  const fixed = [], replayed = [];
  for (const cost of COST_SCENARIOS) {
    const original = measure(selected(id, { ...opts, cost }));
    const replay = snapshot.stress[id][cost][opts.span][opts.side];
    const name = amount(cost) + ' 美元';
    fixed.push(row(name, ...statsCells(original)));
    replayed.push(row(name, ...statsCells(replay), nfmt(replay.blocked)));
    csv.push([label, '固定成交', ...statsCsv(cost, original), null, limit],
      [label, '重新筛选', ...statsCsv(cost, replay), replay.blocked, null]);
  }
  const body = '<h3>固定成交，调整费用</h3><p class="rs-note">沿用 0.25 美元时的成交。' +
    (limit == null ? '当前范围内没有已结束交易。' : limit < 0 ? '即使不计费用，这批交易的累计净收益也低于零。' :
      '这批交易的盈亏平衡往返成本约为 <b>' + amount(limit, 4) + ' 美元</b>。') + '</p>' +
    table('固定成交', ['往返成本', ...summaryHeads], fixed) +
    '<h3>按新成本重新筛选</h3><p class="rs-note">每次回放都要求往返成本不超过初始风险的 5%。拦截数仅包含当时允许尝试入场、但成本超限的候选。</p>' +
    table('重新筛选', ['往返成本', ...summaryHeads, '成本拦截数'], replayed) +
    '<p class="rs-note">重新筛选会改变后续持仓与可用信号。星号表示少于一百笔。各成本均为固定假设，未使用逐笔真实报价。</p>';
  return { body, csv };
}

function differenceView(snapshot, selected, opts) {
  const base = selected('enhanced');
  const csv = [['方案', '对照方案', '往返成本（美元）', '样本数', '对照样本数', '区间段数', '胜率差（百分点）',
    '胜率差下界', '胜率差上界', '每笔差值（R）', '每笔差值下界', '每笔差值上界']];
  const value = (n, digits) => n == null ? '—' : (n > 0 ? '+' : '') + amount(n, digits);
  const segment = (pair, digits) => pair ? value(pair[0], digits) + ' 至 ' + value(pair[1], digits) : '样本不足';
  const rows = Object.entries(snapshot.series).filter(([key]) => key !== 'enhanced').map(([key, s]) => {
    const p = pairedDifference(base, selected(key), snapshot.meta, opts.span);
    csv.push([s.label, snapshot.series.enhanced.label, opts.cost, p.n, base.length, p.weeks, p.win,
      ...(p.winInterval ?? [null, null]), p.avg, ...(p.avgInterval ?? [null, null])]);
    return row(html(s.label), nfmt(p.n), value(p.win, 2), segment(p.winInterval, 2), value(p.avg, 4), segment(p.avgInterval, 4));
  });
  const body = '<h3>与多周期增强相比</h3><p class="rs-note">基准为 ' + nfmt(base.length) +
    ' 笔直接入场交易。差值等于各方案减去基准。区间跨过零，表示重采样中既有改善也有下降。</p>' +
    table('按七天区间成对抽样', ['方案', '样本数', '胜率差（百分点）', '中间 95% 区间', '每笔差值（R）', '中间 95% 区间'], rows) +
    '<p class="rs-note">按入场时间每七天分段，保留不足七天的尾段。两组每次抽取相同时段，有放回抽样两千次。' +
    '双方均至少一百笔且各有十二段成交时展示区间。结果仅描述历史样本波动，未对多方案筛选作校正。</p>';
  return { body, csv };
}

function openingView(snapshot, selected, opts) {
  const headers = ['方案', '收盘成交数', '开盘成交数', '收盘胜率', '开盘胜率', '收盘每笔净收益', '开盘每笔净收益', '开盘累计净收益', '开盘最大回撤'];
  const csv = [[...headers, '往返成本（美元）', '开盘平均不利价差（美元）', '断档取消数', '收盘累计', '收盘回撤']];
  const rows = Object.entries(snapshot.opening).map(([key, scenario]) => {
    const label = snapshot.series[key].label;
    const record = scenario[opts.span][opts.side];
    const a = measure(selected(key)), b = record[opts.cost];
    csv.push([label, a.n, b.n, pct(a.win), pct(b.win), a.avg, b.avg, b.n ? b.sum : null, b.n ? b.dd : null,
      opts.cost, record.shift, record.gaps, a.n ? a.sum : null, a.n ? a.dd : null]);
    return row(html(label), nfmt(a.n), nfmt(b.n), pct(a.win), pct(b.win), colored(a.avg, 4), colored(b.avg, 4),
      colored(b.n ? b.sum : null), b.n ? amount(b.dd) + 'R' : '—');
  });
  const body = '<h3>确认收盘价与下一根开盘价</h3><p class="rs-note">入场条件相同，分别按两种价格重放。' +
    '如下一根分钟线不连续，取消开盘入场。以实际模拟成交价平移止损与目标，从开盘当根检查退出。</p>' +
    table('成交时点对照', headers, rows) +
    '<p class="rs-note">两根连续分钟线共用一个时间边界。本项只比较成交参考价，未模拟下单等待、真实买卖价差与滑点。' +
    '导出文件另含不利价差和断档取消数。</p>';
  return { body, csv };
}

function compareStrategies(snapshot, selected, opts, family) {
  if (family === 'paired') return differenceView(snapshot, selected, opts);
  if (family === 'opening') return openingView(snapshot, selected, opts);
  if (family === 'stress') return costView(snapshot, selected, opts, $('rsStress').value);
  const entry = family === 'entry';
  const exit = family === 'exit';
  const keys = entry ? Object.keys(ENTRY_RULES) : exit ? ['enhanced', ...snapshot.exits] : ['classic', 'enhanced', 'aligned', 'triple'];
  const base = selected('enhanced');
  const groups = keys.map((key) => {
    const series = snapshot.series[key];
    const label = entry ? ENTRY_RULES[key].label : exit && key === 'enhanced' ? '原分批退出' : series.label;
    const trades = selected(key);
    const note = exit && key === 'enhanced' ? '初始止损为两倍 ATR，第一目标平半仓并移动保本，第二目标为两倍风险。' : series.note;
    return { key, label, note, ...measure(trades),
      impact: entry && entryImpact(base, trades, series.rejected, snapshot.meta, opts) };
  });
  const rows = groups.map((s) => row('<button type="button" class="rs-drill" data-id="' + html(s.key) +
    '" title="' + html(s.note) + '">' + html(s.label) + ' ↗</button>', ...statsCells(s)));
  let body = '<h3>独立回放</h3><p class="rs-note">各方案独立处理持仓和后续信号。点击方案查看曲线与交易。星号表示少于一百笔。</p>' +
    table('各方案比较', ['方案', ...summaryHeads], rows);
  const csv = [['方案', ...summaryHeads, '往返成本'], ...groups.map((s) => [...statsCsv(s.label, s), opts.cost])];
  if (entry) {
    const headers = ['平均等待（分钟）', '平均追价（美元）', '未确认', '错过盈利', '避开亏损'];
    const reasons = Object.keys(groups[0].impact.reasons);
    csv[0].push(...headers, ...reasons.map((k) => ENTRY_REASONS[k]));
    const impactRows = groups.map(({ label, impact: p }, i) => {
      csv[i + 1].push(p.minutes, p.shift, p.count, p.missed, p.avoided, ...Object.values(p.reasons));
      return row(html(label), amount(p.minutes), amount(p.shift, 3), nfmt(p.count), nfmt(p.missed), nfmt(p.avoided));
    });
    body += '<h3>等待确认的代价</h3>' + table('等待确认的代价', ['方案', ...headers], impactRows) +
      '<p class="rs-note">按信号时间匹配直接入场记录。错过与避开包含持仓占用引起的差异。追价为相对信号收盘价沿交易方向的变化。' +
      '未确认只统计在区间内发出且已失效的候选。</p>' +
      '<details><summary>查看未确认原因与规则</summary>' +
      table('未确认原因', ['方案', ...reasons.map((k) => ENTRY_REASONS[k])],
        groups.slice(1).map((s) => row(html(s.label), ...Object.values(s.impact.reasons).map(nfmt)))) +
      '<p class="rs-note">等待时若先到原止损或第一目标、分钟线中断、过滤失效或超过三根，取消候选。确认后按收盘价平移原止损与目标，风险距离保持不变。</p>';
  }
  body += '<div class="rs-rules">' + groups.map((s) => '<p><b>' + html(s.label) + '</b> ' + html(s.note) + '</p>').join('') + '</div>';
  if (entry) body += '</details>';
  return { body, csv };
}

function displayComparison(snapshot, side, span) {
  const now = Math.floor(Date.now() / 1000);
  const from = span === 'all' ? 0 : now - Number(span) * 86400;
  const list = snapshot.rows.filter((o) => o.open > from && o.open <= now && (!side || o.dir === side));
  const finished = list.filter((o) => o.net != null).sort((a, b) => a.close - b.close);
  const missing = list.filter((o) => o.missing).length;
  const groups = [['通过', (o) => o.group === 'pass'], ['全部拦截', (o) => o.group !== 'pass'],
    ...Object.keys(FILTERS).filter((key) => key !== 'pass').map((key) => [FILTERS[key], (o) => o.group === key])];
  const heads = ['首个生效条件', '候选数', '已结束', '胜率', '每笔净收益', '平均往返成本'];
  const rows = groups.map(([name, predicate]) => {
    const s = measure(finished.filter(predicate));
    return row(name, list.filter(predicate).length, s.n, pct(s.win), colored(s.avg, 4),
      s.n ? amount(s.cost, 3) + ' 美元' : '—');
  });
  const hint = '独立跟踪允许重叠，按首个拦截原因分组。缺行情和未结束的记录不参与胜率计算。';
  const body = '<h3>实时观察 · 本机最近 500 笔</h3><p class="rs-note">' + hint + '</p>' +
    (snapshot.saved ? '' : '<p class="rs-warn">无法访问本地存储，可能只有当前页面的记录。</p>') +
    (list.length ? '<div class="rs-bands">已结束 ' + finished.length + ' 笔 · 跟踪中 ' + (list.length - finished.length - missing) +
      ' 笔 · 缺行情 ' + missing + ' 笔</div>' + table('真实候选信号统计', heads, rows) +
      '<h3>最新候选</h3>' + table('最新候选', ['信号时间', '形态', '方向', '结果', '原因或状态'],
        list.slice(-20).reverse().map((o) => row(beijing(o.open), html(o.pattern), o.dir > 0 ? '偏多' : '偏空',
          o.net != null ? colored(o.net, 3) : o.missing ? '缺行情' : '跟踪中', html(o.reason || '通过')))) :
      empty('当前范围内没有候选。打开黄金一分钟的多周期增强档后，会从同步报价开始记录。'));
  return { body, csv: [['信号时间（北京时间）', '形态', '方向', '参考价', '往返成本', '分组', '拦截原因', '结果', '净收益（R）'],
    ...list.map((o) => [beijing(o.open), o.pattern, o.dir > 0 ? '偏多' : '偏空', o.entry, o.cost, FILTERS[o.group], o.reason,
      o.net == null ? o.missing ? '缺行情' : '跟踪中' : '已结束', o.net])] };
}

export function createResearch() {
  const tabs = [...$('rsTabs').querySelectorAll('[role=tab]')];
  const view = $('rsView');
  const decoded = new Map();
  let snapshot, current = 'overview', output, pending, chartTrades;
  let historySpan = 'test', liveSpan = 'all', page = 0, detail = -1;
  let external, health, checking = false;
  const input = () => ({ span: $('rsSpan').value, side: Number($('rsSide').value), cost: Number($('rsCost').value) });
  function selected(id, opts = input()) {
    if (!decoded.has(id)) decoded.set(id, decodeSeries(snapshot.series[id].rows, snapshot.patterns));
    return selectTrades(decoded.get(id), snapshot.meta, opts);
  }
  function ledger() {
    const total = chartTrades.length;
    const start = page * 20;
    const max = Math.ceil(total / 20);
    $('rsLedger').innerHTML = '<div class="rs-section"><h3>交易明细</h3><div class="rs-paging"><button type="button" data-page="-1"' +
      (!page ? ' disabled' : '') + '>上一页</button><span>' + (page + 1) + ' / ' + max + '</span><button type="button" data-page="1"' +
      (page + 1 >= max ? ' disabled' : '') + '>下一页</button></div></div>' +
      table('交易明细', ['入场时间', '形态', '方向', '入场价', '最后退出价', '退出类型', '净收益'],
        chartTrades.slice(Math.max(0, total - start - 20), total - start).reverse().map((o) => historyRow(o, snapshot.patterns)));
  }

  function renderHistorical() {
    if (current === 'walk') {
      const result = walkView(snapshot, $('rsWalkPlan').value, Number($('rsWalkCost').value), detail);
      $('rsRange').textContent = result.range;
      view.innerHTML = result.body;
      output = result.csv;
      return;
    }
    const id = $('rsMode').value;
    const series = snapshot.series[id];
    const opts = input();
    const [from, to] = dateLimits(snapshot.meta, opts.span);
    $('rsRange').textContent = beijing(Math.ceil(from / 60) * 60) + ' 至 ' + beijing(to);
    if (current === 'compare') {
      const result = compareStrategies(snapshot, selected, opts, $('rsFamily').value);
      view.innerHTML = result.body;
      output = result.csv;
      return;
    }
    const orders = selected(id);
    if (!orders.length) {
      view.innerHTML = empty('当前条件下没有已结束的交易。请放宽时间范围或方向。');
      output = [];
      return;
    }
    const stats = measure(orders, current === 'overview');
    const warning = stats.n < 100 ? '<span class="rs-warn">当前样本少于一百笔。</span> ' : '';
    const intro = kpis(stats) + '<p class="rs-note">' + warning + html(series.note) + '</p>';
    if (current === 'overview') {
      view.innerHTML = intro + '<div class="rs-figure" id="rsCurve"></div>' +
        '<div class="rs-bands"><span>盈利 ' + stats.wins + ' 笔</span><span>亏损 ' + stats.losses +
        ' 笔</span><span>最长连亏 ' + stats.worstStreak + ' 笔</span><span>平均持仓 ' +
        amount(stats.minutes, 1) + ' 分钟</span><span>盈利因子 ' + amount(stats.profitFactor) +
        '</span></div><div id="rsLedger"></div>';
      drawCurve($('rsCurve'), stats.points);
      output = tradeCsv(orders, snapshot.patterns, series.label);
      chartTrades = orders;
      page = 0;
      ledger();
    } else {
      const sessions = current === 'sessions';
      const config = sessions ? [['session', '交易时段', (k) => SESSIONS[k] + ' ' + SESSION_HOURS[k] + ' 时']] :
        [['pattern', '形态', (k) => snapshot.patterns[k]], ['regime', '一分钟行情环境', (k) => REGIME_LABELS[k]]];
      output = [['分组类型', '名称', ...summaryHeads]];
      let body = intro;
      for (const [prop, name, format] of config) {
        const groups = groupTrades(orders, prop);
        if (sessions) groups.sort((a, b) => Object.keys(SESSIONS).indexOf(a.key) - Object.keys(SESSIONS).indexOf(b.key));
        else groups.sort((a, b) => b.n - a.n);
        output.push(...groups.map((g) => [name, ...statsCsv(format(g.key), g)]));
        body += '<h3>' + name + '</h3>' + table(name, [name, ...summaryHeads],
          groups.map((s) => row(html(format(s.key)), ...statsCells(s))));
      }
      view.innerHTML = body + '<p class="rs-note">星号表示不足一百笔。按入场时间划分时段，行情环境取形态确认时刻。各组按原有交易统计，不代表独立策略。</p>';
    }
  }

  async function check() {
    if (checking) return;
    checking = true;
    health = null;
    $('rsSource').value = 'health';
    render();
    try { health = await checkSources(); }
    finally {
      checking = false;
      if (current === 'external' && $('rsSource').value === 'health') render();
    }
  }

  function render() {
    const live = current === 'filters';
    const walk = current === 'walk';
    const sources = current === 'external';
    const status = sources && $('rsSource').value === 'health';
    const stress = current === 'compare' && $('rsFamily').value === 'stress';
    const controls = $('rsControls');
    controls.hidden = !live && !sources && !snapshot;
    $('rsModeField').hidden = live || walk || sources || current === 'compare';
    $('rsFamilyField').hidden = current !== 'compare';
    $('rsCostField').hidden = live || stress || walk || sources;
    $('rsSideField').hidden = $('rsSpanField').hidden = walk || sources;
    $('rsWalkPlanField').hidden = !walk;
    $('rsWalkCostField').hidden = !walk && !(sources && !status && snapshot);
    $('rsSourceField').hidden = $('rsCheck').hidden = !sources;
    $('rsCheck').disabled = checking;
    $('rsCheck').textContent = checking ? '检查中…' : status ? '重新检查' : '检查数据源';
    $('rsStressField').hidden = !stress;
    $('rsReadLive').hidden = !live;
    for (const o of $('rsSpan').options) o.hidden = live && ['test', 'train'].includes(o.value);
    $('rsSpan').value = live ? liveSpan : historySpan;
    $('rsBody').scrollTop = 0;
    output = [];
    $('rsRange').title = '';
    if (sources) {
      const result = status ? healthView(health) : sourceView(external, $('rsSource').value, Number($('rsWalkCost').value));
      $('rsRange').textContent = result.range;
      view.innerHTML = result.body;
      output = result.csv;
    } else if (live) {
      $('rsRange').textContent = '本机观察 · 实际记录成本';
      const result = displayComparison(comparisonSnapshot(), input().side, liveSpan);
      view.innerHTML = result.body;
      output = result.csv;
    } else if (!snapshot) {
      view.innerHTML = pending ? empty('正在读取回测快照…') :
        empty('未能读取回测快照，请检查本地文件。') + '<button type="button" data-reload>重新读取</button>';
    } else {
      try { renderHistorical(); }
      catch (error) {
        console.error('策略研究回放失败', error);
        snapshot = null;
        decoded.clear();
        return render();
      }
    }
    $('rsFoot').textContent = live ? '仅使用本机保存的观察记录。各组不合并成账户收益。' :
      sources ? '北京时间 · 仅供研究。美国国债观察日采用美国当地日期。检查数据源不会改变信号或更新历史。' :
      walk ? '北京时间 · 双向 · 成本改变后重新训练与筛选。历史验证用于研究，未改变实时信号。' :
      stress ? '北京时间 · 1R 为初始止损距离。两张表均使用扣费后结果。重新筛选按全历史独立回放后截取区间。' :
      '北京时间 · 1R 为初始止损距离，胜率按净盈利计算。成本切换只重算费用。历史回放不含实时点差、新闻或美元指数。';
    $('rsExport').disabled = output.length < 2;
  }

  function select(tab, focus = false) {
    current = tab.dataset.view;
    detail = -1;
    for (const item of tabs) {
      item.tabIndex = item === tab ? 0 : -1;
      item.setAttribute('aria-selected', String(item === tab));
    }
    view.setAttribute('aria-labelledby', tab.id);
    if (focus) tab.focus();
    render();
  }
  async function open() {
    if (snapshot || pending) return render();
    pending = true;
    render();
    try {
      const get = (file) => fetch(new URL(file, import.meta.url), { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      const [response, report] = await Promise.all([get('./snapshot.json'),
        get('./external.json').then((res) => res.ok ? res.json() : null).catch(() => null)]);
      if (!response.ok) throw Error();
      const data = await response.json();
      if (data.version !== 2 || data.meta.symbol !== 'XAUUSD' || data.meta.tf !== '1m' ||
          !(data.meta.from < data.meta.split && data.meta.split < data.meta.to) || !data.series.enhanced) throw Error();
      const choices = Object.entries(data.series).map(([key, v]) => new Option(v.label, key));
      $('rsMode').replaceChildren(...choices);
      $('rsStress').replaceChildren(...Object.keys(data.stress).map((key) => new Option(data.series[key].label, key)));
      $('rsWalkPlan').replaceChildren(new Option('滚动选择', 'rolling'),
        ...data.walk.ids.map((key) => new Option('固定 · ' + data.series[key].label, key)));
      $('rsWalkCost').replaceChildren(...COST_SCENARIOS.map((n) => new Option(amount(n) + ' 美元', String(n))));
      external = report?.version === 1 && report.cut === data.meta.to && report.originalCount === data.meta.count ? report : null;
      snapshot = data;
    } catch { snapshot = null; }
    pending = false;
    render();
  }
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      const to = { Home: 0, End: tabs.length - 1, ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length };
      if (!Object.hasOwn(to, e.key)) return;
      e.preventDefault();
      select(tabs[to[e.key]], true);
    });
  }
  $('rsControls').addEventListener('change', () => {
    detail = -1;
    if (current === 'external' && $('rsSource').value === 'health' && !checking) return check();
    if (current === 'filters') liveSpan = input().span;
    else historySpan = input().span;
    render();
  });
  $('rsReadLive').addEventListener('click', render);
  $('rsCheck').addEventListener('click', check);
  view.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.hasAttribute('data-fold')) {
      const prev = detail;
      detail = Number(b.dataset.fold);
      render();
      view.querySelector('[data-fold="' + prev + '"]')?.focus();
    } else if (b.dataset.id) {
      $('rsMode').value = b.dataset.id;
      select(tabs[0], true);
    } else if (b.hasAttribute('data-page')) {
      page += Number(b.dataset.page);
      ledger();
      $('rsLedger').querySelector('button:not([disabled])')?.focus({ preventScroll: true });
    } else if (b.hasAttribute('data-reload')) open();
  });
  $('rsExport').addEventListener('click', () => {
    if (!output?.length) return;
    const link = document.createElement('a');
    const family = current === 'compare' ? $('rsFamily').value : '';
    const tag = current === 'filters' ? 'live' : family === 'stress' ? 'stress-' + $('rsStress').value :
      (family || $('rsMode').value) + '-' + input().cost;
    const side = ['short', 'both', 'long'][input().side + 1];
    link.download = 'XAUUSD-1m-' + current + '-' + tag + '-' + input().span + '-' + side + '.csv';
    if (current === 'walk') link.download = 'XAUUSD-1m-walk-' + $('rsWalkPlan').value + '-' +
      $('rsWalkCost').value + (detail >= 0 ? '-fold-' + (detail + 1) : '') + '.csv';
    if (current === 'external') link.download = 'XAUUSD-1m-external-' + $('rsSource').value +
      ($('rsSource').value === 'health' ? '' : '-' + $('rsWalkCost').value) + '.csv';
    link.href = URL.createObjectURL(new Blob([csvText(output)], { type: 'text/csv;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 3000);
  });
  return { open };
}
