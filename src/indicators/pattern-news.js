// 新闻按标题里可解释的事件词分组，不推断黄金方向。
const MINUTE = 60000;
const AGE_LIMIT = 10 * MINUTE;
// 金十 MCP 的快讯实测晚 10 分钟以上，暂停期限往往已过。30 分钟内的高风险标题仍作提示，但不暂停信号。
const RECENT_LIMIT = 30 * MINUTE;
export const GOLD = /黄金(?!周|时段|时间|海岸|地段|机遇|机会)|金价|现货金|沪金|XAU/i;
// 预测、观点、回顾类标题只归类，不算已发生的事件。
const SPECULATIVE = /[?？]|可能|或将|或会|或对|或在|若|如果|假如|预计|预期|料将|有望|考虑|计划|拟|传闻|据传|警告|威胁|否认|不会|尚未|没有|并未|未有|担忧|担心|概率|押注|建议|呼吁|讨论|准备|避免|排除|应当|应该|认为|主张|支持|倾向|回顾|盘点|一览|汇总|前瞻|谴责|回应|未明确|不加征|不再加征/;
// 每天都有大量局部交火快讯。只有牵涉这些国家或航道时，才按高风险处理。
const MAJOR = '(?:伊朗|以色列|以军|美国|美军|北约|霍尔木兹)';
const STRIKE = '(?:发动|展开|实施|遭到?|遭受|发射|开始).{0,16}(?:空袭|袭击|打击|导弹|军事行动|地面行动|地面进攻)';
const RULES = [
  ['货币政策', /美联储|联储|FOMC|鲍威尔|央行|利率决议|降息|加息|货币政策|点阵图/i,
    /(?:美联储|FOMC)(?!主席|理事|官员|副主席).{0,16}(?:降息|加息)\d+个?基点|(?:美联储|FOMC).{0,20}利率.{0,16}(?:下调|上调|降至|升至)|(?:美联储|FOMC).{0,8}(?:下调|上调).{0,16}利率|(?:美联储|央行).{0,12}紧急(?:降息|加息|会议|注入)/i],
  ['地缘局势', /空袭|袭击|遇袭|遭袭|突袭|导弹|无人机|停火|军事|战争|开战|宣战|霍尔木兹|伊朗|以色列|乌克兰|俄罗斯|胡塞|真主党|革命卫队|黎巴嫩|制裁|北约|中东|加沙|阿曼湾|波斯湾|红海|核设施/,
    new RegExp(MAJOR + '.{0,20}' + STRIKE + '|' + STRIKE + '.{0,20}' + MAJOR +
      '|宣战|(?:军队?|部队).{0,8}入侵|停火(?:协议)?(?:正式)?(?:生效|破裂|达成)|达成(?:全面|临时)?停火|霍尔木兹海峡.{0,8}(?:关闭|封锁)|(?:关闭|封锁)霍尔木兹')],
  ['贸易政策', /关税|贸易战|贸易协[议定]|贸易谈判|出口管制|出口禁令/,
    /(?:宣布|签署|实施|加征|取消|上调).{0,20}(?:关税|出口管制|出口禁令)|关税.{0,8}(?:生效|上调至|提高至)/],
  ['金融风险', /银行(?:倒闭|挤兑|业危机|.{0,8}(?:破产|被接管))|主权(?:债务)?违约|金融危机|流动性危机/,
    /银行.{0,8}(?:倒闭|挤兑|破产|被接管)|主权(?:债务)?违约/],
  ['经济数据', /非农|CPI|PPI|PCE|ADP|PMI|通胀|初请|失业率|GDP|零售销售/i],
  ['黄金与美元', new RegExp(GOLD.source + '|美元指数|美指|DXY|美债|美国国债', 'i')],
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

// 美联储官方标题不写加息或降息。决议声明和临时流动性措施算高风险，纪要、日程和讲话只归类。
const FED_HIGH = /\bFOMC statement\b|\b(?:emergency|unscheduled|liquidity|swap lines?|additional funding|joint statement|coordinated central bank|discount rate|primary credit rate)\b/i;
const FED_ROUTINE = /\b(?:minutes|schedule|projections|proposal|comment|longer-run goals)\b/i;
const FED_RELATED = /\b(?:FOMC|open market|monetary|econom\w*|inflation|outlook|interest rates?|employment|labor)\b/i;
export function classifyFed(title, speech = false) {
  const high = !speech && FED_HIGH.test(title) && !FED_ROUTINE.test(title);
  return high || FED_RELATED.test(title) || /\bdiscount rate\b/i.test(title) ? { category: '货币政策', high } : null;
}

// 盘口重绘远快于新闻更新。每个新标题只分类一次，暂停有效期仍按每次检查的时间计算。
const classifications = new WeakMap();
export function newsRule(item) {
  if (!classifications.has(item)) {
    classifications.set(item, item.kind === 'fed' ? classifyFed(item.title, item.source === '美联储讲话') : classifyHeadline(item.title));
  }
  return classifications.get(item);
}

const PROBLEMS = {
  token: ['未配置金十 Token', '还没有填写金十数据的 MCP Token。'],
  auth: ['金十 Token 无效', '金十数据拒绝了当前 Token，可能填错或已失效。'],
  limit: ['金十请求受限', '金十数据提示请求过于频繁，稍后自动重试。'],
};
// 金十的两个来源共用一个 Token，任一来源报告的原因都适用于两者。
export function newsProblem(feed) {
  return Object.keys(PROBLEMS).find((code) => feed?.sources?.some((s) => !s.ok && s.error === code)) || '';
}

export function newsView(feed, now, pause) {
  const unknown = (label, why) => ({ label, why, checkedAt: feed?.checkedAt || 0, level: 'unknown', items: [], until: 0 });
  if (!feed) return unknown('正在读取', '正在获取新闻。');
  if (feed.failed || !feed.checkedAt || feed.checkedAt > now || now - feed.checkedAt > 150000) {
    return unknown('新闻不可用', '服务未响应或数据已经过期，新闻暂停条件不生效。');
  }
  const available = new Set(feed.sources.filter((s) => s.ok && s.at > 0 && s.at <= now &&
    now - s.at <= (s.delivery?.intervalMs || MINUTE) + 2 * MINUTE).map((s) => s.name));
  if (!available.size) {
    const [label, why] = PROBLEMS[newsProblem(feed)] || ['新闻源不可用', '暂时连不上金十数据和美联储网站。'];
    return unknown(label, why + '新闻暂停条件不生效。');
  }
  const missing = feed.sources.filter((s) => !available.has(s.name)).map((s) => s.name);
  const seen = new Set();
  const rows = [];
  for (const item of feed.items) {
    if (!available.has(item.source) || typeof item.title !== 'string' || typeof item.url !== 'string' ||
        !(item.publishedAt > 0 && item.publishedAt <= item.receivedAt && item.receivedAt <= feed.checkedAt) ||
        now - item.publishedAt > 24 * 60 * MINUTE) continue;
    const rule = newsRule(item);
    const key = item.title.toLowerCase().trim();
    if (!rule || seen.has(key)) continue;
    seen.add(key);
    rows.push({ ...item, category: rule.category, high: rule.high && now < item.publishedAt + AGE_LIMIT,
      recent: rule.high && now < item.publishedAt + RECENT_LIMIT });
  }
  rows.sort((a, b) => Number(b.high) - Number(a.high) || Number(b.recent) - Number(a.recent) || b.publishedAt - a.publishedAt);
  const hit = rows[0]?.high && rows[0];
  const recent = !hit && rows[0]?.recent && rows[0];
  const until = hit ? hit.publishedAt + AGE_LIMIT : 0;
  // 金十读不到时，美联储官方源仍可单独触发风险提示，同时要说明缺的是什么。
  const problem = PROBLEMS[newsProblem(feed)];
  const status = missing.length ? missing.join('、') + '暂不可用。' : '所有来源均可访问。';
  const age = rows.length ? Math.floor((now - rows[0].publishedAt) / MINUTE) : null;
  const label = hit ? hit.category + (pause ? ' · 暂停新信号' : ' · 高风险提示') :
    recent ? recent.category + ' · ' + age + ' 分钟前有高风险标题' :
    missing.length ? problem?.[0] || '部分来源不可用' : !rows.length ? '近一天暂无相关标题' :
    age >= 10 ? '最新相关标题为 ' + age + ' 分钟前' : '近期未命中高风险标题';
  const why = hit ? '标题命中高风险事件词，尚未核实事件。' :
    recent ? '标题命中高风险事件词，尚未核实事件。发布已超过 10 分钟，不暂停信号。' :
    (missing.length && problem?.[1] || '') + '仅按过去一天的相关标题分类，不能排除未报道的风险。';
  return { label, why: why + status, recent: !!recent, level: hit ? 'high' : missing.length ? 'unknown' : 'normal',
    checkedAt: feed.checkedAt, items: rows.slice(0, 3), until };
}
