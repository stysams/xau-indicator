// 新闻面板的独立开关、来源合并、筛选、令牌提示与窄屏布局。新闻用固定样本，不访问外部网站。
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep, startServer } from './_lib/cdp.mjs';

const prefix = join(tmpdir(), 'xau-news-panel-');
const userDataDir = await mkdtemp(prefix);
let page, server;
try {
  server = await startServer(18674);
  page = await openPage({ url: server.origin + '/gold-minute.html', debugPort: 19774, userDataDir });
  const run = page.evalExpr;
  const click = (selector) => run('document.querySelector(' + JSON.stringify(selector) + ').click();true');
  const text = (id) => run('document.getElementById("' + id + '").textContent');
  const until = async (expr, label) => {
    for (let i = 0; i < 60; i++) { if (await run(expr)) return; await sleep(50); }
    assert.fail(label);
  };
  const shot = async (name) => {
    if (!process.env.SHOT_DIR) return;
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(process.env.SHOT_DIR, name + '.png'), Buffer.from(data, 'base64'));
  };
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 });
  await run(`(async () => {
    const { state } = await import('./src/state.js');
    window.app = state;
    Object.assign(state, { paused: false, mkt: 'eth', tf: '5m' });
    window.newsCalls = 0;
    window.newsError = 'token';
    const real = window.fetch;
    window.fetch = (url, opts) => {
      if (url !== '/api/pattern-news') return real(url, opts);
      window.newsCalls++;
      const now = Date.now(), ok = !window.newsError;
      const row = (id, kind, title, ago, text = '') => ({ id, kind, source: { flash: '金十快讯', article: '金十资讯', fed: '美联储公告' }[kind], title, text,
        url: id === 'bad' ? 'javascript:alert(1)' : (kind === 'fed' ? 'https://www.federalreserve.gov/' : 'https://flash.jin10.com/detail/') + id, publishedAt: now - ago * 60000, receivedAt: now - ago * 60000 + 9000 });
      const fed = [row('f1', 'fed', 'Bowman, Outlook for Monetary Policy', 20), row('f2', 'fed', 'Minutes of the Federal Open Market Committee', 4320)];
      const source = (name, ok = !window.newsError) => ({ name, ok, at: ok ? now : 0, error: ok ? '' : window.newsError, delivery: { intervalMs: 60000, n: 0 } });
      return Promise.resolve(new Response(JSON.stringify({ checkedAt: now, nextCheckAt: now + 60000, sources: [source('金十快讯'), source('金十资讯'), source('美联储公告', true), source('美联储讲话', true)],
        items: !ok ? fed : [...fed, row('a', 'flash', '伊朗宣布关闭霍尔木兹海峡', 2, '伊朗官方媒体报道，相关措施即刻生效，过往船只须等待进一步通知。'),
          row('b', 'flash', '现货黄金站上4500美元/盎司，日内涨1.20%', 4), row('b2', 'flash', '现货黄金站上4500美元/盎司，日内涨1.20%', 5),
          ...Array.from({ length: window.newsExtra || 0 }, (_, i) => row('x' + i, 'flash', '补充快讯 ' + i, 60 + i)), row('bad', 'flash', '<img src=x onerror=window.hacked=1>足球赛果', 6),
          ...Array.from({ length: 20 }, (_, i) => row('n' + i, 'flash', '国内期货主力合约收盘播报第' + (i + 1) + '条', 10 + i)),
          row('c', 'article', '黄金周报：美联储会议前的三条线索', 50, '本周金价高位震荡，市场等待利率决议。')].sort((a, b) => b.publishedAt - a.publishedAt) })));
    };
    return true;
  })()`);
  assert.equal(await run('document.getElementById("newsPanel").hidden'), true, '默认关闭');
  assert.equal(await run('document.querySelectorAll("#patternBox [id*=News]").length'), 0, '交易面板不再包含新闻');
  await click('#btnNews');
  await until('!document.getElementById("newsSetup").hidden', '缺少令牌时显示填写说明');
  assert.match(await text('patNews'), /未配置金十 Token/);
  assert.equal(await run('newsCalls'), 1, 'ETH 5 分图也能打开新闻');
  assert.equal(await run('document.querySelectorAll("#newsList li").length'), 2, '没有金十令牌时仍显示美联储');
  await shot('news-setup');
  await run('newsError = "";true');
  await click('#btnNewsRecheck');
  await until('document.querySelectorAll("#newsList li").length === 26', '所有来源默认合并显示');
  const labels = await run('[...document.querySelectorAll("#newsList small")].map((el) => el.textContent)');
  for (const name of ['金十快讯', '金十资讯', '美联储公告']) assert.ok(labels.some((x) => x.startsWith(name)), '每条标明来源 ' + name);
  const times = await run('[...document.querySelectorAll("#newsList time")].map((el) => Date.parse(el.dateTime))');
  assert.deepEqual(times, times.slice().sort((a, b) => b - a), '合并后按发布时间排列');
  assert.deepEqual(labels.flatMap((x) => x.match(/AI 解读第 \d 条/) || []), ['AI 解读第 1 条', 'AI 解读第 2 条', 'AI 解读第 3 条']);
  assert.equal(await run('[...document.querySelectorAll("#newsPanel li a, #newsPanel li span")].filter((el) => el.textContent === "伊朗宣布关闭霍尔木兹海峡").length'), 1, '同一条新闻只显示一次');
  await shot('news-all');
  await click('[data-news-kind=fed]');
  assert.equal(await run('document.querySelectorAll("#newsList li").length'), 2, '单看美联储');
  await click('[data-news-kind=flash]');
  assert.equal(await run('document.querySelectorAll("#newsList li").length'), 23);
  assert.equal(await run('document.getElementById("newsSetup").hidden'), true);
  assert.match(await text('patNews'), /地缘局势 · 高风险提示/);
  assert.equal(await run('document.getElementById("newsDot").hidden'), false);
  assert.ok(await run('!window.hacked && !document.querySelector("#newsList img") && !document.querySelector("#newsList a[href^=javascript]")'), '标题按文本显示');
  assert.ok(await run('[...document.querySelectorAll("#newsList a")].every((a) => a.rel === "noopener noreferrer" && a.target === "_blank")'));
  await shot('news-flash');
  // 内容没有变化时保留节点，滚动位置不动。
  await run('window.firstRow = document.querySelector("#newsList li"); document.getElementById("newsBody").scrollTop = 200; import("./src/net/pattern-news.js").then((m) => m.recheckNews()).then(() => true)');
  assert.ok(await run('newsCalls === 3 && firstRow === document.querySelector("#newsList li") && document.getElementById("newsBody").scrollTop === 200'));
  await run('newsExtra = 90; import("./src/net/pattern-news.js").then((m) => m.recheckNews()).then(() => true)');
  await click('[data-news-kind=all]');
  assert.match(await run('document.querySelector("#newsList li:last-child").textContent'), /Minutes of the Federal Open Market Committee/, '快讯很多时仍保留美联储条目');
  await run('newsExtra = 0; import("./src/net/pattern-news.js").then((m) => m.recheckNews()).then(() => true)');
  await click('[data-news-kind=flash]');
  await click('#newsRelated');
  assert.equal(await run('document.querySelectorAll("#newsList li").length'), 2, '只看相关');
  await click('[data-news-kind=article]');
  assert.match(await text('newsList'), /黄金周报/);
  await click('#newsRelated');
  await click('[data-news-kind=flash]');

  // 与 AI 面板同时打开不重叠，拖动后刷新仍在原位。
  await click('#btnAi');
  const rect = (id) => run('(() => { const r = document.getElementById("' + id + '").getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()');
  const first = await rect('newsPanel');
  assert.ok(first.right <= (await rect('aiPanel')).left && first.bottom <= 900, '默认位置不遮挡 AI 面板');
  await click('#btnAiClose');
  const mouse = (type, x, y) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await mouse('mousePressed', first.left + 60, first.top + 16);
  await mouse('mouseMoved', first.left + 260, first.top + 76);
  await mouse('mouseReleased', first.left + 260, first.top + 76);
  const moved = await rect('newsPanel');
  assert.deepEqual([moved.left, moved.top], [Math.round(first.left + 200), Math.round(first.top + 60)]);
  assert.ok(moved.bottom <= 900, '拖动后仍能滚动到底部');
  await click('#btnNewsFold');
  assert.equal(await run('document.getElementById("newsBody").offsetHeight'), 0);
  await click('#btnNewsFold');
  await run('document.documentElement.dataset.theme = "dark";true');
  await shot('news-dark');
  await run('delete document.documentElement.dataset.theme;true');

  assert.equal(await run('document.getElementById("btnAi").nextElementSibling.id'), 'btnNews', '新闻按钮紧跟 AI 分析');
  for (const width of [390, 375, 320]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 800, mobile: true, deviceScaleFactor: 1 });
    await sleep(120);
    assert.ok(await run(`['newsPanel', 'newsBody'].every((id) => { const el = document.getElementById(id); return el.scrollWidth <= el.clientWidth; }) &&
      document.documentElement.scrollWidth <= ${width}`), '窄屏横向溢出 ' + width);
    // 两个提示点都亮起时最占地方。
    await run('document.getElementById("aiLiveDot").hidden = false; scrollTo(0, 0); true');
    const bar = await run('[".mkt-seg", "#sessChip", "#btnAi", "#btnNews", "#btnTopMore"].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.right, r.top + r.height / 2]; })');
    assert.ok(bar.every((x, i) => x[1] <= width - 12 && (!i || x[0] >= bar[i - 1][1]) && Math.abs(x[2] - bar[0][2]) < 3), '顶栏按钮重叠或换行 ' + width + ' ' + JSON.stringify(bar));
    if (width > 350) assert.ok(await run('(() => { const el = document.getElementById("sessText"); return el.scrollWidth <= el.clientWidth; })()'), '状态文字被截断 ' + width);
    await shot('news-top-' + width);
  }
  await run('document.getElementById("newsPanel").scrollIntoView();true');
  await shot('news-mobile');
  await click('#btnNewsClose');
  const closed = await run('newsCalls');
  await run('import("./src/net/pattern-news.js").then((m) => m.recheckNews()).then(() => true)');
  assert.equal(await run('newsCalls'), closed, '关闭后不再读取');
  console.log('PASS news-panel-browser');
} finally {
  page?.close();
  server?.proc.kill();
  await sleep(500);
  if (userDataDir.startsWith(prefix) && userDataDir.length > prefix.length) {
    await rm(userDataDir, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 });
  }
}
