'use strict';

// 金十数据 MCP（Streamable HTTP）的最小客户端。地址固定，只由本机服务端访问，令牌不会发给页面。
const fs = require('node:fs');
const path = require('node:path');

const ENDPOINT = 'https://mcp.jin10.com/mcp';
const PROTOCOL = '2025-06-18';
// 记事本可能自动加上 .txt，两种文件名都认。
const TOKEN_FILES = ['.jin10-token', '.jin10-token.txt'].map((name) => path.join(__dirname, name));
const MAX_BYTES = 2 * 1024 * 1024;

// code 会原样交给页面，只用固定几种，不带上游原文。
class FeedError extends Error {
  constructor(code, retryMs = 0) {
    super('金十数据：' + code);
    this.code = code;
    this.retryMs = retryMs;
  }
}

// 环境变量优先，其次是项目目录下的 .jin10-token。每次检查都重新读取，填好后不必重启。
function readToken(env = process.env, files = TOKEN_FILES) {
  let text = env.JIN10_MCP_TOKEN || '';
  for (const file of files) {
    if (text.trim()) break;
    try {
      const raw = fs.readFileSync(file);
      // 记事本和 PowerShell 可能存成带 BOM 的 UTF-8 或 UTF-16。
      text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
    } catch { /* 文件不存在 */ }
  }
  const token = text.replace(/^\uFEFF/, '').trim().replace(/^Bearer\s+/i, '');
  return /^[\x21-\x7e]{8,4096}$/.test(token) ? token : '';
}

async function readBody(res) {
  const parts = [];
  let bytes = 0;
  for await (const chunk of res.body || []) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new FeedError('format');
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}

// 服务端可以回一段 JSON，也可以回事件流。事件流里可能夹着通知，按编号取本次的应答。
function pickReply(text, type, id) {
  const payloads = /text\/event-stream/i.test(type)
    ? text.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/)
      .filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n')).filter(Boolean)
    : [text];
  for (const raw of payloads) {
    let message;
    try { message = JSON.parse(raw); } catch { continue; }
    if (message?.id === id) return message;
  }
  throw new FeedError('format');
}

function createJin10Client(request = fetch) {
  let token = '';
  let session = null;
  let serial = 0;

  async function post(body, signal, current) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer ' + token,
    };
    if (current) headers['MCP-Protocol-Version'] = current.protocol;
    if (current?.id) headers['Mcp-Session-Id'] = current.id;
    const res = await request(ENDPOINT, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error' });
    if (res.ok) return res;
    await res.body?.cancel().catch(() => {});
    if (res.status === 401 || res.status === 403) throw new FeedError('auth');
    if (res.status === 429) throw new FeedError('limit', (Number(res.headers.get('retry-after')) || 0) * 1000);
    throw new FeedError(current?.id && (res.status === 404 || res.status === 400) ? 'session' : 'upstream');
  }

  async function rpc(method, params, signal, current) {
    const id = ++serial;
    const res = await post({ jsonrpc: '2.0', id, method, params }, signal, current);
    const message = pickReply(await readBody(res), res.headers.get('content-type') || '', id);
    if (message.error || !message.result) throw new FeedError('upstream');
    return { result: message.result, res };
  }

  async function open(signal) {
    const { result, res } = await rpc('initialize', {
      protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'mcp-news-reader', version: '1.0.0' },
    }, signal);
    const next = { id: res.headers.get('mcp-session-id') || '', protocol: String(result.protocolVersion || PROTOCOL) };
    const ack = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal, next);
    await ack.body?.cancel().catch(() => {});
    return next;
  }

  // 并发调用共用一次握手。握手失败后清空，下次重新建立。
  function connect(signal) {
    if (!session) {
      const pending = open(signal);
      session = pending;
      pending.catch(() => { if (session === pending) session = null; });
    }
    return session;
  }

  async function call(name, args, signal) {
    for (let attempt = 0; ; attempt++) {
      const pending = connect(signal);
      const current = await pending;
      try {
        const { result } = await rpc('tools/call', { name, arguments: args }, signal, current);
        if (result.isError) throw new FeedError('upstream');
        const payload = result.structuredContent ??
          JSON.parse(result.content?.find((part) => part.type === 'text')?.text ?? 'null');
        if (!payload || (payload.status != null && payload.status !== 200)) throw new FeedError('upstream');
        return payload.data ?? payload;
      } catch (error) {
        if (error.code !== 'session' || attempt) throw error;
        if (session === pending) session = null;
      }
    }
  }

  return {
    call,
    // 更换令牌后旧会话不能继续使用。
    setToken(value) {
      if (value === token) return false;
      token = value;
      session = null;
      return true;
    },
  };
}

module.exports = { ENDPOINT, FeedError, createJin10Client, readToken };
