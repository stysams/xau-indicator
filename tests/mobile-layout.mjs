// 手机端布局、触屏手势和浮窗，在真实浏览器里检查
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep, startServer } from './_lib/cdp.mjs';

const userDataDir = await mkdtemp(join(tmpdir(), 'xau-mobile-'));
let server, page;
try {
  server = await startServer(18652);
  page = await openPage({ url: server.origin + '/gold-minute.html', debugPort: 19764, userDataDir });
  const run = page.evalExpr;
  const resize = async (width, height) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: width <= 768, deviceScaleFactor: 1 });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: width <= 768, maxTouchPoints: 5 });
    await sleep(350);
  };
  // 带用户手势执行，系统小窗只允许在点击里打开
  const tap = (selector) => page.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)}).click()`, userGesture: true });
  const boot = `(async () => {
    window.app = (await import('/src/state.js')).state;
    window.mini = (await import('/src/ui/mini-window.js')).miniState;
    window.slice = (await import('/src/view/viewport.js')).chartSlice;
    window.chartMod = await import('/src/view/chart.js');
    window.bars = Array.from({ length: 360 }, (_, i) => {
      const c = 3600 + Math.sin(i / 9) * 6 + i * 0.02;
      return { t: Date.UTC(2026, 0, 5) + i * 60000, o: c - 0.5, h: c + 1, l: c - 1.2, c };
    });
    __goldTest.applyKlines(bars, '1m');
    __goldTest.setInd('*', false);
    for (const k of ['boll', 'boll2', 'macd', 'st']) __goldTest.setInd(k, true);
    return true;
  })()`;
  await run(boot);

  for (const width of [390, 375, 320]) {
    await resize(width, 664);
    const m = await run(`(() => {
      const box = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height }; };
      return { scroll: document.documentElement.scrollWidth, view: document.getElementById('chart').getAttribute('viewBox').split(' ').map(Number),
        chart: box('#chartWrap'), seg: box('.chart-period-seg'), card: box('#posCard'), fab: box('.mini-fab'), legend: box('#chartLegend'),
        segFit: document.querySelector('.chart-period-seg').scrollWidth <= document.querySelector('.chart-period-seg').clientWidth,
        small: [...document.querySelectorAll('.top button, .chart-primary-toolbar button')].filter((b) => b.offsetWidth && b.offsetHeight < 36).map((b) => b.textContent) };
    })()`);
    assert.ok(m.scroll <= width, '页面横向溢出 ' + width);
    assert.ok(Math.abs(m.view[2] - m.chart.w) <= 1 && Math.abs(m.view[3] - m.chart.h) <= 1, '主图没有按容器像素绘制，文字会被压扁 ' + width);
    assert.ok(m.legend.bottom <= m.chart.top + 1 && m.chart.bottom <= m.seg.top && m.seg.bottom <= m.card.top, '顺序应为读数、主图、控制条、点位卡片 ' + width);
    assert.ok(m.chart.top < 300, '主图起点过低 ' + width + ' ' + m.chart.top);
    assert.ok(m.segFit, '周期按钮放不下 ' + width);
    assert.ok(m.fab.right <= width && m.fab.bottom <= 664, '浮窗按钮超出屏幕 ' + width);
    assert.ok(m.fab.top >= m.seg.bottom, '浮窗按钮挡住周期按钮 ' + width);
    assert.deepEqual(m.small, [], '按钮高度不足 ' + width);
  }

  assert.ok(await run('document.getElementById("biasBody").hidden'), '分钟辅助判断默认收起');

  // 更多菜单
  await resize(375, 780);
  await run('window.scrollTo(0, 600); true');
  await sleep(150);
  assert.deepEqual(await run('[scrollY > 300, Math.round(document.querySelector(".top").getBoundingClientRect().top)]'), [true, 0], '滚动后顶栏应吸顶');
  await run('window.scrollTo(0, 0); true');
  assert.equal(await run('document.getElementById("btnSim").offsetWidth'), 0);
  await tap('#btnTopMore');
  assert.ok(await run('document.getElementById("btnSim").offsetWidth > 0 && document.getElementById("topActions").getBoundingClientRect().left >= 0'));
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' });
  assert.equal(await run('document.getElementById("btnSim").offsetWidth'), 0);

  // 白天 / 黑夜：没选过时跟随系统，点过之后记住选择
  const theme = () => run('[document.documentElement.dataset.theme, getComputedStyle(document.querySelector(".shell")).backgroundColor, document.querySelector("meta[name=theme-color]").content, localStorage.getItem("gold-minute-theme")]');
  const prefer = async (value) => {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    await sleep(100);
  };
  await prefer('dark');
  assert.deepEqual(await theme(), ['dark', 'rgb(21, 26, 39)', '#151a27', null]);
  await prefer('light');
  assert.deepEqual(await theme(), ['light', 'rgb(255, 255, 255)', '#ffffff', null]);
  await tap('#btnTopMore');
  assert.ok(await run('document.getElementById("btnTheme").offsetHeight >= 40'));
  await tap('#btnTheme');
  assert.deepEqual(await theme(), ['dark', 'rgb(21, 26, 39)', '#151a27', 'dark']);
  assert.deepEqual(await run('[document.getElementById("btnTheme").textContent.trim(), document.getElementById("btnTheme").getAttribute("aria-label")]'), ['', '切换到白天模式'], '只留图标，读屏仍有名称');
  await prefer('light');
  assert.equal((await theme())[0], 'dark', '手动选过后不再跟随系统');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' });

  // 手势
  const at = await run('(() => { const b = document.getElementById("chartWrap").getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()');
  const touch = (type, pts) => page.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([dx, dy], id) => ({ x: at.x + dx, y: at.y + dy, id })) });
  const count = () => run('slice(bars).count');
  const before = await count();
  await touch('touchStart', [[-30, 0], [30, 0]]);
  for (let d = 40; d <= 90; d += 10) await touch('touchMove', [[-d, 0], [d, 0]]);
  await touch('touchEnd', []);
  const zoomed = await count();
  assert.ok(zoomed < before * 0.6, '双指张开应放大 ' + before + ' → ' + zoomed);
  const end = await run('slice(bars).start');
  await touch('touchStart', [[0, 0]]);
  for (let d = 10; d <= 80; d += 10) await touch('touchMove', [[d, 0]]);
  await touch('touchEnd', []);
  assert.ok(await run('slice(bars).start') < end, '单指右滑应看到更早的 K 线');
  assert.equal(await run('app.priceOffset || 0'), 0);
  await touch('touchStart', [[0, 0]]);
  await sleep(450);
  assert.ok(await run('document.getElementById("tip").classList.contains("show")'), '长按应显示开高低收');
  await touch('touchEnd', []);
  assert.equal(await run('document.getElementById("tip").classList.contains("show")'), false);
  await tap('#btnZoomReset');

  // 最后一根局部更新时，MACD 仍有有效坐标
  const patched = await run(`(() => {
    const last = bars[bars.length - 1];
    last.c += 0.1;
    return [chartMod.patchLastCandle(bars), document.getElementById('ck-macd-dif').getAttribute('d').includes('NaN')];
  })()`);
  assert.deepEqual(patched, [true, false]);

  // 浮窗：不支持系统小窗时退回网页内显示
  const painted = `(() => { const c = mini().canvas; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const s = new Set(); for (let i = 0; i < d.length; i += 404) s.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]); return s.size; })()`;
  await run(`window.realDoc = window.documentPictureInPicture;
    Object.defineProperty(window, 'documentPictureInPicture', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(document, 'pictureInPictureEnabled', { value: false, configurable: true }); true`);
  await tap('.mini-fab');
  await sleep(200);
  assert.equal(await run('mini().mode'), 'page');
  assert.ok(await run(painted) > 8, '小窗画面是空的');
  const corner = '[...mini().canvas.getContext("2d").getImageData(2, 2, 1, 1).data].slice(0, 3).join()';
  assert.equal(await run(corner), '21,26,39', '小窗应跟随黑夜模式');
  await tap('#btnTheme');
  assert.equal(await run(corner), '255,255,255', '切回白天后小窗应立即重画');
  const inside = await run('(() => { const b = document.getElementById("miniPage").getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight; })()');
  assert.ok(inside, '网页内小窗超出屏幕');

  // 小窗照着主图画：信号、缩放、尺寸都跟着变
  const chartPixels = `(() => { const c = mini().canvas; const d = c.getContext('2d').getImageData(0, Math.round(c.height * .15), c.width, Math.round(c.height * .7)).data; let h = 0; for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] * 3 + d[i + 1] * 5 + d[i + 2] * 7) | 0; return h; })()`;
  const changed = async (label, act) => {
    const before = await run(chartPixels);
    await act();
    await sleep(300);
    assert.notEqual(await run(chartPixels), before, label);
  };
  await run('app.paused = true');
  await changed('主图加上支撑压力后小窗应更新', () => run('__goldTest.setManualSr("3602-3606"); true'));
  await changed('主图打开均价线后小窗应更新', () => run('__goldTest.setInd("vwap", true); true'));
  await changed('主图缩放后小窗应更新', () => run('(async () => { (await import("/src/ui/chrome.js")).zoomAt(200, 0.5); })()'));
  const cost = await run('(async () => { const { drawMini } = await import("/src/view/mini-canvas.js"), { paintMainChart } = await import("/src/view/mini-mirror.js"); const c = mini().canvas; const t = performance.now(); for (let i = 0; i < 10; i++) drawMini(c.getContext("2d"), c.width, c.height, paintMainChart); return (performance.now() - t) / 10; })()');
  assert.ok(cost < 60, '小窗单次绘制过慢 ' + cost);
  console.log('小窗单次绘制 ' + cost.toFixed(1) + 'ms');
  assert.ok(await run('(() => { const v = document.getElementById("chart").getAttribute("viewBox").split(" ").map(Number), w = document.getElementById("chartWrap"); return v[2] === w.clientWidth && v[3] === w.clientHeight; })()'), '画完小窗后主图应恢复原尺寸');
  const size = () => run('(() => { const c = mini().canvas, b = document.getElementById("miniPage").getBoundingClientRect(); return { w: c.width, h: c.height, box: b.width, left: b.left, right: b.right, bottom: b.bottom }; })()');
  const was = await size();
  assert.ok(await run('document.getElementById("miniPage").getBoundingClientRect().bottom - mini().canvas.getBoundingClientRect().bottom <= 2'), '画面下方不应有空白');
  const mouse = (type, x, y) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await mouse('mousePressed', was.left + 60, was.bottom - 60);
  await mouse('mouseMoved', was.left - 200, was.bottom - 200);
  await mouse('mouseReleased', was.left - 200, was.bottom - 200);
  const at2 = await size();
  await mouse('mousePressed', at2.right - 8, at2.bottom - 8);
  await mouse('mouseMoved', at2.right - 68, at2.bottom - 8);
  await mouse('mouseReleased', at2.right - 68, at2.bottom - 8);
  const now = await size();
  assert.equal(Math.round(was.box - now.box), 60);
  assert.ok(now.w < was.w && Math.abs(now.w / now.h - was.w / was.h) < 0.02, '画面应按新尺寸重画且不变形');
  await tap('#btnMiniClose');
  assert.equal(await run('mini().mode'), '');

  // 交易面板：页面内浮窗，默认只露标题栏，可展开、拖动，不占页面位置
  const panel = () => run('(() => { const e = document.getElementById("patternBox"), b = e.getBoundingClientRect(); return { pos: getComputedStyle(e).position, left: b.left, top: b.top, right: b.right, bottom: b.bottom, h: b.height }; })()');
  await page.send('Page.reload', { ignoreCache: true });
  await sleep(300);
  for (let i = 0; i < 40 && !await run('!!window.__goldTest?.applyKlines'); i++) await sleep(100);
  await run(boot);
  await run('__goldTest.setInd("pattern", true); true');
  const folded = await panel();
  assert.equal(folded.pos, 'fixed');
  assert.ok(folded.h < 60 && folded.right <= 375 && folded.bottom <= 780 && folded.right <= await run('document.querySelector(".mini-fab").getBoundingClientRect().left'), '默认收起，不挡浮窗按钮 ' + JSON.stringify(folded));
  await run('window.scrollTo(0, 300); true');
  assert.equal((await panel()).top, folded.top, '滚动页面时面板不动');
  await run('window.scrollTo(0, 0); true');
  await tap('#btnPatternFold');
  const open = await panel();
  assert.ok(open.h > 300 && open.top >= 8 && open.bottom <= 772 && open.left >= 0 && open.right <= 375, JSON.stringify(open));
  await mouse('mousePressed', open.left + 50, open.top + 18);
  await mouse('mouseMoved', open.left + 50, open.top - 42);
  await mouse('mouseReleased', open.left + 50, open.top - 42);
  assert.equal((await panel()).top, open.top - 60, '标题栏可拖动');

  // 系统视频小窗：验证画布已接成可播放的视频流，并走到画中画请求
  await run(`window.realDoc = window.documentPictureInPicture;
    Object.defineProperty(window, 'documentPictureInPicture', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(document, 'pictureInPictureEnabled', { value: true, configurable: true });
    window.pipCalls = 0;
    HTMLVideoElement.prototype.requestPictureInPicture = async function () { window.pipCalls++; window.pipVideo = { w: this.videoWidth, h: this.videoHeight, paused: this.paused }; }; true`);
  await tap('.mini-fab');
  await sleep(1200);
  assert.deepEqual(await run('[mini().mode, pipCalls, pipVideo.w > 0, pipVideo.paused]'), ['video', 1, true, false]);
  assert.deepEqual(await run('[mini().canvas.width, mini().canvas.height]'), [1120, 630], '系统小窗应为 16:9 长方形');
  await run('mini().video.dispatchEvent(new Event("leavepictureinpicture")); true');
  assert.equal(await run('mini().mode'), '');

  // 桌面置顶小窗
  await resize(1280, 800);
  await run('window.documentPictureInPicture = window.realDoc; true');
  if (await run('!!window.documentPictureInPicture')) {
    await tap('.mini-btn');
    await sleep(800);
    assert.equal(await run('mini().mode'), 'doc');
    assert.ok(await run(painted) > 8);
    await tap('.mini-btn');
    await sleep(300);
    assert.equal(await run('mini().mode'), '');
  } else console.log('跳过：当前浏览器没有桌面置顶小窗');
  assert.equal(await run('document.querySelector(".mini-fab").offsetWidth'), 0);
  console.log('PASS mobile-layout');
} finally {
  page?.close();
  server?.proc.kill();
  await sleep(300);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
}
