'use strict';

// 金十快讯、金十资讯和美联储官方源合并成一份新闻。只由页面按需触发，结果在内存里合并去重，不落盘。
const { createJin10Client, readToken } = require('./jin10-mcp.cjs');
const { FEEDS, readFed } = require('./fed-news.cjs');

const MINUTE = 60000;
const TIMEOUT = 8000;
const AGE_MS = 72 * 60 * MINUTE;
// 美联储一周往往只有几条公告和讲话，保留一个月。风险提示和 AI 分析另有各自的时限。
const FED_AGE_MS = 30 * 24 * 60 * MINUTE;
const maxAge = (kind) => kind === 'fed' ? FED_AGE_MS : AGE_MS;
const STALE_MS = 15 * MINUTE;
const LIMIT_WAIT = 5 * MINUTE;
const MAX_PAGES = 3;
// 与黄金相关的条目和普通条目分开计数，避免快讯高峰把它们挤掉。
const KEEP = 200;
const TOPIC = /黄金|金价|现货金|美联储|鲍威尔|停火|空袭|关税|非农|通胀/;
// 快讯列表每页只有 20 条，覆盖不到一小时。启动或中断后按关键词补近几天的背景。
const BACKFILL = ['黄金', '美联储', '停火', '关税'];
const CHANNELS = [
  { name: '金十快讯', kind: 'flash', tool: 'list_flash', interval: MINUTE },
  { name: '金十资讯', kind: 'article', tool: 'list_news', interval: 5 * MINUTE },
];

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
function plain(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?>|<\/p>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|quot|apos|lt|gt|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (raw, name) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()];
      const n = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/\s+/g, ' ').trim();
}

// 快讯大多没有独立标题：先取开头【】里的文字，没有时短讯整条作标题，长文取第一句。
function headline(rawTitle, rawBody) {
  const body = plain(rawBody).replace(/^金十数据\d{1,2}月\d{1,2}日讯[，,：:\s]*/, '');
  let title = plain(rawTitle);
  let text = body;
  if (!title) {
    const mark = body.match(/^【([^】]{2,160})】\s*/);
    title = mark ? mark[1] : body.length <= 120 ? body : body.split(/(?<=[。！？；])/)[0];
    if (mark) text = body.slice(mark[0].length);
  }
  title = title.slice(0, 160).trim();
  return { title, text: text === title ? '' : text.slice(0, 600) };
}

function sourceUrl(value, kind) {
  try {
    const url = new URL(value);
    const own = kind === 'fed' ? url.hostname === 'www.federalreserve.gov' :
      url.hostname === 'jin10.com' || url.hostname.endsWith('.jin10.com');
    return own && url.protocol === 'https:' && !url.username && !url.password && !url.port ? url.href : '';
  } catch {
    return '';
  }
}

function parseItem(raw, channel, at) {
  const time = Date.parse(raw?.time);
  // 本机时钟偏慢时，刚发布的快讯会显得来自未来。两分钟以内按刚收到处理。
  if (!(time > 0) || time > at + 2 * MINUTE || at - time > maxAge(channel.kind)) return null;
  const { title, text } = headline(raw.title, raw.content ?? raw.introduction);
  if (!title) return null;
  const url = sourceUrl(raw.url, channel.kind);
  return {
    id: channel.kind + ':' + (raw.id || url || raw.time + title), kind: channel.kind, source: channel.name,
    title, text, url, publishedAt: Math.min(time, at), receivedAt: at,
  };
}

// 只统计连续检查中新出现的条目。冷启动和中断恢复时的历史条目不计入时差。
function delivery(channel) {
  const ordered = channel.lags.slice().sort((a, b) => a - b);
  const percentile = (p) => ordered[Math.ceil(ordered.length * p) - 1] ?? null;
  return { intervalMs: channel.interval, n: ordered.length, medianMs: percentile(0.5), p90Ms: percentile(0.9) };
}

