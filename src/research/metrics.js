// 浏览器和离线工具共用。时刻为 Unix 秒，窗口依据实际入场的收盘时刻。
export const SESSIONS = {
  asia: '亚盘', europe: '欧盘', overlap: '欧美重叠', us: '美盘',
};
export const SESSION_HOURS = { asia: '06–15', europe: '15–20', overlap: '20–24', us: '00–06' };
export const FILTERS = {
  pass: '通过', calendar: '经济日历', news: '新闻', trend: '趋势', cost: '成本', dxy: '美元指数',
};
export const COST_SCENARIOS = [0.25, 0.40, 0.60];
export const SPANS = ['train', 'test', '7', '30', '90', 'all'];
export const EXITS = { sl: '止损', be: '保本', tp2: '第二目标', flip: '反手', time: '超时', trail: '跟踪止损', tp1: '第一目标' };

export function sessionAt(t) {
  const hour = Math.floor(t / 3600 + 8) % 24;
  return hour < 6 ? 'us' : hour < 15 ? 'asia' : hour < 20 ? 'europe' : 'overlap';
}

export function beijing(t, withTime = true) {
  return new Date((t + 8 * 3600) * 1000).toISOString().slice(0, withTime ? 16 : 10).replace('T', ' ');
}

export function dateLimits(meta, span) {
  if (span === 'all') return [meta.from, meta.to];
  if (span === 'train') return [meta.from, meta.split - 1];
  if (span === 'test') return [meta.split, meta.to];
  const days = Number(span);
  if (![7, 30, 90].includes(days)) throw Error('时间范围无效。');
  return [Math.max(meta.from, meta.to - days * 86400 + 1), meta.to];
}

// 仅对已成交样本改变费用；入场的成本门槛与成交路径均保持不变。
export function selectTrades(trades, meta, { span, side = 0, cost = 0.25, pattern, session, regime }) {
  const [from, to] = dateLimits(meta, span);
  return trades.filter((o) => o.open >= from && o.open <= to && o.close <= to &&
    (!side || o.dir === side) && (!pattern || o.pattern === pattern) &&
    (!session || o.session === session) && (!regime || o.regime === regime))
    .map((o) => ({ ...o, net: o.gross - cost / o.risk, cost }));
}

// 按结算顺序计算。在窗口起点将累计和历史峰值均设为零。
export function measure(trades, curve = false) {
  let sum = 0, peak = 0, dd = 0, wins = 0, losses = 0, profit = 0, loss = 0;
  let totalCost = 0, streak = 0, worstStreak = 0, hold = 0;
  const points = [];
  for (const tr of trades) {
    const r = tr.net;
    if (!Number.isFinite(r)) throw Error('净收益缺失，无法计算。');
    if (r > 0) { wins++; profit += r; }
    if (r < 0) { losses++; loss -= r; }
    streak = r < 0 ? streak + 1 : 0;
    worstStreak = Math.max(worstStreak, streak);
    sum += r;
    peak = Math.max(peak, sum);
    dd = Math.max(dd, peak - sum);
    totalCost += tr.cost || 0;
    hold += (tr.close - tr.open) / 60;
    if (curve) points.push({ t: tr.close, sum, draw: sum - peak, r });
  }
  const n = trades.length;
  return {
    n, wins, losses, sum, dd, points, worstStreak,
    win: n ? wins / n : null, avg: n ? sum / n : null,
    payoff: wins && losses ? (profit / wins) / (loss / losses) : null,
    profitFactor: loss ? profit / loss : null,
    cost: n ? totalCost / n : null, minutes: n ? hold / n : null,
  };
}

export function groupTrades(trades, key) {
  const groups = new Map();
  for (const o of trades) {
    const k = o[key];
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(o);
  }
  return [...groups].map(([key, set]) => ({ key, ...measure(set) }));
}

// 当前成交集合上的零净收益成本。它不包含因成本改变而重选信号的影响。
export function breakEvenCost(trades) {
  if (!trades.length) return null;
  let gross = 0, weight = 0;
  for (const o of trades) { gross += o.gross; weight += 1 / o.risk; }
  return gross / weight;
}

export function decodeSeries(source, patterns) {
  let last = 0;
  if (!Array.isArray(source)) throw Error('未找到回测明细。');
  return source.map(([time, delay, duration, dir, code, entry, exit, risk, gross, status, regime, signalPrice = entry]) => {
    const open = time + delay * 60;
    const close = open + duration * 60;
    if (!Number.isSafeInteger(time) || !Number.isSafeInteger(delay) || delay < 0 ||
        !Number.isSafeInteger(duration) || duration < 1 || open < last ||
        ![1, -1].includes(dir) || ![entry, exit, signalPrice, risk].every((v) => Number.isFinite(v) && v > 0) ||
        !Number.isFinite(gross) || !Object.hasOwn(patterns, code) || !Object.hasOwn(EXITS, status)) {
      throw Error('回测文件可能损坏，请重新生成。');
    }
    last = close;
    return { time, open, close, dir, entry, signalPrice, exit, risk, gross, status, regime, pattern: code, session: sessionAt(open) };
  });
}

// 对照的是相同信号时刻，不把持仓路径不同产生的新交易算作同一笔。
export function entryImpact(base, trades, rejected, meta, opts) {
  const [from, to] = dateLimits(meta, opts.span);
  const filled = new Set(trades.map((o) => o.time));
  const missing = base.filter((o) => !filled.has(o.time));
  const reasons = { invalid: 0, target: 0, expired: 0, gate: 0, gap: 0 };
  let count = 0;
  for (const [time, dir, decision, reason] of rejected || []) {
    if (time < from || decision > to || (opts.side && dir !== opts.side)) continue;
    if (!(time < decision) || !Object.hasOwn(reasons, reason)) throw Error('入场等待记录异常。');
    reasons[reason]++;
    count++;
  }
  return {
    reasons, count,
    minutes: trades.length ? trades.reduce((v, o) => v + (o.open - o.time) / 60, 0) / trades.length : null,
    shift: trades.length ? trades.reduce((v, o) => v + o.dir * (o.entry - o.signalPrice), 0) / trades.length : null,
    missed: missing.filter((o) => o.net > 0).length, avoided: missing.filter((o) => o.net < 0).length,
  };
}

// 文本字段加引号并防止电子表格把外部字符串识别成公式；数字保持数值类型。
export function csvText(lines) {
  return '\uFEFF' + lines.map((row) => row.map((field) => {
    if (field == null) return '';
    if (typeof field === 'number') return Number.isFinite(field) ? String(field) : '';
    const value = String(field).replace(/^[\s]*[=+@-]/, (x) => "'" + x);
    return '"' + value.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n') + '\r\n';
}
