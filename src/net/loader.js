import { barsForChart, getJson, klineUrl, parseKlines, parseTicker, tickerUrl, upsertBar } from './rest.js';
import { H1_DAILY_MIN } from '../indicators/pattern-h1.js';
import { $, FAST_LIMIT, MTF_LIMIT, mkt, state } from '../state.js';
import { applyTickBar, replayFastHistory } from '../trade/fast.js';
import { banner, render, renderHeavy, renderQuote, scheduleChart } from '../view/panels.js';
import { renderFastPanel } from '../view/trade-overlay.js';

const mainKey = () => state.tf + ':' + state.limit;

export async function loadMain() {
  if (state.inflight) return;
  state.inflight = true;
  const reqId = state.reqId;
  const key = mainKey();
  try {
    const [tk, kl] = await Promise.all([
      getJson(tickerUrl()),
      getJson(klineUrl(state.tf, state.limit)),
    ]);
    if (reqId !== state.reqId) return;
    // 请求途中换了周期或根数，这份 K 线已不对应当前选择，丢弃后在 finally 里重拉
    if (key !== mainKey()) return;
    const snap = parseTicker(tk);
    state.ticker = Object.assign({}, state.ticker || {}, snap);
    state.klines = parseKlines(kl);
    state.chartScale = null;
    if (state.tf === '10s') {
      state.klines.forEach((bar) => {
        state.fast = upsertBar(state.fast, bar, FAST_LIMIT);
      });
    }
    if (state.tf === '10s' && state.ticker.last != null) applyTickBar(state.ticker.last);
    banner('', false);
    render();
    if (!state.fastReplay && state.fast.length >= 40) {
      replayFastHistory();
      if (state.fastReplay) {
        renderFastPanel();
        scheduleChart();
      }
    }
  } catch (e) {
    if (reqId !== state.reqId || key !== mainKey()) return;
    const file = location.protocol === 'file:';
    banner(
      file
        ? '不能用文件方式打开。请在本目录运行 node serve.js，再访问 http://127.0.0.1:8787'
        : ('行情读取失败：' + (e && e.message ? e.message : e)),
      true
    );
    $('chartEmpty').textContent = state.tf === '10s' ? '没有拉到 10 秒 K 线' : '没有拉到 K 线';
    $('chartEmpty').style.display = 'grid';
  } finally {
    if (reqId === state.reqId) {
      state.inflight = false;
      if (key !== mainKey()) loadMain();
    }
  }
}

export async function loadSession() {
  const reqId = state.reqId;
  try {
    const tk = await getJson(tickerUrl());
    if (reqId !== state.reqId) return;
    const snap = parseTicker(tk);
    const t = Object.assign({}, state.ticker || {});
    t.status = snap.status;
    t.closeTime = snap.closeTime;
    t.openTime = snap.openTime;
    t.prev = snap.prev;
    t.settle = snap.settle;
    t.category = snap.category;
    t.funding = snap.funding;
    t.mark = snap.mark;
    if (!state.wsOk) {
      t.last = snap.last;
      t.bid = snap.bid;
      t.ask = snap.ask;
      t.high = snap.high;
      t.low = snap.low;
      t.chg = snap.chg;
      t.chgAmt = snap.chgAmt;
      t.open = snap.open;
    }
    state.ticker = t;
    renderQuote();
  } catch (e) { /* 实时通道仍可用 */ }
}

export async function loadOneMtf(tf) {
  const reqId = state.reqId;
  try {
    const kl = await getJson(klineUrl(tf, MTF_LIMIT));
    if (reqId !== state.reqId) return false;
    const bars = parseKlines(kl);
    if (bars && bars.length) {
      state.mtf[tf] = bars;
      return true;
    }
  } catch (e) { /* 该周期稍后由推送补 */ }
  return false;
}

// 1 小时形态信号要用 1h 和日线。请求失败或被限流时，等限流解除（getJson 退避 8 秒）后补拉，不必等下一轮 45 秒。
// 推送会先塞进一两根，所以按根数而不是有无来判断
function refillH1(reqId) {
  const lack = () => ['1h', '1d'].filter((tf) => (state.mtf[tf] || []).length < H1_DAILY_MIN);
  if (!mkt().patternH1 || !lack().length) return;
  setTimeout(() => {
    if (reqId !== state.reqId || state.paused) return;
    Promise.all(lack().map((tf) => loadOneMtf(tf))).then(() => scheduleChart());
  }, 9000);
}

export async function loadMtf() {
  const reqId = state.reqId;
  try {
    // 4h / 1d 要等第一批全部回来再发：实测提前发日线，首屏容易触发接口限流
    await Promise.all(['1m', '5m', '15m', '1h'].map(loadOneMtf));
    if (reqId !== state.reqId) return;
    scheduleChart();
    if (!state.fastReplay && state.fast.length >= 40) {
      replayFastHistory();
      if (state.fastReplay) scheduleChart();
    }
    renderHeavy(barsForChart());
    await Promise.all(['4h', '1d'].map(loadOneMtf));
    if (reqId !== state.reqId) return;
    refillH1(reqId);
    scheduleChart();
    renderHeavy(barsForChart());
  } catch (e) { /* 主图仍可用 */ }
}
