import { px } from '../core/format.js';
import { atr } from '../core/math.js';
import { mkt, state } from '../state.js';

export const POC_MODES = ['vis', 'day', '60', '120', '180'];
export const POC_BINS = [24, 48];
export const VA_RATIO = 0.7;

export function normalizePocMode(v) {
  const s = String(v == null ? '' : v);
  return POC_MODES.indexOf(s) >= 0 ? s : 'vis';
}

export function normalizePocBins(v) {
  const num = Number(v);
  return POC_BINS.indexOf(num) >= 0 ? num : 24;
}

export function pocModeLabel(mode) {
  const m = normalizePocMode(mode);
  if (m === 'vis') return '可视视窗';
  if (m === 'day') return '日内时段';
  return '近' + m + '根';
}

export function pocEmpty(mode, bins, why) {
  const m = normalizePocMode(mode);
  const b = normalizePocBins(bins);
  return {
    ok: false,
    mode: m,
    modeLab: pocModeLabel(m),
    binsCount: b,
    weightMode: 'none',
    weightLab: '--',
    status: 'none',
    statusLab: '未现',
    dir: 0,
    startI: -1,
    endI: -1,
    barCount: 0,
    rangeLo: null,
    rangeHi: null,
    step: 0,
    totalWeight: 0,
    maxWeight: 0,
    pocBin: -1,
    poc: null,
    pocLo: null,
    pocHi: null,
    vaLoBin: -1,
    vaHiBin: -1,
    val: null,
    vah: null,
    vaHeight: 0,
    vaWeight: 0,
    vaShare: 0,
    vaPos: null,
    atrv: null,
    lastPx: null,
    bins: [],
    hvns: [],
    lvns: [],
    prevPoc: null,
    prevVal: null,
    prevVah: null,
    prevNaked: false,
    label: 'POC未现',
    title: 'POC筹码',
    why: why || '暂无足够 K 线构建分布',
  };
}

function dayKeyOf(bar) {
  return new Date(((bar && bar.t) || 0) * 1000).toISOString().slice(0, 10);
}

