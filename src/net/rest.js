import { n } from '../core/format.js';
import { LIVE_ANCHOR, mkt, state, streamTfs } from '../state.js';
import { apiSourceHeaders, bridgeApiHost, directFuturesHost } from './source.js';

// 全站请求共用一条队列：首屏要拉多个周期，同时发出会触发 Gate 限流（429），一旦触发要停 8 秒
const MAX_ACTIVE = 2;
const SPACING_MS = 250;
const FALLBACK_COOLDOWN_MS = 60000;
const BRIDGE_TIMEOUT_MS = 15000;
const waiting = [];
let active = 0;
let lastStart = 0;
let timer = 0;

let futuresDirectFallbackUntil = 0;
let bridgeFallbackUntil = 0;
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
      bridgeFallbackUntil = 0;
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
  futuresDirectFallbackUntil = 0;
  bridgeFallbackUntil = 0;
  bridgeAnnounced = false;
  state.restRoute = '';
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

function checkApiError(ok, status, data) {
  if (!ok || (data && !Array.isArray(data) && data.label)) {
    const err = new Error((data && (data.message || data.label)) || ('HTTP ' + status));
    err.apiError = true;
    throw err;
  }
  return data;
}

async function fetchDirectFutures(host, path) {
  let res;
  try {
    res = await fetch('https://' + host + path, { headers: { Accept: 'application/json' } });
  } catch (e) {
    const err = new Error(e && e.message ? e.message : '直连请求失败');
    err.fallback = true;
    throw err;
  }
  if (res.status === 429) {
    state.restRoute = 'direct';
    state.apiRetryAt = Date.now() + 8000;
    throw rateLimitError();
  }
  let data = null;
  try { data = await res.json(); }
  catch (e) {
    const err = new Error('上游返回非 JSON');
    err.fallback = true;
    throw err;
  }
  state.restRoute = 'direct';
  return checkApiError(res.ok, res.status, data);
}

async function fetchViaBridge(host, path) {
  const res = await callDirectBridge('https://' + host + path);
  if (!res || res.transportError || !res.status) {
    const err = new Error((res && res.error) || '桥接请求失败');
    err.fallback = true;
    throw err;
  }
  if (res.status === 429) {
    state.restRoute = 'bridge';
    state.apiRetryAt = Date.now() + 8000;
    throw rateLimitError();
  }
  let data = null;
  try { data = JSON.parse(res.text); }
  catch (e) {
    const err = new Error('上游返回非 JSON');
    err.fallback = true;
    throw err;
  }
  state.restRoute = 'bridge';
  return checkApiError(res.status >= 200 && res.status < 300, res.status, data);
}

async function fetchViaProxy(path) {
  const res = await fetch(path, { headers: { Accept: 'application/json', ...apiSourceHeaders() } });
  state.restRoute = 'proxy';
  if (res.status === 429) {
    state.apiRetryAt = Date.now() + 8000;
    throw rateLimitError();
  }
  let data = null;
  try { data = await res.json(); }
  catch (e) { throw new Error('上游返回非 JSON'); }
  return checkApiError(res.ok, res.status, data);
}

async function requestJson(path) {
  const now = Date.now();
  if (state.apiRetryAt && now < state.apiRetryAt) {
    const wait = Math.ceil((state.apiRetryAt - now) / 1000);
    throw rateLimitError(wait);
  }

  // 1) 永续 REST 优先由浏览器原生直连（走访问者自己的公网 IP，零服务器占用）
  if (path.startsWith('/api/v4/futures/')) {
    const host = directFuturesHost();
    if (host && now >= futuresDirectFallbackUntil) {
      try {
        return await fetchDirectFutures(host, path);
      } catch (err) {
        if (err && (err.rateLimited || err.apiError)) throw err;
        futuresDirectFallbackUntil = Date.now() + FALLBACK_COOLDOWN_MS;
      }
    }
  }

  // 2) TradFi（以及永续直连受阻时）优先走客户端免 CORS 桥接（油猴脚本 / 扩展，走客户自己 IP）
  if ((path.startsWith('/api/v4/tradfi/') || path.startsWith('/api/v4/futures/')) &&
      hasDirectBridge() && Date.now() >= bridgeFallbackUntil) {
    const host = bridgeApiHost();
    if (host) {
      try {
        return await fetchViaBridge(host, path);
      } catch (err) {
        if (err && err.rateLimited) throw err;
        if (err && !err.fallback) throw err;
        bridgeFallbackUntil = Date.now() + FALLBACK_COOLDOWN_MS;
      }
    }
  }

  // 3) 兜底：走中心服务器代理（带 Singleflight 合并与共享缓存）
  return fetchViaProxy(path);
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
  return n - 1 + count * (1 - LIVE_ANCHOR);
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
