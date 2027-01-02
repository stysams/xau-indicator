// 金十 MCP 客户端与新闻合并。模拟服务走真实 HTTP，不访问金十，也不读取本机令牌。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createNewsReader } from '../jin10-news.cjs';
import { ENDPOINT, readToken } from '../jin10-mcp.cjs';
import { newsView } from '../src/indicators/pattern-news.js';

const minute = 60000;
const start = Date.parse('2026-12-30T01:00:00Z');
let at = start;
let token = 'fixture-token';
let mode = 'normal';
let sid = 0;
const live = new Set();
const calls = [];
const stamp = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 19) + '+08:00';
const flash = (id, content, ago, extra) => ({
  id, title: '', content, time: stamp(start - ago), url: 'https://flash.jin10.com/detail/' + id, ...extra,
});
const pages = {
  '': { items: [
    flash('1', '【美联储宣布降息25个基点】金十数据12月30日讯，<b>美联储</b>公布决议。', minute),
    flash('2', '金十数据12月30日讯，现货黄金站上4500美元&#x2F;盎司。', 2 * minute),
    flash('3', '外部链接', 3 * minute, { url: 'https://jin10.com.evil.example/a' }),
    flash('4', '来自未来', -5 * minute),
    flash('5', '', minute),
    flash('6', '时间无效', 0, { time: 'unknown' }),
  ], next_cursor: 'p2', has_more: true },
  p2: { items: [flash('7', '第一句已经足够长。' + '后面是很长的正文'.repeat(30), 10 * minute)], next_cursor: 'p3', has_more: false },
};
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const session = req.headers['mcp-session-id'];
  calls.push({ method: body.method, tool: body.params?.name, args: body.params?.arguments, session });
  assert.match(req.headers.accept, /application\/json.*text\/event-stream/);
  if (req.headers.authorization !== 'Bearer fixture-token') return res.writeHead(401).end('secret upstream text');
  if (mode === 'limit') return res.writeHead(429, { 'Retry-After': '600' }).end();
  if (mode === 'down') return res.writeHead(503).end();
  const reply = (result, headers) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', ...headers });
    res.end('event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\r\n\r\n' +
      'event: message\r\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) + '\r\n\r\n');
  };
  if (body.method === 'initialize') {
    live.add('s' + ++sid);
    return reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: {} }, { 'Mcp-Session-Id': 's' + sid });
  }
  if (!live.has(session)) return res.writeHead(404).end();
  assert.equal(req.headers['mcp-protocol-version'], '2025-06-18');
  if (body.method === 'notifications/initialized') return res.writeHead(202).end();
  const { name, arguments: args } = body.params;
  let data;
  if (name === 'list_flash') {
    assert.ok(Object.keys(args).every((key) => key === 'cursor'), 'list_flash 只接受 cursor');
    data = pages[args.cursor || ''];
  } else if (name === 'search_flash') {
    if (args.keyword === '关税') return reply({ isError: true, content: [] });
    data = { items: [flash('k' + args.keyword, args.keyword + '旧闻', 48 * 60 * minute), flash('old', '黄金过期', 80 * 60 * minute)] };
  } else {
    data = { items: [{ id: '9', title: '黄金周报', introduction: '摘要', time: stamp(start - 60 * minute), url: 'https://xnews.jin10.com/details/9' }] };
  }
  const payload = { status: 200, message: 'success', data };
  reply(name === 'list_news' ? { content: [{ type: 'text', text: JSON.stringify(payload) }] } : { structuredContent: payload });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const local = 'http://127.0.0.1:' + server.address().port;
let fedMode = 'normal';
let fedCalls = 0;
const rss = (items) => '<?xml version="1.0"?><rss version="2.0"><channel>' + items.map(([title, slug, ago]) => '<item><title>' + title +
  '</title><link><![CDATA[https://www.federalreserve.gov/' + slug + ']]></link><pubDate><![CDATA[' + new Date(start - ago).toUTCString() + ']]></pubDate></item>').join('') + '</channel></rss>';
