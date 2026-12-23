const SOURCE_KEY = 'gold-minute-api-host';
const HOSTS = ['default', 'api.gateio.ws', 'www.gatenode.cash'];

export function readApiSource() {
  try {
    const saved = localStorage.getItem(SOURCE_KEY);
    if (HOSTS.includes(saved)) return saved;
  } catch (_) {}
  return 'default';
}

// Capture per page so other tabs cannot change the source of in-flight loads.
const source = readApiSource();

export function selectedApiSource() {
  return source;
}

// 永续 REST 支持浏览器 CORS（api.gateio.ws 返回 ACAO: *）；选择备用域名时仍走代理/桥接
export function directFuturesHost() {
  return source === 'default' || source === 'api.gateio.ws' ? 'api.gateio.ws' : null;
}

// 客户端免 CORS 桥接（油猴脚本 / 扩展）目标主机
export function bridgeApiHost() {
  return source === 'default' ? 'api.gateio.ws' : source;
}

export function apiSourceHeaders() {
  return source === 'default' ? {} : { 'X-Gate-API-Host': source };
}

export function bindApiSource(select, onError) {
  if (!select) return;
  select.value = source;
  select.addEventListener('change', () => {
    const next = select.value;
    if (!HOSTS.includes(next) || next === source) return;
    try {
      localStorage.setItem(SOURCE_KEY, next);
    } catch (_) {
      select.value = source;
      onError('无法保存行情域名，请允许浏览器使用本地存储后重试。');
      return;
    }
    // A fresh page discards old requests, candles and WebSocket callbacks together.
    location.reload();
  });
}
