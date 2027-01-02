#!/usr/bin/env node
'use strict';

/**
 * 分钟台本地服务
 * 1. 提供 gold-minute.html
 * 2. 把 /api/v4/tradfi/*、/api/v4/futures/* 转发到 GATE_API_HOST（默认 api.gateio.ws）
 * 3. 把 /ws/tradfi 转到 fx-ws.gateio.ws/v4/ws/tradfi
 * 4. 把 /ws/futures 转到 fx-ws.gateio.ws/v4/ws/usdt（USDT 永续）
 * 5. 按需读取金十数据 MCP 的快讯资讯和美联储官方订阅源，由 /api/pattern-news 提供给页面
 * 6. 用户手动启用本机转发后，接收本机同源页面对 /api/pattern-news/interpret 的新闻解读请求，
 *    以及 /api/ai/analyze 的行情分析请求
 */

const http = require('http');
const https = require('https');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = path.resolve(__dirname);
const { pageApiHost, parseJson } = require('./gate-api');
const API_ALLOW = [/^\/api\/v4\/tradfi(\/|$)/, /^\/api\/v4\/futures(\/|$)/];
const UPSTREAM_MAX_ACTIVE = 3;
const UPSTREAM_SPACING_MS = 200;
const UPSTREAM_TIMEOUT_MS = 6000;
// 同一域名连续失败这么多次就暂停访问一会儿，期间立即报错，让页面马上换线
const HOST_DOWN_FAILS = 2;
const HOST_DOWN_MS = 10000;
const WS_READY_TIMEOUT_MS = 7000;
const RATE_COOLDOWN_MS = 8000;
const CACHE_MAX = 256;
const TF_CACHE_TTL_MS = {
  '10s': 5000,
  '1m': 15000,
  '3m': 30000,
  '5m': 30000,
  '15m': 30000,
  '30m': 60000,
  '1h': 60000,
  '4h': 60000,
  '8h': 60000,
  '1d': 60000,
  '7d': 60000,
};
const TF_SPAN_MS = { '10s': 10000, '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000 };
const apiCache = new Map();
const apiInflight = new Map();
const hostRetryAt = new Map();
const hostHealth = new Map();
// 每个域名各排各的队：一个域名被拦，不能拖住其它域名的请求
const hostQueues = new Map();
const scheduleTimer = typeof setTimeout === 'function' ? setTimeout : (fn) => { fn(); return 0; };
const WS_HOST = 'fx-ws.gateio.ws';
const WS_MAP = {
  '/ws/tradfi': '/v4/ws/tradfi',
  '/ws/futures': '/v4/ws/usdt',
};
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function send(res, status, body, type) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function safePath(urlPath) {
  const raw = decodeURIComponent(String(urlPath || '/').split('?')[0]);
  const rel = raw.replace(/^\/+/, '') || 'gold-minute.html';
  const resolved = path.resolve(ROOT, rel);
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) return null;
  // 只提供页面资源。.jin10-token、.git 等点开头的路径和其他类型的文件不能从网页读到
  if (path.relative(ROOT, resolved).split(path.sep).some((part) => part.startsWith('.')) ||
      !TYPES[path.extname(resolved)]) return null;
  return resolved;
}

function cacheTtlMs(incoming) {
  const tf = incoming.searchParams.get('kline_type') || incoming.searchParams.get('interval') || '';
  return TF_CACHE_TTL_MS[tf] || 5000;
}

// 缓存与合并请求都不能跨过 K 线收盘：收盘前取到的最后一根还没走完，页面拿到后不会再轮询纠正。
// 把当前是第几根并入键里，过了收盘自然换新键。1 小时及以上都在整点收盘，按小时分段
function barSlot(incoming) {
  const tf = incoming.searchParams.get('kline_type') || incoming.searchParams.get('interval') || '';
  return tf ? Math.floor(Date.now() / (TF_SPAN_MS[tf] || 3600000)) : '';
}

function cacheGet(key) {
  const hit = apiCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    apiCache.delete(key);
    return null;
  }
  return hit.body;
}

function cacheSet(key, body, ttlMs) {
  if (!(ttlMs > 0)) return;
  const now = Date.now();
  if (apiCache.size >= CACHE_MAX && !apiCache.has(key)) {
    for (const [k, v] of apiCache) {
      if (v.expiresAt <= now) apiCache.delete(k);
    }
    if (apiCache.size >= CACHE_MAX) {
      const oldest = apiCache.keys().next().value;
      if (oldest !== undefined) apiCache.delete(oldest);
    }
  }
  apiCache.set(key, { body, expiresAt: now + ttlMs });
}

