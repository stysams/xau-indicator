// 在真实浏览器里模拟默认域名被拦（连得上但永远不回应），检查页面不被卡死、域名随时可切
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep, startServer } from './_lib/cdp.mjs';

const userDataDir = await mkdtemp(join(tmpdir(), 'xau-blocked-'));
const held = new Set();
const tarpit = net.createServer((s) => { held.add(s); s.on('error', () => {}); s.on('close', () => held.delete(s)); });
await new Promise((resolve) => tarpit.listen(0, '127.0.0.1', resolve));
const hole = '127.0.0.1:' + tarpit.address().port;
let server, page;
try {
  server = await startServer(18656, { NODE_OPTIONS: '--require ./tests/_lib/blocked-upstream.cjs', TARPIT_PORT: String(tarpit.address().port) });
  page = await openPage({
    url: server.origin + '/gold-minute.html', debugPort: 19768, userDataDir,
    args: [`--host-resolver-rules=MAP api.gateio.ws:443 ${hole}, MAP fx-ws.gateio.ws:443 ${hole}, MAP fx-api.gateio.ws:443 127.0.0.1:1`],
  });
  const run = page.evalExpr;
  const waitFor = async (expression, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try { if (await run(expression)) return Date.now() - t0; } catch (e) { /* 正在重新加载 */ }
      await sleep(100);
    }
    throw new Error('等待超时：' + expression + ' ' + JSON.stringify(await run('[document.getElementById("banner").innerText, document.getElementById("chartEmpty").innerText]')));
  };
  const loaded = '(async () => { const { state } = await import("/src/state.js"); return state.mkt === "eth" && state.klines.length > 50; })()';
  const reload = async () => {
    await run('window.__old = 1; setTimeout(() => location.reload(), 0); true');
    await waitFor('!window.__old && !!window.__goldTest', 8000);
  };

  // 黄金没有可用线路：要说清原因，并给出切换按钮
  await page.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 700, mobile: true, deviceScaleFactor: 1 });
  const hintMs = await waitFor('document.getElementById("btnSwitchSource").offsetWidth > 0', 8000);
  const goldMs = hintMs + await waitFor('document.getElementById("bannerText").textContent.includes("都连不上")', 20000);
  assert.match(await run('document.getElementById("bannerText").textContent'), /都连不上.*gatenode\.cash 返回网站验证页/);
  assert.equal(await run('document.getElementById("apiSource").offsetWidth'), 0, '手机上域名列表原本收在更多菜单里');
  await page.send('Runtime.evaluate', { expression: 'document.getElementById("btnSwitchSource").click()', userGesture: true });
  assert.ok(await run('document.getElementById("apiSource").offsetWidth > 0 && document.activeElement.id === "apiSource"'), '点切换域名应直接打开列表');
  assert.ok(await run('document.documentElement.scrollWidth <= 375'));

  // 永续：自动换到 fx-api；再次打开直接走记住的线路
  await run('__goldTest.switchMarket("eth"); true');
  const firstMs = await waitFor(loaded, 30000);
  await reload();
  const againMs = await waitFor(loaded, 5000);
  assert.ok(againMs < 4000, '第二次打开不该再等被拦的域名 ' + againMs);

  // 手动切换：默认域名还在卡着时也立即生效，清掉旧记录并从所选域名开始
  await run('localStorage.removeItem("gold-minute-api-health"); true');
  await reload();
  await run(`(() => { window.__old = 1; const s = document.getElementById('apiSource'); s.value = 'fx-api.gateio.ws'; s.dispatchEvent(new Event('change')); return true; })()`);
  await waitFor('!window.__old && !!window.__goldTest', 8000);
  const pickedMs = await waitFor(loaded, 15000);
  assert.equal(await run('document.getElementById("apiSource").value'), 'fx-api.gateio.ws');
  console.log('PASS blocked domain in browser: switch button ' + hintMs + 'ms, gold notice ' + goldMs + 'ms, first perp load ' + firstMs + 'ms, next visit ' + againMs + 'ms, manual switch ' + pickedMs + 'ms');
} finally {
  if (page) page.close();
  if (server) server.proc.kill();
  held.forEach((s) => s.destroy());
  tarpit.close();
  await sleep(500);
  await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
