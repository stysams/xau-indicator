import { px } from '../core/format.js';
import { patternValidationFor } from './pattern-validation.js';

// 只有离线回测判为「通过」的 品种 × 周期 × 档位 才按开单信号显示；
// 未通过、样本不足、没有回测记录的组合一律标「仅观察」。
export function patternObserveOnly(mktId, tf, mode) {
  if (mode === 'enhanced') return true;
  const v = patternValidationFor(mktId, tf, mode);
  return !v || v.verdict !== 'pass';
}

// 持仓期间的提醒，都不改动持仓：同向新信号、反向新信号、反向形态。开单标记没有 kind，返回空
export function markText(mk) {
  if (!mk || !mk.kind) return '';
  const name = mk.pattern.name;
  if (mk.kind === 'weak') return '反向形态 · ' + name + '，' + (mk.gain ? '浮盈中，留意保本' : '浮亏中，留意止损');
  return (mk.kind === 'repeat' ? '同向' : '反向') + '新信号 · ' + name + '，参考 ' + px(mk.entry);
}

// 主图气泡上的字；开单标记返回空，由主图按多空写
export function markPill(mk) {
  if (!mk.kind) return '';
  if (mk.kind === 'weak') return '留意';
  return (mk.kind === 'repeat' ? '续' : '反') + (mk.dir > 0 ? '多' : '空');
}

// 面板「状态」里的提醒，保留到出现后的第 2 根收盘
export function markNotice(mk, end) {
  return mk && end - mk.i <= 2 ? markText(mk) : '';
}

// 面板「成本限制」一行的文字；没有这项限制时返回 null
export function costLimitView(cost) {
  if (!cost) return null;
  const nums = 'ATR ' + cost.atr.toFixed(2) + '，需 ' + cost.needAtr.toFixed(2);
  if (cost.free) return { warn: true, head: '已放开', nums: nums };
  return cost.low ? { warn: true, head: '波动不足，暂不开单', nums: nums } : { warn: false, head: '波动达标', nums: nums };
}

// 面板「连损暂停」一行的文字；只有 1 分经典档有这个开关，其它返回 null
export function lossPauseView(p) {
  if (!p) return null;
  const rule = '同向连损 ' + p.losses + ' 次停 ' + p.bars + ' 根';
  if (!p.on) return { warn: false, head: '未启用', note: rule };
  if (!p.dir) return { warn: false, head: '已启用', note: rule };
  return { warn: true, head: (p.dir > 0 ? '偏多' : '偏空') + '暂停中', note: '还剩 ' + p.left + ' 根' };
}

// 仅观察时去掉下单措辞：做多 / 做空 → 偏多 / 偏空，持有 → 跟踪，开仓价 → 参考价
export function patternWording(text, observeOnly) {
  const s = String(text == null ? '' : text);
  if (!observeOnly) return s;
  return s.replace(/做多/g, '偏多').replace(/做空/g, '偏空').replace(/持有/g, '跟踪').replace(/ · 开 /g, ' · 参考 ');
}