const request = (url, options) => {
  if (url.startsWith('https://www.federalreserve.gov/feeds/')) {
    fedCalls++;
    assert.equal(options.redirect, 'error');
    assert.ok(!options.headers.Authorization, '金十令牌不能发给美联储网站');
    if (fedMode === 'down') return Promise.reject(Error('中断'));
    if (fedMode === 'html') return Promise.resolve(new Response('<html>维护中</html>'));
    return Promise.resolve(new Response(url.includes('press_monetary') ? rss([['Federal Reserve issues FOMC statement', 'a.htm', 30000],
      ['Minutes of the Board&#39;s discount rate meetings', 'b.htm', 10 * 24 * 60 * minute], ['Old statement', 'c.htm', 40 * 24 * 60 * minute]])
      : rss([['Bowman, Supervision and Regulation', 'd.htm', 5 * 60 * minute]])));
  }
  assert.equal(url, ENDPOINT, '只访问固定地址');
  assert.equal(options.redirect, 'error');
  return fetch(local, options);
};
const count = (tool) => calls.filter((c) => c.tool === tool).length;
const source = (feed, name) => feed.sources.find((s) => s.name === name);
const dir = mkdtempSync(path.join(tmpdir(), 'xau-jin10-'));
try {
  const read = createNewsReader(request, () => at, () => token);
  const [feed, shared] = await Promise.all([read(), read()]);
  assert.equal(shared, feed, '并发读取共用一次请求');
  assert.equal(calls.filter((c) => c.method === 'initialize').length, 1, '并发调用共用一次握手');
  assert.equal(count('list_flash'), 2, '按 next_cursor 翻页，has_more 为假时停止');
  assert.equal(count('search_flash'), 4);
  const byId = Object.fromEntries(feed.items.map((item) => [item.id, item]));
  assert.deepEqual([byId['flash:1'].title, byId['flash:1'].text], ['美联储宣布降息25个基点', '金十数据12月30日讯，美联储公布决议。']);
  assert.deepEqual([byId['flash:2'].title, byId['flash:2'].text], ['现货黄金站上4500美元/盎司。', '']);
  assert.equal(byId['flash:3'].url, '', '非金十域名的链接不可点击');
  assert.ok(!byId['flash:4'] && !byId['flash:5'] && !byId['flash:6'] && !byId['flash:old']);
  assert.equal(byId['flash:7'].title, '第一句已经足够长。');
  assert.ok(byId['flash:k黄金'] && byId['flash:k停火'], '单个关键词失败不影响其他结果');
  assert.deepEqual([byId['article:9'].source, byId['article:9'].text], ['金十资讯', '摘要']);
  assert.ok(feed.sources.every((s) => s.ok && s.at === start && s.delivery.n === 0));
  assert.deepEqual(feed.sources.map((s) => s.name), ['金十快讯', '金十资讯', '美联储公告', '美联储讲话']);
  const fed = feed.items.filter((item) => item.kind === 'fed');
  assert.deepEqual(fed.map((item) => [item.source, item.title]), [['美联储公告', 'Federal Reserve issues FOMC statement'],
    ['美联储讲话', 'Bowman, Supervision and Regulation'], ['美联储公告', "Minutes of the Board's discount rate meetings"]], '美联储条目保留一个月');
  assert.equal(feed.items[0], fed[0], '各来源合并后统一按发布时间排列');
  assert.deepEqual(newsView(feed, at, true).items.slice(0, 2).map((item) => item.source), ['美联储公告', '金十快讯'], '风险提示使用同一份新闻');
  assert.equal(feed.nextCheckAt, start + minute);
  assert.equal(newsView(feed, at, true).level, 'high');

  at += minute - 1;
  const before = calls.length;
  assert.equal(await read(), feed);
  assert.equal(calls.length, before, '一分钟内使用缓存');
  at += 1;
  pages[''].items.unshift(flash('8', '新到快讯', -50000));
  pages[''].items.find((item) => item.id === '2').content = '现货黄金修订';
  const next = await read();
  assert.deepEqual([count('list_flash'), count('search_flash'), count('list_news')], [3, 4, 1], '连续检查只取首页，资讯五分钟一次');
  assert.deepEqual(source(next, '金十快讯').delivery, { intervalMs: minute, n: 1, medianMs: 10000, p90Ms: 10000 });
  const revised = next.items.find((item) => item.id === 'flash:2');
  assert.deepEqual([revised.title, revised.receivedAt], ['现货黄金修订', start], '修订标题保留首次接收时间');

  live.clear();
  at += minute;
  assert.ok(source(await read(), '金十快讯').ok, '会话过期后重新握手');
  assert.equal(calls.filter((c) => c.method === 'initialize').length, 2);

  mode = 'down';
  at += minute;
  const down = await read();
  assert.deepEqual([source(down, '金十快讯').ok, source(down, '金十快讯').error], [false, 'upstream']);
  assert.ok(down.items.some((item) => item.kind === 'flash'), '短时中断保留已有条目');
  at += 20 * minute;
  const expired = await read();
  assert.deepEqual([...new Set(expired.items.map((item) => item.kind))], ['fed'], '金十长时间中断后不再提供旧条目，美联储不受影响');

  mode = 'limit';
  at += minute;
  const limited = await read();
  assert.equal(source(limited, '金十快讯').error, 'limit');
  const quiet = calls.length;
  at += 5 * minute;
  const waiting = await read();
  assert.equal(calls.length, quiet, '按 Retry-After 退避');
  assert.equal(waiting.checkedAt, at);
  assert.match(newsView(waiting, at, false).why, /金十快讯、金十资讯暂不可用/, '美联储仍可提示，同时说明缺少金十');
  assert.match(newsView({ ...waiting, items: [] }, at, false).label, /请求受限/);

  mode = 'normal';
  token = 'wrong-token';
  const denied = await read();
  assert.ok(denied.sources.slice(0, 2).every((s) => s.error === 'auth'), '更换令牌后立即重试');
  assert.ok(denied.sources.slice(2).every((s) => s.ok), '金十令牌无效不影响美联储');
  assert.ok(!JSON.stringify(denied).includes('secret') && !JSON.stringify(denied).includes(token), '不回传令牌或上游原文');
  assert.match(newsView({ ...denied, items: [] }, at, false).label, /Token 无效/);
  token = '';
  const idle = calls.length;
  const none = await read();
  assert.ok(none.sources.slice(0, 2).every((s) => s.error === 'token' && !s.ok));
  assert.ok(none.items.length && none.items.every((item) => item.kind === 'fed'), '没有令牌时仍有美联储官方消息');
  assert.equal(calls.length, idle, '没有令牌时不访问金十');
  assert.match(newsView({ ...none, items: [] }, at, false).label, /未配置/);
  token = 'fixture-token';
  assert.ok((await read()).sources.every((s) => s.ok), '填好令牌后无需重启');

  // 令牌文件：记事本的 BOM、UTF-16 和多余的 .txt 都能识别。
  const file = path.join(dir, 'token'), txt = file + '.txt';
  const files = [file, txt];
  assert.equal(readToken({}, files), '');
  writeFileSync(txt, '\uFEFFBearer fixture-from-file\r\n');
  assert.equal(readToken({}, files), 'fixture-from-file');
  writeFileSync(file, Buffer.from('\uFEFFfixture-utf16\r\n', 'utf16le'));
  assert.equal(readToken({}, files), 'fixture-utf16');
  assert.equal(readToken({ JIN10_MCP_TOKEN: 'fixture-from-env' }, files), 'fixture-from-env');
  writeFileSync(file, 'two words here');
  assert.equal(readToken({}, [file]), '', '含空白的内容不是有效令牌');

  // 服务端路由，以及令牌文件不能从网页读到。
  const entry = new URL('../serve.js', import.meta.url);
  const require = createRequire(entry);
  let handler;
  vm.runInNewContext(readFileSync(entry, 'utf8'), {
    require(name) {
      if (name === 'http') return { createServer(fn) { handler = fn; return { on() {}, listen() {} }; } };
      if (name === './jin10-news.cjs') return { patternNews: async () => feed };
      if (name === './research-rates.cjs') return { researchRates: async () => ({ date: '2026-12-28' }) };
      return require(name);
    },
    __dirname: fileURLToPath(new URL('.', entry)), process: { env: {} }, Buffer, URL,
  });
  const call = (url, method = 'GET') => new Promise((resolve) => {
    let code;
    handler({ method, url, headers: {} }, { writeHead(status) { code = status; }, end(body) { resolve({ code, body }); } });
  });
  const reply = await call('/api/pattern-news');
  assert.equal(reply.code, 200);
  assert.deepEqual(JSON.parse(reply.body), feed);
  assert.equal((await call('/api/pattern-news?url=https://other.example')).code, 400);
  assert.equal((await call('/api/pattern-news', 'POST')).code, 405);
  assert.equal((await call('/api/pattern-news/other')).code, 404);
  assert.deepEqual(JSON.parse((await call('/api/research-rates')).body), { date: '2026-12-28' });
  assert.equal((await call('/api/research-rates?url=https://other.example')).code, 400);
  assert.equal((await call('/api/research-rates', 'POST')).code, 405);
  for (const url of ['/.jin10-token', '/%2ejin10-token', '/src/../.jin10-token.txt', '/.git/config', '/.gitignore', '/JIN10-~1', '/serve.js/../.jin10-token::$DATA', '/jin10-mcp.cjs']) {
    assert.equal((await call(url)).code, 403, url);
  }
  for (const url of ['/', '/src/style.css', '/src/main.js', '/src/research/snapshot.json', '/chart-trial.html', '/docs/ui-example-1.png']) {
    assert.equal((await call(url)).code, 200, url);
  }
  console.log('PASS jin10-news');
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
