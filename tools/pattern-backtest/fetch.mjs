// 拉取 Gate.io 历史 K 线到本地缓存，供 run.mjs 回测。
//   node tools/pattern-backtest/fetch.mjs                 # 默认集合
//   node tools/pattern-backtest/fetch.mjs xau 1m 30000    # 单个品种周期
//   node tools/pattern-backtest/fetch.mjs xau 1m 90000 2026-06-01   # 从指定时间（UTC）往前补更早的历史
// 新数据与已有缓存按时间合并，反复执行可以逐步积累比接口上限更长的历史。
// 3m / 15m 不单独拉取：TradFi 这两个周期不支持 end_time 翻页，回测时由 1m / 5m 合成。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = process.env.GATE_API_HOST || 'api.gateio.ws';
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const SPAN = { '1m': 60, '5m': 300, '1h': 3600 };
const PERP = { eth: 'ETH_USDT', btc: 'BTC_USDT' };
const DEFAULT_SETS = [
  ['xau', '1m', 30000], ['xau', '5m', 12000], ['xau', '1h', 20000],
  ['eth', '1m', 10000], ['eth', '5m', 10000],
  ['btc', '1m', 10000], ['btc', '5m', 10000],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => Number(v);

async function getJson(url) {
  const res = await fetch(url);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('上游返回非 JSON：' + url + ' · ' + text.slice(0, 120));
  }
}

async function page(mkt, tf, end) {
  if (mkt === 'xau') {
    const j = await getJson(`https://${HOST}/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=${tf}&limit=500&end_time=${end}`);
    return ((j.data && j.data.list) || []).map((k) => ({ t: num(k.t), o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c) }));
  }
  const from = end - SPAN[tf] * 1000;
  const j = await getJson(`https://${HOST}/api/v4/futures/usdt/candlesticks?contract=${PERP[mkt]}&interval=${tf}&from=${from}&to=${end}`);
  return (Array.isArray(j) ? j : []).map((k) => ({ t: num(k.t), o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c) }));
}

// 分块写临时文件再改名：部分磁盘拒绝单次写入 20MB 以上，直接写会先清空原缓存再报错
export function writeBars(file, bars) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, '[');
    for (let i = 0; i < bars.length; i += 20000) {
      fs.writeSync(fd, (i ? ',' : '') + JSON.stringify(bars.slice(i, i + 20000)).slice(1, -1));
    }
    fs.writeSync(fd, ']');
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

// 限流（TOO_MANY_REQUESTS）时响应里没有 K 线，看起来像空页；退避重试，连续多次为空才当作历史到头，否则会悄悄截断
async function pageWithRetry(mkt, tf, end) {
  for (let i = 0; i < 5; i++) {
    const list = await page(mkt, tf, end);
    if (list.length) return list;
    await sleep(1000 * (i + 1));
  }
  return [];
}

export async function fetchSet(mkt, tf, want, endSec) {
  if (!SPAN[tf]) throw new Error('只拉取 1m / 5m / 1h，其它周期由回测合成');
  if (mkt !== 'xau' && !PERP[mkt]) throw new Error('未知品种 ' + mkt);
  const file = path.join(DATA_DIR, `${mkt}-${tf}.json`);
  const map = new Map();
  if (fs.existsSync(file)) {
    for (const k of JSON.parse(fs.readFileSync(file, 'utf8'))) map.set(k.t, k);
  }
  const before = map.size;
  let end = Number.isFinite(endSec) ? Math.floor(endSec) : Math.floor(Date.now() / 1000);
  let fetched = 0;
  for (let guard = 0; fetched < want && guard < 1200; guard++) {
    const list = await pageWithRetry(mkt, tf, end);
    if (!list.length) break;
    let minT = Infinity;
    for (const k of list) {
      if (![k.t, k.o, k.h, k.l, k.c].every(Number.isFinite)) continue;
      map.set(k.t, k);
      if (k.t < minT) minT = k.t;
    }
    fetched += list.length;
    if (!(minT < end)) break;
    end = minT - 1;
    await sleep(120);
  }
  const nowS = Date.now() / 1000;
  const bars = [...map.values()].filter((k) => k.t + SPAN[tf] <= nowS).sort((a, b) => a.t - b.t);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  writeBars(file, bars);
  const iso = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
  console.log(`${mkt} ${tf}: ${bars.length} 根（新增 ${bars.length - before}）${bars.length ? iso(bars[0].t) + ' → ' + iso(bars.at(-1).t) + ' UTC' : ''}`);
  return bars;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mkt, tf, want, until] = process.argv.slice(2);
  const endSec = until ? Date.parse(until) / 1000 : undefined;
  if (until && !Number.isFinite(endSec)) throw new Error('截止时间无法识别：' + until);
  const sets = mkt ? [[mkt, tf || '1m', Number(want) || 10000]] : DEFAULT_SETS;
  for (const [m, t, w] of sets) {
    try {
      await fetchSet(m, t, w, endSec);
    } catch (e) {
      console.error(`${m} ${t}: ${e.message}`);
      process.exitCode = 1;
    }
  }
}
