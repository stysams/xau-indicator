// 一分钟形态的环境标签仅用于实时观察与离线研究。
export const REGIME_LABELS = Object.freeze({
  range: '震荡',
  up: '上行趋势',
  down: '下行趋势',
  accelerating_up: '向上加速',
  accelerating_down: '向下加速',
  shock: '波动冲击',
  quiet: '低波动',
  unknown: '数据不足',
});

const result = (id, why) => ({ id, label: REGIME_LABELS[id], why });
export function regimeAligned(id, dir) {
  if (dir === 1) return id === 'up' || id === 'accelerating_up';
  return dir === -1 && (id === 'down' || id === 'accelerating_down');
}
const insufficient = () => result('unknown', '需要连续的二十一根一分钟收盘数据和有效的十四期平均真实波幅。');

// i 是已收盘 K 线的索引。最早取 i - 20 的 ATR，避开 Wilder 初始值回填区间。
export function classifyRegime(bars, i, atrSeries) {
  if (!Number.isInteger(i) || i < 34 || !bars?.[i] || !atrSeries) return insufficient();
  const now = atrSeries[i], prev = atrSeries[i - 1], base = atrSeries[i - 20];
  if (![now, prev, base].every((x) => Number.isFinite(x) && x >= 0)) return insufficient();

  const bar = bars[i];
  if (!Number.isFinite(bar.t) || !Number.isFinite(bar.h) || !Number.isFinite(bar.l) ||
      bar.h < bar.c || bar.l > bar.c) return insufficient();
  let path = 0;
  for (let j = i - 20; j <= i; j++) {
    const k = bars[j];
    if (!k || k.t !== bar.t - (i - j) * 60 || !Number.isFinite(k.c)) return insufficient();
    if (j > i - 20) path += Math.abs(k.c - bars[j - 1].c);
  }

  // 用上一根的 ATR 衡量冲击，避免当前大振幅抬高自身的比较基准。
  const last = bars[i - 1].c;
  const tr = Math.max(bar.h, last) - Math.min(bar.l, last);
  if (tr > 0 && tr >= 3 * prev) {
    return result('shock', '当前真实波幅为 ' + tr.toFixed(2) + '，达到前一根 ATR 的三倍或以上。');
  }
  if (now <= 0.65 * base) {
    return result('quiet', '当前 ATR 为 ' + now.toFixed(2) + '，不高于二十分钟前 ATR 的 65%。');
  }

  // Kaufman 效率比 ER(20) 与净位移共同确认方向。固定窗口内只累计一次绝对价差。
  const move = bar.c - bars[i - 20].c;
  const er = path > 0 ? Math.abs(move) / path : 0;
  const detail = '二十分钟效率比为 ' + er.toFixed(2) + '，净位移为 ' + move.toFixed(2) + '。';
  if (er < 0.35 || Math.abs(move) < 2 * prev) return result('range', detail);

  const dir = Math.sign(move);
  const recent = dir * (bar.c - bars[i - 5].c);
  const prior = dir * (bars[i - 5].c - bars[i - 20].c);
  if (prior > 0 && recent >= 2.5 * prev && recent / 5 >= 2 * prior / 15) {
    return result(dir > 0 ? 'accelerating_up' : 'accelerating_down',
      '近五分钟顺势移动至少 2.5 倍前一根 ATR，平均速度至少为此前十五分钟的两倍。');
  }
  return result(dir > 0 ? 'up' : 'down', detail);
}
