// 仅在研究页主动检查。只读取同源公开接口，不把外部数据加入实时决策。
const LINKS = {
  gold: '/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=1m&limit=100',
  silver: '/api/v4/tradfi/symbols/XAGUSD/klines?kline_type=1m&limit=100',
  rates: '/api/research-rates',
  news: '/api/pattern-news',
};

export function closedQuotes(data, startedAt) {
  if (data.label || !Array.isArray(data.data?.list)) throw Error('行情接口不可用。');
  const asOf = Number(data.timestamp);
  const stop = Number.isFinite(asOf) && asOf > 0 ? Math.min(asOf, startedAt) : startedAt;
  const bars = new Map();
  for (const b of data.data.list) {
    const t = Number(b.t), price = Number(b.c);
    if (!Number.isSafeInteger(t) || t <= 0 || t % 60 || !Number.isFinite(price) || price <= 0) continue;
    if ((t + 60) * 1000 > stop) continue;
    if (bars.has(t) && bars.get(t) !== price) throw Error('重复分钟报价冲突。');
    bars.set(t, price);
  }
  if (!bars.size) throw Error('没有已收盘的报价。');
  const last = Math.max(...bars.keys());
  return { bars, last, price: bars.get(last) };
}

function newsSummary(feed, at) {
  if (!Array.isArray(feed?.sources) || !Array.isArray(feed?.items) ||
      !(feed.checkedAt > 0 && feed.checkedAt <= at && at - feed.checkedAt <= 150000)) return [];
  return feed.sources.map((s) => {
    const row = s.delivery;
    const issued = feed.items.filter((o) => o.source === s.name && o.publishedAt > 0 &&
      o.publishedAt <= o.receivedAt && o.receivedAt <= feed.checkedAt).map((o) => o.publishedAt);
    const ok = s.ok && s.at > 0 && s.at <= at && at - s.at <= (row?.intervalMs || 60000) + 120000;
    return { name: s.name, ok, at: s.at, latest: issued.length ? Math.max(...issued) : null,
      n: row?.n ?? 0, medianMs: row?.medianMs ?? null, p90Ms: row?.p90Ms ?? null, intervalMs: row?.intervalMs };
  });
}

export async function checkSources(request = fetch, now = Date.now) {
  const started = now();
  const entries = await Promise.all(Object.entries(LINKS).map(async ([key, url]) => {
    try {
      const response = await request(url, { cache: 'no-store', signal: AbortSignal.timeout(key === 'rates' ? 14500 : 9500) });
      if (!response.ok) throw Error();
      const value = await response.json();
      const elapsed = now() - started;
      if (key === 'gold' || key === 'silver') return [key, { ...closedQuotes(value, started), elapsed }];
      if (key === 'news') return [key, newsSummary(value, now())];
      if (!/^\d{4}-\d\d-\d\d$/.test(value.date) || ![value.two, value.ten].every(Number.isFinite) ||
          !(value.checkedAt > 0 && value.checkedAt <= now() && now() - value.checkedAt <= 3700000)) throw Error();
      return [key, value];
    } catch {
      return [key, null];
    }
  }));
  const data = Object.fromEntries(entries);
  const { gold, silver } = data;
  const matched = gold && silver ? [...gold.bars.keys()].filter((t) => silver.bars.has(t)).length : null;
  return { ...data, matched, checkedAt: now() };
}
