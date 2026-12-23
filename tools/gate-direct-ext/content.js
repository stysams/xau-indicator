(function () {
  'use strict';

  // 仅在本项目的分钟台页面激活，不触碰其他任何网站
  if (!document.querySelector('meta[name="xau-indicator"]')) return;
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
  document.documentElement.dataset.gateDirectVia = 'extension';
  window.postMessage({ type: 'GATE_DIRECT_READY', via: 'extension' }, '*');

  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
    const msg = ev.data;
    if (msg.type === 'GATE_DIRECT_PING') {
      window.postMessage({ type: 'GATE_DIRECT_READY', via: 'extension' }, '*');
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
    try {
      chrome.runtime.sendMessage({ type: 'GATE_DIRECT_FETCH', url: msg.url }, function (res) {
        if (chrome.runtime.lastError || !res) {
          window.postMessage({
            type: 'GATE_DIRECT_RES',
            id: msg.id,
            status: 0,
            text: '',
            transportError: true,
            error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'extension unavailable',
          }, '*');
          return;
        }
        window.postMessage({
          type: 'GATE_DIRECT_RES',
          id: msg.id,
          status: res.status || 0,
          text: typeof res.text === 'string' ? res.text : '',
          transportError: !!res.transportError,
          error: res.error || '',
        }, '*');
      });
    } catch (err) {
      window.postMessage({
        type: 'GATE_DIRECT_RES',
        id: msg.id,
        status: 0,
        text: '',
        transportError: true,
        error: err && err.message ? err.message : String(err),
      }, '*');
    }
  });
})();