function barVolume(bar) {
  if (!bar) return 0;
  const v = Number(bar.v != null ? bar.v : bar.volume);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export function buildProfileBins(slice, binsCount) {
  const count = normalizePocBins(binsCount);
  const list = Array.isArray(slice) ? slice : [];
  if (!list.length) return null;

  let rangeLo = Infinity;
  let rangeHi = -Infinity;
  let volBars = 0;
  let rawVolSum = 0;
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    if (!k || !Number.isFinite(k.l) || !Number.isFinite(k.h) || !Number.isFinite(k.c)) continue;
    if (k.l < rangeLo) rangeLo = k.l;
    if (k.h > rangeHi) rangeHi = k.h;
    const v = barVolume(k);
    if (v > 0) {
      volBars++;
      rawVolSum += v;
    }
  }
  if (!Number.isFinite(rangeLo) || !Number.isFinite(rangeHi)) return null;

  // 有真实成交量时按 Volume Profile 加权；黄金 CFD 无成交量时退化为 TPO 时间停留分布
  const useVolume = volBars > 0 && rawVolSum > 0;
  const weightMode = useVolume ? 'volume' : 'tpo';
  const weightLab = useVolume ? '量能POC' : '时间TPO';

  if (rangeHi <= rangeLo) {
    const flatPx = rangeLo;
    const flatStep = Math.max(Math.abs(flatPx) * 1e-6, 1e-5);
    const midBin = Math.floor(count / 2);
    rangeLo = flatPx - (midBin + 0.5) * flatStep;
    rangeHi = rangeLo + count * flatStep;
  }
  const span = rangeHi - rangeLo;
  const step = span / count;

  const weights = new Array(count).fill(0);
  const upWeights = new Array(count).fill(0);
  const dnWeights = new Array(count).fill(0);
  let totalWeight = 0;

  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    if (!k || !Number.isFinite(k.l) || !Number.isFinite(k.h) || !Number.isFinite(k.c)) continue;
    const w = useVolume ? barVolume(k) : 1;
    if (!(w > 0)) continue;
    totalWeight += w;
    const isUp = k.o == null || k.c >= k.o;
    const lo = Math.min(k.l, k.h);
    const hi = Math.max(k.l, k.h);
    const barSpan = hi - lo;

    if (!(barSpan > 1e-12)) {
      const idx = Math.max(0, Math.min(count - 1, Math.floor((k.c - rangeLo) / step)));
      weights[idx] += w;
      if (isUp) upWeights[idx] += w;
      else dnWeights[idx] += w;
      continue;
    }

    const bStart = Math.max(0, Math.min(count - 1, Math.floor((lo - rangeLo) / step)));
    const bEnd = Math.max(bStart, Math.min(count - 1, Math.floor((hi - rangeLo - 1e-12) / step)));
    for (let b = bStart; b <= bEnd; b++) {
      const bLo = rangeLo + b * step;
      const bHi = b === count - 1 ? rangeHi : (rangeLo + (b + 1) * step);
      const ov = Math.min(bHi, hi) - Math.max(bLo, lo);
      if (ov <= 0) continue;
      const part = w * (ov / barSpan);
      weights[b] += part;
      if (isUp) upWeights[b] += part;
      else dnWeights[b] += part;
    }
  }

  if (!(totalWeight > 0)) return null;

  const midPrice = (rangeLo + rangeHi) / 2;
  let pocBin = 0;
  let maxWeight = -1;
  let bestMidDist = Infinity;
  for (let b = 0; b < count; b++) {
    const w = weights[b];
    const center = rangeLo + (b + 0.5) * step;
    const midDist = Math.abs(center - midPrice);
    if (w > maxWeight + 1e-12 || (Math.abs(w - maxWeight) <= 1e-12 && midDist < bestMidDist)) {
      maxWeight = w;
      pocBin = b;
      bestMidDist = midDist;
    }
  }

  // 从 POC 向两侧逐档扩展至覆盖 70% 总权重，定出价值区间 [VAL, VAH]
  const targetWeight = totalWeight * VA_RATIO;
  let vaLoBin = pocBin;
  let vaHiBin = pocBin;
  let vaWeight = weights[pocBin];
  while (vaWeight < targetWeight - 1e-12 && (vaLoBin > 0 || vaHiBin < count - 1)) {
    const canUp = vaHiBin < count - 1;
    const canDn = vaLoBin > 0;
    const upW = canUp ? weights[vaHiBin + 1] : -1;
    const dnW = canDn ? weights[vaLoBin - 1] : -1;
    if (!canDn || (canUp && upW > dnW + 1e-12)) {
      vaHiBin++;
      vaWeight += weights[vaHiBin];
    } else if (!canUp || dnW > upW + 1e-12) {
      vaLoBin--;
      vaWeight += weights[vaLoBin];
    } else {
      const upDist = (vaHiBin + 1) - pocBin;
      const dnDist = pocBin - (vaLoBin - 1);
      if (upDist <= dnDist) {
        vaHiBin++;
        vaWeight += weights[vaHiBin];
      } else {
        vaLoBin--;
        vaWeight += weights[vaLoBin];
      }
    }
  }

  const pocLo = rangeLo + pocBin * step;
  const pocHi = pocBin === count - 1 ? rangeHi : (rangeLo + (pocBin + 1) * step);
  const poc = (pocLo + pocHi) / 2;
  const val = rangeLo + vaLoBin * step;
  const vah = vaHiBin === count - 1 ? rangeHi : (rangeLo + (vaHiBin + 1) * step);

  const bins = new Array(count);
  const hvns = [];
  const lvns = [];
  for (let b = 0; b < count; b++) {
    const lo = rangeLo + b * step;
    const hi = b === count - 1 ? rangeHi : (rangeLo + (b + 1) * step);
    const price = (lo + hi) / 2;
    const w = weights[b];
    const ratio = maxWeight > 0 ? w / maxWeight : 0;
    const share = totalWeight > 0 ? w / totalWeight : 0;
    const isPoc = b === pocBin;
    const inVa = b >= vaLoBin && b <= vaHiBin;
    let node = '';
    if (!isPoc && b > 0 && b < count - 1) {
      if (w > weights[b - 1] && w >= weights[b + 1] && ratio >= 0.5) {
        node = 'hvn';
        hvns.push({ bin: b, price: price, lo: lo, hi: hi, ratio: ratio });
      } else if (w < weights[b - 1] && w <= weights[b + 1] && ratio <= 0.35) {
        node = 'lvn';
        lvns.push({ bin: b, price: price, lo: lo, hi: hi, ratio: ratio });
      }
    }
    bins[b] = {
      index: b,
      lo: lo,
      hi: hi,
      price: price,
      weight: w,
      upWeight: upWeights[b],
      dnWeight: dnWeights[b],
      ratio: ratio,
      share: share,
      isPoc: isPoc,
      inVa: inVa,
      node: node,
    };
  }

  return {
    weightMode: weightMode,
    weightLab: weightLab,
    rangeLo: rangeLo,
    rangeHi: rangeHi,
    step: step,
    totalWeight: totalWeight,
    maxWeight: maxWeight,
    pocBin: pocBin,
    poc: poc,
    pocLo: pocLo,
    pocHi: pocHi,
    vaLoBin: vaLoBin,
    vaHiBin: vaHiBin,
    val: val,
    vah: vah,
    vaWeight: vaWeight,
    vaShare: totalWeight > 0 ? vaWeight / totalWeight : 0,
    bins: bins,
    hvns: hvns,
    lvns: lvns,
  };
}

