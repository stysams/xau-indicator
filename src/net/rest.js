import { n } from '../core/format.js';
import { liveAnchor, mkt, state, streamTfs } from '../state.js';
import { failureSummary, resetRoutes, routeFailed, routeWorked, usableRoutes } from './routes.js';
import { apiRoutes } from './source.js';

// 全站请求共用一条队列：首屏要拉多个周期，同时发出会触发 Gate 限流（429），一旦触发要停 8 秒
const MAX_ACTIVE = 2;
const SPACING_MS = 250;
const DIRECT_TIMEOUT_MS = 6000;
// 等这么久还没回应，就当作域名被拦，同时试下一条线路
const PATIENCE_MS = 5000;
const BRIDGE_TIMEOUT_MS = 8000;
const PROXY_TIMEOUT_MS = 20000;
const BODY_TIMEOUT_MS = 15000;
const waiting = [];
let active = 0;
let lastStart = 0;
let timer = 0;

let bridgeAnnounced = false;
let bridgeSeq = 0;
const bridgePending = new Map();

function initBridgeListener() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
    const msg = ev.data;
    if (msg.type === 'GATE_DIRECT_READY') {
      bridgeAnnounced = true;
      return;
    }
    if (msg.type === 'GATE_DIRECT_RES' && msg.id && bridgePending.has(msg.id)) {
      const entry = bridgePending.get(msg.id);
      bridgePending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg);
    }
  });
  try {
    if (typeof window.postMessage === 'function') {
      window.postMessage({ type: 'GATE_DIRECT_PING' }, '*');
    }
  } catch (_) {}
}
initBridgeListener();

export function hasDirectBridge() {
  if (typeof globalThis.__gateDirectFetch === 'function') return true;
  if (bridgeAnnounced) return true;
  return !!(
    typeof document !== 'undefined' &&
    document.documentElement &&
    document.documentElement.dataset &&
    document.documentElement.dataset.gateDirect === '1'
  );
}

export function resetRestRoutes() {
  resetRoutes();
  bridgeAnnounced = false;
  state.restRoute = '';
  state.restHost = '';
}

function callDirectBridge(url) {
  if (typeof globalThis.__gateDirectFetch === 'function') {
    return Promise.resolve(globalThis.__gateDirectFetch(url));
  }
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || typeof window.postMessage !== 'function') {
      reject(new Error('bridge unavailable'));
      return;
    }
    const id = 'gd-' + (++bridgeSeq) + '-' + Date.now();
    const t = setTimeout(() => {
      bridgePending.delete(id);
      resolve({ status: 0, text: '', transportError: true, error: 'timeout' });
    }, BRIDGE_TIMEOUT_MS);
    bridgePending.set(id, { resolve, timer: t });
    window.postMessage({ type: 'GATE_DIRECT_REQ', id, url }, '*');
  });
}

function pump() {
  while (waiting.length && waiting[0].isStale && waiting[0].isStale()) {
    waiting.shift().cancel();
  }
  if (timer || active >= MAX_ACTIVE || !waiting.length) return;
  const wait = lastStart + SPACING_MS - Date.now();
  if (wait > 0) {
    timer = setTimeout(() => { timer = 0; pump(); }, wait);
    return;
  }
  const item = waiting.shift();
  active += 1;
  lastStart = Date.now();
  item.start();
  pump();
}

export async function getJson(path, opts) {
  const isStale = opts && typeof opts.isStale === 'function' ? opts.isStale : null;
  if (isStale && isStale()) return null;
  const started = await new Promise((resolve) => {
    waiting.push({
      isStale,
      start: () => resolve(true),
      cancel: () => resolve(false),
    });
    pump();
  });
  if (!started) return null;
  try {
    if (isStale && isStale()) return null;
    return await requestJson(path);
  } finally {
    active -= 1;
    pump();
  }
}

function rateLimitError(waitSec) {
  const err = new Error(waitSec ? ('接口限流，' + waitSec + ' 秒后重试') : '接口限流，请 8 秒后重试');
  err.rateLimited = true;
  return err;
}

// 换一条线路再试的错误：连不上、超时、被拦成网页、上游 5xx
function lineError(reason) {
  const err = new Error(reason);
  err.fallback = true;
  return err;
}

const BLOCKED_STATUS = [403, 407, 451];

