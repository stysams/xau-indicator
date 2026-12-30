// 历史评分只用于描述同类成交。日历、新闻、点差和美元指数的实时检查不依赖该分数。
const MIN_SAMPLE = 100;

export function qualityFor(profile, pattern, regime, closeSec) {
  const unavailable = (label, why) => ({ label, why, score: null });
  if (!pattern) return unavailable('等待形态', '信号确认后显示同类形态在历史训练段的表现。');
  if (!Number.isFinite(closeSec) || !(closeSec >= profile.asOf)) {
    return unavailable('暂无评分', '当前时间早于训练结束时间，不能使用未来的统计。');
  }
  const same = profile.groups[pattern.code + '/' + regime.id];
  const group = profile.groups[pattern.code];
  const exact = regime.id !== 'unknown' && same?.n >= MIN_SAMPLE;
  const ref = exact ? same : group;
  const name = pattern.name + (exact ? ' · ' + regime.label : ' · 全部环境');
  if (!ref || !(ref.n >= MIN_SAMPLE)) {
    return unavailable('样本不足 · ' + (ref?.n || 0) + ' 笔', name + '。同形态少于 ' + MIN_SAMPLE + ' 笔，不给分。');
  }
  const score = Math.round(100 * ref.wins / ref.n);
  const net = (ref.avgR >= 0 ? '+' : '') + ref.avgR.toFixed(3) + 'R';
  const scope = exact ? '同环境' : '同形态';
  const cutoff = new Date(profile.asOf * 1000).toISOString().slice(0, 10);
  return {
    score, n: ref.n, avgR: ref.avgR,
    label: score + ' 分 · ' + scope + ' ' + ref.n + ' 笔',
    why: name + '。训练段截至 ' + cutoff + '，扣成本后盈利 ' + ref.wins + '/' + ref.n +
      ' 笔，平均每笔 ' + net + '。分数为历史盈利百分比取整，不能预测下一笔。' +
      (exact ? '' : '同环境记录不足，已合并该形态的全部环境。'),
  };
}
