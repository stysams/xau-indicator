'use strict';

// 只允许主动请求以下固定来源。不跟随重定向，不再请求条目中的原文链接。
const MINUTE = 60000;
const SOURCES = [
  { name: '美联储公告', url: 'https://www.federalreserve.gov/feeds/press_all.xml' },
  { name: '美联储讲话与证词', url: 'https://www.federalreserve.gov/feeds/speeches_and_testimony.xml' },
  { name: 'FXStreet', url: 'https://www.fxstreet.com/rss/news' },
  // 该源标示 RSS ttl 为 60 分钟，作为低频背景信息。
  { name: 'CNBC', url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', interval: 60 * MINUTE },
];
const MAX_BYTES = 256 * 1024;
const MAX_ITEMS = 30;
const STALE_MS = 15 * MINUTE;

const { readXml } = require('./public-xml.cjs');

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
function field(item, tag) {
  const start = item.indexOf('<' + tag + '>');
  if (start < 0) return '';
  const from = start + tag.length + 2;
  const end = item.indexOf('</' + tag + '>', from);
  if (end < 0 || end - from > 4096) return '';
  const value = item.slice(from, end).trim();
  const text = value.startsWith('<![CDATA[') && value.endsWith(']]>') ? value.slice(9, -3) :
    value.replace(/&(amp|quot|apos|lt|gt|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});/g, (_, name) => {
      if (name[0] !== '#') return ENTITIES[name];
      const n = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    });
  return text.replace(/\s+/g, ' ').trim();
}

// 上述 RSS 2.0 源均使用 title、link、pubDate。只读取这三个文本字段，不展开外部实体。
function parseItems(xml, spec, at) {
  const origin = new URL(spec.url).origin;
  const items = new Map();
  if (!xml.includes('<rss ') || !xml.includes('</rss>')) throw new Error('无效的订阅内容');
  for (const chunk of xml.split('<item>').slice(1)) {
    const end = chunk.indexOf('</item>');
    if (end < 0) continue;
    const item = chunk.slice(0, end);
    const title = field(item, 'title').replace(/<[^>]*>/g, '').trim();
    const publishedAt = Date.parse(field(item, 'pubDate'));
    const link = field(item, 'link');
    if (!title || title.length > 512 || link.length > 2048 || !(publishedAt > 0) || publishedAt > at) continue;
    let url;
    try { url = new URL(link); } catch { continue; }
    if (url.origin !== origin || url.protocol !== 'https:' || url.username || url.password) continue;
    url.hash = '';
    if (!items.has(url.href)) items.set(url.href, { source: spec.name, title, url: url.href, publishedAt });
  }
  if (!items.size) throw new Error('没有有效的新闻条目');
  return [...items.values()].sort((a, b) => b.publishedAt - a.publishedAt).slice(0, MAX_ITEMS);
}

// 只观察连续成功轮询时第一次出现的链接。冷启动、掉线恢复、同一链接修改标题均不计入。
function delivery(src) {
  const ordered = src.lags.slice().sort((a, b) => a - b);
  const percentile = (p) => ordered[Math.ceil(ordered.length * p) - 1] ?? null;
  return { intervalMs: src.spec.interval || MINUTE, n: ordered.length, medianMs: percentile(0.5), p90Ms: percentile(0.9) };
}

function createNewsReader(request = fetch, now = Date.now) {
  const sources = SOURCES.map((spec) => ({
    spec, ok: false, at: 0, next: 0, items: [], seen: new Map(), validators: {},
    urls: new Set(), lags: [],
  }));
  let inflight;
  let snapshot;

  async function refresh(src, start) {
    if (start < src.next) return;
    src.next = start + MINUTE;
    try {
      const res = await request(src.spec.url, {
        headers: { 'User-Agent': 'XAU-Indicator/1.0 (RSS reader)', Accept: 'application/rss+xml, application/xml, text/xml', ...src.validators },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if (res.status !== 304 || !src.items.length) {
        const xml = await readXml(res, MAX_BYTES);
        const at = now();
        const continuous = src.ok && src.at > 0 && at >= src.at && at - src.at <= (src.spec.interval || MINUTE) * 1.5;
        src.items = parseItems(xml, src.spec, at).map((item) => {
          if (continuous && !src.urls.has(item.url)) {
            src.lags.push(at - item.publishedAt);
            if (src.lags.length > 128) src.lags.shift();
          }
          src.urls.delete(item.url);
          src.urls.add(item.url);
          if (src.urls.size > 512) src.urls.delete(src.urls.keys().next().value);
          const key = item.url + '\n' + item.title;
          const receivedAt = src.seen.get(key) ?? at;
          src.seen.delete(key);
          src.seen.set(key, receivedAt);
          if (src.seen.size > 256) src.seen.delete(src.seen.keys().next().value);
          return { ...item, receivedAt };
        });
        src.validators = {};
        const etag = res.headers.get('etag');
        const modified = res.headers.get('last-modified');
        if (etag) src.validators['If-None-Match'] = etag;
        if (modified) src.validators['If-Modified-Since'] = modified;
      }
      src.at = now();
      src.ok = true;
      src.next = start + (src.spec.interval || MINUTE);
    } catch {
      // 失败时保留最近成功时间，不能把缓存新闻改标为刚刚收到。
      src.ok = false;
    }
  }

  return function read() {
    if (inflight) return inflight;
    const start = now();
    if (snapshot && sources.every((s) => start < s.next)) return Promise.resolve(snapshot);
    inflight = Promise.all(sources.map((s) => refresh(s, start))).then(() => {
      const checkedAt = now();
      snapshot = {
        checkedAt,
        // 缓存命中仍返回原定时间，客户端无需在收到旧快照后重新等满一分钟。
        nextCheckAt: Math.min(...sources.map((s) => s.next)),
        sources: sources.map((s) => ({ name: s.spec.name, ok: s.ok, at: s.at, delivery: delivery(s) })),
        items: sources.flatMap((s) => s.ok || checkedAt - s.at <= STALE_MS ? s.items : [])
          .sort((a, b) => b.publishedAt - a.publishedAt),
      };
      return snapshot;
    }).finally(() => { inflight = null; });
    return inflight;
  };
}

module.exports = { createNewsReader, patternNews: createNewsReader() };
