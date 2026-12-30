import { tfSpanMs } from './bars.js';
import { closedBars } from './ai-market.js';
import { atr, ema } from './math.js';
import { fmtBj } from './session.js';

// 分析结果出来之后，用最新 K 线核对它还成不成立。只描述走势，不是进场信号，也没有当过滤条件回测过。
export const STALE_MIN = 30;
const SETTLE_MS = 2000; // 收盘后等最后一笔推送落定
const STAGE_BARS = 12; // 5 分 × 12 = 近 1 小时
const TF_NAME = { '5m': '5 分', '15m': '15 分' };

// 会推翻结论的价位：side 为 1 表示向上突破失效，-1 表示向下跌破失效
function guardsOf(plan) {
  const out = [];
  const add = (side, price, tf, name) => {
    if (price != null && side * (price - plan.lastPx) > 0) out.push({ side, price, tf, name });
  };
  const up = () => plan.turnLong && add(1, plan.turnLong.price, plan.turnLong.tf, '转多价');
  const down = () => plan.turnShort && add(-1, plan.turnShort.price, plan.turnShort.tf, '转空价');
  const five = plan.trends.find((x) => x.tf === '5m');
  const own = five && five.dir === plan.bias ? five.invalid : null;
  if (plan.bias === '偏多') {
    down();
    add(-1, own, '5m', ' 5 分失效价');
  } else if (plan.bias === '偏空') {
    up();
    add(1, own, '5m', ' 5 分失效价');
  } else {
    up();
    down();
  }
  return out;
}

export function marketPlanStatus(plan, { asOf, nowMs, bars, last }) {
  const fix = (v) => Number(v).toFixed(plan.digits);
  const cross = (g) => (g.side > 0 ? '升破' : '跌破') + g.name + ' ' + fix(g.price);
  const guards = guardsOf(plan);
  const breaks = guards.map((g) => {
    const span = tfSpanMs(g.tf);
    const bar = closedBars(bars[g.tf], g.tf, nowMs - SETTLE_MS)
      .find((b) => b.t * 1000 + span > asOf && g.side * (b.c - g.price) > 0);
    return bar && { g, bar, at: bar.t * 1000 + span };
  }).filter(Boolean).sort((a, b) => a.at - b.at);

  if (breaks.length) {
    const { g, bar, at } = breaks[0];
    return {
      kind: 'broken', label: '已失效',
      text: fmtBj(at) + ' 的 ' + TF_NAME[g.tf] + '收盘 ' + fix(bar.c) + ' ' + cross(g) + '，“' + plan.bias + '”不再成立，请重新分析',
    };
  }
  if (nowMs - asOf >= STALE_MIN * 60000) {
    return { kind: 'old', label: '已过时', text: '依据的是 ' + fmtBj(asOf) + ' 的行情，已超过 ' + STALE_MIN + ' 分钟，请重新分析' };
  }
  const touched = Number.isFinite(last) && guards.find((g) => g.side * (last - g.price) > 0);
  if (touched) {
    return { kind: 'watch', label: '待确认', text: '现价已' + cross(touched) + '，等 ' + TF_NAME[touched.tf] + '收盘确认' };
  }
  return {
    kind: 'ok', label: '未失效',
    text: guards.length ? guards.map((g) => TF_NAME[g.tf] + '收盘' + cross(g)).join('，或 ') + ' 即失效' :
      '模型没有给出可用的失效价，只按时间提醒',
  };
}

// 5 分走势相对结论方向处在哪个阶段。行情没有更新或结论没有方向时返回 null
export function marketStage(plan, { nowMs, bars }) {
  const side = plan.bias === '偏多' ? 1 : plan.bias === '偏空' ? -1 : 0;
  const list = closedBars(bars['5m'], '5m', nowMs - SETTLE_MS);
  const last = list[list.length - 1];
  const range = atr(list, 14);
  if (!side || list.length < 60 || !range || nowMs - last.t * 1000 > 3 * tfSpanMs('5m')) return null;
  const fix = (v) => Number(v).toFixed(plan.digits);
  const avg = ema(list.map((b) => b.c), 20).at(-1);
  const recent = list.slice(-STAGE_BARS);
  const extreme = side > 0 ? Math.max(...recent.map((b) => b.h)) : Math.min(...recent.map((b) => b.l));
  const back = side * (extreme - last.c);
  const close = '5 分收盘 ' + fix(last.c);
  if (side * (last.c - avg) < 0) {
    return { kind: 'weak', label: side > 0 ? '转弱' : '转强', text: close + ' 已在 EMA20 ' + fix(avg) + (side > 0 ? ' 下方' : ' 上方') };
  }
  const from = (side > 0 ? '1 小时内高点 ' : '1 小时内低点 ') + fix(extreme);
  if (back >= range) {
    return { kind: 'back', label: side > 0 ? '回调中' : '反弹中', text: close + '，已从' + from + (side > 0 ? ' 回落 ' : ' 反弹 ') + fix(back) };
  }
  return { kind: 'push', label: '推动中', text: close + '，靠近' + from };
}