function resolveWindow(klines, mode, view) {
  const n = klines.length;
  if (mode === 'vis') {
    if (view && Number.isFinite(view.start) && Number.isFinite(view.end)) {
      const s = Math.max(0, Math.min(n, Math.floor(view.start)));
      const e = Math.max(s, Math.min(n, Math.ceil(view.end)));
      if (e > s) return { startI: s, endI: e, prevStartI: -1, prevEndI: -1 };
    }
    return { startI: 0, endI: n, prevStartI: -1, prevEndI: -1 };
  }
  if (mode === 'day') {
    const curDay = dayKeyOf(klines[n - 1]);
    let dayStart = n - 1;
    while (dayStart > 0 && dayKeyOf(klines[dayStart - 1]) === curDay) dayStart--;
    let prevStart = -1;
    let prevEnd = -1;
    if (dayStart > 0) {
      prevEnd = dayStart;
      const prevDay = dayKeyOf(klines[prevEnd - 1]);
      prevStart = prevEnd - 1;
      while (prevStart > 0 && dayKeyOf(klines[prevStart - 1]) === prevDay) prevStart--;
    }
    return { startI: dayStart, endI: n, prevStartI: prevStart, prevEndI: prevEnd };
  }
  const len = Math.max(10, Number(mode) || 120);
  const startI = Math.max(0, n - len);
  return { startI: startI, endI: n, prevStartI: -1, prevEndI: -1 };
}

