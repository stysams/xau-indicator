import { dateLimits, measure } from './metrics.js';

const WEEK = 7 * 86400;
const ROUNDS = 2000;

function splitWeeks(trades, from, size) {
  const bins = Array.from({ length: size }, () => ({ n: 0, wins: 0, sum: 0 }));
  for (const o of trades) {
    const bin = bins[Math.floor((o.open - from) / WEEK)];
    if (!bin) throw Error('样本超出比较区间。');
    bin.n++;
    bin.sum += o.net;
    if (o.net > 0) bin.wins++;
  }
  return bins;
}

function interval(values) {
  values.sort((a, b) => a - b);
  return [values[Math.floor(values.length * 0.025)], values[Math.ceil(values.length * 0.975) - 1]];
}

// 同一次抽样对两个方案使用同一组周序号。没有交易的时段仍在时间轴上。
// 这是历史差值的描述性重采样区间，不是多方案筛选后的显著性检验。
export function pairedDifference(base, other, meta, span) {
  const [from, to] = dateLimits(meta, span);
  const size = Math.ceil((to - from + 1) / WEEK);
  const a = measure(base), b = measure(other);
  const result = {
    n: b.n, weeks: size,
    win: a.n && b.n ? (b.win - a.win) * 100 : null,
    avg: a.n && b.n ? b.avg - a.avg : null,
    winInterval: null, avgInterval: null,
  };
  if (a.n < 100 || b.n < 100 || size < 12) return result;
  const left = splitWeeks(base, from, size), right = splitWeeks(other, from, size);
  if ([left, right].some((side) => side.filter((w) => w.n).length < 12)) return result;
  const averages = [], rates = [];
  let seed = 0x1a2b3c4d;
  for (let sample = 0; sample < ROUNDS; sample++) {
    let na = 0, nb = 0, wa = 0, wb = 0, sa = 0, sb = 0;
    for (let j = 0; j < size; j++) {
      // 固定种子使每次展示和导出结果一致。
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const k = Math.floor((seed >>> 0) * size / 4294967296);
      const x = left[k], y = right[k];
      na += x.n; wa += x.wins; sa += x.sum;
      nb += y.n; wb += y.wins; sb += y.sum;
    }
    if (na && nb) {
      averages.push(sb / nb - sa / na);
      rates.push((wb / nb - wa / na) * 100);
    }
  }
  if (averages.length === ROUNDS) {
    result.winInterval = interval(rates);
    result.avgInterval = interval(averages);
  }
  return result;
}
