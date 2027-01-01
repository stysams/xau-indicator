import { ema, sma } from '../core/math.js';

// 指标 1 / 2 / 3：docs/zhibiao/ 下三份 TradingHero 指标源码的逐行移植，变量名、参数与原码一致。
// 原码只给开 / 加 / 平仓信号，没有止损和止盈，这里也不补。
// 函数按通达信一类公式的通行定义：CROSS(A,B) 为上一根 A<=B 且本根 A>B；FILTER(X,N) 在 X 成立后屏蔽其后 N 根；
// BARSLAST 当根为 0，从未成立时按无穷远处理。
export const ZB_LABEL = { zb1: '指标1', zb2: '指标2', zb3: '指标3' };
export const isZbMode = (mode) => Object.hasOwn(ZB_LABEL, mode);
// 图上只加载几百根，开头的 EMA20 与原平台的长历史对不上，前 60 根不出信号也不画线
export const ZB_MIN_BARS = 60;

// 六种信号的文字、颜色与上下位置。颜色取原码的色系，压深到浅色底上能看清；顺序即同一根上由内到外的排列
const SIGNALS = [
  { key: 'EXIT_S', code: 'exit_short', text: '平空', dir: 0, below: true, color: '#a16207' },
  { key: 'EXIT_L', code: 'exit_long', text: '平多', dir: 0, below: false, color: '#a16207' },
  { key: 'OPEN_L', code: 'open_long', text: '开多', dir: 1, below: true, color: '#dc2626' },
  { key: 'OPEN_S', code: 'open_short', text: '开空', dir: -1, below: false, color: '#0891b2' },
  { key: 'ADD_L', code: 'add_long', text: '加多', dir: 1, below: true, color: '#c026d3' },
  { key: 'ADD_S', code: 'add_short', text: '加空', dir: -1, below: false, color: '#2563eb' },
];

const cross = (a, b) => a.map((v, i) => i > 0 && a[i - 1] <= b[i - 1] && v > b[i]);

function barslast(x) {
  let n = Infinity;
  return x.map((v) => (n = v ? 0 : n + 1));
}

function filter(x, n) {
  let until = -1;
  return x.map((v, i) => {
    if (!v || i <= until) return false;
    until = i + n;
    return true;
  });
}

// 截至第 i 根的 n 根里成立了几次
function count(x, i, n) {
  let c = 0;
  for (let j = Math.max(0, i - n + 1); j <= i; j++) if (x[j]) c++;
  return c;
}

const hhv = (x, i, n) => Math.max(...x.slice(Math.max(0, i - n + 1), i + 1));
const llv = (x, i, n) => Math.min(...x.slice(Math.max(0, i - n + 1), i + 1));

function channel(klines, N, M, P, floor) {
  const C = klines.map((k) => k.c);
  const KCM = ema(C, N);
  const TR = klines.map((k, i) => (i ? Math.max(k.h - k.l, Math.abs(C[i - 1] - k.h), Math.abs(C[i - 1] - k.l)) : k.h - k.l));
  const ATR = sma(TR, M).map((v) => Math.max(v, floor));
  return {
    C, KCM, ATR,
    O: klines.map((k) => k.o),
    H: klines.map((k) => k.h),
    L: klines.map((k) => k.l),
    KCU: KCM.map((v, i) => v + P * ATR[i]),
    KCL: KCM.map((v, i) => v - P * ATR[i]),
  };
}

// 指标 1、2 共用的骨架：穿中轨确认开仓、同一波只开一次、反穿中轨平仓。
// rule 给出两份原码不同的部分：横盘过滤与突破条件、开多的补漏条件、开多信号的过滤根数
function crossSignals(s, rule, filterL) {
  const { C, O, KCM } = s;
  const DN_BAR = cross(KCM, C);
  const UP_BAR = cross(C, KCM);
  const LAST_DN = barslast(DN_BAR);
  const LAST_UP = barslast(UP_BAR);
  const { OK_L, OK_S, UP_BREAK, DN_BREAK, PULL_L } = rule(DN_BAR.map((v, i) => v || UP_BAR[i]));

  const RAW_L = C.map((c, i) => LAST_UP[i] < LAST_DN[i] && OK_L[i] && c > KCM[i] && c > O[i] && (
    LAST_UP[i] === 1 || (LAST_UP[i] === 2 && C[i - 1] <= O[i - 1]) || UP_BREAK[i] || PULL_L(i)));
  const L_SIG = filter(RAW_L, filterL);
  const RAW_S = C.map((c, i) => LAST_DN[i] < LAST_UP[i] && OK_S[i] && c < KCM[i] && c < O[i] && (
    LAST_DN[i] === 0 || (LAST_DN[i] === 1 && C[i - 1] >= O[i - 1]) || DN_BREAK[i]));
  const S_SIG = filter(RAW_S, 5);

  // 本波是否已出过同向信号
  const BARS_L = barslast(L_SIG);
  const BARS_S = barslast(S_SIG);
  const PREV_L = C.map((_, i) => BARS_L[i - 1] < LAST_DN[i - 1]);
  const PREV_S = C.map((_, i) => BARS_S[i - 1] < LAST_UP[i - 1]);

  const OPEN_L = L_SIG.map((v, i) => v && !PREV_L[i] && !PREV_S[i]);
  const OPEN_S = S_SIG.map((v, i) => v && !PREV_S[i] && !OPEN_L[i]);
  const ADD_S = S_SIG.map((v, i) => v && PREV_S[i] && !OPEN_S[i] && !OPEN_L[i]);
  // 开多与开空的信号不会落在同一根上，NOT(OPEN_S) 写在 FILTER 里面（指标 2）或外面（指标 1）结果相同
  const ADD_L = filter(L_SIG.map((v, i) => PREV_L[i] && v && !OPEN_L[i]), 6).map((v, i) => v && !OPEN_S[i]);

  const SINCE_L = barslast(OPEN_L);
  const SINCE_S = barslast(OPEN_S);
  // 已加载范围内没出过开仓信号（无穷远）时不算平仓
  const exit = (bar, since, last) => bar.map((v, i) => v && since[i] >= 1 && since[i] < Infinity && since[i] <= last[i]);
  return { OPEN_L, OPEN_S, ADD_L, ADD_S, EXIT_L: exit(DN_BAR, SINCE_L, LAST_UP), EXIT_S: exit(UP_BAR, SINCE_S, LAST_DN) };
}