function pumpUpstream(q) {
  if (q.timer || q.active >= UPSTREAM_MAX_ACTIVE || !q.waiting.length) return;
  const wait = q.lastStart + UPSTREAM_SPACING_MS - Date.now();
  if (wait > 0) {
    q.timer = scheduleTimer(() => { q.timer = 0; pumpUpstream(q); }, wait);
    return;
  }
  q.active += 1;
  q.lastStart = Date.now();
  q.waiting.shift()();
  pumpUpstream(q);
}

async function runQueuedUpstream(apiHost, fn) {
  let q = hostQueues.get(apiHost);
  if (!q) hostQueues.set(apiHost, q = { waiting: [], active: 0, lastStart: 0, timer: 0 });
  await new Promise((resolve) => {
    q.waiting.push(resolve);
    pumpUpstream(q);
  });
  try {
    return await fn();
  } finally {
    q.active -= 1;
    pumpUpstream(q);
  }
}

function hostFailed(apiHost, message) {
  const h = hostHealth.get(apiHost) || { fails: 0, until: 0, message: '' };
  h.fails += 1;
  h.message = message;
  if (h.fails >= HOST_DOWN_FAILS) h.until = Date.now() + HOST_DOWN_MS;
  hostHealth.set(apiHost, h);
}

function upstreamError(message) {
  return { status: 502, body: Buffer.from(JSON.stringify({ label: 'UPSTREAM', message })) };
}

function fetchUpstream(apiHost, pathWithQuery, cacheKey, ttlMs) {
  return runQueuedUpstream(apiHost, () => new Promise((resolve) => {
    const retryAt = hostRetryAt.get(apiHost) || 0;
    const now = Date.now();
    const health = hostHealth.get(apiHost);
    if (health && health.until > now) {
      resolve(upstreamError(health.message));
      return;
    }
    if (retryAt > now) {
      const wait = Math.ceil((retryAt - now) / 1000);
      resolve({
        status: 429,
        body: Buffer.from(JSON.stringify({ label: 'TOO_MANY_REQUESTS', message: '上游接口限流，请 ' + wait + ' 秒后重试' })),
      });
      return;
    }

    const up = https.get(
      {
        host: apiHost,
        path: pathWithQuery,
        headers: { Accept: 'application/json' },
        timeout: UPSTREAM_TIMEOUT_MS,
      },
      (upRes) => {
        const chunks = [];
        upRes.on('data', (c) => chunks.push(c));
        upRes.on('end', () => {
          const body = Buffer.concat(chunks);
          const status = upRes.statusCode || 502;
          if (status === 429) {
            hostRetryAt.set(apiHost, Date.now() + RATE_COOLDOWN_MS);
            try {
              parseJson(body.toString('utf8'), apiHost);
              resolve({ status: 429, body });
            } catch (_) {
              resolve({
                status: 429,
                body: Buffer.from(JSON.stringify({
                  label: 'TOO_MANY_REQUESTS',
                  message: '上游 ' + apiHost + ' 返回限流(429)，请 8 秒后重试',
                })),
              });
            }
            return;
          }
          let parsed;
          try {
            parsed = parseJson(body.toString('utf8'), apiHost);
          } catch (err) {
            hostFailed(apiHost, err.message);
            resolve(upstreamError(err.message));
            return;
          }
          hostHealth.delete(apiHost);
          if (status === 200 && !(parsed && !Array.isArray(parsed) && parsed.label)) {
            cacheSet(cacheKey, body, ttlMs);
          }
          resolve({ status, body });
        });
      }
    );
    up.on('timeout', () => up.destroy(new Error('上游 ' + apiHost + ' 连接超时')));
    up.on('error', (err) => {
      const message = err && err.message ? err.message : String(err);
      hostFailed(apiHost, message);
      resolve(upstreamError(message));
    });
  }));
}

