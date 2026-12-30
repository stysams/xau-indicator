// 临时 Chrome 配置 + 本地模拟模型，走完「分析、标到图上、刷新、转发」全流程。不读取用户密钥，也不连接真实模型。
// 设置 SHOT_DIR 时另存截图，供人工检查布局。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep, startServer } from './_lib/cdp.mjs';

const key = 'fixture-only-not-a-real-secret';
const requests = [];
let cors = true, failure = 0, delay = 0;
function analysis(prompt) {
  const last = Number(prompt.match(/现价：([\d.]+)/)[1]);
  const at = (d) => Number((last + d).toFixed(2));
  return {
    bias: '偏多', confidence: '中', summary: '今日低点逐步抬高，守住 ' + at(-4) + ' 则偏多看待。',
    trends: [
      { tf: 'today', dir: '偏多', basis: '15m 低点依次抬高，价格位于区间上半部', invalid: at(-9) },
      { tf: '15m', dir: '偏多', basis: '收盘保持在 EMA50 上方', invalid: at(-9) },
      { tf: '5m', dir: '震荡', basis: '高低点交错，暂无方向', invalid: null },
      { tf: '1m', dir: '偏空', basis: '短线回落，动能减弱', invalid: at(2) },
    ],
    resistances: [{ price: at(5), strength: '中', basis: '5m 摆动高点 <img src=x onerror=alert(1)>' }, { price: at(9), zone: [at(8.4), at(9.6)], strength: '强', basis: '15m 前高' }],
    supports: [{ price: at(-4), strength: '强', basis: '15m 摆动低点' }, { price: at(-9), strength: '中', basis: '今日低点' }],
    turnLong: { price: at(5.5), tf: '5m', note: '站上后看向上方前高' }, turnShort: { price: at(-4.5), tf: '15m', note: '跌破后看向今日低点' },
    news: [{ id: 1, impact: '中性', note: '利率预期暂无变化' }], newsView: '消息面与价格结构没有明显矛盾。',
    scenarios: [{ name: '主要情景', trigger: '回踩支撑后收回', target: '第一压力位', invalid: '15m 收盘跌破转空价' }, { name: '备选情景', trigger: '跌破转空价', target: '第二支撑位', invalid: '重新站回' }],
    risks: ['重要数据公布 & \u0007<b>\ud83d', '假期流动性偏低'],
  };
}
let dayFailure = 0, oldRelay = false;
const isDay = (body) => body.messages[0].content.includes('"ideas": [{');
function dayAnalysis(prompt) {
  const last = Number(prompt.match(/现价：([\d.]+)/)[1]);
  const at = (d) => Number((last + d).toFixed(2));
  return {
    dir: '偏多', confidence: '中', summary: '日线与 4h 震荡，1h 偏多，等回踩。', reason: '', watch: '美盘数据公布前后',
    ideas: [
      { side: '做空', rank: '备选', zone: [at(6), at(7)], confirm: '15m 冲高后收回区间下方', invalid: at(9), targets: [at(1)], basis: '4h 摆动高点' },
      { side: '做多', rank: '首选', zone: [at(-5), at(-4)], confirm: '15m 收盘站回区间上沿 <b>', invalid: at(-7), targets: [at(2), at(5)], basis: '1h 摆动低点' },
    ],
  };
}
const model = createServer(async (req, res) => {
  if (cors) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*, Authorization');
  }
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  requests.push({ url: req.url, auth: req.headers.authorization, origin: req.headers.origin, body });
  if (delay) await sleep(delay);
  if (dayFailure && isDay(body)) return res.writeHead(dayFailure).end('{}');
  if (failure) return res.writeHead(failure, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'do-not-echo-' + key } }));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify((isDay(body) && !oldRelay ? dayAnalysis : analysis)(body.messages[1].content)) } }] }));
});

