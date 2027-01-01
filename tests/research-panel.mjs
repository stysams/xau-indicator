import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep, startServer } from './_lib/cdp.mjs';

const prefix = join(tmpdir(), 'xau-lab-');
const userDataDir = await mkdtemp(prefix);
let server, page;
try {
  server = await startServer(18641);
  page = await openPage({ url: server.origin + '/gold-minute.html', debugPort: 19753, userDataDir });
  const run = page.evalExpr;
  const click = (selector) => run('document.querySelector(' + JSON.stringify(selector) + ').click();true');
  const set = (id, value) => run(`(() => {const el=document.getElementById('${id}'); el.value='${value}'; el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const kpi = (pos) => run('document.querySelectorAll("#rsView dd")[' + pos + '].textContent');
  const waitFor = async (expr) => {
    for (let i = 0; i < 60; i++) {
      if (await run(expr)) return;
      await sleep(100);
    }
    assert.fail(expr);
  };
  await click('#btnResearch');
  await waitFor('!!document.querySelector("#rsCurve svg")');
  const original = await kpi(0);
  const net = await kpi(4);
  await set('rsCost', '0.40');
  assert.equal(await kpi(0), original);
  assert.ok(parseFloat(await kpi(4)) < parseFloat(net));
  await set('rsCost', '0.25');
  await set('rsSpan', '30');
  assert.notEqual(await kpi(0), original);
  await set('rsSpan', 'test');
  await click('#rsPatterns');
  assert.ok(await run('document.querySelectorAll("#rsView tbody tr").length > 5'));
  await click('#rsSessions');
  assert.equal(await run('document.querySelectorAll("#rsView tbody tr").length'), 4);
  await click('#rsFilters');
  assert.equal(await run('document.getElementById("rsExport").disabled'), true);
  await click('#rsCompare');
  assert.equal(await run('document.querySelectorAll("#rsView button[data-id]").length'), 4);
  await click('button[data-id="delayed"]');
  assert.equal(await run('document.getElementById("rsMode").value'), 'delayed');
  await click('#rsCompare');
  await set('rsFamily', 'exit');
  await click('button[data-id="trailing"]');
  assert.equal(await run('document.getElementById("rsMode").value'), 'trailing');
  await click('#rsCompare');
  await set('rsFamily', 'stress');
  await set('rsStress', 'trailing');
  assert.equal(await run('document.querySelectorAll("#rsView tbody tr").length'), 6);
  assert.equal(await run('document.getElementById("rsCostField").hidden'), true);
  await set('rsFamily', 'opening');
  assert.equal(await run('document.querySelectorAll("#rsView tbody tr").length'), 12);
  await set('rsCost', '0.40');
  assert.equal(await run('document.querySelectorAll("#rsView tbody tr").length'), 12);
  await set('rsCost', '0.25');
  await set('rsFamily', 'paired');
  assert.equal(await run('document.querySelectorAll("#rsView tbody tr").length'), 12);
  await set('rsFamily', 'trend');
  await click('button[data-id="classic"]');
  assert.equal(await run('document.getElementById("rsMode").value'), 'classic');
  const csv = await run(`(async () => {
    let blob;
    const save = URL.createObjectURL, download = HTMLAnchorElement.prototype.click;
    try {
      URL.createObjectURL = (b) => { blob = b; return save.call(URL,b); };
      HTMLAnchorElement.prototype.click = () => {};
      document.getElementById('rsExport').click();
      const str = await blob.text();
      return [str.includes('信号确认'), str.trim().split('\\r\\n').length - 1];
    } finally { URL.createObjectURL = save; HTMLAnchorElement.prototype.click = download; }
  })()`);
  assert.deepEqual(csv, [true, Number((await kpi(0)).replaceAll(',', ''))]);
  await click('#rsWalk');
  await set('rsWalkCost', '0.4');
  await set('rsWalkPlan', 'trailing');
  assert.ok(await run('document.querySelectorAll("#rsView button[data-fold]").length > 1'));
  await click('#rsView button[data-fold]');
  assert.equal(await run('document.querySelectorAll("#rsView tbody tr").length'), 12);
  await click('#rsView button[data-fold="-1"]');
  assert.equal(await run('document.getElementById("rsSideField").hidden'), true);
  await click('#rsExternal');
  assert.equal(await run('document.querySelectorAll("#rsView tbody tr").length'), 3);
  await set('rsSource', 'extra');
  assert.equal(await run('document.querySelectorAll("#rsView tbody tr").length'), 5);
  await run(`window._researchFetch = window.fetch; window.fetch = async (url, opts) => {
    if (String(url) === '/api/research-rates') return Response.json({ date:'2026-03-05', two:4, ten:4.1, checkedAt:Date.now() });
    if (String(url).includes('limit=100') || String(url) === '/api/pattern-news') return new Response('', {status:503});
    return window._researchFetch(url, opts);
  };true`);
  await click('#rsCheck');
  await waitFor('!document.getElementById("rsCheck").disabled');
  assert.ok(await run('document.getElementById("rsView").innerText.includes("4.10%")'));
  await run('window.fetch = window._researchFetch;delete window._researchFetch;true');
  const initial = await run('document.getElementById("research").offsetWidth');
  await run('document.getElementById("rsGrip").focus()');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft' });
  assert.equal(await run('document.getElementById("research").offsetWidth'), initial - 16);
  await click('#rsMax');
  assert.ok(await run('document.getElementById("research").offsetWidth') > initial);
  await click('#rsMax');
  const grip = await run('(() => {const b = document.getElementById("rsGrip").getBoundingClientRect(); return {x:b.x+10,y:b.y+10}})()');
  const mouse = (type, point, buttons) => page.send('Input.dispatchMouseEvent', { type, ...point, buttons, button: 'left', clickCount: 1 });
  await mouse('mousePressed', grip, 1);
  await mouse('mouseMoved', { x: 8, y: 8 }, 1);
  await mouse('mouseReleased', { x: 8, y: 8 }, 0);
  assert.deepEqual(await run('(() => {const d = document.getElementById("research");return [d.offsetWidth,d.offsetHeight]})()'), [550, 400]);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, mobile: true, deviceScaleFactor: 1 });
  await sleep(150);
  assert.equal(await run('document.getElementById("btnTopMore").offsetWidth > 0 && document.getElementById("btnResearch").offsetWidth'), 0);
  await run('document.getElementById("btnTopMore").click();true');
  assert.ok(await run('document.getElementById("btnResearch").offsetWidth > 0'));
  assert.ok(await run('document.getElementById("rsTabs").scrollWidth <= document.getElementById("rsTabs").clientWidth'));
  for (const selector of ['#rsOverview', '#rsSessions', '#rsPatterns', '#rsFilters', '#rsCompare', '#rsWalk', '#rsExternal']) {
    await click(selector);
    assert.equal(await run('document.querySelector("#rsBody").scrollWidth - document.querySelector("#rsBody").clientWidth'), 0);
  }
  await click('#rsClose');
  assert.equal(await run('document.getElementById("research").open'), false);
  await run('location.hash = "research-walk";true');
  await waitFor('document.getElementById("research").open && document.getElementById("rsWalk").getAttribute("aria-selected") === "true"');
  await click('#rsClose');
  console.log('PASS research-panel');
} finally {
  page?.close();
  server?.proc.kill();
  await sleep(500);
  if (userDataDir.startsWith(prefix) && userDataDir.length > prefix.length) {
    await rm(userDataDir, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 });
  }
}
