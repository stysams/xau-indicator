// 每次只替换一个退出或入场空间条件。所有价格均由信号收盘或更早的数据决定。
import { baselineStep } from './simulate.mjs';

function resize(order, risk) {
  const { dir, entry } = order;
  const scale = risk / Math.abs(entry - order.origSl);
  const sl = entry - dir * risk;
  return { ...order, sl, origSl: sl,
    tp1: entry + scale * (order.tp1 - entry), tp2: entry + scale * (order.tp2 - entry) };
}

function structure(order, { bars }) {
  const { entry, i, dir, atr } = order;
  if (i < 5) return null;
  let distance = 0;
  for (let j = i - 5; j <= i; j++) {
    const edge = dir > 0 ? bars[j].l : bars[j].h;
    distance = Math.max(distance, dir * (entry - edge));
  }
  const risk = Math.max(distance + 0.2 * atr, 1.5 * atr);
  // 太远则放弃，拒绝把止损硬塞进结构内。
  return risk > 3 * atr ? null : resize(order, risk);
}

function volatility(order, { atr }) {
  if (order.i < 74) return null;
  let prior = 0;
  for (let j = order.i - 60; j < order.i; j++) prior += atr[j];
  if (!(prior > 0)) return null;
  const ratio = order.atr / (prior / 60);
  const factor = Math.min(2.5, Math.max(1.5, 2 * Math.sqrt(ratio)));
  return resize(order, order.atr * factor);
}

// 枢轴两侧各两根均须收盘。后续已突破的价位不再拦截。
function room(order, { bars }) {
  const { dir, i, entry, tp1 } = order;
  if (i < 59) return null;
  const key = dir > 0 ? 'h' : 'l';
  let furthest = -Infinity;
  for (let j = i; j >= i - 57; j--) {
    const price = dir * bars[j][key];
    if (j <= i - 2 && price > furthest && price > dir * entry && price < dir * tp1 &&
        price > dir * bars[j - 1][key] && price > dir * bars[j - 2][key]) return null;
    furthest = Math.max(furthest, price);
  }
  return order;
}

function finish(o, status, i, exitPx) {
  Object.assign(o, { status, exitI: i, exitPx });
  return true;
}

function full(o, bar, i) {
  const { dir, sl, tp1 } = o;
  const adverse = dir > 0 ? bar.l : bar.h;
  if (dir * (adverse - sl) <= 0) return finish(o, 'sl', i, dir * (bar.o - sl) <= 0 ? bar.o : sl);
  const favorable = dir > 0 ? bar.h : bar.l;
  if (dir * (favorable - tp1) < 0) return false;
  // hitTp1 表示已减去一半，整笔退出时保持 false，以免重复计入第一目标收益。
  return finish(o, 'tp1', i, dir * (bar.o - tp1) >= 0 ? bar.o : tp1);
}

function trailing(o, bar, i, { atr }) {
  // 先以开盘前就已生效的保护价判断本根，再用本根已收盘的极值调整下一根。
  if (baselineStep(o, bar, i)) {
    if (o.status === 'be' && o.trailActive) o.status = 'trail';
    return true;
  }
  if (!o.hitTp1 || !(atr[i] > 0)) return false;
  const { dir } = o;
  const best = dir > 0 ? bar.h : bar.l;
  const candidate = dir * Math.min(dir * bar.c, dir * best - atr[i]);
  if (dir * (candidate - o.sl) > 0) {
    o.sl = candidate;
    o.trailActive = true;
  }
  return false;
}

function timed(o, bar, i) {
  return baselineStep(o, bar, i) || (bar.t - o.t >= 30 * 60 && finish(o, 'time', i, bar.c));
}

export const EXIT_RULES = {
  structure: { label: '结构止损', prepare: structure,
    note: '止损放在最近六根极值外 0.2 倍 ATR，至少 1.5 倍 ATR，超过 3 倍放弃。两档目标按风险距离等比调整。' },
  volatility: { label: '波动止损', prepare: volatility,
    note: '比较当前 ATR 与前六十根均值，按比值的平方根调整止损，限制在 1.5 至 2.5 倍 ATR，目标等比调整。' },
  room: { label: '目标空间', prepare: room,
    note: '若第一目标前存在最近六十根已确认且未突破的阻力或支撑，跳过该信号。枢轴左右各需两根收盘。' },
  full: { label: '首目标全平', advance: full, note: '第一目标触及后全部退出，沿用原始止损和同根止损优先假设。' },
  trailing: { label: '分批跟踪', advance: trailing,
    note: '第一目标减半后，依据每根收盘时的有利极值减去一倍 ATR 收紧保护价，下一根生效。保留第二目标。' },
  timed: { label: '限时退出', advance: timed,
    note: '保留原有分批退出方式。入场达到三十分钟后，在首根可用的收盘价退出剩余仓位，先检查止损与目标。' },
};