const prefix = join(tmpdir(), 'xau-ai-panel-');
const userDataDir = await mkdtemp(prefix);
let server, page;
try {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const base = 'http://127.0.0.1:' + model.address().port;
  server = await startServer(18671);
  const route = server.origin + '/api/ai/analyze';
  assert.equal((await fetch(route)).status, 405);
  for (const origin of [undefined, 'https://other.invalid']) {
    const headers = { 'Content-Type': 'application/json', 'X-AI-Analysis': '1' };
    if (origin) headers.Origin = origin;
    assert.equal((await fetch(route, { method: 'POST', headers, body: '{}' })).status, 403);
  }
  page = await openPage({ url: server.origin + '/gold-minute.html', debugPort: 19771, userDataDir });
  const run = page.evalExpr;
  const click = (selector) => run('document.querySelector(' + JSON.stringify(selector) + ').click();true');
  const text = (id) => run('document.getElementById("' + id + '").textContent');
  const change = (id, value) => run(`(() => { const el = document.getElementById('${id}'); el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const shot = async (name) => {
    if (!process.env.SHOT_DIR) return;
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(process.env.SHOT_DIR, name + '.png'), Buffer.from(data, 'base64'));
  };
  // 固定行情，避免依赖外部接口。
  const seed = () => run(`(async () => {
    const { state } = await import('./src/state.js');
    const SPAN = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
    const make = (tf, count) => { const span = SPAN[tf], start = Math.floor(Date.now() / 1000 / span) * span;
      return Array.from({ length: count }, (_, i) => { const c = 3600 + Math.sin(i / 14) * 9 + i * 0.01;
        const wide = tf === '1d' ? 20 : 0; return { t: start - (count - 1 - i) * span, o: c - 0.5, h: c + 1.2 + wide, l: c - 1.4 - wide, c }; }); };
    window.__goldTest.applyKlines(make('1m', 360), '1m');
    for (const tf of Object.keys(SPAN)) { state.mtf[tf] = make(tf, 361); state.barMeta[tf] = { asked: 481, synced: true, at: Date.now() }; }
    const real = window.__realFetch ||= window.fetch;
    window.fetch = (url, opts) => url === '/api/pattern-news' ? Promise.resolve(new Response(JSON.stringify({ checkedAt: Date.now(),
      sources: [{ name: 'fixture', ok: true, at: Date.now() }], items: [{ title: 'Fed officials discuss interest rates', source: 'fixture',
      url: 'https://example.invalid/a', publishedAt: Date.now() - 3600000 }] }))) : real(url, opts);
    return true;
  })()`);
  const invoke = async () => {
    await click('#btnAiRun');
    for (let i = 0; i < 100; i++) {
      if (!/分析中/.test(await text('btnAiRun'))) return text('aiMsg');
      await sleep(60);
    }
    assert.fail('分析没有结束');
  };
  const stored = () => run('JSON.stringify(localStorage)');

  await seed();
  assert.equal(await run('document.getElementById("aiPanel").hidden'), true);
  await click('#btnAi');
  assert.equal(await run('getComputedStyle(document.getElementById("aiPanel")).visibility'), 'visible');
  assert.equal(await run('document.querySelector("[data-ai-bars=\\"360\\"]").getAttribute("aria-pressed")'), 'true');
  assert.match(await invoke(), /请先填写/);
  assert.ok(await run(`(() => { const msg = document.getElementById('aiMsg').getBoundingClientRect(), cfg = document.getElementById('aiCfgDetails');
    return msg.height < 60 && msg.top >= cfg.getBoundingClientRect().bottom && cfg.scrollHeight <= cfg.clientHeight + 2; })()`), '提示不得遮挡设置，设置不得被压缩');
  await shot('ai-settings');
  await change('aiUrl', base + '/v1');
  await change('aiModel', 'mock-model');
  await change('aiKey', key);
  assert.match(await text('aiRoute'), /\/v1\/chat\/completions/);
  assert.ok(!(await stored()).includes(key), '默认不保存密钥');

  assert.match(await invoke(), /分析完成/);
  assert.equal(requests.length, 2);
  const sentDay = requests.find((x) => isDay(x.body)).body.messages[1].content;
  assert.doesNotMatch(sentDay, /\b[15]m\b/, '日内请求不带 1 分、5 分');
  assert.ok(sentDay.includes('[15m] 192 根已收盘') && sentDay.includes('[1h] 120 根已收盘'));
  assert.equal(requests[0].auth, 'Bearer ' + key);
  assert.equal(requests[0].origin, server.origin);
  const sent = requests.find((x) => !isDay(x.body)).body.messages[1].content;
  for (const tf of ['15m', '5m', '1m']) assert.ok(sent.includes('[' + tf + '] 360 根已收盘'), tf);
  assert.ok(sent.includes('[4h 摘要]') && sent.includes('[1h 摘要]'));
  assert.match(sent, /Fed officials discuss interest rates/);
  const result = await text('aiResult');
  for (const part of ['今日', '15分', '5分', '1分', '支撑与压力', '多空转折', '日内点位', '美盘数据', '震荡区间', '消息面', '主要情景', '可能出错的原因']) assert.ok(result.includes(part), part);
  assert.equal(await run('document.querySelectorAll("#aiResult img").length'), 0, '模型文本不得作为 HTML 执行');
  assert.equal(await run('document.querySelector(".ai-trend-row b").textContent'), '5分');
  assert.match(await run('document.querySelector(".ai-verdict").textContent'), /^短线偏多/);
  const ideas = () => run('[...document.querySelectorAll("[data-day-side]")].map((e) => [e.dataset.daySide, e.firstChild.textContent])');
  assert.deepEqual(await ideas(), [['1', '等待回踩'], ['-1', '等待反弹']], '首选在前');
  await click('#btnAiDraw');
  assert.equal(await run('document.querySelectorAll(".ai-price-level").length'), 6);
  assert.equal(await run('document.querySelectorAll(".ai-price-level .ai-zone").length'), 4, '四个支撑压力都是区间，转折位仍是线');
  assert.ok(await run('[...document.querySelectorAll(".ai-price-level")].every((g) => /^(res|sup)$/.test(g.dataset.aiLevelKind) === /\\d–\\d/.test(g.querySelector("text").textContent))'));
  assert.equal(await text('btnAiDraw'), '已标到图上');
  assert.ok(await run('(() => { const e = document.getElementById("aiPanel"), b = document.getElementById("aiBody"); return e.getBoundingClientRect().bottom <= innerHeight && b.scrollWidth <= b.clientWidth; })()'));
  await shot('ai-result');
  await run('document.getElementById("aiBody").scrollTop = 1e5;true');
  await shot('ai-result-end');
  await run('document.querySelector("[data-day-side]").closest("section").scrollIntoView();true');
  await shot('ai-day');

  // 失效提醒：只改分析时间和最近一根已收盘的 15 分线，等面板自己刷新
  assert.match(await run('document.querySelector(".ai-status").textContent'), /^未失效.*15 分收盘跌破转空价/);
  const age = async (minutes, drop) => {
    await run(`(async () => { const { state } = await import('./src/state.js'); const plan = state.aiByMkt.xau.plan;
      plan.asOf = Date.now() - ${minutes} * 60000; state.ticker = { ...state.ticker, last: plan.lastPx };
      state.mtf['15m'] = state.mtf['15m'].map((b) => ({ ...b, c: plan.lastPx }));
      if (${drop}) state.mtf['15m'].at(-2).c = plan.lastPx - 6; return true; })()`);
    await run('document.getElementById("aiBody").scrollTop = 200;true');
    await sleep(3400);
    assert.equal(await run('document.getElementById("aiBody").scrollTop'), 200, '刷新状态不打断滚动');
    await run('document.getElementById("aiBody").scrollTop = 0;true');
    return run('document.querySelector(".ai-status").textContent');
  };
  const warned = () => run('document.getElementById("aiLiveDot").classList.contains("is-warn")');
  assert.equal(await warned(), false);
  assert.match(await age(40, false), /^已过时/);
  assert.equal(await warned(), true);
  assert.match(await age(25, true), /^已失效.*15 分收盘.*跌破转空价/);
  assert.equal(await run('document.getElementById("aiResult").classList.contains("is-broken") && document.querySelector(".ai-stage").hidden'), true);
  assert.deepEqual(await run('[...document.querySelectorAll("#aiResult .ai-verdict .ai-dir-badge")].map((e) => getComputedStyle(e).opacity)'), ['0.55', '1'], '短线失效不影响日内方向');
  await shot('ai-broken');

  // 导出图片。剪贴板写入用替身接住，不改动本机剪贴板。
  await run(`(() => { window.__shots = [];
    navigator.clipboard.write = async ([item]) => { window.__shots.push(['copy', await item.getType('image/png')]); };
    HTMLAnchorElement.prototype.click = function () { window.__shots.push([this.download, fetch(this.href).then((r) => r.blob())]); }; return true; })()`);
  const exported = async (id, i) => {
    await click(id);
    for (let n = 0; n < 60 && await run('window.__shots.length') <= i; n++) await sleep(50);
    return run(`(async () => { const [name, data] = window.__shots[${i}]; const blob = await data;
      const bmp = await createImageBitmap(blob); const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d'); c.drawImage(bmp, 0, 0);
      const px = c.getImageData(0, 0, bmp.width, bmp.height).data; const colors = new Set();
      for (let k = 0; k < px.length; k += 4 * 97) colors.add(px[k] << 16 | px[k + 1] << 8 | px[k + 2]);
      const url = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
      return { edge: [...c.getImageData(5, bmp.height - 1, 1, 1).data], corner: [...c.getImageData(5, 5, 1, 1).data], name, type: blob.type, width: bmp.width, height: bmp.height, colors: colors.size, url }; })()`);
  };
  const copied = await exported('#btnAiCopy', 0);
  assert.match(await text('aiMsg'), /已复制/);
  const saved = await exported('#btnAiSave', 1);
  assert.match(saved.name, /^AI行情分析-XAUUSD-\d{8}-\d{4}\.png$/);
  for (const image of [copied, saved]) {
    assert.equal(image.type, 'image/png');
    assert.equal(image.width, 960);
    assert.deepEqual(image.edge, image.corner, '底边不能缺一行');
    assert.ok(image.height > 1600, '要包含滚动区域以外的内容：' + image.height);
    assert.ok(image.colors > 50, '图片不能是空白');
  }
  assert.equal(await run('document.querySelectorAll(".ai-shot").length'), 0);
  if (process.env.SHOT_DIR) await writeFile(join(process.env.SHOT_DIR, 'ai-export.png'), Buffer.from(saved.url.split(',')[1], 'base64'));
  await run('Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });true');
  await click('#btnAiCopy');
  await sleep(300);
  assert.match(await text('aiMsg'), /不能写入剪贴板.*下载图片/);

  dayFailure = 500;
  assert.match(await invoke(), /分析完成/);
  assert.match(await text('aiResult'), /没有取得日内点位.*HTTP 500.*其他结果不受影响/);
  assert.ok((await text('aiResult')).includes('支撑与压力'));
  dayFailure = 0;
  assert.match(await invoke(), /分析完成/);
  assert.equal((await ideas()).length, 2);

  failure = 401;
  const denied = await invoke();
  assert.match(denied, /HTTP 401.*密钥/);
  assert.ok(!denied.includes(key));
  assert.ok((await text('aiResult')).includes('多空转折'), '失败时保留上次结果');
  failure = 0;
  delay = 1500;
  await click('#btnAiRun');
  await sleep(300);
  await click('#btnAiRun');
  await sleep(200);
  assert.match(await text('aiMsg'), /已取消/);
  delay = 0;

  cors = false;
  assert.match(await invoke(), /跨域/);
  await click('#aiRelay');
  assert.match(await invoke(), /分析完成/);
  assert.deepEqual(requests.slice(-2).map((x) => isDay(x.body)).sort(), [false, true], '两份请求都能转发');
  assert.equal((await ideas()).length, 2);
  oldRelay = true;
  assert.match(await invoke(), /分析完成/);
  assert.match(await text('aiResult'), /旧版本，请重启 node serve\.js/);
  oldRelay = false;
  assert.match(await invoke(), /分析完成/);
  assert.equal(requests.at(-1).origin, undefined, '转发请求由本机服务发出');
  assert.equal(requests.at(-1).auth, 'Bearer ' + key);
  // 自定义提示词：保存后两种连接方式都带上，固定格式保留
  const system = (day) => requests.slice(-2).find((x) => isDay(x.body) === day).body.messages[0].content;
  const typeGuide = (value) => run(`(() => { const el = document.getElementById('aiPromptText'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input')); return true; })()`);
  const dialogOpen = () => run('document.getElementById("aiPromptDlg").open');
  assert.equal(await text('aiPromptState'), '使用默认提示词');
  await click('#btnAiPrompt');
  assert.equal(await dialogOpen(), true);
  assert.match(await run('document.getElementById("aiPromptText").value'), /用 5m 定短线方向/);
  assert.match(await text('aiPromptRules'), /只输出一个 JSON 对象/);
  assert.equal(await run('document.getElementById("btnAiPromptSave").disabled'), true);
  assert.equal(await run('document.getElementById("aiPromptText").scrollTop'), 0, '打开时从头显示');
  await shot('ai-prompt');
  await typeGuide('短线自定义要求');
  await click('[data-ai-prompt="day"]');
  assert.match(await run('document.getElementById("aiPromptText").value'), /日内行情分析师/);
  await typeGuide('日内自定义要求');
  await click('[data-ai-prompt="market"]');
  assert.equal(await run('document.getElementById("aiPromptText").value'), '短线自定义要求', '切换标签不丢修改');
  await run('window.confirm = () => false;true');
  await click('#btnAiPromptClose');
  assert.equal(await dialogOpen(), true, '不放弃修改时保持打开');
  await click('#btnAiPromptSave');
  assert.equal(await dialogOpen(), false);
  assert.equal(await text('aiPromptState'), '已自定义：短线分析、日内点位');
  assert.match(await invoke(), /分析完成/);
  assert.match(system(false), /^短线自定义要求\n\n[^]*"bias"/);
  assert.match(system(true), /^日内自定义要求\n\n[^]*"ideas"/);
  assert.match(await text('aiResult'), /使用了自定义提示词：短线分析、日内点位/);
  await click('#aiRelay');
  cors = true;
  assert.match(await invoke(), /分析完成/);
  assert.match(system(true), /^日内自定义要求/);
  assert.equal(requests.at(-1).origin, server.origin);
  await click('#aiRelay');
  // 旧版本机服务会忽略自定义提示词，要提示重启
  await run(`(() => { const real = window.fetch; window.__undo = () => { window.fetch = real; };
    window.fetch = async (url, opts) => { const res = await real(url, opts); if (url !== '/api/ai/analyze') return res;
      const value = await res.json(); delete value.guided; return new Response(JSON.stringify(value), { status: res.status }); }; return true; })()`);
  assert.match(await invoke(), /旧版本，请重启 node serve\.js/);
  await run('window.__undo();true');
  await click('#btnAiPrompt');
  await click('#btnAiPromptReset');
  await click('#btnAiPromptSave');
  assert.equal(await text('aiPromptState'), '已自定义：日内点位');

  failure = 429;
  assert.match(await invoke(), /HTTP 429.*频繁/);
  failure = 0;

  await click('#aiRemember');
  assert.ok((await stored()).includes(key));
  await click('#aiRemember');
  assert.ok(!(await stored()).includes(key), '取消勾选后要清掉已保存的密钥');
  await change('aiUrl', base + '/v2');
  assert.equal(await run('document.getElementById("aiKey").value'), '', '更换地址后不沿用密钥');

  await page.send('Page.reload');
  await sleep(1500);
  await click('#btnAi');
  assert.equal(await text('aiPromptState'), '已自定义：日内点位', '刷新后保留提示词');
  assert.ok((await text('aiResult')).includes('多空转折'), '刷新后保留结果');
  assert.equal((await ideas()).length, 2);
  await click('#btnAiClear');
  assert.equal(await run('document.querySelectorAll(".ai-price-level").length'), 0);
  for (const width of [375, 320]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 800, mobile: true, deviceScaleFactor: 1 });
    await sleep(200);
    assert.ok(await run('document.getElementById("aiBody").scrollWidth <= document.getElementById("aiBody").clientWidth'), '面板横向溢出 ' + width);
    assert.ok(await run('document.querySelector(".top").scrollWidth <= innerWidth && document.getElementById("btnRefresh").getBoundingClientRect().right <= innerWidth'), '顶栏溢出 ' + width);
    assert.ok(await run('document.getElementById("sessChip").getBoundingClientRect().right <= document.getElementById("btnAi").getBoundingClientRect().left'), '状态标签压到按钮 ' + width);
    await click('#btnAiPrompt');
    assert.ok(await run('(() => { const d = document.getElementById("aiPromptDlg"), r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && d.scrollWidth <= d.clientWidth; })()'), '弹窗溢出 ' + width);
    await shot('ai-prompt-' + width);
    await click('#btnAiPromptClose');
    await run('document.getElementById("aiPanel").scrollIntoView();true');
    await shot('ai-mobile-' + width);
    await run('scrollTo(0,0);document.body.scrollTop=0;document.querySelector(".top").scrollIntoView();true');
    await shot('ai-mobile-top-' + width);
  }
  console.log('PASS ai-panel-browser');
} finally {
  page?.close();
  server?.proc.kill();
  model.closeAllConnections();
  model.close();
  await sleep(500);
  if (userDataDir.startsWith(prefix) && userDataDir.length > prefix.length) {
    await rm(userDataDir, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 });
  }
}