function zhibiao1(klines) {
  const s = channel(klines, 20, 10, 2, 0.0001);
  const { C, H, L, KCM, KCU, KCL, ATR } = s;
  const upU = cross(C, KCU);
  const dnL = cross(KCL, C);
  const rule = (CROSSED) => {
    // 横盘过滤：中轨走平且反复穿中轨一律不开仓，只有三轨同步突破才放行
    const CHOP = C.map((_, i) => Math.abs(KCM[i] - KCM[i - 5]) < 0.5 * ATR[i] && count(CROSSED, i, 10) >= 3);
    const UP_BREAK = C.map((_, i) => upU[i] && KCM[i] > KCM[i - 1] && KCU[i] > KCU[i - 1]);
    const DN_BREAK = C.map((_, i) => dnL[i] && KCM[i] < KCM[i - 1] && KCL[i] < KCL[i - 1]);
    return {
      UP_BREAK, DN_BREAK,
      OK_L: CHOP.map((v, i) => !v || UP_BREAK[i]),
      OK_S: CHOP.map((v, i) => !v || DN_BREAK[i]),
      // 单边回踩中轨后收盘越过前高，防止大单边漏开多
      PULL_L: (i) => KCM[i] > KCM[i - 2] && L[i] <= KCM[i] + 0.35 * ATR[i] && C[i] > H[i - 1],
    };
  };
  return { ...s, ...crossSignals(s, rule, 4) };
}

function zhibiao2(klines) {
  const s = channel(klines, 20, 10, 2, 0.0001);
  const { C, H, L, KCM, KCU, KCL, ATR } = s;
  const upU = cross(C, KCU);
  const dnL = cross(KCL, C);
  const rule = (CROSSED) => {
    // 横盘 / 震荡过滤
    const CHOP = C.map((_, i) => count(CROSSED, i, 15) >= 3 || hhv(H, i, 10) - llv(L, i, 10) < 1.3 * ATR[i]);
    return {
      OK_L: CHOP.map((v, i) => !v && (KCM[i] > KCM[i - 1] || C[i] > KCU[i])),
      OK_S: CHOP.map((v, i) => !v && (KCM[i] < KCM[i - 1] || C[i] < KCL[i])),
      UP_BREAK: C.map((_, i) => upU[i] && KCM[i] > KCM[i - 1]),
      DN_BREAK: C.map((_, i) => dnL[i] && KCM[i] < KCM[i - 1]),
      PULL_L: () => false,
    };
  };
  return { ...s, ...crossSignals(s, rule, 5) };
}

function zhibiao3(klines) {
  const s = channel(klines, 20, 14, 2.5, 0);
  const { C, H, L, KCM, KCU, KCL } = s;
  const UP = cross(C, KCM);
  const DN = cross(KCM, C);
  const rising = C.map((_, i) => KCM[i] > KCM[i - 1]);
  const falling = C.map((_, i) => KCM[i] < KCM[i - 1]);

  const T1X = C.map((c, i) => (DN[i] && KCM[i] >= KCM[i - 1]) || (rising[i] && C[i - 1] > KCU[i - 1] && c < KCU[i]));
  const T2X = C.map((c, i) => (UP[i] && KCM[i] <= KCM[i - 1]) || (falling[i] && C[i - 1] < KCL[i - 1] && c > KCL[i]));
  const O1X = C.map((_, i) => UP[i] && rising[i]);
  const O2X = C.map((_, i) => DN[i] && falling[i]);
  // COUNT(REF(X,1),N)=0：之前 N 根内没有成立过
  const fresh = (x, i, n) => count(x, i - 1, n) === 0;

  const OPEN_L = O1X.map((v, i) => v && fresh(O1X, i, 25));
  const OPEN_S = O2X.map((v, i) => v && fresh(O2X, i, 25));
  const EXIT_L = T1X.map((v, i) => v && !OPEN_S[i] && fresh(T1X, i, 15));
  const EXIT_S = T2X.map((v, i) => v && !OPEN_L[i] && fresh(T2X, i, 15));
  const B1 = C.map((c, i) => rising[i] && c > hhv(H, i - 1, 10));
  const B2 = C.map((c, i) => falling[i] && c < llv(L, i - 1, 10));
  const ADD_L = B1.map((v, i) => v && !OPEN_L[i] && !EXIT_L[i] && fresh(B1, i, 10));
  const ADD_S = B2.map((v, i) => v && !OPEN_S[i] && !EXIT_S[i] && fresh(B2, i, 10));
  return { ...s, OPEN_L, OPEN_S, ADD_L, ADD_S, EXIT_L, EXIT_S };
}

const RUN = { zb1: zhibiao1, zb2: zhibiao2, zb3: zhibiao3 };

// 三条轨道与逐根信号。每根只用到它自己和之前的 K 线
export function zbSeries(klines, mode) {
  return RUN[mode](klines);
}

// 第 i 根上的信号，按由内到外的顺序
export function zbSignalsAt(s, i) {
  return i < ZB_MIN_BARS ? [] : SIGNALS.filter((x) => s[x.key][i]);
}
