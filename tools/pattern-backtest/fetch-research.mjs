// 仅在显式执行时按固定截止时刻读取两个公开品种。文件与原黄金回测缓存分离。
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { writeBars } from './fetch.mjs';
import { researchBars } from './research.mjs';

const DATA = fileURLToPath(new URL('./data/', import.meta.url));
export const DAY = 86400;
export const DEFAULT_END = '2026-12-30T03:15:00Z';
export const endSecond = (value = DEFAULT_END) => {
  const end = Date.parse(value) / 1000;
  if (!Number.isSafeInteger(end) || end % 60 || end * 1000 > Date.now()) throw Error('截止时刻必须是已到达的整分钟。');
  return end;
};
export function sampleFile(symbol, end) {
  if (!['XAUUSD', 'XAGUSD'].includes(symbol) || !Number.isSafeInteger(end)) throw Error('研究品种或截止时刻无效。');
  return DATA + 'research-' + symbol + '-' + end + '.json';
}

export function normalizeMinutes(list) {
  if (!Array.isArray(list) || !list.length) throw Error('未返回分钟线。');
  const byTime = new Map();
  for (const raw of list) {
    const [t, o, h, l, c] = ['t', 'o', 'h', 'l', 'c'].map((k) => Number(raw[k]));
    if (!Number.isSafeInteger(t) || t <= 0 || t % 60 || ![o, h, l, c].every((v) => Number.isFinite(v) && v > 0) ||
        l > Math.min(o, c) || h < Math.max(o, c)) throw Error('分钟线价格或时刻无效。');
    const old = byTime.get(t);
    if (old && (old.o !== o || old.h !== h || old.l !== l || old.c !== c)) throw Error('同一分钟存在相互冲突的报价。');
    byTime.set(t, { t, o, h, l, c });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

async function page(symbol, cursor) {
  const url = 'https://api.gateio.ws/api/v4/tradfi/symbols/' + symbol +
    '/klines?kline_type=1m&limit=500&end_time=' + cursor;
  for (let retry = 0; retry < 3; retry++) {
    const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (r.status === 429 || r.status >= 500) {
      const seconds = Number(r.headers.get('retry-after'));
      if (seconds > 120) throw Error('上游要求稍后重试，保留已下载部分。');
      await pause(Math.max(8 * (retry + 1), seconds || 0) * 1000);
      continue;
    }
    if (!r.ok) throw Error('行情接口返回 HTTP ' + r.status);
    const data = await r.json();
    if (data.label) throw Error('行情状态异常，暂不合并。');
    return normalizeMinutes(data.data?.list).filter((o) => o.t < cursor);
  }
  throw Error('上游限流或暂时不可用，保留已下载部分。');
}

export async function fetchSample(symbol, from, end) {
  const file = sampleFile(symbol, end);
  const partial = file + '.part';
  if (end <= from || end - from > 130 * DAY) throw Error('独立样本超出本工具的时间范围。');
  mkdirSync(DATA, { recursive: true });
  let bars = [];
  for (const f of [partial, file]) if (existsSync(f)) {
    bars = normalizeMinutes(JSON.parse(readFileSync(f, 'utf8')));
    break;
  }
  let cursor = bars[0]?.t ?? end;
  if (cursor <= from && !existsSync(partial)) return bars;
  let pages = 0;
  try {
    while (cursor > from && pages < 380) {
      const items = await page(symbol, cursor);
      if (!items.length || !(items[0].t < cursor)) throw Error('历史翻页未前进。');
      bars = items.concat(bars);
      cursor = items[0].t;
      if (++pages % 20 === 0) {
        writeBars(partial, bars);
        console.log(symbol, pages, '页，累计', bars.length, '根，最早', new Date(cursor * 1000).toISOString());
      }
      if (cursor > from) await pause(450);
    }
  } finally {
    if (bars.length) writeBars(partial, bars);
  }
  if (cursor > from) throw Error('尚未覆盖完整区间。');
  renameSync(partial, file);
  return bars;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const end = endSecond(process.argv[2]);
  const cut = researchBars().at(-1).t + 60;
  if (cut >= end) throw Error('黄金原缓存已覆盖该时刻，请指定更晚的截止时刻。');
  for (const [symbol, from] of [['XAUUSD', cut - DAY], ['XAGUSD', cut - 90 * DAY - 600]]) {
    const bars = await fetchSample(symbol, from, end);
    console.log(symbol, bars.length, '根，最后收盘', new Date((bars.at(-1).t + 60) * 1000).toISOString());
  }
}
