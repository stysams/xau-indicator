// 主图画布尺寸。绘制前按容器的实际像素更新，1 个绘图单位等于 1 个 CSS 像素，
// 文字和 K 线在手机竖屏上不会被拉伸。没有容器时（Node 测试）保持 960 × 400
export let W = 960, H = 400;

export const PAD = { l: 10, r: 68, t: 14, b: 26 };

const NARROW_PX = 600;

// 窄屏主图：默认只显示最近一段，最新 K 线靠右，点位写在右侧价格轴上
export const chartBox = { narrow: false };

export function setChartSize(width, height) {
  const w = Math.round(width), h = Math.round(height);
  if (!(w >= 120 && h >= 120)) return false;
  if (w === W && h === H) return false;
  W = w;
  H = h;
  chartBox.narrow = w < NARROW_PX;
  PAD.l = chartBox.narrow ? 4 : 10;
  PAD.r = chartBox.narrow ? 74 : 68;
  return true;
}

export const FAST_LIMIT = 180;

export const MTF_LIMIT = 240;

export const SIM_AUTO_DEFAULTS = { tpAtr: 1.2, slAtr: 0.95, holdSec: 180, coolSec: 20 };

export const LIVE_ANCHOR = 0.38;

// 盯盘时最新一根 K 线在主图上的横向位置
export function liveAnchor() { return chartBox.narrow ? 0.95 : LIVE_ANCHOR; }

export const SIM_HIST_MAX = 200;

export const MKT_KEY = 'gold-minute-mkt';

export const MARKETS = {
  xau: {
    id: 'xau', kind: 'cfd', symbol: 'XAUUSD', settle: '', quote: 'USD',
    name: '黄金', title: '黄金分钟台', sub: 'Gate.io CFD 公共行情 · 现货黄金 XAUUSD',
    digits: 2, tick: 0.01, atrFloor: 0.4, hasSession: true, ws10s: false,
    // 形态开单统计的往返成本：点差加滑点估算 0.25 美元（2026-12 实测买卖价差约 0.12）
    patternCost: { px: 0.25 },
    // 1m / 3m / 5m / 15m 形态开单：TP1 与止损严格 1:1；1m 采用紧凑 2 ATR 止损 / 2R TP2（避免区间过大拉扁主图），
    // 3m / 5m / 15m 采用 4 ATR 宽止损 / 2.3R TP2；往返成本超过 maxCostR 的单不开。
    patternShort: {
      slMult: 4.0, tp1R: 1.0, tp2R: 2.3, maxCostR: 0.05, tfs: ['1m', '3m', '5m', '15m'],
      byTf: { '1m': { slMult: 2.0, tp1R: 1.0, tp2R: 2.0, maxCostR: 0.08 } },
    },
    // 1h 形态开单：只顺日线趋势，止损为 ATR 的固定倍数（反转类 revSl、突破类 brkSl），TP1 与止损 1:1，TP2 2.3R
    patternH1: { revSl: 2.5, brkSl: 2.8, tp1R: 1.0, tp2R: 2.3 },
    roundMerge: 1, roundStand: { '1h': 10, '4h': 10, '1d': 10, default: 5 },
    // 地板按安静市 ATR 量级设定，避免常态下 tpAtr/slAtr 滑杆被恒定钳死
    fast: { tpAtr: 1.2, slAtr: 0.95, tpMin: 0.55, slMin: 0.4, tpMax: 3.2, slMax: 2.6 },
    stream: ['1m', '3m', '5m', '15m', '1h', '4h', '1d'],
  },
  eth: {
    id: 'eth', kind: 'perp', symbol: 'ETH_USDT', settle: 'usdt',
    name: 'ETH', title: 'ETH 永续台', sub: 'Gate.io USDT 永续 · ETH_USDT',
    digits: 2, tick: 0.01, atrFloor: 0.4, hasSession: false, ws10s: true,
    // 形态开单统计的往返成本：Gate USDT 永续吃单 0.075% × 2
    patternCost: { pct: 0.0015 },
    roundMerge: 1, roundStand: { '1h': 50, '4h': 50, '1d': 50, default: 10 },
    fast: { tpAtr: 1.2, slAtr: 0.95, pctMin: 0.00045, pctMax: 0.0016 },
    stream: ['10s', '1m', '3m', '5m', '15m', '1h', '4h', '1d'],
  },
  btc: {
    id: 'btc', kind: 'perp', symbol: 'BTC_USDT', settle: 'usdt',
    name: 'BTC', title: 'BTC 永续台', sub: 'Gate.io USDT 永续 · BTC_USDT',
    digits: 1, tick: 0.1, atrFloor: 4, hasSession: false, ws10s: true,
    patternCost: { pct: 0.0015 },
    roundMerge: 10, roundStand: { '1h': 100, '4h': 100, '1d': 100, default: 50 },
    fast: { tpAtr: 1.2, slAtr: 0.95, pctMin: 0.0004, pctMax: 0.0015 },
    stream: ['10s', '1m', '3m', '5m', '15m', '1h', '4h', '1d'],
  },
};

export function readSavedMkt() {
  try {
    const id = localStorage.getItem(MKT_KEY);
    if (id && MARKETS[id]) return id;
  } catch (e) {}
  return 'xau';
}

export const $ = (id) => document.getElementById(id);

export function mkt() { return MARKETS[state.mkt] || MARKETS.xau; }

export function streamTfs() { return mkt().stream; }

export function simKey() { return 'gold-minute-sim-' + mkt().id; }

export function isMarketOpen(ticker) {
  if (!mkt().hasSession) return true;
  return !ticker || !ticker.status || ticker.status === 'open';
}

