'use strict';
// 用 node --require 预加载：让 serve.js 眼里的主站一直没有回应，备用站返回网站验证页，fx-api 正常
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { EventEmitter } = require('node:events');

https.get = (opts, callback) => {
  const req = new EventEmitter();
  let timer = 0;
  req.destroy = (err) => { clearTimeout(timer); if (err) req.emit('error', err); };
  const reply = (body) => {
    timer = setTimeout(() => {
      const res = new EventEmitter();
      res.statusCode = 200;
      callback(res);
      res.emit('data', Buffer.from(body));
      res.emit('end');
    }, 30);
  };
  if (opts.host === 'fx-api.gateio.ws') {
    const q = new URL('http://x' + opts.path).searchParams;
    const step = { '10s': 10, '1m': 60, '3m': 180, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }[q.get('interval')] || 60;
    const end = Math.floor(Date.now() / 1000 / step) * step;
    const count = Number(q.get('limit')) || 100;
    reply(JSON.stringify(Array.from({ length: count }, (_, i) => {
      const c = 1600 + Math.sin(i / 8) * 5;
      return { t: end - (count - 1 - i) * step, o: String(c - 0.5), h: String(c + 1), l: String(c - 1), c: String(c), v: 10 };
    })));
  } else if (opts.host === 'www.gatenode.cash') reply('<!DOCTYPE html><script>verify()</script>');
  else timer = setTimeout(() => req.emit('timeout'), opts.timeout);
  return req;
};

// 推送域名：TCP 能连上，握手一直没有回应
const realConnect = tls.connect;
tls.connect = (opts, ...rest) => (opts.host === 'fx-ws.gateio.ws' ? net.connect(Number(process.env.TARPIT_PORT), '127.0.0.1') : realConnect(opts, ...rest));
