'use strict';

// 只接受本机页面明确发起的新闻解读。由服务端重新构造固定模型请求，不能传入任意方法、请求头或提示词。
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { lookup } = require('node:dns/promises');
const { Readable } = require('node:stream');

const LIMIT = 24 * 1024;
const localSocket = (ip) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
const privateRanges = new net.BlockList();
for (const cidr of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3']) {
  const [ip, bits] = cidr.split('/');
  privateRanges.addSubnet(ip, Number(bits));
}
const global6 = new net.BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
privateRanges.addSubnet('2001::', 23, 'ipv6');
privateRanges.addSubnet('2001:db8::', 32, 'ipv6');
privateRanges.addSubnet('2002::', 16, 'ipv6');

function publicAddress(ip) {
  const family = net.isIP(ip);
  if (family === 4) return !privateRanges.check(ip);
  return family === 6 && global6.check(ip, 'ipv6') && !privateRanges.check(ip, 'ipv6');
}

function localPage(req, header = 'x-news-analysis') {
  if (!localSocket(req.socket.remoteAddress) || !localSocket(req.socket.localAddress)) return false;
  const host = req.headers.host;
  const port = req.socket.localPort === 80 ? '' : ':' + req.socket.localPort;
  return ['localhost', '127.0.0.1', '[::1]'].some((name) => host === name + port) &&
    req.headers.origin === 'http://' + host && req.headers[header] === '1' &&
    (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin') &&
    /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '');
}

async function readJson(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw Error();
  const parts = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw Error();
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

async function readRequest(req) {
  const { config, items } = await readJson(req, LIMIT);
  if (typeof config?.url !== 'string' || config.url.length > 2048 ||
      typeof config.model !== 'string' || config.model.length > 200 ||
      (config.key !== undefined && (typeof config.key !== 'string' || config.key.length > 8192)) ||
      !Array.isArray(items) || !items.length || items.length > 3) throw Error();
  return { config, items };
}

// 对外只允许使用 HTTPS 的模型接口。检查所有解析结果，连接时固定已核对的地址，保留原域名进行 TLS 校验。
// 本机模型仅接受显式回环地址和模型路径，不能指回当前分钟台服务。
async function destination(url, port, resolve = lookup) {
  const target = new URL(url);
  if (target.username || target.password || target.search || target.hash ||
      !/\/(?:responses|chat\/completions|messages)$/i.test(target.pathname) ||
      /%2f|%5c|%00/i.test(target.pathname)) return null;
  const host = target.hostname.replace(/^\[|\]$/g, '');
  if (['127.0.0.1', 'localhost', '::1'].includes(host)) {
    if (!['http:', 'https:'].includes(target.protocol) ||
        Number(target.port || (target.protocol === 'http:' ? 80 : 443)) === port) return null;
    return { address: host === '::1' ? '::1' : '127.0.0.1', family: host === '::1' ? 6 : 4 };
  }
  if (target.protocol !== 'https:') return null;
  const family = net.isIP(host);
  const addresses = family ? [{ address: host, family }] : await resolve(host, { all: true });
  if (!addresses.length || !addresses.every(({ address }) => publicAddress(address))) return null;
  return addresses.find((a) => a.family === 4) || addresses[0];
}

function requestModel(pack, address, signal) {
  return new Promise((resolve, reject) => {
    const target = new URL(pack.url);
    const client = target.protocol === 'https:' ? https : http;
    const outgoing = client.request(target, {
      method: 'POST', agent: false, signal, family: address.family,
      lookup: (_host, _options, done) => done(null, address.address, address.family),
      headers: { ...pack.headers, 'Content-Length': Buffer.byteLength(pack.body) },
    }, (response) => {
      const status = response.statusCode;
      if (status >= 300 && status < 400) {
        response.destroy();
        reject(Error());
        return;
      }
      resolve({ status, ok: status >= 200 && status < 300, body: Readable.toWeb(response) });
    });
    outgoing.on('error', reject);
    outgoing.end(pack.body);
  });
}

let active = 0;
async function interpret(req, res, send) {
  const reply = (status, value) => {
    if (!res.destroyed && !res.writableEnded) send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');
  };
  if (req.method !== 'POST') return reply(405, { code: 'relay' });
  if (req.url !== '/api/pattern-news/interpret' || !localPage(req)) return reply(403, { code: 'relay' });
  if (active >= 2) return reply(429, { code: 'rate' });
  active++;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 55000);
  const cancel = () => ctrl.abort();
  res.once('close', cancel);
  let stage = 'config';
  try {
    const { config, items } = await readRequest(req);
    const { buildNewsRequest, NewsAiError } = await import('./src/core/news-ai.js');
    const { readNewsResponse } = await import('./src/net/news-ai.js');
    const pack = buildNewsRequest(config, items);
    stage = 'connection';
    const address = await destination(pack.url, req.socket.localPort);
    if (!address) return reply(400, { code: 'target' });
    ctrl.signal.throwIfAborted();
    const response = await requestModel(pack, address, ctrl.signal);
    try {
      const answer = await readNewsResponse(response, items.length);
      reply(200, { answer });
    } catch (error) {
      if (!(error instanceof NewsAiError)) throw error;
      reply(502, { code: error.code, status: error.status });
    }
  } catch {
    reply(stage === 'config' ? 400 : 502, { code: ctrl.signal.aborted ? 'timeout' : stage });
  } finally {
    clearTimeout(timer);
    res.off('close', cancel);
    active--;
  }
}

module.exports = { interpret, destination, localPage, readJson, requestModel };
