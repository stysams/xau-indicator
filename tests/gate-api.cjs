'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '..');
function config(host) {
  const context = { process: { env: host === undefined ? {} : { GATE_API_HOST: host } }, module: { exports: {} } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'gate-api.js'), 'utf8'), context);
  return context.module.exports;
}
assert.equal(config().API_HOST, 'api.gateio.ws');
assert.equal(config('www.gatenode.cash').API_HOST, 'www.gatenode.cash');
for (const host of ['', 'https://www.gatenode.cash/', 'host:443', 'host/path', 'host?x', '-host.com', 'a..com', ' host.com', 'a'.repeat(64) + '.com']) {
  assert.throws(() => config(host), /GATE_API_HOST/);
}
async function check(entry, host, mode, selected, futures = false) {
  let handler, options, request, output;
  const dependencies = {
    './gate-api': config(host),
    https: { get(opts, callback) {
      options = opts;
      request = new EventEmitter();
      request.destroy = (err) => request.emit('error', err);
      queueMicrotask(() => {
        if (mode === 'timeout') return request.emit('timeout');
        const response = new EventEmitter();
        response.statusCode = mode === 'rate' ? 429 : 200;
        callback(response);
        response.emit('data', Buffer.from(mode === 'html' ? '<script>verify()</script>' : '{"ok":true}'));
        response.emit('end');
      });
      return request;
    } },
    http: { createServer(fn) { handler = fn; return { on() {}, listen() {} }; } },
    readline: { createInterface() { return { on(event, fn) { handler = fn; } }; } },
  };
  const context = {
    require: (name) => dependencies[name] || require(name),
    __dirname: root, Buffer, URL,
    process: { env: {}, stdin: {}, stderr: { write() {} }, stdout: { write(data) { output = JSON.parse(data); } } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, entry), 'utf8'), context);
  const requestPath = futures ? '/api/v4/futures/usdt/candlesticks?contract=BTC_USDT&interval=1m&limit=42' : '/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=5m&limit=42';
  if (entry === 'serve.js') {
    handler({ method: 'GET', url: requestPath, headers: selected === undefined ? {} : { 'x-gate-api-host': selected } }, {
      writeHead(status) { output = { status }; },
      end(body) { output.body = JSON.parse(body.toString()); },
    });
  } else {
    await handler(JSON.stringify({ id: 1, method: 'tools/call', params: { name: 'gate_cfd_get_klines', arguments: { symbol: 'XAUUSD', kline_type: '5m', limit: 42 } } }));
  }
  await new Promise(setImmediate);
  if (selected && !['api.gateio.ws', 'www.gatenode.cash'].includes(selected)) {
    assert.equal(options, undefined);
    assert.equal(output.status, 400);
    assert.equal(output.body.label, 'INVALID_API_HOST');
    return;
  }
  assert.equal(options.host, selected || host || 'api.gateio.ws');
  assert.equal(options.path, requestPath);
  assert.equal(options.timeout, entry === 'serve.js' ? 6000 : 15000);
  if (mode === 'html' || mode === 'timeout') {
    const error = entry === 'serve.js' ? output.body.message : output.result.content[0].text;
    if (mode === 'html') assert.ok(error.includes(selected || host || 'api.gateio.ws'));
    assert.match(error, mode === 'html' ? /非 JSON.*网站验证/ : /超时/);
    if (entry === 'serve.js') assert.equal(output.status, 502);
    else assert.equal(output.result.isError, true);
  } else if (entry === 'serve.js') {
    assert.equal(output.status, mode === 'rate' ? 429 : 200);
    assert.equal(output.body.ok, true);
  } else assert.equal(JSON.parse(output.result.content[0].text).ok, true);
}
(async () => {
  for (const entry of ['serve.js', 'server.js']) {
    for (const host of [undefined, 'www.gatenode.cash']) {
      for (const mode of ['json', 'html', 'timeout', 'rate']) await check(entry, host, mode);
    }
  }
  for (const selected of ['api.gateio.ws', 'www.gatenode.cash', 'localhost', 'https://www.gatenode.cash/', ['api.gateio.ws']]) {
    for (const mode of ['json', 'html', 'timeout']) {
      await check('serve.js', 'custom.example.com', mode, selected, true);
    }
  }

  // 2) serve.js: HOST 环境变量、Singleflight 合并、TTL 缓存、全局 <= 3 并发队列、HTML 429 透传与冷却
  {
    let handler, listenedHost;
    let upstreamCount = 0;
    let live = 0;
    let peak = 0;
    let nextMode = 'json';
    let delayMs = 40;
    const dependencies = {
      './gate-api': config(),
      https: {
        get(opts, callback) {
          upstreamCount += 1;
          live += 1;
          peak = Math.max(peak, live);
          const req = new EventEmitter();
          req.destroy = (err) => req.emit('error', err);
          setTimeout(() => {
            live -= 1;
            const res = new EventEmitter();
            res.statusCode = nextMode === 'html429' ? 429 : 200;
            callback(res);
            res.emit('data', Buffer.from(nextMode === 'html429' ? '<html>Too Many Requests</html>' : JSON.stringify({ path: opts.path })));
            res.emit('end');
          }, delayMs);
          return req;
        },
      },
      http: {
        createServer(fn) {
          handler = fn;
          return { on() {}, listen(_port, host, cb) { listenedHost = host; if (cb) cb(); } };
        },
      },
    };
    let shift = 0;
    const context = {
      require: (name) => dependencies[name] || require(name),
      __dirname: root, Buffer, URL, setTimeout, clearTimeout, Date: { now: () => Date.now() + shift },
      process: { env: { HOST: '0.0.0.0' }, stderr: { write() {} } },
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'serve.js'), 'utf8'), context);
    assert.equal(listenedHost, '0.0.0.0', '支持 HOST 环境变量绑定多机地址');

    function callServe(url) {
      return new Promise((resolve) => {
        let status, headers;
        handler({ method: 'GET', url, headers: {} }, {
          writeHead(s, h) { status = s; headers = h || {}; },
          end(body) { resolve({ status, headers, body: JSON.parse(body.toString()) }); },
        });
      });
    }

    // 2a) Singleflight: 10 个并发同 URL 请求只触发 1 次上游 https.get
    const sameUrl = '/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=1m&limit=240';
    const burst = await Promise.all(Array.from({ length: 10 }, () => callServe(sameUrl)));
    assert.equal(upstreamCount, 1, '10 并发相同请求合并为 1 次上游调用');
    assert.equal(burst.filter((r) => r.headers['X-Proxy-Cache'] === 'MISS').length, 1);
    assert.equal(burst.filter((r) => r.headers['X-Proxy-Cache'] === 'COALESCED').length, 9);
    assert.ok(burst.every((r) => r.status === 200 && r.body.path === sameUrl));

    // 2b) TTL 缓存命中: 再次请求不触发上游调用
    const hit = await callServe(sameUrl);
    assert.equal(upstreamCount, 1, 'TTL 内再次请求直接命中缓存');
    assert.equal(hit.status, 200);
    assert.equal(hit.headers['X-Proxy-Cache'], 'HIT');

    // 2b2) 缓存不跨过 K 线收盘：55 秒取到的 1 分线，57 秒可以复用，下一分钟 2 秒必须重新取
    const minuteUrl = '/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=1m&limit=241';
    const toSecond = (sec) => { shift += ((sec * 1000 - ((Date.now() + shift) % 60000)) + 60000) % 60000; };
    toSecond(55);
    assert.equal((await callServe(minuteUrl)).headers['X-Proxy-Cache'], 'MISS');
    toSecond(57);
    assert.equal((await callServe(minuteUrl)).headers['X-Proxy-Cache'], 'HIT', '同一根内复用缓存');
    toSecond(2);
    assert.equal((await callServe(minuteUrl)).headers['X-Proxy-Cache'], 'MISS', '跨过收盘后不能再给没走完的那根');

    // 2c) 全局并发队列上限 <= 3
    delayMs = 260;
    peak = 0;
    const distinctUrls = ['1m', '3m', '5m', '15m', '1h', '4h'].map((tf) => '/api/v4/tradfi/symbols/XAUUSD/klines?kline_type=' + tf + '&limit=180');
    const results = await Promise.all(distinctUrls.map(callServe));
    assert.ok(results.every((r) => r.status === 200), '不同周期均成功返回');
    assert.ok(peak <= 3 && peak >= 2, 'serve.js 全局并发上限控制在 <= 3，实测 peak=' + peak);

    // 2d) 上游 HTML 429 原样保留 429 状态码，且冷却期内直接拦截不再打上游
    delayMs = 10;
    nextMode = 'html429';
    const before429 = upstreamCount;
    const r429 = await callServe('/api/v4/tradfi/symbols/USIDX/klines?kline_type=1m&limit=10');
    assert.equal(r429.status, 429, '非 JSON 的 429 不应被改写成 502');
    assert.equal(r429.body.label, 'TOO_MANY_REQUESTS');
    assert.equal(upstreamCount, before429 + 1);
    const rCool = await callServe('/api/v4/tradfi/symbols/USIDX/klines?kline_type=5m&limit=10');
    assert.equal(rCool.status, 429, '服务端 429 冷却期内直接返回 429');
    assert.equal(upstreamCount, before429 + 1, '冷却期内不再向上游发请求');
  }

  // 3) server.js (MCP): 并发 tools/call 受限在 <= 2 并发
  {
    let onLine;
    let live = 0;
    let peak = 0;
    let responses = 0;
    const dependencies = {
      './gate-api': config(),
      https: {
        get(_opts, callback) {
          live += 1;
          peak = Math.max(peak, live);
          const req = new EventEmitter();
          req.destroy = (err) => req.emit('error', err);
          setTimeout(() => {
            live -= 1;
            const res = new EventEmitter();
            res.statusCode = 200;
            callback(res);
            res.emit('data', Buffer.from('{"ok":true}'));
            res.emit('end');
          }, 260);
          return req;
        },
      },
      readline: { createInterface() { return { on(_ev, fn) { onLine = fn; } }; } },
    };
    const context = {
      require: (name) => dependencies[name] || require(name),
      __dirname: root, Buffer, URL, setTimeout, clearTimeout,
      process: { env: {}, stdin: {}, stderr: { write() {} }, stdout: { write() { responses += 1; } } },
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'server.js'), 'utf8'), context);
    await Promise.all([1, 2, 3, 4, 5].map((id) => onLine(JSON.stringify({
      id,
      method: 'tools/call',
      params: { name: 'gate_cfd_get_klines', arguments: { symbol: 'XAUUSD', kline_type: '1m', limit: 10 } },
    }))));
    assert.equal(responses, 5, 'MCP 5 次并发调用全部完成');
    assert.ok(peak <= 2 && peak >= 1, 'MCP 并发上限控制在 <= 2，实测 peak=' + peak);
  }

  // 4) 被拦的域名不拖住其它域名；连续失败后立即报错，不再逐个等超时
  {
    let handler;
    const hits = [];
    const hung = [];
    const dependencies = {
      './gate-api': config(),
      https: {
        get(opts, callback) {
          hits.push(opts.host);
          const req = new EventEmitter();
          req.destroy = (err) => req.emit('error', err);
          if (opts.host === 'api.gateio.ws') hung.push(req);
          else setImmediate(() => {
            const res = new EventEmitter();
            res.statusCode = 200;
            callback(res);
            res.emit('data', Buffer.from('[]'));
            res.emit('end');
          });
          return req;
        },
      },
      http: { createServer(fn) { handler = fn; return { on() {}, listen() {} }; } },
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'serve.js'), 'utf8'), {
      require: (name) => dependencies[name] || require(name),
      __dirname: root, Buffer, URL, setTimeout, clearTimeout,
      process: { env: {}, stderr: { write() {} } },
    });
    const call = (limit, host) => new Promise((resolve) => {
      let status;
      handler({ method: 'GET', url: '/api/v4/futures/usdt/candlesticks?contract=ETH_USDT&interval=1m&limit=' + limit, headers: host ? { 'x-gate-api-host': host } : {} }, {
        writeHead(s) { status = s; }, end(body) { resolve({ status, body: JSON.parse(body.toString()) }); },
      });
    });
    const stuck = [1, 2, 3, 4, 5, 6].map((n) => call(n));
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(hung.length, 3, '被拦域名占满自己的 3 个位置');
    const started = Date.now();
    assert.equal((await call(1, 'fx-api.gateio.ws')).status, 200);
    assert.ok(Date.now() - started < 300, '其它域名不排在被拦域名后面');
    hung.forEach((req) => req.emit('timeout'));
    const failed = await Promise.all(stuck);
    assert.ok(failed.every((r) => r.status === 502 && /超时/.test(r.body.message)));
    assert.equal(hits.filter((h) => h === 'api.gateio.ws').length, 3, '排队中的请求直接报错，不再访问被拦域名');
  }

  // 5) 推送转发：上游接通后才应答浏览器，且应答值符合 RFC 6455 的示例，否则浏览器会拒绝连接
  {
    const on = {};
    const up = Object.assign(new EventEmitter(), { setNoDelay() {}, write() {}, destroy() {} });
    const dependencies = {
      './gate-api': config(),
      tls: { connect: () => up },
      http: { createServer() { return { on(ev, fn) { on[ev] = fn; }, listen() {} }; } },
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'serve.js'), 'utf8'), {
      require: (name) => dependencies[name] || require(name),
      __dirname: root, Buffer, URL, setTimeout, clearTimeout,
      process: { env: {}, stderr: { write() {} } },
    });
    let sent = '';
    const socket = Object.assign(new EventEmitter(), { setTimeout() {}, setNoDelay() {}, write(d) { sent += d; }, end() {}, destroy() {} });
    on.upgrade({ url: '/ws/tradfi', headers: { 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } }, socket, Buffer.alloc(0));
    assert.equal(sent, '', '上游没接通前不应答，页面才会继续轮询');
    up.emit('data', Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n'));
    assert.match(sent, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
    socket.emit('close');
  }

  console.log('PASS Gate REST configuration, proxy/MCP requests, cache, singleflight and rate limits');
})().catch((error) => { console.error(error); process.exitCode = 1; });
