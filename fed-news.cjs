'use strict';

// 美联储官方订阅源。与金十数据合并成同一份新闻，供面板、风险提示和 AI 行情分析共用。
const { readXml } = require('./public-xml.cjs');

const MAX_BYTES = 256 * 1024;
const TIMEOUT = 5000;
const FEEDS = [
  // 综合公告源大多是银行处罚和并购审批，这里只取货币政策公告。
  { name: '美联储公告', kind: 'fed', url: 'https://www.federalreserve.gov/feeds/press_monetary.xml', interval: 60000 },
  { name: '美联储讲话', kind: 'fed', url: 'https://www.federalreserve.gov/feeds/speeches_and_testimony.xml', interval: 60000 },
];

function field(item, tag) {
  const start = item.indexOf('<' + tag + '>');
  const end = item.indexOf('</' + tag + '>', start);
  if (start < 0 || end < 0) return '';
  const value = item.slice(start + tag.length + 2, end).trim();
  return value.startsWith('<![CDATA[') && value.endsWith(']]>') ? value.slice(9, -3).trim() : value;
}

// 返回原始条目，由调用方统一校验时间和链接。内容没有变化时返回空列表。
async function readFed(channel, request) {
  const res = await request(channel.url, {
    headers: { Accept: 'application/rss+xml, application/xml, text/xml', ...(channel.etag ? { 'If-None-Match': channel.etag } : {}) },
    signal: AbortSignal.timeout(TIMEOUT),
    redirect: 'error',
  });
  if (res.status === 304 && channel.etag) return [];
  const xml = await readXml(res, MAX_BYTES);
  const rows = xml.split('<item>').slice(1).map((item) => ({
    title: field(item, 'title'), time: field(item, 'pubDate'), url: field(item, 'link'),
  })).filter((row) => row.title && row.url && Date.parse(row.time) > 0);
  // 网站维护页或改版后的内容不能当成「没有新公告」。
  if (!xml.includes('</rss>') || !rows.length) throw Object.assign(Error('订阅内容无效'), { code: 'format' });
  channel.etag = res.headers.get('etag') || '';
  return rows;
}

module.exports = { FEEDS, readFed };
