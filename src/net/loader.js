import { AVERAGE_TFS } from '../indicators/moving-average.js';
import { kcNeedsHtf, signalDepth, signalTfs } from '../indicators/pattern-tf.js';
import { KC_HTF } from '../indicators/pattern-kc.js';
import { mtfLadder } from '../judge/votes.js';
import { deriveTicker, mergeTicker } from './derive.js';
import { barsReady, ensureBars } from './kstore.js';
import { barsForChart, upsertBar } from './rest.js';
import { $, FAST_LIMIT, mkt, state } from '../state.js';
import { applyTickBar, replayFastHistory } from '../trade/fast.js';
import { openLogTfs } from '../ui/pattern-log.js';
import { banner, render, renderHeavy, renderQuote, scheduleChart } from '../view/panels.js';
import { renderFastPanel } from '../view/trade-overlay.js';

// 首次加载超过这个时间还没数据，先给出切换域名的入口，不等所有线路试完
const SLOW_HINT_MS = 5000;

const mainKey = () => state.tf + ':' + state.limit;

// 报价栏的时段、昨收、日内高低等全部由已加载的 K 线推导，不请求报价接口
export function syncTicker(nowMs) {
  const derived = deriveTicker(mkt(), { main: state.klines, mtf: state.mtf, tf: state.tf }, nowMs || Date.now());
  state.ticker = mergeTicker(state.ticker, derived, state.wsOk && state.tickerLive);
}

// 主图 K 线是否需要请求接口。10 秒线历史只在切换时拉一次，之后由推送或报价续上
export function mainNeedsFetch() {
  return !state.wsOk || (state.tf !== '10s' && !barsReady(state.tf, state.limit));
}

export async function loadMain(force) {
  if (state.inflight) return;
  state.inflight = true;
  const reqId = state.reqId;
  const key = mainKey();
  const slowHint = setTimeout(() => {
    if (reqId === state.reqId && !state.klines.length) banner('行情域名响应慢，正在自动尝试其它线路…', true, true);
  }, SLOW_HINT_MS);
  try {
    const bars = await ensureBars(state.tf, state.limit, force === true);
    if (reqId !== state.reqId) return;
    // 请求途中换了周期或根数，这份 K 线已不对应当前选择，丢弃后在 finally 里重拉
    if (key !== mainKey()) return;
    state.klines = bars.slice(-state.limit);
    syncTicker();
    state.chartScale = null;
    if (state.tf === '10s') {
      state.klines.forEach((bar) => {
        state.fast = upsertBar(state.fast, bar, FAST_LIMIT);
      });
    }
    if (state.tf === '10s' && state.ticker && state.ticker.last != null) applyTickBar(state.ticker.last);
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
      true,
      !file
    );
    $('chartEmpty').textContent = state.tf === '10s' ? '没有拉到 10 秒 K 线' : '没有拉到 K 线';
    $('chartEmpty').style.display = 'grid';
  } finally {
    clearTimeout(slowHint);
    if (reqId === state.reqId) {
      state.inflight = false;
      if (key !== mainKey()) loadMain();
    }
  }
}

// 当前页面用得到的周期。4 小时、3 分只有大周期对照、均线选了、形态面板要列信号、KC 档要用或有未结束的点位记录才需要
export function neededTfs() {
  const need = new Set(['1m', '5m', '15m', '1h', '1d']);
  mtfLadder(state.tf).forEach((x) => { if (x.id !== '10s') need.add(x.id); });
  (state.averageLines || []).forEach((line) => need.add(line.tf));
  openLogTfs().forEach((tf) => need.add(tf));
  signalTfs().forEach((tf) => need.add(tf));
  if (kcNeedsHtf()) need.add(KC_HTF);
  return AVERAGE_TFS.filter((tf) => need.has(tf));
}

async function loadOneMtf(tf, force) {
  try {
    const bars = await ensureBars(tf, signalDepth(tf), force);
    return !!(bars && bars.length);
  } catch (e) { /* 该周期由下一轮检查补拉 */ }
  return false;
}

// 只请求缺历史或推送断过档的周期；全部衔接时不发请求，可以频繁调用
export async function loadMtf(force) {
  const all = force === true;
  const reqId = state.reqId;
  const lack = neededTfs().filter((tf) => all || !barsReady(tf, signalDepth(tf)));
  if (!lack.length) return;
  // 4h / 1d 要等第一批全部回来再发：实测提前发日线，首屏容易触发接口限流
  const slow = lack.filter((tf) => tf === '4h' || tf === '1d');
  const quick = lack.filter((tf) => slow.indexOf(tf) < 0);
  try {
    for (const batch of [quick, slow]) {
      if (!batch.length) continue;
      await Promise.all(batch.map((tf) => loadOneMtf(tf, all)));
      if (reqId !== state.reqId) return;
      syncTicker();
      renderQuote();
      scheduleChart();
      if (!state.fastReplay && state.fast.length >= 40) {
        replayFastHistory();
        if (state.fastReplay) scheduleChart();
      }
      renderHeavy(barsForChart());
    }
  } catch (e) { /* 主图仍可用 */ }
}