function proxyApi(req, res) {
  const incoming = new URL(req.url, 'http://127.0.0.1');
  if (!API_ALLOW.some((re) => re.test(incoming.pathname))) {
    send(res, 404, JSON.stringify({ label: 'NOT_FOUND', message: '只转发 TradFi 与永续公共接口' }), 'application/json; charset=utf-8');
    return;
  }

  let apiHost;
  try {
    apiHost = pageApiHost(req.headers && req.headers['x-gate-api-host']);
  } catch (err) {
    send(res, 400, JSON.stringify({ label: 'INVALID_API_HOST', message: err.message }), 'application/json; charset=utf-8');
    return;
  }

  const pathWithQuery = incoming.pathname + incoming.search;
  const cacheKey = apiHost + '|' + pathWithQuery + '|' + barSlot(incoming);
  const cached = cacheGet(cacheKey);
  if (cached) {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Proxy-Cache': 'HIT',
    });
    res.end(cached);
    return;
  }

  let cacheTag = 'MISS';
  let job = apiInflight.get(cacheKey);
  if (job) {
    cacheTag = 'COALESCED';
  } else {
    const ttlMs = cacheTtlMs(incoming);
    job = fetchUpstream(apiHost, pathWithQuery, cacheKey, ttlMs).finally(() => {
      if (apiInflight.get(cacheKey) === job) apiInflight.delete(cacheKey);
    });
    apiInflight.set(cacheKey, job);
  }

  job.then((out) => {
    res.writeHead(out.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Proxy-Cache': cacheTag,
    });
    res.end(out.body);
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function wsAccept(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}

function encodeFrame(opcode, data, masked) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = (masked ? 0x80 : 0) | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = (masked ? 0x80 : 0) | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = (masked ? 0x80 : 0) | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!masked) return Buffer.concat([header, payload]);
  const mask = crypto.randomBytes(4);
  const out = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) out[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, out]);
}

class WsReader {
  constructor() {
    this.buf = Buffer.alloc(0);
  }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const frames = [];
    for (;;) {
      const frame = this.tryRead();
      if (!frame) break;
      frames.push(frame);
    }
    return frames;
  }
  tryRead() {
    if (this.buf.length < 2) return null;
    const b1 = this.buf[1];
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let off = 2;
    if (len === 126) {
      if (this.buf.length < 4) return null;
      len = this.buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (this.buf.length < 10) return null;
      const big = this.buf.readBigUInt64BE(2);
      if (big > 1024n * 1024n) return { error: true };
      len = Number(big);
      off = 10;
    }
    const maskOff = off;
    if (masked) off += 4;
    if (this.buf.length < off + len) return null;
    let payload = this.buf.subarray(off, off + len);
    if (masked) {
      const mask = this.buf.subarray(maskOff, maskOff + 4);
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    }
    const opcode = this.buf[0] & 0x0f;
    this.buf = this.buf.subarray(off + len);
    return { opcode, payload };
  }
}

function connectUpstream(wsPath, onReady, onFrame, onDead) {
  const key = crypto.randomBytes(16).toString('base64');
  const sock = tls.connect({ host: WS_HOST, port: 443, servername: WS_HOST });
  let handshake = Buffer.alloc(0);
  let upgraded = false;
  const reader = new WsReader();
  let dead = false;

  function fail(err) {
    if (dead) return;
    dead = true;
    clearTimeout(readyTimer);
    onDead(err && err.message ? err.message : err);
    try { sock.destroy(); } catch (e) {}
  }

  const readyTimer = setTimeout(() => fail(new Error('upstream handshake timeout')), WS_READY_TIMEOUT_MS);
  sock.setNoDelay(true);
  sock.on('secureConnect', () => {
    sock.write(
      'GET ' + wsPath + ' HTTP/1.1\r\n' +
        'Host: ' + WS_HOST + '\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + key + '\r\n' +
        'Sec-WebSocket-Version: 13\r\n' +
        '\r\n'
    );
  });
  sock.on('data', (chunk) => {
    if (dead) return;
    if (!upgraded) {
      handshake = Buffer.concat([handshake, chunk]);
      const idx = handshake.indexOf('\r\n\r\n');
      if (idx < 0) return;
      const head = handshake.subarray(0, idx).toString('utf8');
      const rest = handshake.subarray(idx + 4);
      if (!/^HTTP\/1\.[01] 101/i.test(head)) {
        fail(new Error(head.split('\r\n')[0] || 'upstream handshake failed'));
        return;
      }
      upgraded = true;
      clearTimeout(readyTimer);
      onReady(sock);
      if (rest.length) reader.push(rest).forEach(onFrame);
      return;
    }
    reader.push(chunk).forEach(onFrame);
  });
  sock.on('error', (err) => fail(err));
  sock.on('close', () => fail(new Error('upstream closed')));
  return sock;
}

