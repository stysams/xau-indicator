import { ema } from '../core/math.js';
import { pad2 } from '../core/format.js';
import { tzParts } from '../core/session.js';
import { xauUsidxVote } from '../judge/votes.js';
import { CALENDAR_COVERAGE, patternCalendarAt } from './pattern-calendar.js';
import { QUALITY_DATA } from './pattern-quality-data.js';
import { qualityFor } from './pattern-quality.js';

export const ENHANCED_COST_R = 0.05;
const SPAN = 900;
const MAX_BOOK_AGE = 5000;
const CONFIRM_MS = 10000;
const MAX_OBSERVATIONS = 480;
const UNAVAILABLE = 2;

// 离线从一分钟线聚合。浏览器直接用已有的十五分钟历史，360 根一分钟线不足以预热 EMA100。
function aggregate15(bars) {
  const src = [];
  for (const b of bars) {
    const t = Math.floor(b.t / SPAN) * SPAN;
    const prev = src[src.length - 1];
    if (prev && prev.t === t) prev.c = b.c;
    else src.push({ t, c: b.c });
  }
  return src;
}

export function trend15Series(bars, quarter = aggregate15(bars)) {
  const c = quarter.map((b) => b.c);
  const fast = ema(c, 20), mid = ema(c, 50), slow = ema(c, 100);
  const dirs = new Int8Array(bars.length).fill(UNAVAILABLE);
  let j = -1;
  for (let i = 0; i < bars.length; i++) {
    const close = bars[i].t + 60;
    while (j + 1 < quarter.length && quarter[j + 1].t + SPAN <= close) j++;
    if (j < 99 || close >= quarter[j].t + 2 * SPAN) continue;
    dirs[i] = fast[j] > mid[j] && mid[j] > slow[j] && c[j] > mid[j] ? 1
      : fast[j] < mid[j] && mid[j] < slow[j] && c[j] < mid[j] ? -1 : 0;
  }
  return dirs;
}

function calendarReason(calendar) {
  if (!calendar.covered) return '日历未覆盖，暂停新信号';
  return calendar.blocked ? calendar.event + '公布窗口' : '';
}

function rejection(dir, trend, calendar, cost, risk, vote) {
  if (!calendar.covered || calendar.blocked) return { group: 'calendar', reason: calendarReason(calendar) };
  if (trend === UNAVAILABLE) return { group: 'trend', reason: '等待已收盘的十五分钟数据' };
  if (!trend) return { group: 'trend', reason: '十五分钟趋势不明确' };
  if (trend !== dir) return { group: 'trend', reason: '形态与十五分钟趋势冲突' };
  if (cost > ENHANCED_COST_R * risk) return { group: 'cost', reason: '往返成本超过初始风险的 5%' };
  return vote === -dir ? { group: 'dxy', reason: '美元指数与形态方向冲突' } : null;
}

export function enhancedHistoryAllows(order, trend, cost) {
  return !rejection(order.dir, trend, patternCalendarAt(order.t + 60),
    cost, Math.abs(order.entry - order.origSl), 0);
}

// 历史没有逐笔报价。实时只冻结实际看到的信号，滑动窗口重放时复用原始点位和当时的过滤结果。
export function createObservations() {
  return { orders: new Map(), latest: null };
}

function freshBook(ticker, now) {
  const { bid, ask, bookAt, bookReceivedAt } = ticker || {};
  if (![bid, ask, bookAt, bookReceivedAt].every(Number.isFinite) || bid <= 0 || ask <= bid ||
      bookAt > now || bookReceivedAt > now || now - Math.min(bookAt, bookReceivedAt) > MAX_BOOK_AGE) return null;
  return { bid, ask, bookAt, bookReceivedAt };
}

// 只用同一收盘时刻的连续分钟。相关性不成立时保留中性判断，缺少同步行情则等待。
function dollarVote(bars, end, usidx) {
  const t = bars[end].t;
  const last = usidx.at(-1);
  if (!last || last.t < t || (last.t === t && last.w !== true)) return null;
  const dollars = usidx.filter((b) => b.t <= t).slice(-36);
  const gold = bars.slice(Math.max(0, end - 35), end + 1);
  let n = 0;
  while (n < Math.min(gold.length, dollars.length) &&
    gold[gold.length - 1 - n].t === t - n * 60 && dollars[dollars.length - 1 - n].t === t - n * 60 &&
    dollars[dollars.length - 1 - n].c > 0) n++;
  return n < 9 ? null : xauUsidxVote(gold.slice(-n), dollars.slice(-n)).vote;
}

