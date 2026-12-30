// node tools/pattern-backtest/external.mjs [--write] [截止时刻]
// 白银方向在黄金信号收盘前一分钟截止。附加行情不写入原缓存或原策略验证文件。
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DAY, endSecond, normalizeMinutes, sampleFile } from './fetch-research.mjs';
import { researchBars, writeSnapshot } from './research.mjs';
import { collectSignals } from './simulate.mjs';
import { EXIT_RULES } from './exits.mjs';
import { lowerBound, settleWindow } from './walk-forward.mjs';
import { patternCalendarAt } from '../../src/indicators/pattern-calendar.js';
import { beijing, COST_SCENARIOS, measure } from '../../src/research/metrics.js';

const RESULT = fileURLToPath(new URL('../../src/research/external.json', import.meta.url));

export function joinSample(base, supplementary) {
  const cut = base.at(-1).t;
  const matching = supplementary.filter((b) => b.t <= cut);
  if (matching.length < 100 || matching.at(-1).t !== cut) throw Error('新旧黄金数据重叠不足，无法检查衔接。');
  const oldFrom = lowerBound(base, matching[0].t + 60);
  if (base.length - oldFrom !== matching.length ||
      matching.some((b, j) => ['t', 'o', 'h', 'l', 'c'].some((k) => base[oldFrom + j][k] !== b[k]))) {
    throw Error('新旧黄金数据的时间或价格存在差异，请核对后再研究。');
  }
  const fresh = supplementary.slice(matching.length);
  if (!fresh.length) throw Error('没有独立的补充行情。');
  if (fresh.some((b) => !patternCalendarAt(b.t + 60).covered)) throw Error('新增黄金数据不在日历覆盖期内。');
  return { bars: base.concat(fresh), overlap: matching.length, added: fresh.length };
}

// 输入 t 为黄金信号分钟线的开盘时刻。只读截至 t 已收盘的六个连续白银价格，缺失不向前填补。
export function silverDirection(closes, t) {
  for (let j = 1; j <= 6; j++) if (!Number.isFinite(closes.get(t - j * 60))) return null;
  return Math.sign(closes.get(t - 60) - closes.get(t - 360));
}

export function externalStudy(base, supplement, silver) {
  const { bars, overlap, added } = joinSample(base, supplement);
  const cut = base.at(-1).t + 60;
  const end = bars.at(-1).t + 60;
  const source = collectSignals(bars);
  const prices = new Map(silver.map((o) => [o.t, o.c]));
  const directions = new Map();
  for (let i = lowerBound(bars, cut - 90 * DAY + 60); i < bars.length; i++) {
    directions.set(bars[i].t, silverDirection(prices, bars[i].t));
  }
  function window(first, last, fresh = false) {
    const from = lowerBound(bars, first), until = lowerBound(bars, last + 60);
    if (from >= until) throw Error('外部行情对照区间没有数据。');
    const sample = bars.slice(from, until);
    const matched = sample.filter((b) => prices.has(b.t)).length;
    const continuous = sample.filter((b) => directions.get(b.t) != null).length;
    const results = {};
    const rules = {
      enhanced: {},
      available: { filter: (o) => directions.get(o.t) != null },
      silver: { filter: (o) => directions.get(o.t) === o.dir },
      ...(fresh ? { delayed: { entry: 'delayed' }, trailing: { policy: EXIT_RULES.trailing } } : {}),
    };
    for (const cost of COST_SCENARIOS) {
      results[cost] = {};
      for (const [id, rule] of Object.entries(rules)) {
        const { trades, open, waiting } = settleWindow(source, rule, from, until, cost);
        const { n, wins, win, sum, avg, dd, payoff } = measure(trades);
        results[cost][id] = { n, wins, win, sum, avg, dd, payoff, open, waiting };
      }
    }
    return { first, last, count: sample.length, matched, continuous, results };
  }
  return { version: 1, cut, end, overlap, added, originalCount: base.length,
    historical: window(cut - 90 * DAY + 60, cut),
    early: window(cut - 90 * DAY + 60, cut - 30 * DAY),
    late: window(cut - 30 * DAY + 60, cut),
    extra: window(cut + 60, end, true) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const end = endSecond(process.argv.slice(2).find((arg) => arg !== '--write'));
  const read = (symbol) => {
    const bars = normalizeMinutes(JSON.parse(readFileSync(sampleFile(symbol, end), 'utf8')));
    if (bars.at(-1).t + 60 > end) throw Error('发现截止时刻以后的行情。');
    return bars;
  };
  const base = researchBars(), gold = read('XAUUSD'), silver = read('XAGUSD');
  if (silver[0].t > base.at(-1).t - 90 * DAY - 360 || silver.at(-1).t < gold.at(-1).t - 3600) {
    throw Error('白银样本未覆盖所需区间。');
  }
  const data = externalStudy(base, gold, silver);
  for (const part of [data.historical, data.early, data.late, data.extra]) {
    console.log(beijing(part.first), '至', beijing(part.last), '黄金', part.count, '匹配', part.matched, '方向可用', part.continuous);
    for (const [id, s] of Object.entries(part.results[0.25])) {
      console.log(id, s.n, s.n ? (100 * s.win).toFixed(2) + '%' : '—', s.avg?.toFixed(5), s.sum.toFixed(2), s.dd.toFixed(2));
    }
  }
  if (process.argv.includes('--write')) writeSnapshot(data, RESULT);
}
