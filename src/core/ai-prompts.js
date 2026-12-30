import { DAY_GUIDE, DAY_RULES } from './ai-day.js';
import { MARKET_GUIDE, MARKET_RULES } from './ai-market.js';

// guide 可在页面里修改；rules 是数据要求和返回格式，页面靠它解析和核对结果，不开放修改。
export const PROMPTS = {
  market: { name: '短线分析', guide: MARKET_GUIDE, rules: MARKET_RULES },
  day: { name: '日内点位', guide: DAY_GUIDE, rules: DAY_RULES },
};
export const GUIDE_MAX = 6000;

// 空字符串表示使用默认内容。与默认相同的也存成空，以后默认内容更新时能跟着更新。
export function normalizeGuide(kind, raw) {
  const s = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim().slice(0, GUIDE_MAX) : '';
  return s === PROMPTS[kind].guide ? '' : s;
}

export const normalizeGuides = (raw) => Object.fromEntries(Object.keys(PROMPTS).map((kind) => [kind, normalizeGuide(kind, raw?.[kind])]));

export const composePrompt = (kind, guide) => (normalizeGuide(kind, guide) || PROMPTS[kind].guide) + '\n\n' + PROMPTS[kind].rules;