function createNewsReader(request = fetch, now = Date.now, getToken = readToken) {
  const client = createJin10Client(request);
  const channels = [...CHANNELS, ...FEEDS].map((spec) => ({ ...spec, ok: false, at: 0, next: 0, error: '', lags: [] }));
  const jin10 = channels.filter((c) => c.tool);
  const store = new Map();
  let inflight;
  let snapshot;

  function merge(rows, channel, lags) {
    const at = now();
    let valid = 0;
    for (const raw of rows) {
      const item = parseItem(raw, channel, at);
      if (!item) continue;
      valid++;
      const old = store.get(item.id);
      if (old) {
        // 修订标题后仍保留最初的发布时间和接收时间。
        if (old.title !== item.title || old.text !== item.text) store.set(item.id, { ...old, title: item.title, text: item.text });
        continue;
      }
      store.set(item.id, item);
      if (lags) {
        lags.push(at - item.publishedAt);
        if (lags.length > 128) lags.shift();
      }
    }
    return valid;
  }

  function prune(at) {
    const count = {};
    for (const item of [...store.values()].sort((a, b) => b.publishedAt - a.publishedAt)) {
      const group = item.kind + TOPIC.test(item.title);
      count[group] = (count[group] || 0) + 1;
      if (count[group] > KEEP || at - item.publishedAt > maxAge(item.kind)) store.delete(item.id);
    }
  }

  async function refresh(channel, start, signal) {
    if (start < channel.next) return;
    const continuous = channel.ok && start >= channel.at && start - channel.at <= channel.interval * 1.5;
    const known = (raw) => store.has(parseItem(raw, channel, now())?.id);
    const list = async (cursor) => {
      const data = await client.call(channel.tool, cursor ? { cursor } : {}, signal);
      if (!Array.isArray(data?.items)) throw Object.assign(Error(), { code: 'format' });
      return data;
    };
    channel.next = start + MINUTE;
    try {
      if (channel.kind === 'fed') {
        // 公告不是每天都有，没有新条目也属正常。
        merge(await readFed(channel, request), channel, continuous && channel.lags);
        Object.assign(channel, { at: now(), ok: true, error: '', next: start + channel.interval });
        return;
      }
      let page = await list();
      let overlap = page.items.some(known);
      if (!merge(page.items, channel, continuous && channel.lags)) throw Object.assign(Error(), { code: 'format' });
      channel.at = now();
      channel.ok = true;
      channel.error = '';
      channel.next = start + channel.interval;
      if (channel.kind !== 'flash') return;
      // 首页已经取到。后续翻页和关键词补充失败时，不影响来源状态。
      const more = async () => {
        for (let i = 1; i < MAX_PAGES && !overlap; i++) {
          const cursor = page.has_more && (page.next_cursor ?? page.next_offset);
          if (!cursor) return;
          page = await list(String(cursor));
          overlap = page.items.some(known);
          merge(page.items, channel, continuous && channel.lags);
        }
      };
      const search = async (keyword) => {
        const data = await client.call('search_flash', { keyword }, signal);
        if (Array.isArray(data?.items)) merge(data.items, channel);
      };
      await Promise.allSettled([more(), ...(continuous ? [] : BACKFILL.map(search))]);
    } catch (error) {
      channel.ok = false;
      channel.error = ['auth', 'limit', 'format'].includes(error?.code) ? error.code : 'upstream';
      if (error?.code === 'auth') channel.next = start + LIMIT_WAIT;
      if (error?.code === 'limit') channel.next = start + Math.min(60 * MINUTE, Math.max(LIMIT_WAIT, error.retryMs || 0));
    }
  }

  function build() {
    const checkedAt = now();
    prune(checkedAt);
    const usable = new Set(channels.filter((c) => c.ok || (c.at && checkedAt - c.at <= STALE_MS)).map((c) => c.name));
    return {
      checkedAt,
      // 限流退避期间页面仍按分钟检查本机，方便更换令牌后及时恢复。
      nextCheckAt: Math.min(checkedAt + MINUTE, ...channels.map((c) => c.next)),
      sources: channels.map((c) => ({ name: c.name, ok: c.ok, at: c.at, error: c.error, delivery: delivery(c) })),
      items: [...store.values()].filter((item) => usable.has(item.source)).sort((a, b) => b.publishedAt - a.publishedAt),
    };
  }

  return function read() {
    if (inflight) return inflight;
    const start = now();
    const token = getToken();
    if (client.setToken(token)) {
      snapshot = null;
      for (const channel of jin10) Object.assign(channel, { ok: false, next: 0, error: '' });
    }
    if (snapshot && start >= snapshot.checkedAt && start < snapshot.nextCheckAt) return Promise.resolve(snapshot);
    // 没有令牌时不访问金十，美联储官方源照常读取。
    if (!token) for (const channel of jin10) Object.assign(channel, { ok: false, next: start + MINUTE, error: 'token' });
    const signal = AbortSignal.timeout(TIMEOUT);
    inflight = Promise.all(channels.map((channel) => refresh(channel, start, signal)))
      .then(() => (snapshot = build()))
      .finally(() => { inflight = null; });
    return inflight;
  };
}

module.exports = { createNewsReader, patternNews: createNewsReader() };