export function liveEnhancedContext(bars, end, now, ticker, live, trend, baseCost, risk, regime) {
  const { observations, usidx, ready } = live;
  const { orders } = observations;
  const t = bars[end].t;
  const closeMs = (t + 60) * 1000;
  // 正好跨过十五分钟时，推送可能先收到一分钟的新 K 线。等十五分钟也换根后再确认。
  const latest15 = live.quarter.at(-1);
  if (latest15 && latest15.t + SPAN <= t + 60 && latest15.w !== true) trend = UNAVAILABLE;
  const calendar = patternCalendarAt(Math.floor(now / 1000));
  const news = live.news;
  const pauseNews = live.newsPause && news?.level === 'high' && news.until > now;
  const newsReason = pauseNews ? '新闻暂停至北京时间 ' + new Date(news.until + 8 * 3600000).toISOString().slice(11, 19) : '';
  const book = freshBook(ticker, now);
  const vote = dollarVote(bars, end, usidx);
  const cost = book && Math.max(baseCost, book.ask - book.bid);
  const direction = trend === 1 ? '偏多' : trend === -1 ? '偏空' : trend === 0 ? '震荡' : '等待收盘数据';
  const reason = calendarReason(calendar) || newsReason || (!ready || now - closeMs >= 60000 ? '等待行情同步' :
    trend === UNAVAILABLE ? '十五分钟数据不足' : !trend ? '十五分钟趋势不明确' :
    !book ? '等待新鲜的买卖报价' : vote == null ? '等待美元指数同步' :
    rejection(trend, trend, calendar, cost, risk, vote)?.reason);
  const resume = calendar.blocked && tzParts('Asia/Shanghai', new Date(calendar.end * 1000));
  const view = {
    trend: direction,
    regime,
    quality: qualityFor(QUALITY_DATA, null),
    news,
    calendar: resume ? '暂停至北京时间 ' + pad2(resume.h) + ':' + pad2(resume.mi) :
      calendar.covered ? '未处于暂停窗口' : '超出日历覆盖范围',
    next: calendar.next || '日历覆盖范围为' + CALENDAR_COVERAGE,
    dxy: vote == null ? '等待同步' : vote === 0 ? '中性，不限制方向' : vote > 0 ? '支持黄金偏多' : '支持黄金偏空',
    cost: cost == null ? '报价缺失或过期' : cost.toFixed(2) + ' 美元 · ' + (100 * cost / risk).toFixed(1) +
      '%（点差 ' + (book.ask - book.bid).toFixed(2) + '）',
    reason: reason || '等待一分钟形态确认',
    blocked: !!reason,
  };
  function showQuality(order) {
    const entryRegime = order.snapshot?.regimeId || regime.id;
    view.quality = qualityFor(QUALITY_DATA, order.pattern,
      { id: entryRegime, label: order.snapshot?.regime || regime.label }, order.t + 60);
  }
  const fail = (why) => {
    view.reason = why;
    view.blocked = true;
    return false;
  };
  function accept(order) {
    showQuality(order);
    if (!ready || bars[end + 1]?.t !== t + 60) return fail('等待下一根行情确认收盘');
    if (observations.latest?.t !== t) observations.latest = { t };
    const attempt = observations.latest;
    if (attempt.rejected) return fail(attempt.rejected);
    // 日历和新闻可早于同步行情作出否决。保留首次否决，等到报价齐全后才纳入纸面对照。
    const pause = calendarReason(calendar);
    if (!attempt.block && (pause || newsReason)) {
      attempt.block = { group: pause ? 'calendar' : 'news', reason: pause || newsReason };
      attempt.news = news;
      attempt.newsPause = !!live.newsPause;
    }
    const blocked = attempt.block?.reason;
    if (now < closeMs || now - closeMs > CONFIRM_MS) return fail(blocked || '已错过收盘确认时间，不补记');
    if (trend === UNAVAILABLE || vote == null) return fail(blocked || '等待十五分钟线和美元指数同步');
    // 取所需行情齐全后的第一份有效报价。等待美元指数期间收到的旧报价不能覆盖更新的盘口。
    if (!book || book.bookAt < closeMs || book.bookReceivedAt < closeMs) return fail(blocked || '等待收盘后的双边报价');
    const decision = attempt.block || rejection(order.dir, trend, calendar, cost, risk, vote);
    // 中间价作为纸面参考价，往返成本单独扣一次，避免买卖价差重复计入。
    const entry = (book.bid + book.ask) / 2;
    const delta = entry - order.entry;
    for (const key of ['origSl', 'sl', 'tp1', 'tp2']) order[key] += delta;
    // 首个报价抵达前已经触位时无法根据整根分钟线还原先后顺序，放弃这次观察。
    const current = bars[end + 1];
    if (current.l <= Math.min(order.sl, order.tp1) || current.h >= Math.max(order.sl, order.tp1)) {
      attempt.rejected = decision?.reason || '确认前已触及止损或第一目标';
      return fail(attempt.rejected);
    }
    order.entry = entry;
    const atDecision = attempt.block ? attempt.news : news;
    order.snapshot = {
      ...book, costPx: cost, dxyVote: vote, trend, confirmedAt: now,
      regimeId: regime.id, regime: regime.label, quality: view.quality.label,
      news: atDecision?.label || '未获取新闻', newsCheckedAt: atDecision?.checkedAt || 0,
      newsPause: attempt.newsPause ?? !!live.newsPause,
    };
    // 图表和浮窗可能先后计算同一根。对照样本与持仓记录分开，后续重算不得改写报价。
    observations.sample = { order: { ...order }, group: decision?.group || 'pass', reason: decision?.reason || '' };
    if (decision) {
      attempt.rejected = decision.reason;
      return fail(decision.reason);
    }
    orders.set(t, { ...order });
    // 按确认顺序保留记录，避免切换到 360 根视图时丢失 480 根视图中的快照。
    if (orders.size > MAX_OBSERVATIONS) orders.delete(orders.keys().next().value);
    view.reason = '已按收盘后报价记录，仅供观察';
    view.blocked = false;
    return true;
  }
  return { view, accept, showQuality };
}