export const state = {
  mkt: readSavedMkt(),
  reqId: 1,
  wsWanted: false,
  tf: '1m',
  limit: 360,
  paused: false,
  ticker: null,
  klines: [],
  mtf: {},
  // 各周期 K 线的请求与衔接状态，见 net/kstore.js
  barMeta: {},
  hover: -1,
  inflight: false,
  apiRetryAt: 0,
  ws: null,
  wsOk: false,
  wsMsgAt: 0,
  // 本次连接是否已收到报价推送
  tickerLive: false,
  wsDirectFailed: false,
  wsDirectRetryAt: 0,
  wsRoute: '',
  restRoute: '',
  restHost: '',
  backoff: 1000,
  reconn: 0,
  pingTimer: 0,
  barClosed: false,
  chartScale: null,
  // 价格轴倍率：大于 1 时收窄价格范围，让蜡烛变高；小于 1 时拉宽价格范围。
  chartMagnify: 1,
  priceOffset: 0,
  usidxPaneHeight: (() => {
    try {
      const n = Number(localStorage.getItem('gold-minute-usidx-pane-height'));
      return Number.isFinite(n) ? n : 62;
    } catch (e) { return 62; }
  })(),
  usidxDrag: null,
  quoteRaf: 0,
  chartRaf: 0,
  heavyAt: 0,
  viewCount: null,
  viewEnd: null,
  followLive: true,
  drag: null,
  pointer: null,
  ind: {
    boll: false, smc: false, smcSig: false, stack: false, hkld: false, fib: false, hs: false, sr: false, patSr: false, bounce: false, pull: false, trap: false, hold: false, last: false, hl: false,
    boll1: false, boll2: false, boll3: false, macd: false, rsi: false, usidx: false, vwap: false, fast: false, pattern: false, st: false, box: false, div3: false, poc: false,
  },
  usidxBars: [],
  usidxTicker: null,
  usidxReqId: 0,
  usidxInflight: false,
  usidxMeta: null,
  usidxSub: '',
  stN: 10,
  stK: 3,
  boxLen: 120,
  pocMode: 'vis',
  pocBins: 24,
  stackCollapsed: false,
  stackDraw: {
    '1m': true, '5m': true, '15m': true, '1h': true, signal: true,
  },
  fibMode: 'auto',
  fibExt: false,
  srMode: 'normal',
  patSrSource: 'all',
  patSrSide: 'both',
  manualSrText: '',
  manualSr: [],
  manualSrByMkt: {},
  bollN: 20,
  bollK: 2,
  bollStyle: {
    1: { dash: true, line: '#c9a35c', fill: '#c9a35c', fillOn: false },
    2: { dash: false, line: '#d3902f', fill: '#d3902f', fillOn: true },
    3: { dash: true, line: '#8a8fa0', fill: '#8a8fa0', fillOn: false },
  },
  rsiN: 14,
  averageKind: 'ma',
  averageTf: '1m',
  averageLines: [],
  averageVisibility: { ma: true, ema: true },
  _bmKey: '',
  _bm: null,
  _stackKey: '',
  _stack: null,
  _hkldKey: '',
  _hkld: null,
  _fibKey: '',
  _fib: null,
  _hsKey: '',
  _hs: null,
  _srKey: '',
  _sr: null,
  _patSrKey: '',
  _patSr: null,
  _smcKey: '',
  _smc: null,
  _stKey: '',
  _st: null,
  _boxKey: '',
  _box: null,
  _pocKey: '',
  _poc: null,
  _div3Key: '',
  _div3: null,
  _pbKey: '',
  _pb: null,
  _trapKey: '',
  _trap: null,
  _holdKey: '',
  _hold: null,
  _patternKey: '',
  _pattern: null,
  patternMode: 'classic',
  patternNews: null,
  patternNewsPause: false,
  newsOpen: false,
  patternPos: null,
  patternDrag: null,
  patternCollapsed: false,
  patternCostFree: false,
  patternLossPause: false,
  // KC 档的 MACD 柱过滤，原脚本默认启用
  patternKcMacd: true,
  // KC 档只顺 4 小时方向：原脚本的做法，常常几小时没有信号，默认关闭
  patternKcHtf: false,
  // 经典档止损的 ATR 倍数，键为「品种:周期」；没有记录的沿用默认倍数
  patternAtr: {},
  patternLevelsOn: false,
  _patternLevelsKey: '',
  _patternLevels: null,
  patternRangeOn: true,
  // 大周期出新信号时响一声
  patternBeep: true,
  _tfSignal: {},
  fast: [],
  fastTrade: null,
  fastLast: null,
  fastHist: [],
  fastMarks: [],
  fastCoolUntil: 0,
  fastLastEvalT: 0,
  fastReplay: false,
  fastWatch: null,
  fastBeep: true,
  fastPos: null,
  fastDrag: null,
  simDir: 1,
  simOrders: [],
  simLastClose: null,
  simAuto: false,
  simAutoParams: Object.assign({}, SIM_AUTO_DEFAULTS),
  simJudge: null,
  biasW: null,
  biasCollapsed: true,
  biasDrag: null,
  fac: {},
  facOrder: null,
  _facDrag: false,
  sigRail: true,
  showMtf: true,
  layoutId: '',
  layoutCustom: null,
  _sigEvents: null,
  _sigHover: null,
  aiOpen: false,
  aiCollapsed: false,
  aiPos: null,
  aiDrag: null,
  aiBusy: false,
  aiConfig: { url: '', key: '', model: '', reasoning: 'default', barCount: 360, relay: false, rememberKey: false },
  aiPrompts: { market: '', day: '' },
  aiByMkt: {},
  aiDrawnByMkt: {},
};

export const MIN_BARS = 12;

export const MAX_VIEW_SLOTS = 960;
