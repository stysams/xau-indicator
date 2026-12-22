import { pad2, px } from '../core/format.js';
import { tzParts } from '../core/session.js';
import { PATTERN_VALIDATION, patternValidationFor } from './pattern-validation.js';

// 测试段少于该笔数时不展示长期胜率
const LONG_RUN_MIN_N = 100;

// 只有离线回测判为「通过」的 品种 × 周期 × 档位 才按开单信号显示；
// 未通过、样本不足、没有回测记录的组合一律标「仅观察」。
export function patternObserveOnly(mktId, tf, mode) {
  const v = patternValidationFor(mktId, tf, mode);
  return !v || v.verdict !== 'pass';
}

// 「近端胜率」旁的长期胜率：取离线回测测试段。没有回测或样本不足返回 null
export function longRunWinRate(mktId, tf, mode) {
  const v = patternValidationFor(mktId, tf, mode);
  if (!v || v.winRate == null || !(v.n >= LONG_RUN_MIN_N)) return null;
  const r = (v.avgR >= 0 ? '+' : '') + v.avgR.toFixed(2) + 'R';
  return {
    text: '长期 ' + Math.round(v.winRate * 100) + '%',
    title: '长期胜率取自离线回测测试段（' + v.from + ' 至 ' + v.to + '，' + v.n + ' 笔，' + PATTERN_VALIDATION.generatedAt +
      ' 生成），扣成本后每笔 ' + r + '。近端只有几笔到十几笔，偏离长期值很常见。',
  };
}

function bjStamp(sec) {
  const p = tzParts('Asia/Shanghai', new Date(sec * 1000));
  return pad2(p.mo) + '-' + pad2(p.d) + ' ' + pad2(p.h) + ':' + pad2(p.mi);
}

// 把 1 小时计划整理成面板要显示的几段文字；plan 为 null（该品种没有 1h 规则）时返回 null
export function h1SignalView(plan) {
  if (!plan) return null;
  const observe = !!plan.observeOnly;
  const o = plan.liveActive || plan.active;
  if (o && o.status !== 'open') {
    const end = { sl: '已止损', be: '已保本离场', tp2: '已达 TP2' }[o.status] || '已离场';
    return { dir: 0, observe: observe, head: (observe ? (o.dir > 0 ? '偏多' : '偏空') : (o.dir > 0 ? '多头' : '空头')) + end + ' · 等待新信号', levels: null };
  }
  if (!o) {
    const why = plan.ok ? patternWording(plan.rfSignal || '观望等待', observe) : '等待 1 小时数据';
    return { dir: 0, observe: observe, head: why, levels: null };
  }
  const side = observe ? ('仅观察 · ' + (o.dir > 0 ? '偏多' : '偏空')) : (o.dir > 0 ? '多头' : '空头');
  return {
    dir: o.dir,
    observe: observe,
    head: side + ' · ' + o.pattern.name + (o.hitTp1 ? ' · 已触 TP1' : ''),
    // 信号在 1 小时 K 收盘时确认，所以时间取收盘时刻
    when: bjStamp(o.t + 3600),
    levels: { entry: px(o.entry), sl: px(o.sl) + (o.breakeven ? '（保本）' : ''), tp1: px(o.tp1), tp2: px(o.tp2), hitTp1: !!o.hitTp1 },
  };
}

// 受 1 小时开关约束的档位在空仓时的说明
export function gateWaitText(gate) {
  if (!gate.ready) return '等待 1 小时数据';
  return gate.dir ? '等待' + (gate.dir > 0 ? '做多' : '做空') + '形态' : '等待 1 小时信号';
}

// 仅观察时去掉下单措辞：做多 / 做空 → 偏多 / 偏空，持有 → 跟踪，开仓价 → 参考价
export function patternWording(text, observeOnly) {
  const s = String(text == null ? '' : text);
  if (!observeOnly) return s;
  return s.replace(/做多/g, '偏多').replace(/做空/g, '偏空').replace(/持有/g, '跟踪').replace(/ · 开 /g, ' · 参考 ');
}
