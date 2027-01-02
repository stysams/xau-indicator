// 行情分析的输入组织、结果核对与接口错误处理。不访问真实模型。
import assert from 'node:assert/strict';
import { normalizeAiConfig } from '../src/core/ai-analysis.js';
import { buildMarketInput, buildMarketRequest, parseMarketAnalysis, pickMarketNews } from '../src/core/ai-market.js';
import { GUIDE_MAX, PROMPTS, composePrompt, normalizeGuides } from '../src/core/ai-prompts.js';
import { askMarketModel, marketErrorText } from '../src/net/ai-market.js';
import { MARKETS } from '../src/state.js';

const nowMs = Date.UTC(2026, 11, 29, 13, 30, 30);
const SPAN = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
function series(tf, count) {
  const span = SPAN[tf];
  const start = Math.floor(nowMs / 1000 / span) * span;
  return Array.from({ length: count }, (_, i) => {
    const t = start - (count - 1 - i) * span;
    const c = 3600 + Math.sin(i / 9) * 12;
    return { t, o: c - 0.4, h: c + 1.1, l: c - 1.3, c };
  });
}
const bars = { '1m': series('1m', 361), '5m': series('5m', 361), '15m': series('15m', 361), '1h': series('1h', 101), '4h': series('4h', 61), '1d': series('1d', 21) };
const headline = (title, ageHours, extra) => ({
  title, source: '测试来源', url: 'https://example.invalid/a', publishedAt: nowMs - ageHours * 3600000, ...extra,
});
const feed = {
  sources: [{ name: '测试来源', ok: true }, { name: '失效来源', ok: false }],
  items: [
    headline('美元走弱，现货黄金上涨', 5), headline('美联储官员讨论利率前景', 2),
    headline('美元走弱，现货黄金上涨', 6), headline('足球联赛赛果', 1),
    headline('上周黄金展望', 80), headline('来自未来的美联储声明', -1),
  ],
};
const build = (patch) => buildMarketInput({
  market: MARKETS.xau, ticker: { last: 3600, open: 3595, high: 3615, low: 3585 }, bars, feed, calendar: '', barCount: 360, nowMs, ...patch,
});

const news = pickMarketNews(feed, nowMs);
assert.deepEqual(news.map((x) => x.title), ['美联储官员讨论利率前景', '美元走弱，现货黄金上涨']);
assert.equal(pickMarketNews({ items: [headline('美联储宣布降息25个基点', 1, { url: 'javascript:alert(1)' })] }, nowMs)[0].url, '');
const crowded = Array.from({ length: 25 }, (_, i) => headline('欧元区通胀数据公布 ' + i, 1 + i / 100));
const kept = pickMarketNews({ items: [...crowded, headline('油轮在霍尔木兹附近遭导弹击中', 40)] }, nowMs);
assert.equal(kept.length, 20);
const ticks = Array.from({ length: 30 }, (_, i) => headline('现货黄金短线播报 ' + i, 1 + i / 100));
const mixed = pickMarketNews({ items: [...ticks, headline('美联储官员讲话', 30), headline('伊朗局势更新', 40), headline('美国GDP公布', 50)] }, nowMs);
assert.equal(mixed.filter((x) => !x.title.includes('播报')).length, 2, '金价播报不得占满优先名额');
assert.match(kept.at(-1).title, /霍尔木兹/, '普通快讯不得挤掉地缘消息');
const fed = (title, hours, source) => headline(title, hours, { kind: 'fed', source });
const official = pickMarketNews({ items: [...crowded, fed('Minutes of the Federal Open Market Committee', 41, '美联储公告'),
  fed('Bowman, Supervision and Regulation', 1, '美联储讲话'), fed('Federal Reserve issues FOMC statement', 80, '美联储公告')] }, nowMs);
assert.deepEqual(official.filter((x) => x.source.startsWith('美联储')).map((x) => x.title), ['Minutes of the Federal Open Market Committee'], '美联储官方消息进入 AI 分析，无关讲话和 72 小时前的除外');