function proxyWs(req, socket, head, wsPath) {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  socket.setTimeout(0);
  socket.setNoDelay(true);
  if (head && head.length) socket.unshift(head);

  const reader = new WsReader();
  let closed = false;
  let upSock = null;
  let ready = false;
  const queue = [];

  function closeBoth(why) {
    if (closed) return;
    closed = true;
    try { if (upSock) upSock.destroy(); } catch (e) {}
    try { socket.end(ready ? undefined : 'HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); } catch (e) {}
  }

  function sendUp(opcode, payload) {
    if (!ready || !upSock) return;
    try { upSock.write(encodeFrame(opcode, payload, true)); } catch (e) { closeBoth(); }
  }

  function sendDown(opcode, payload) {
    try { socket.write(encodeFrame(opcode, payload, false)); } catch (e) { closeBoth(); }
  }

  upSock = connectUpstream(
    wsPath,
    () => {
      if (closed) return;
      // 上游接通后才应答浏览器。提前应答会让页面误以为推送在线，停掉轮询
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          'Sec-WebSocket-Accept: ' +
          wsAccept(key) +
          '\r\n\r\n'
      );
      ready = true;
      queue.forEach((item) => sendUp(item.opcode, item.payload));
      queue.length = 0;
    },
    (frame) => {
      if (closed || frame.error) { closeBoth('up frame error'); return; }
      if (frame.opcode === 8) { closeBoth('up close opcode'); return; }
      if (frame.opcode === 9) { sendUp(10, frame.payload); return; }
      if (frame.opcode === 10) return;
      if (frame.opcode === 1 || frame.opcode === 2) sendDown(frame.opcode, frame.payload);
    },
    closeBoth
  );

  socket.on('data', (chunk) => {
    const frames = reader.push(chunk);
    for (const frame of frames) {
      if (frame.error) { closeBoth('client frame error'); return; }
      if (frame.opcode === 8) { closeBoth('client close opcode'); return; }
      if (frame.opcode === 9) { sendDown(10, frame.payload); continue; }
      if (frame.opcode === 10) continue;
      if (frame.opcode === 1 || frame.opcode === 2) {
        if (ready) sendUp(frame.opcode, frame.payload);
        else queue.push(frame);
      }
    }
  });
  socket.on('close', () => closeBoth('client socket close'));
  socket.on('error', (err) => closeBoth('client socket error ' + (err && err.message)));
}

const server = http.createServer((req, res) => {
  if (req.url.split('?')[0] === '/api/pattern-news/interpret') {
    require('./news-interpret.cjs').interpret(req, res, send);
    return;
  }
  if (req.url.split('?')[0] === '/api/ai/analyze') {
    require('./ai-analyze.cjs').analyze(req, res, send);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8');
    return;
  }

  if (req.url.split('?')[0] === '/api/research-rates') {
    const type = 'application/json; charset=utf-8';
    if (req.url.includes('?')) {
      send(res, 400, JSON.stringify({ message: '日度利率接口不接收查询参数' }), type);
      return;
    }
    const { researchRates } = require('./research-rates.cjs');
    researchRates().then(
      (data) => send(res, 200, JSON.stringify(data), type),
      () => send(res, 503, JSON.stringify({ message: '日度利率服务暂时不可用' }), type)
    );
    return;
  }

  if (req.url.split('?')[0] === '/api/pattern-news') {
    const type = 'application/json; charset=utf-8';
    if (req.url.includes('?')) {
      send(res, 400, JSON.stringify({ message: '新闻接口不接收查询参数' }), type);
      return;
    }
    const { patternNews } = require('./jin10-news.cjs');
    patternNews().then(
      (data) => send(res, 200, JSON.stringify(data), type),
      () => send(res, 503, JSON.stringify({ message: '新闻服务暂时不可用' }), type)
    );
    return;
  }

  if (req.url.startsWith('/api/')) {
    proxyApi(req, res);
    return;
  }

  const file = safePath(req.url === '/' ? '/gold-minute.html' : req.url);
  if (!file) {
    send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
    return;
  }

  fs.readFile(file, (err, data) => {
    if (err) {
      send(res, 404, 'Not Found', 'text/plain; charset=utf-8');
      return;
    }
    send(res, 200, data, TYPES[path.extname(file)] || 'application/octet-stream');
  });
});

server.on('upgrade', (req, socket, head) => {
  const pathname = String(req.url || '').split('?')[0];
  const wsPath = WS_MAP[pathname];
  if (!wsPath) {
    socket.destroy();
    return;
  }
  proxyWs(req, socket, head, wsPath);
});

server.listen(PORT, HOST, () => {
  process.stderr.write('分钟台  http://' + HOST + ':' + PORT + '\n');
});
