'use strict';

const { readXml } = require('./public-xml.cjs');
const ROOT = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=';
const marketDay = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/New_York',
});
const field = (xml, name) => xml.match(new RegExp('<d:' + name + '(?:\\s[^>]*)?>([^<]*)</d:' + name + '>'))?.[1]?.trim();

// NEW_DATE 是观察日，不是发布或到达时刻。仅提供日度背景，绝不回填到分钟线。
function parseRates(xml, today) {
  const rows = [];
  for (const hit of xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/g)) {
    const date = field(hit[1], 'NEW_DATE')?.split('T')[0];
    if (!/^\d{4}-\d\d-\d\d$/.test(date || '') || date > today ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) continue;
    const two = field(hit[1], 'BC_2YEAR'), ten = field(hit[1], 'BC_10YEAR');
    if (![two, ten].every((v) => /^-?\d+(?:\.\d+)?$/.test(v || '') && Number.isFinite(Number(v)))) continue;
    rows.push({ date, two: Number(two), ten: Number(ten) });
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
}

function createRatesReader(request = fetch, now = Date.now) {
  let cache = null, until = 0, inflight;
  async function load() {
    const today = marketDay.format(now());
    const year = Number(today.slice(0, 4));
    for (const y of [year, year - 1]) {
      const response = await request(ROOT + y, {
        signal: AbortSignal.timeout(6500), redirect: 'error',
        headers: { Accept: 'application/xml, text/xml', 'User-Agent': 'XAU-Indicator/1.0' },
      });
      const xml = await readXml(response, 1024 * 1024);
      const value = parseRates(xml, today);
      if (value) return { ...value, checkedAt: now() };
      // 年初首个交易日尚未发布时，才回看上一年。
      if (today.slice(5, 7) !== '01' || !xml.includes('<feed')) break;
    }
    throw Error('未取得有效的日度利率。');
  }
  return function read() {
    if (inflight) return inflight;
    if (now() < until) return cache ? Promise.resolve(cache) : Promise.reject(Error('等待重新读取日度利率。'));
    inflight = load().then((data) => {
      cache = data;
      until = data.checkedAt + 3600000;
      return data;
    }, (error) => {
      cache = null;
      until = now() + 60000;
      throw error;
    }).finally(() => { inflight = null; });
    return inflight;
  };
}
module.exports = { parseRates, createRatesReader, researchRates: createRatesReader() };