const input = build();
assert.deepEqual(input.sent, { '15m': 360, '5m': 360, '1m': 360 });
assert.deepEqual([...input.text.matchAll(/^\[(\w+)(?: 摘要)?\] (?:近 )?\d+ 根/gm)].map((x) => x[1]), ['1d', '4h', '1h', '15m', '5m', '1m'], '从大周期到小周期');
assert.ok(input.refs.some((r) => r.big && r.label.startsWith('4h ')), '4h 高低点参与点位核对');
const summary = input.text.split('[4h 摘要]')[1].split('[1h 摘要]')[0].trim().split('\n');
assert.equal(summary.length, 3, '大周期不发原始 K 线');
assert.ok((summary[2].match(/（/g) || []).length <= 6);
assert.equal((input.text.match(/^time,open/gm) || []).length, 3);
assert.match(input.text, /现价：3600\.00，5m ATR [\d.]+/);
assert.match(input.text, /2026-12-29 21:30，北京时间 UTC\+8/);
assert.match(input.text, /1\. 12-29 19:30 \| 测试来源 \| 美联储官员/);
assert.match(input.text, /未能读取的来源：失效来源/);
const minute = input.text.split('[1m]')[1].trim().split('\n');
assert.ok(minute.at(-1).startsWith('12-29 21:29,'), '未收盘的 21:30 不能发送');
assert.equal(minute.length, 360 + 4);
const ema4h = (n) => build({ bars: { ...bars, '4h': series('4h', 241).slice(-n) } }).text.match(/\[4h 摘要\][^]*?EMA50 ([\d.]+)/)[1];
assert.notEqual(ema4h(241), ema4h(61), 'EMA 要用上发送范围之前的历史');
assert.match(build({ feed: null }).text, /新闻服务不可用/);
assert.throws(() => build({ bars: { ...bars, '5m': [] } }), /5m/);
assert.deepEqual(build({ bars: { ...bars, '1h': null } }).missing, ['1h']);

const high = input.refs.find((r) => r.label === '15m 窗口高点').price;
const answer = {
  bias: '偏多', confidence: '高', summary: '守住 3595 偏多',
  trends: [
    { tf: '1m', dir: 'short', basis: '回落', invalid: 3603 }, { tf: 'today', dir: '偏多', basis: '低点抬高', invalid: '3,588.5' },
    { tf: '5m', dir: '看涨看跌都有', basis: '' },
  ],
  resistances: [{ price: 3625.55, strength: '强', basis: '前高' }, { price: high, zone: [high + 0.5, high - 0.5], strength: '中', basis: '窗口高点' }, { price: 3590, strength: '强' }, { price: 9999 }],
  supports: [{ price: 3595, strength: '弱', basis: '整数' }, { price: 3601 }],
  turnLong: { price: 3606, tf: '15m', note: '看向前高' }, turnShort: { price: 3594, tf: '5m', note: '看向前低' },
  news: [{ id: 2, impact: '偏多', note: '美元走弱' }, { id: 2, impact: '偏空' }, { id: 99, impact: '偏多' }],
  newsView: '一致', scenarios: [{ name: '主要情景', trigger: '站上', target: '3612', invalid: '跌破' }], risks: ['数据公布', '流动性'],
};
const plan = parseMarketAnalysis('```json\n' + JSON.stringify(answer) + '\n```', input);
assert.deepEqual(plan.trends.map((x) => [x.tf, x.dir]), [['5m', '不明确'], ['1m', '偏空'], ['15m', '不明确'], ['today', '偏多']]);
assert.equal(plan.trends[3].invalid, 3588.5);
assert.deepEqual(plan.resistances.map((x) => x.price), [Number(high.toFixed(2)), 3625.55], '由近到远，错误一侧和离谱价位不采用');
assert.deepEqual(plan.supports.map((x) => x.price), [3595]);
assert.match(plan.resistances[0].match, /高点/);
assert.ok(plan.resistances[0].zone[0] < plan.resistances[0].zone[1]);
assert.equal(plan.resistances[1].match, '', '数据里没有的点位要标明');
assert.equal(plan.notes.length, 2);
assert.deepEqual(plan.news.map((x) => [x.id, x.title, x.impact]), [[2, '美元走弱，现货黄金上涨', '偏多']]);
assert.deepEqual(plan.levels.map((x) => x.kind), ['res', 'res', 'sup', 'long', 'short']);
const marked = parseMarketAnalysis(JSON.stringify(answer), { ...input, refs: [{ price: 3595.2, label: '5m 摆动低点' }, { price: 3595, label: '4h 摆动低点', big: true }] });
assert.deepEqual([marked.supports[0].match, marked.supports[0].big], ['5m 摆动低点', '4h 摆动低点'], '小周期依据优先，另标大周期重合');
// 每个支撑压力都有区间：模型给的合理就采用，否则按 ATR 估算，且不越过现价
const zones = (row, side) => { const p = parseMarketAnalysis(JSON.stringify({ ...answer, resistances: side > 0 ? [row] : [], supports: side < 0 ? [row] : [] }), { ...input, tol: 2 }); return (side > 0 ? p.resistances : p.supports)[0]; };
assert.deepEqual([zones({ price: 3605, zone: [3606, 3604] }, 1).zone, zones({ price: 3605, zone: [3604, 3606] }, 1).zoneEst], [[3604, 3606], false]);
for (const zone of [undefined, null, [3604], [3606, 3607], [3604, 3612], [3599, 3606], [3605, 3605]]) {
  assert.deepEqual([zones({ price: 3605, zone }, 1).zone, zones({ price: 3605, zone }, 1).zoneEst], [[3604, 3606], true], String(zone));
}
assert.deepEqual(zones({ price: 3600.4 }, 1).zone, [3600, 3601.4]);
assert.deepEqual(zones({ price: 3599.6 }, -1).zone, [3598.6, 3600]);
assert.ok(plan.levels.filter((x) => ['res', 'sup'].includes(x.kind)).every((x) => x.zone[0] < x.zone[1]));
const crossed = parseMarketAnalysis(JSON.stringify({ ...answer, turnLong: { price: 3590 } }), input);
assert.equal(crossed.turnLong, null);
assert.equal(crossed.turnShort, null);
assert.throws(() => parseMarketAnalysis('抱歉，无法分析', input), /没有按要求/);
assert.throws(() => parseMarketAnalysis(JSON.stringify({ ...answer, resistances: [], supports: [] }), input), /支撑压力/);