function readBody(status, text) {
  if (status === 429) {
    state.apiRetryAt = Date.now() + 8000;
    throw rateLimitError();
  }
  let data;
  try { data = JSON.parse(text); }
  catch (e) { throw lineError(status === 200 ? '返回网站验证页' : '返回非行情内容（HTTP ' + status + '）'); }
  const label = data && !Array.isArray(data) && data.label;
  // UPSTREAM 是本地服务连不上上游；INVALID_API_HOST 是旧版本地服务还不认识这个域名
  if (label === 'UPSTREAM' || label === 'INVALID_API_HOST') {
    const why = String(data.message || '');
    throw lineError(/非 JSON/.test(why) ? '返回网站验证页' : /超时|TIMEDOUT/.test(why) ? '连接超时' : label === 'UPSTREAM' ? '连接失败' : '需重启本地服务后才能使用');
  }
  if (BLOCKED_STATUS.includes(status)) throw lineError('拒绝访问（HTTP ' + status + '）');
  if (status >= 500) {
    // 域名是通的，只是这次出错：换一条试，但不停用它
    const err = lineError('服务器出错（HTTP ' + status + '）');
    err.reachable = true;
    throw err;
  }
  if (status < 200 || status >= 300 || label) {
    const err = new Error((data && (data.message || data.label)) || ('HTTP ' + status));
    err.apiError = true;
    throw err;
  }
  return data;
}

// 被拦的域名常常既不成功也不报错，必须自己限时，否则会一直占着请求队列
async function fetchText(url, headers, headMs, cancel) {
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  cancel.addEventListener('abort', stop);
  let t = setTimeout(stop, headMs);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: ctl.signal });
    clearTimeout(t);
    t = setTimeout(stop, BODY_TIMEOUT_MS);
    return { status: res.status, text: await res.text() };
  } catch (e) {
    throw lineError(ctl.signal.aborted ? '连接超时' : '连接失败');
  } finally {
    clearTimeout(t);
    cancel.removeEventListener('abort', stop);
  }
}

async function requestVia(route, path, cancel) {
  if (route.kind === 'direct') {
    return fetchText('https://' + route.host + path, {}, DIRECT_TIMEOUT_MS, cancel);
  }
  if (route.kind === 'bridge') {
    const res = await callDirectBridge('https://' + route.host + path);
    if (!res || res.transportError || !res.status) throw lineError(res && res.error === 'timeout' ? '连接超时' : '连接失败');
    return res;
  }
  return fetchText(path, route.host ? { 'X-Gate-API-Host': route.host } : {}, PROXY_TIMEOUT_MS, cancel);
}

// 按顺序试每条线路：连不上立刻换下一条；迟迟没回应就同时试下一条，谁先通用谁。
// 接口本身的报错和限流不换线
function raceRoutes(routes, path) {
  return new Promise((resolve, reject) => {
    const cancel = new AbortController();
    const waiting = new Set();
    let next = 0;
    let timer = 0;
    let settled = false;
    let lastReason = '';
    const finish = (fn, value) => {
      settled = true;
      clearTimeout(timer);
      cancel.abort();
      fn(value);
    };
    const startNext = () => {
      clearTimeout(timer);
      if (next >= routes.length) {
        if (!waiting.size) finish(resolve, { reason: lastReason });
        return;
      }
      const index = next++;
      const route = routes[index];
      waiting.add(index);
      timer = setTimeout(startNext, PATIENCE_MS);
      requestVia(route, path, cancel.signal).then((res) => {
        if (settled) return;
        const data = readBody(res.status, res.text);
        routeWorked(route);
        // 排在前面却还没回应的线路先绕开，后面的请求不用再等它
        waiting.forEach((i) => { if (i < index) routeFailed(routes[i], '响应过慢'); });
        state.restRoute = route.kind;
        state.restHost = route.host;
        finish(resolve, { data });
      }).catch((err) => {
        if (settled) return;
        waiting.delete(index);
        if (!err.fallback) { finish(reject, err); return; }
        lastReason = route.label + ' ' + err.message;
        if (!err.reachable) routeFailed(route, err.message);
        startNext();
      });
    };
    startNext();
  });
}

async function requestJson(path) {
  const now = Date.now();
  if (state.apiRetryAt && now < state.apiRetryAt) {
    throw rateLimitError(Math.ceil((state.apiRetryAt - now) / 1000));
  }
  const routes = apiRoutes(path, hasDirectBridge());
  const usable = usableRoutes(routes, now);
  const out = usable.length ? await raceRoutes(usable, path) : {};
  if ('data' in out) return out.data;
  const err = new Error('所有行情域名都连不上。' + (failureSummary(routes) || out.reason));
  err.allBlocked = true;
  throw err;
}

