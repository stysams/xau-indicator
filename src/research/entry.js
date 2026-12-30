export const ENTRY_RULES = {
  enhanced: { label: '直接入场', note: '形态收盘时通过十五分钟趋势、静态日历和成本上限后，按该根收盘价记录。' },
  breakout: { label: '突破确认', note: '后续三根内，偏多收盘突破信号最高价，偏空收盘跌破最低价。' },
  retest: { label: '回踩确认', note: '先收盘突破，再由另一根触及突破位且收回突破方向。两步共用三根窗口。' },
  delayed: { label: '延迟确认', note: '后续三根内首次出现同向实体且收盘越过原信号收盘价。' },
};
export const WAIT_LIMIT = 3;
export const ENTRY_REASONS = {
  invalid: '已触及原止损', target: '已触及原第一目标', gap: '分钟线不连续',
  gate: '过滤条件已变化', expired: '确认超时', waiting: '等待确认', broken: '已突破，等待回踩', filled: '入场已确认',
};

export function beginConfirmation(id, signal, candle) {
  if (!Object.hasOwn(ENTRY_RULES, id)) throw Error('未知的入场规则。');
  return {
    id, t: candle.t, dir: signal.dir, reference: candle.c,
    level: signal.dir > 0 ? candle.h : candle.l, stop: signal.origSl, target: signal.tp1,
    elapsed: 0, status: id === 'enhanced' ? 'filled' : 'waiting',
  };
}

// 一次仅读取下一根已收盘的分钟线。先检查失效；突破与回踩不可在同一根内完成。
export function advanceConfirmation(wait, bar, eligible) {
  if (!['waiting', 'broken'].includes(wait.status)) return wait;
  const { dir, id, level } = wait;
  const elapsed = wait.elapsed + 1;
  const set = (status) => ({ ...wait, elapsed, status });
  if (bar.t !== wait.t + 60 * elapsed) return set('gap');
  const adverse = dir > 0 ? bar.l : bar.h;
  const favorable = dir > 0 ? bar.h : bar.l;
  if (dir * (adverse - wait.stop) <= 0) return set('invalid');
  if (dir * (favorable - wait.target) >= 0) return set('target');
  if (!eligible) return set('gate');
  const beyond = dir * (bar.c - level) > 0;
  let status = wait.status;
  if (id === 'delayed' && dir * (bar.c - wait.reference) > 0 && dir * (bar.c - bar.o) > 0) return set('filled');
  if (id === 'breakout' && beyond) return set('filled');
  if (id === 'retest') {
    if (status === 'broken' && dir * (adverse - level) <= 0 && beyond) return set('filled');
    if (beyond) status = 'broken';
  }
  return set(elapsed >= WAIT_LIMIT ? 'expired' : status);
}