export function computePoc(klines, opts) {
  opts = opts || {};
  const mode = normalizePocMode(opts.mode != null ? opts.mode : state.pocMode);
  const binsCount = normalizePocBins(opts.bins != null ? opts.bins : state.pocBins);
  if (!Array.isArray(klines) || klines.length < 3) {
    return pocEmpty(mode, binsCount, 'K 线不足 3 根，暂无法统计 POC 分布');
  }

  const win = resolveWindow(klines, mode, opts.view);
  const barCount = win.endI - win.startI;
  if (barCount < 3) {
    return pocEmpty(mode, binsCount, (mode === 'day' ? '今日已走 K 线不足 3 根' : '当前区间 K 线不足 3 根'));
  }

  const slice = klines.slice(win.startI, win.endI);
  const prof = buildProfileBins(slice, binsCount);
  if (!prof) {
    return pocEmpty(mode, binsCount, '区间价格无效，无法构建 POC');
  }

  let prevPoc = null;
  let prevVal = null;
  let prevVah = null;
  let prevNaked = false;
  if (win.prevStartI >= 0 && win.prevEndI - win.prevStartI >= 3) {
    const prevProf = buildProfileBins(klines.slice(win.prevStartI, win.prevEndI), binsCount);
    if (prevProf) {
      prevPoc = prevProf.poc;
      prevVal = prevProf.val;
      prevVah = prevProf.vah;
      let touched = false;
      for (let i = win.startI; i < win.endI; i++) {
        const k = klines[i];
        if (k && k.l <= prevProf.pocHi && k.h >= prevProf.pocLo) {
          touched = true;
          break;
        }
      }
      prevNaked = !touched;
    }
  }

  const lastBar = klines[klines.length - 1];
  const lastPx = lastBar ? lastBar.c : null;
  const atrv = atr(klines, 14);
  const vaHeight = Math.max(0, prof.vah - prof.val);
  const nearTol = Math.max(prof.step * 0.65, (atrv || 0) * 0.16);

  let status = 'inVaUp';
  let statusLab = '价值区内偏上';
  let dir = 0;
  if (lastPx != null) {
    if (Math.abs(lastPx - prof.poc) <= nearTol) {
      status = 'atPoc';
      statusLab = '贴近POC';
      dir = 0;
    } else if (lastPx > prof.vah) {
      status = 'aboveVa';
      statusLab = '价值区上方';
      dir = 1;
    } else if (lastPx < prof.val) {
      status = 'belowVa';
      statusLab = '价值区下方';
      dir = -1;
    } else if (lastPx >= prof.poc) {
      status = 'inVaUp';
      statusLab = '价值区内偏上';
      dir = 0;
    } else {
      status = 'inVaDn';
      statusLab = '价值区内偏下';
      dir = 0;
    }
  }

  const vaPos = (lastPx != null && vaHeight > 0) ? (lastPx - prof.val) / vaHeight : null;
  const modeLab = pocModeLabel(mode);
  const why = prof.weightLab + '（' + modeLab + ' ' + barCount + ' 根）· POC ' + px(prof.poc) +
    ' · 70% 价值区 ' + px(prof.val) + '–' + px(prof.vah) + ' · 现价' + statusLab;

  return {
    ok: true,
    mode: mode,
    modeLab: modeLab,
    binsCount: binsCount,
    weightMode: prof.weightMode,
    weightLab: prof.weightLab,
    status: status,
    statusLab: statusLab,
    dir: dir,
    startI: win.startI,
    endI: win.endI,
    barCount: barCount,
    rangeLo: prof.rangeLo,
    rangeHi: prof.rangeHi,
    step: prof.step,
    totalWeight: prof.totalWeight,
    maxWeight: prof.maxWeight,
    pocBin: prof.pocBin,
    poc: prof.poc,
    pocLo: prof.pocLo,
    pocHi: prof.pocHi,
    vaLoBin: prof.vaLoBin,
    vaHiBin: prof.vaHiBin,
    val: prof.val,
    vah: prof.vah,
    vaHeight: vaHeight,
    vaWeight: prof.vaWeight,
    vaShare: prof.vaShare,
    vaPos: vaPos,
    atrv: atrv,
    lastPx: lastPx,
    bins: prof.bins,
    hvns: prof.hvns,
    lvns: prof.lvns,
    prevPoc: prevPoc,
    prevVal: prevVal,
    prevVah: prevVah,
    prevNaked: prevNaked,
    label: 'POC ' + px(prof.poc),
    title: 'POC筹码',
    why: why,
  };
}

export function getPoc(klines, view) {
  const n = klines ? klines.length : 0;
  const last = n ? klines[n - 1] : null;
  const mode = normalizePocMode(state.pocMode);
  const bins = normalizePocBins(state.pocBins);
  const vKey = (mode === 'vis' && view)
    ? (Math.floor(Number(view.start) || 0) + ':' + Math.ceil(Number(view.end) || 0))
    : 'all';
  const key = [
    mkt().id, n,
    last && last.t, last && last.c, last && last.h, last && last.l, last && last.v,
    state.tf, mode, bins, vKey,
  ].join(':');
  if (state._pocKey === key && state._poc) return state._poc;
  const res = computePoc(klines || [], { mode: mode, bins: bins, view: view });
  state._pocKey = key;
  state._poc = res;
  return res;
}
