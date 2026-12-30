import { venueState } from '../core/session.js';

// 用 K 线推导报价字段，不请求报价接口。黄金日线与 Gate 报价同一口径（纽约 17:00 切日）：
// 今开 / 高 / 低取当日日线，昨收取上一根日线收盘；永续按最近 24 小时的 1 小时 K 线计算
const MIN = 60000;
const DAY_S = 86400;
// 应当开盘却超过该时长没有新的 1 分钟 K 线，按休市处理（节假日与提前收盘不在时段表里）
const QUIET_MS = 10 * MIN;
const FUNDING_S = 8 * 3600;

const lastOf = (list) => (list && list.length ? list[list.length - 1] : null);

// Gate 黄金在 COMEX Globex 时段首尾各少 1 分钟：美东 18:01 开、次日 16:59 收
export function cfdSession(minuteBar, nowMs) {
  const st = venueState('eurasia', nowMs);
  const barEnd = minuteBar ? minuteBar.t * 1000 + MIN : null;
  const quiet = barEnd != null && nowMs - barEnd > QUIET_MS;
  const sinceOpen = st.open ? nowMs - st.start : 0;
  const inHours = st.open && nowMs >= st.start + MIN && nowMs < st.end - MIN;
  // 刚开盘时最后一根还是上一时段的，给它同样的等待时间
  const open = inHours && !(quiet && sinceOpen > QUIET_MS);
  return {
    status: open ? 'open' : 'closed',
    openTime: st.start ? (st.start + MIN) / 1000 : 0,
    // 休市时给出实际最后一根的结束时间，页面据此显示「已结束」
    closeTime: open ? (st.end - MIN) / 1000 : (barEnd ? barEnd / 1000 : 0),
  };
}

function change(last, prev) {
  if (last == null || prev == null || !(prev > 0)) return { chgAmt: null, chg: null };
  return { chgAmt: last - prev, chg: (last - prev) / prev * 100 };
}

// src：{ main 主图 K 线, mtf 各周期 K 线, tf 主图周期 }
export function deriveTicker(market, src, nowMs) {
  const pick = (tf) => (src.tf === tf && src.main && src.main.length ? src.main : (src.mtf && src.mtf[tf]) || []);
  const recent = lastOf(src.main) || lastOf(pick('1m'));
  if (!recent) return null;
  const last = recent.c;
  if (market.kind === 'perp') {
    const from = nowMs / 1000 - DAY_S;
    const day = pick('1h').filter((k) => k.t >= from);
    const prev = day.length ? day[0].o : null;
    return {
      last: last,
      high: day.length ? Math.max(last, ...day.map((k) => k.h)) : null,
      low: day.length ? Math.min(last, ...day.map((k) => k.l)) : null,
      open: prev, prev: prev, ...change(last, prev),
      status: 'open', openTime: 0,
      closeTime: (Math.floor(nowMs / 1000 / FUNDING_S) + 1) * FUNDING_S,
      settle: String(market.settle || '').toUpperCase(),
    };
  }
  const daily = pick('1d');
  const day = lastOf(daily);
  const prevDay = daily.length > 1 ? daily[daily.length - 2] : null;
  const prev = prevDay ? prevDay.c : null;
  return {
    last: last,
    high: day ? Math.max(day.h, last) : null,
    low: day ? Math.min(day.l, last) : null,
    open: day ? day.o : null,
    prev: prev, ...change(last, prev),
    ...cfdSession(lastOf(pick('1m')) || null, nowMs),
    settle: market.quote || '',
  };
}

// 推送在线时，最新价、开高低、涨跌以推送为准，只补推送没有的字段；推送断开时全部用推导值。
// 断线后买卖价已经过期，置空后快单会按「盘口点差暂缺」暂停
export function mergeTicker(current, derived, live) {
  if (!derived) return current;
  const out = Object.assign({}, current || {});
  Object.keys(derived).forEach((k) => {
    if (derived[k] == null) return;
    const pushed = live && ['last', 'high', 'low', 'open', 'chg', 'chgAmt'].indexOf(k) >= 0 && out[k] != null;
    if (!pushed) out[k] = derived[k];
  });
  if (!live) {
    out.bid = null;
    out.ask = null;
    if (out.bookAt) {
      out.bookAt = 0;
      out.bookReceivedAt = 0;
    }
  }
  return out;
}
