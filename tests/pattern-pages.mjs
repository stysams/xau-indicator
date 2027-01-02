// 仅使用临时浏览器配置，避免读写用户保存的信号和设置。
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep, startServer } from './_lib/cdp.mjs';

const prefix = join(tmpdir(), 'xau-pattern-ui-');
const userDataDir = await mkdtemp(prefix);
let page, server;
try {
  server = await startServer(18639);
  page = await openPage({ url: server.origin + '/gold-minute.html', debugPort: 19749, userDataDir });
  const run = page.evalExpr;
  const setup = `(async () => {
    const { state } = await import('./src/state.js');
    const { renderPatternPanel } = await import('./src/ui/pattern-float.js');
    state.ind.pattern = true;
    Object.assign(state, { paused: true, mkt: 'xau', tf: '1m', patternMode: 'enhanced' });
    renderPatternPanel(state.klines, state.ticker);
    return document.querySelectorAll('#patternBox [role=tab]:not([hidden])').length;
  })()`;
  assert.equal(await run(setup), 3);
  const merged = () => run(`['patOrder', 'patPoints', 'patTf', 'patRecent', 'patVerdict']
    .every((id) => document.getElementById(id).closest('[role="tabpanel"]').id === 'patSignalPage')`);
  assert.equal(await merged(), true);
  for (const width of [1440, 320]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 800, mobile: width === 320, deviceScaleFactor: 1 });
    const layout = await run(`(() => {
      const box = document.getElementById('patternBox');
      return [...box.querySelectorAll('[role=tab]:not([hidden])')].map((tab) => {
        tab.click();
        const panels = box.querySelectorAll('[role=tabpanel]:not([hidden])');
        const pane = panels[0];
        return {
          one: panels.length === 1 && pane.id === tab.getAttribute('aria-controls'),
          selected: tab.getAttribute('aria-selected') === 'true' && tab.tabIndex === 0,
          fits: box.scrollWidth <= box.clientWidth && pane.scrollWidth <= pane.clientWidth,
          height: box.offsetHeight,
        };
      });
    })()`);
    assert.ok(layout.every((v) => v.one && v.selected && v.fits), JSON.stringify(layout));
    if (width > 768) assert.equal(new Set(layout.map((v) => v.height)).size, 1);
    await run('document.getElementById("btnPatternSignal").click()');
    assert.equal(await run(`(() => {
      const pane = document.getElementById('patSignalPage').getBoundingClientRect();
      const summary = document.querySelector('#patStats > summary').getBoundingClientRect();
      return summary.height > 0 && summary.bottom <= pane.bottom + 1;
    })()`), true, '默认尺寸下统计摘要应完整可见');
  }
  const click = (id) => run('document.getElementById("' + id + '").click(); true');
  const current = () => run('document.querySelector("#patternBox [aria-selected=true]").id');
  await run('document.getElementById("btnPatternSet").focus()');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight' });
  assert.equal(await current(), 'btnPatternSignal');
  await click('btnPatternShape');
  assert.equal(await run('document.getElementById("patOverview").hidden'), true);
  await click('patBack');
  assert.equal(await run('document.getElementById("patOverview").hidden'), false);
  await run('document.querySelector("#patStats > summary").click()');
  assert.equal(await run('document.getElementById("patStats").open'), true);
  assert.equal(await run('document.getElementById("patCompareRows").rows.length'), 2);
  await click('btnPatternFold');
  assert.equal(await run('document.getElementById("patternBody").offsetHeight'), 0);
  await click('btnPatternFold');
  assert.equal(await current(), 'btnPatternSignal');
  await click('btnPatternFilters');
  await run('document.querySelector("[data-pattern-mode=classic]").click()');
  assert.equal(await current(), 'btnPatternSignal');
  assert.equal(await run('document.querySelectorAll("#patternBox [role=tab]:not([hidden])").length'), 2);
  assert.equal(await merged(), true);
  const viewport = async (width, height, mobile = false) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
    await sleep(80);
  };
  const bounds = (selector = '#patternBox') => run(`(() => {
    const { left, top, width, height, right, bottom } = document.querySelector('${selector}').getBoundingClientRect();
    return { left, top, width, height, right, bottom };
  })()`);
  async function drag(edge, dx, dy) {
    const handle = await bounds(edge === 'move' ? '#patternTitle' : '[data-pat-resize="' + edge + '"]');
    const x = handle.left + handle.width / 2, y = handle.top + handle.height / 2;
    const event = (type, x, y) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await event('mousePressed', x, y);
    await event('mouseMoved', x + dx, y + dy);
    await event('mouseReleased', x + dx, y + dy);
    return bounds();
  }
  await viewport(1440, 900);
  const base = await bounds();
  await drag('nw', -340, 0);
  assert.equal(await run(`document.getElementById('patTf').getBoundingClientRect().left >=
    document.getElementById('patPoints').getBoundingClientRect().right`), true, '宽面板并排显示点位和周期');
  await drag('nw', 340, 0);
  const expanded = await drag('nw', -100, -80);
  assert.equal(expanded.width, base.width + 100);
  assert.equal(expanded.height, base.height + 80);
  assert.equal(expanded.right, base.right);
  assert.equal(expanded.bottom, base.bottom);
  assert.equal((await drag('e', 35, 40)).width, expanded.width + 35);
  assert.equal((await drag('s', 40, 35)).height, expanded.height + 35);
  assert.equal((await drag('n', 0, 35)).height, expanded.height);
  const adjusted = await drag('w', 35, 0);
  assert.equal(adjusted.width, expanded.width);
  assert.equal(adjusted.right, expanded.right + 35);
  assert.equal(adjusted.bottom, expanded.bottom + 35);
  const min = await drag('se', -350, -340);
  assert.deepEqual([min.width, min.height], [320, 320]);
  assert.equal(min.left, adjusted.left);
  assert.equal(min.top, adjusted.top);
  const changed = await drag('se', 110, 105);
  const moved = await drag('move', -88, -42);
  assert.equal(moved.top, changed.top - 42);
  assert.equal(moved.left, changed.left - 88);
  await click('btnPatternSet');
  await click('btnPatternFold');
  assert.equal((await bounds('#patSizeGrip')).width, 0);
  await click('btnPatternFold');
  assert.deepEqual(await bounds(), moved);
  await viewport(820, 300);
  const small = await bounds();
  assert.ok(small.right <= 812 && small.bottom <= 292 && small.left >= 8 && small.top >= 8);
  await viewport(1440, 900);
  assert.deepEqual(await bounds(), moved, '视口缩放不覆盖原始布局');
  await page.send('Page.reload', { ignoreCache: true });
  await sleep(300);
  for (let i = 0; i < 40 && !await run('!!window.__goldTest?.applyKlines'); i++) await sleep(100);
  await run(setup);
  assert.deepEqual(await bounds(), moved, '刷新恢复尺寸和位置');
  await run('document.getElementById("patSizeGrip").focus()');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft' });
  assert.equal((await bounds()).width, moved.width - 10);
  await viewport(390, 800, true);
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const wide = await bounds();
  assert.ok(wide.left >= 0 && wide.right <= 390 && wide.bottom <= 800 - 76);
  const grip = await bounds('#patSizeGrip');
  const touch = (type, dx = 0, dy = 0) => page.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x: grip.right - 12 + dx, y: grip.bottom - 12 + dy }],
  });
  await touch('touchStart');
  await touch('touchMove', -90, 70);
  await touch('touchEnd');
  const mobile = await bounds();
  assert.equal(mobile.width, 320);
  assert.equal(mobile.height, wide.height + 70);
  assert.equal(mobile.top, wide.top);
  await viewport(320, 650, true);
  assert.ok((await bounds()).right <= 320, '窄屏不得溢出');
  await viewport(1440, 900);
  assert.equal((await bounds()).width, moved.width - 10, '触屏调整不覆盖桌面尺寸');
  await click('btnPatternSet');
  await click('btnPatternResetLayout');
  const reset = await bounds();
  assert.deepEqual([reset.width, reset.height], [base.width, base.height]);
  console.log('PASS pattern-pages');
} finally {
  page?.close();
  server?.proc.kill();
  await sleep(500);
  if (userDataDir.startsWith(prefix) && userDataDir.length > prefix.length) {
    await rm(userDataDir, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 });
  }
}
