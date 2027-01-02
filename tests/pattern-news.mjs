import assert from 'node:assert/strict';
import { classifyHeadline, newsView } from '../src/indicators/pattern-news.js';
import { state } from '../src/state.js';
import { syncPatternNews } from '../src/net/pattern-news.js';

const now = Date.now();
const headline = '以色列对伊朗发动空袭';
assert.equal(classifyHeadline(headline).high, true);
for (const title of ['美联储宣布降息25个基点', '美联储将联邦基金利率目标区间下调25个基点至3.25%-3.50%', '伊朗宣布关闭霍尔木兹海峡',
  '停火协议正式生效', '特朗普签署行政令，对进口钢铁加征50%关税', '美国一家地区银行倒闭']) {
  assert.equal(classifyHeadline(title)?.high, true, title);
}
for (const title of ['美联储可能在6月降息25个基点', '据CME美联储观察：美联储1月降息25个基点的概率为16%', '美联储维持利率不变',
  '美联储理事沃勒：支持降息25个基点', '伊朗警告将关闭霍尔木兹海峡', '特朗普威胁对欧盟加征关税', '俄罗斯对乌克兰发动无人机袭击',
  '科威特外交部：强烈谴责伊朗发动袭击', '美国总统特朗普未明确对加拿大加征关税的生效日期。', '加拿大总理回应美加征汽车关税：毫无正当理由',
  '一油轮在阿曼湾遇袭', '美国12月季调后非农就业人口增加5万人', '现货黄金突破4500美元/盎司']) {
  assert.equal(classifyHeadline(title)?.high, false, title);
}
assert.equal(classifyHeadline('美联储官员讲话之际，美国宣布对多国加征关税').category, '贸易政策', '高风险分类优先');
for (const title of ['足球联赛战报', '黄金周出行人数创新高', '海上封锁是推动港口繁荣发展的黄金机遇']) assert.equal(classifyHeadline(title), null, title);
const at = now - 9 * 60000;
const item = { source: '金十快讯', url: 'https://flash.jin10.com/detail/1', title: headline, publishedAt: at, receivedAt: now - 500 };
const source = { name: item.source, at: now, ok: true };
const feed = { sources: [source], checkedAt: now, items: [item, item, { ...item, title: '美联储宣布降息25个基点', publishedAt: now + 1 }] };
const risk = newsView(feed, now, true);
assert.equal(risk.level, 'high');
assert.equal(risk.items.length, 1, '去重并排除尚未发布的消息');
assert.equal(risk.until, now + 60000, '依据发布时间，不能从收到标题时重新计算十分钟');
assert.equal(newsView(feed, now + 60000, true).until, 0, '发布已满十分钟');
const late = { ...feed, items: [{ ...item, publishedAt: now - 11 * 60000 }, { ...item, title: '现货黄金短线走高', publishedAt: now - 60000 }] };
const delayed = newsView(late, now, true);
assert.deepEqual([delayed.level, delayed.until, delayed.recent], ['normal', 0, true], '晚到的高风险标题只提示，不暂停');
assert.match(delayed.label, /地缘局势 · 11 分钟前/);
assert.equal(newsView({ ...late, items: [{ ...item, publishedAt: now - 31 * 60000 }] }, now, true).recent, false);
assert.equal(newsView(feed, now + 160000, true).level, 'unknown');
assert.equal(newsView({ ...feed, sources: [{ ...source, ok: false }] }, now, true).until, 0);
assert.match(newsView({ ...feed, sources: [source, { name: '金十资讯', ok: false }] }, now, false).why, /金十资讯/);
const article = { name: '金十资讯', at: now - 6 * 60000, ok: true, delivery: { intervalMs: 300000 } };
assert.equal(newsView({ ...feed, sources: [source, article] }, now, false).level, 'high');
assert.doesNotMatch(newsView({ ...feed, sources: [source, article] }, now, false).why, /不可用/, '五分钟一次的来源不算过期');
assert.equal(newsView({ ...feed, items: [{ ...item, receivedAt: now + 1 }] }, now, true).items.length, 0);
assert.equal(newsView(null, now, true).level, 'unknown');

let calls = 0;
globalThis.fetch = async (url) => {
  assert.equal(url, '/api/pattern-news');
  calls++;
  return { ok: true, json: async () => feed };
};
state.mkt = 'xau';
state.tf = '1m';
state.ind.pattern = true;
state.patternMode = 'classic';
await syncPatternNews();
assert.equal(calls, 0);
state.patternMode = 'enhanced';
state.paused = true;
await syncPatternNews();
assert.equal(calls, 0);
state.paused = false;
const pending = syncPatternNews();
state.tf = '5m';
syncPatternNews();
await pending;
assert.equal(state.patternNews, null, '切换图表后忽略在途数据');
state.tf = '1m';
await Promise.all([syncPatternNews(), syncPatternNews()]);
await syncPatternNews();
assert.equal(calls, 2, '同一轮行情只请求一次');
assert.equal(state.patternNews, feed);
assert.equal(state.patternNewsPause, false);
console.log('PASS pattern-news');
