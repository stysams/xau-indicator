// ==UserScript==
// @name         XAU 分钟台 - 本机 IP 直连 Gate 行情
// @namespace    https://github.com/stysams/xau-indicator
// @version      1.0.0
// @description  让分钟台页面通过访问者本机公网 IP 直连 Gate.io 公共行情 REST，避免多台电脑共用服务器 6 并发限流
// @match        http://*/*
// @match        https://*/*
// @run-at       document-end
// @grant        GM_xmlhttpRequest
// @connect      api.gateio.ws
// @connect      www.gatenode.cash
// ==/UserScript==

(function () {
  'use strict';

  // 仅在本项目的分钟台页面激活，不触碰其他任何网站
  if (!document.querySelector('meta[name="xau-indicator"]')) return;
  // 若已安装同名浏览器扩展，避免重复注册
  if (document.documentElement.dataset.gateDirect === '1') return;

  const ALLOWED_HOSTS = new Set(['api.gateio.ws', 'www.gatenode.cash']);
  const ALLOWED_PATH = /^\/api\/v4\/(tradfi|futures)(\/|$)/;

  function isAllowedUrl(raw) {
    try {
      const u = new URL(String(raw || ''));
      return u.protocol === 'https:' && ALLOWED_HOSTS.has(u.hostname) && ALLOWED_PATH.test(u.pathname);
    } catch (_) {
      return false;
    }
  }

  document.documentElement.dataset.gateDirect = '1';
  document.documentElement.dataset.gateDirectVia = 'userscript';
  window.postMessage({ type: 'GATE_DIRECT_READY', via: 'userscript' }, '*');

  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
    const msg = ev.data;
    if (msg.type === 'GATE_DIRECT_PING') {
      window.postMessage({ type: 'GATE_DIRECT_READY', via: 'userscript' }, '*');
      return;
    }
    if (msg.type !== 'GATE_DIRECT_REQ' || !msg.id) return;
    if (!isAllowedUrl(msg.url)) {
      window.postMessage({
        type: 'GATE_DIRECT_RES',
        id: msg.id,
        status: 0,
        text: '',
        transportError: true,
        error: 'disallowed url',
      }, '*');
      return;
    }
    GM_xmlhttpRequest({
      method: 'GET',
      url: msg.url,
      headers: { Accept: 'application/json' },
      anonymous: true,
      timeout: 15000,
      onload: function (res) {
        window.postMessage({
          type: 'GATE_DIRECT_RES',
          id: msg.id,
          status: res.status || 0,
          text: typeof res.responseText === 'string' ? res.responseText : '',
          transportError: false,
        }, '*');
      },
      onerror: function () {
        window.postMessage({
          type: 'GATE_DIRECT_RES',
          id: msg.id,
          status: 0,
          text: '',
          transportError: true,
          error: 'network error',
        }, '*');
      },
      ontimeout: function () {
        window.postMessage({
          type: 'GATE_DIRECT_RES',
          id: msg.id,
          status: 0,
          text: '',
          transportError: true,
          error: 'timeout',
        }, '*');
      },
    });
  });
})();