export function parseTicker(raw) {
  if (mkt().kind === 'perp') {
    const d = (Array.isArray(raw) ? raw[0] : raw) || {};
    const last = n(d.last);
    const chgAmt = n(d.change_price);
    const prev = last != null && chgAmt != null ? last - chgAmt : null;
    return {
      last: last,
      bid: n(d.highest_bid),
      ask: n(d.lowest_ask),
      high: n(d.high_24h),
      low: n(d.low_24h),
      chg: n(d.change_percentage),
      chgAmt: chgAmt,
      open: prev,
      prev: prev,
      status: 'open',
      closeTime: n(d.funding_next_apply) || 0,
      openTime: 0,
      settle: (mkt().settle || 'usdt').toUpperCase(),
      category: 'USDT 永续',
      funding: n(d.funding_rate),
      mark: n(d.mark_price),
    };
  }
  const d = (raw && raw.data) || {};
  return {
    last: n(d.last_price),
    bid: n(d.bid_price),
    ask: n(d.ask_price),
    high: n(d.highest_price),
    low: n(d.lowest_price),
    chg: n(d.price_change),
    chgAmt: n(d.price_change_amount),
    open: n(d.today_open_price),
    prev: n(d.last_today_close_price),
    status: d.status || '',
    closeTime: n(d.close_time) || 0,
    openTime: n(d.open_time) || 0,
    settle: d.settlement_currency || '',
    category: d.category_name || '',
    funding: null,
    mark: null,
  };
}

export function parseKlines(raw) {
  const list = Array.isArray(raw) ? raw : ((((raw || {}).data) || {}).list || []);
  return list.map((k) => ({
    t: n(k.t), o: n(k.o), h: n(k.h), l: n(k.l), c: n(k.c),
    v: n(k.v != null ? k.v : (k.volume != null ? k.volume : k.amount)),  })).filter((k) => k.t && k.c != null).sort((a, b) => a.t - b.t);
}

export function klineUrl(tf, limit) {
  const m = mkt();
  if (m.kind === 'perp') {
    return '/api/v4/futures/' + m.settle + '/candlesticks?contract=' + encodeURIComponent(m.symbol) +
      '&interval=' + encodeURIComponent(tf) + '&limit=' + encodeURIComponent(limit);
  }
  return '/api/v4/tradfi/symbols/' + m.symbol + '/klines?kline_type=' + encodeURIComponent(tf) +
    '&limit=' + encodeURIComponent(limit);
}

export function mergeLive(klines, last) {
  if (!klines.length || last == null) return klines;
  const out = klines.slice();
  const cur = Object.assign({}, out[out.length - 1]);
  cur.c = last;
  cur.h = Math.max(cur.h, last);
  cur.l = Math.min(cur.l, last);
  out[out.length - 1] = cur;
  return out;
}

export function barsForChart() {
  if (state.tf === '10s') return state.klines;
  if (state.wsOk && streamTfs().indexOf(state.tf) >= 0) return state.klines;
  return mergeLive(state.klines, state.ticker && state.ticker.last);
}

export function liveEndFor(n, count) {
  if (!n || !count) return count || 0;
  return n - 1 + count * (1 - liveAnchor());
}

export function isLiveFollow(end, n, count) {
  return Math.abs(end - liveEndFor(n, count)) <= Math.max(0.75, count * 0.02);
}

export function parseStreamName(name) {
  const raw = String(name || '');
  const known = ['10s', '1m', '3m', '5m', '15m', '30m', '1h', '4h', '8h', '1d', '7d'];
  for (let i = 0; i < known.length; i++) {
    const iv = known[i];
    if (raw.startsWith(iv + '_')) return { interval: iv, symbol: raw.slice(iv.length + 1) };
  }
  return { interval: '', symbol: raw };
}

export function rowSymbol(row) {
  return (row && (row.symbol || row.contract || row.s)) || '';
}

export function upsertBar(list, bar, maxLen) {
  const src = list || [];
  if (!src.length) return [bar];
  const last = src[src.length - 1];
  if (bar.t > last.t) {
    const next = src.concat([bar]);
    if (next.length > maxLen) return next.slice(next.length - maxLen);
    return next;
  }
  if (bar.t === last.t) {
    const next = src.slice();
    next[next.length - 1] = bar;
    return next;
  }
  const next = src.slice();
  for (let i = next.length - 1; i >= 0; i--) {
    if (next[i].t === bar.t) {
      next[i] = bar;
      break;
    }
    if (next[i].t < bar.t) break;
  }
  return next;
}
