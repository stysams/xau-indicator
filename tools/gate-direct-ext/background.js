'use strict';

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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'GATE_DIRECT_FETCH') return;
  if (!isAllowedUrl(msg.url)) {
    sendResponse({ status: 0, text: '', transportError: true, error: 'disallowed url' });
    return;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);

  fetch(msg.url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    signal: ctrl.signal,
  })
    .then(async (res) => {
      const text = await res.text();
      sendResponse({ status: res.status || 0, text: text, transportError: false });
    })
    .catch((err) => {
      sendResponse({
        status: 0,
        text: '',
        transportError: true,
        error: err && err.message ? err.message : String(err),
      });
    })
    .finally(() => clearTimeout(timer));

  return true;
});
