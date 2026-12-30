// RSS 只有标题。只按可解释的事件词分组，不推断黄金方向，不把观点或预测当成已发生的事件。
const MINUTE = 60000;
const AGE_LIMIT = 10 * MINUTE;
const SPECULATIVE = /\?|\b(?:may|might|could|would|if|rumo[u]?rs?|reportedly|plans?|consider\w*|threat\w*|expect\w*|forecast\w*|warn\w*|denies|unlikely|possible|fears?|no|not|avoids?)\b/i;
const RULES = [
  ['货币政策', /\b(?:fed|fomc|federal reserve|central bank|interest rates?|powell|monetary policy)\b/i,
    /\b(?:emergency|unscheduled|unexpected|surprise)\b.*\b(?:rate cut|rate hike|cuts? rates|raises? rates|meeting|liquidity)\b|\b(?:fed|fomc|federal reserve)\b.*\b(?:cuts|raises|hikes|lowers)\b.*\brates?\b/i],
  ['地缘局势', /\b(?:military|air ?strikes?|invasion|invades|missiles?|ceasefire|hormuz|war|troops|iran|israel|ukraine|russia|sanctions?)\b/i,
    /\b(?:launch(?:es|ed)?|conducts?|begins?|carries out)\b.{0,48}\b(?:air ?strikes?|missile attacks?|invasion|military operation)\b|\b(?:ceasefire (?:collapses|takes effect|agreed)|declares war|invades|hormuz (?:closed|blocked))\b/i],
  ['贸易政策', /\b(?:tariffs?|trade war|export ban|trade deal)\b/i,
    /\b(?:imposes|enacts|lifts|signs|announces)\b.{0,48}\b(?:tariffs?|export ban)\b/i],
  ['金融风险', /\b(?:banking crisis|bank failure|bank fails|bank run|bankruptcy|sovereign default|bank collaps\w*|financial crisis|liquidity crisis)\b/i,
    /\b(?:bank collapses|bank fails|sovereign default|bank run)\b/i],
  ['经济数据', /\b(?:nonfarm|payrolls?|cpi|inflation|jobless claims|employment situation|pce|gdp)\b/i],
  ['黄金与美元', /\b(?:gold|xau\/?usd|dxy|dollar index|us dollar|treasury yields?|bullion)\b/i],
];

export function classifyHeadline(title) {
  let primary;
  for (const [category, match, trigger] of RULES) {
    if (!match.test(title)) continue;
    if (trigger?.test(title) && !SPECULATIVE.test(title)) return { category, high: true };
    primary ||= category;
  }
  return primary ? { category: primary, high: false } : null;
}

// 盘口重绘远快于 RSS 更新。每个新标题只分类一次，暂停有效期仍按每次检查的时间计算。
const classifications = new WeakMap();
export function newsView(feed, now, pause) {
  const unknown = (label, why) => ({ label, why, checkedAt: feed?.checkedAt || 0, level: 'unknown', items: [], until: 0 });
  if (!feed) return unknown('正在读取', '正在获取公开新闻订阅。');
  if (feed.failed || !feed.checkedAt || feed.checkedAt > now || now - feed.checkedAt > 150000) {
    return unknown('新闻不可用', '服务未响应或数据已经过期，新闻暂停条件不生效。');
  }
  const available = new Set(feed.sources.filter((s) => s.ok && s.at > 0 && s.at <= now &&
    now - s.at <= (s.name === 'CNBC' ? 62 : 3) * MINUTE).map((s) => s.name));
  if (!available.size) return unknown('新闻源不可用', '没有可用的新闻源，仍执行原有增强档规则。');
  const missing = feed.sources.filter((s) => !available.has(s.name)).map((s) => s.name);
  const seen = new Set();
  const rows = [];
  for (const item of feed.items) {
    if (!available.has(item.source) || typeof item.title !== 'string' || typeof item.url !== 'string' ||
        !(item.publishedAt > 0 && item.publishedAt <= item.receivedAt && item.receivedAt <= feed.checkedAt) ||
        now - item.publishedAt > 24 * 60 * MINUTE) continue;
    if (!classifications.has(item)) classifications.set(item, classifyHeadline(item.title));
    const rule = classifications.get(item);
    const key = item.title.toLowerCase().trim();
    if (!rule || seen.has(key)) continue;
    seen.add(key);
    rows.push({ ...item, category: rule.category, high: rule.high && now < item.publishedAt + AGE_LIMIT });
  }
  rows.sort((a, b) => Number(b.high) - Number(a.high) || b.publishedAt - a.publishedAt);
  const hit = rows[0]?.high && rows[0];
  const until = hit ? hit.publishedAt + AGE_LIMIT : 0;
  const status = missing.length ? missing.join('、') + '暂不可用。' : '订阅源均可访问。';
  const age = rows.length ? Math.floor((now - rows[0].publishedAt) / MINUTE) : null;
  const label = hit ? hit.category + (pause ? ' · 暂停新信号' : ' · 高风险提示') :
    missing.length ? '部分来源不可用' : !rows.length ? '近一天暂无相关标题' :
    age >= 10 ? '最新相关标题为 ' + age + ' 分钟前' : '近期未命中高风险标题';
  const why = hit ? '标题命中高风险事件词，尚未核实事件。' : '仅按过去一天的相关标题分类，不能排除未报道的风险。';
  return { label, why: why + status, level: hit ? 'high' : missing.length ? 'unknown' : 'normal',
    checkedAt: feed.checkedAt, items: rows.slice(0, 3), until };
}
