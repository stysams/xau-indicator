// 临时 Chrome 配置 + 本地 Responses 模拟服务，不读取用户密钥，也不连接真实模型。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep, startServer } from './_lib/cdp.mjs';

const output = { index: 1, category: '货币政策', risk: '中', channel: '利率预期', uncertainty: '市场反应尚不明确' };
const key = 'fixture-only-not-a-real-secret';
const answer = JSON.stringify(output);
const requests = [];
let cors = true, failure = 0;
const model = createServer(async (req, res) => {
  if (cors) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Cache-Control');
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Max-Age', '0');
  }
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw), origin: req.headers.origin });
  if (failure) {
    return res.writeHead(failure, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      error: { code: failure === 401 ? 'invalid_api_key' : 'unsupported_parameter',
        param: failure === 401 ? null : 'text.format', message: 'do-not-echo-' + key },
    }));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  const event = (type, data) => 'event: ' + type + '\r\ndata: ' + JSON.stringify({ type, ...data }) + '\r\n\r\n';
  res.write(event('response.output_text.delta', { delta: answer.slice(0, 27) }));
  await sleep(15);
  res.write(event('response.output_text.delta', { delta: answer.slice(27) }));
  res.end(event('response.completed', { response: { status: 'completed', output: [] } }));
});
const prefix = join(tmpdir(), 'xau-news-ai-');
const userDataDir = await mkdtemp(prefix);
let server, page;
try {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const base = 'http://127.0.0.1:' + model.address().port;
  server = await startServer(18653);
  const route = server.origin + '/api/pattern-news/interpret';
  assert.equal((await fetch(route)).status, 405);
  for (const origin of [undefined, 'https://other.invalid']) {
    const headers = { 'Content-Type': 'application/json', 'X-News-Analysis': '1' };
    if (origin) headers.Origin = origin;
    assert.equal((await fetch(route, { method: 'POST', headers, body: '{}' })).status, 403);
  }
  page = await openPage({ url: server.origin + '/gold-minute.html', debugPort: 19759, userDataDir });
  const run = page.evalExpr;
  const click = (id) => run('document.getElementById(' + JSON.stringify(id) + ').click();true');
  const change = (id, value) => run(`(() => {
    const el = document.getElementById('${id}');
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', {bubbles: true}));
    return true;
  })()`);
  const invoke = async () => {
    await click('patNewsAi');
    for (let i = 0; i < 80; i++) {
      if (await run('!document.getElementById("patNewsAi").disabled')) return run('document.getElementById("patNewsAiResult").textContent');
      await sleep(60);
    }
    assert.fail('页面解读没有结束');
  };
  const apply = () => run('document.querySelector(".pat-news-ai-config button").click();true');
  await run(`(async () => {
    const { state } = await import('./src/state.js');
    const { renderPatternPanel } = await import('./src/ui/pattern-float.js');
    state.ind.pattern = true;
    const now = Date.now();
    Object.assign(state, { paused:true, mkt:'xau', tf:'1m', patternMode:'enhanced', patternNews: {
      checkedAt: now, sources: [{ name:'fixture', ok:true, at:now }],
      items: [{ title:'Federal Reserve comments on interest rates', source:'fixture', url:'https://example.invalid/private',
        publishedAt:now-10000, receivedAt:now-2000 }],
    }});
    renderPatternPanel(state.klines, state.ticker);
    document.getElementById('btnPatternNews').click();
    document.getElementById('patNewsOptions').open = true;
    return true;
  })()`);
  assert.match(await run('document.getElementById("patNewsList").textContent'), /第 1 条.*Federal Reserve/);
  assert.match(await invoke(), /请先完成/);
  await change('patNewsAiUrl', base + '/v1');
  await change('patNewsAiModel', 'mock-responses');
  await change('patNewsAiKey', key);
  await apply();
  assert.match(await invoke(), /AI 解读.*第 1 条.*货币政策.*市场反应尚不明确/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/v1/responses');
  assert.equal(requests[0].auth, 'Bearer ' + key);
  assert.equal(requests[0].origin, server.origin);
  assert.equal(requests[0].body.store, false);
  assert.equal(requests[0].body.text.format.strict, true);
  assert.equal(JSON.parse(requests[0].body.input[0].content[0].text)[0].title,
    await run('document.querySelector("#patNewsList a").textContent'));
  assert.ok(!JSON.stringify(requests[0].body).includes('private'));
  failure = 400;
  assert.match(await invoke(), /HTTP 400.*Responses 兼容模式/);
  assert.equal(requests.length, 2, '拒绝结构化输出时须由用户手动切换，不能追加模型请求');
  assert.equal(await run('document.querySelector(".pat-news-ai-config").open'), true);
  failure = 0;
  cors = false;
  assert.match(await invoke(), /跨域/);
  const before = requests.length;
  assert.equal(await run('document.getElementById("patNewsAiRelay").checked'), false);
  await click('patNewsAiRelay');
  await change('patNewsAiApi', 'compatible');
  await apply();
  assert.match(await invoke(), /AI 解读.*货币政策/);
  assert.equal(requests.length, before + 1);
  const sent = requests.at(-1);
  assert.equal(sent.origin, undefined);
  assert.equal(sent.auth, 'Bearer ' + key);
  assert.equal(sent.url, '/v1/responses');
  assert.equal(sent.body.text, undefined);
  assert.equal(sent.body.max_output_tokens, undefined);
  failure = 401;
  const invalid = await invoke();
  assert.match(invalid, /HTTP 401.*密钥/);
  assert.ok(!invalid.includes(key));
  assert.ok(await run('!JSON.stringify(localStorage).includes(' + JSON.stringify(key) + ')'));
  await page.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, mobile: true, deviceScaleFactor: 1 });
  await sleep(150);
  assert.ok(await run('["patternBox", "patNewsDetails"].every(id=>{ const el=document.getElementById(id);return el.scrollWidth<=el.clientWidth; })'));
  console.log('PASS pattern-news-ai-browser');
} finally {
  page?.close();
  server?.proc.kill();
  model.closeAllConnections();
  model.close();
  await sleep(500);
  if (userDataDir.startsWith(prefix) && userDataDir.length > prefix.length) {
    await rm(userDataDir, { force:true, recursive:true, maxRetries:5, retryDelay:250 });
  }
}