// 三种接口的请求格式
const key = 'fixture-key';
const config = (url, reasoning) => normalizeAiConfig({ url, key, model: 'mock', reasoning });
const chat = buildMarketRequest(config('https://api.invalid/v1', 'high'), input.text, composePrompt('market'));
assert.equal(chat.url, 'https://api.invalid/v1/chat/completions');
const chatBody = JSON.parse(chat.body);
assert.equal(chatBody.reasoning_effort, 'high');
assert.equal(chatBody.temperature, undefined);
assert.match(chatBody.messages[0].content, /不可信/);
assert.match(chatBody.messages[0].content, /用 5m 定短线方向/);
assert.ok(!chat.body.includes(key));
assert.equal(JSON.parse(buildMarketRequest(config('https://api.invalid/v1/responses'), 'x', composePrompt('market')).body).store, false);
const claude = buildMarketRequest(config('https://api.anthropic.com/v1/messages'), 'x', composePrompt('market'));
assert.equal(claude.headers['x-api-key'], key);
assert.equal(claude.headers.Authorization, undefined);

const reply = (status, body) => async () => ({ status, ok: status < 300, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const cfg = config('https://api.invalid/v1', 'high');
assert.equal((await askMarketModel(cfg, 'x', reply(200, { choices: [{ message: { content: 'ok' } }] }))).text, 'ok');
assert.equal((await askMarketModel(cfg, 'x', reply(200, 'data: {"choices":[{"delta":{"content":"a"}}]}\ndata: {"choices":[{"delta":{"content":"b"}}]}\ndata: [DONE]'))).text, 'ab');
let calls = 0;
const downgraded = await askMarketModel(cfg, 'x', async (req) => {
  calls++;
  return JSON.parse(req.body).reasoning_effort ? reply(400, { error: { message: 'Unsupported parameter: reasoning_effort' } })() :
    reply(200, { choices: [{ message: { content: 'ok' } }] })();
});
assert.deepEqual([calls, downgraded.downgraded], [2, true]);
for (const [status, body, expected] of [
  [401, { error: { message: 'bad ' + key } }, /密钥/], [500, 'oops', /暂时不可用/],
  [200, '<!doctype html>', /网页/], [200, { choices: [{ finish_reason: 'length', message: { content: '{' } }] }, /输出上限/],
  [200, { choices: [{ message: { content: '' } }] }, /没有正文/],
]) {
  calls = 0;
  await assert.rejects(askMarketModel(cfg, 'x', (req) => { calls++; return reply(status, body)(req); }), (error) => {
    assert.match(marketErrorText(error), expected);
    assert.ok(!marketErrorText(error).includes(key));
    return true;
  });
  assert.equal(calls, 1, '其他失败不得自动重试');
}
// 可编辑的提示词：固定部分始终保留，与默认相同或为空都算默认
for (const kind of ['market', 'day']) {
  assert.equal(composePrompt(kind, ''), PROMPTS[kind].guide + '\n\n' + PROMPTS[kind].rules);
  assert.equal(composePrompt(kind, '只看趋势'), '只看趋势\n\n' + PROMPTS[kind].rules);
  assert.match(PROMPTS[kind].rules, /不可信[^]*只输出一个 JSON 对象/);
}
assert.deepEqual(normalizeGuides({ market: ' ' + PROMPTS.market.guide.replaceAll('\n', '\r\n') + '\n', day: 'x'.repeat(GUIDE_MAX + 5) }), { market: '', day: 'x'.repeat(GUIDE_MAX) });
assert.deepEqual(normalizeGuides(null), { market: '', day: '' });
let system;
await askMarketModel(cfg, 'x', async (req) => { system = JSON.parse(req.body).messages[0].content; return reply(200, { choices: [{ message: { content: 'ok' } }] })(); }, { kind: 'day', guide: '我的要求' });
assert.equal(system, '我的要求\n\n' + PROMPTS.day.rules);
console.log('PASS ai-market');
