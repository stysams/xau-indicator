const SOURCE_KEY = 'gold-minute-api-host';
const HEALTH_KEY = 'gold-minute-api-health';
const MAIN = 'api.gateio.ws';
const PERP = 'fx-api.gateio.ws';
const BACKUP = 'www.gatenode.cash';
const HOSTS = ['default', MAIN, PERP, BACKUP];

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

// host 为空表示服务端的 GATE_API_HOST
const route = (kind, host) => ({ id: kind + ':' + host, kind, host, label: host || '服务默认域名' });

// 按先后顺序列出可走的线路。direct 浏览器直连，bridge 油猴脚本 / 扩展，proxy 本地服务转发。
// 只有永续接口允许浏览器跨域直连；fx-api 只有永续数据；扩展的白名单不含 fx-api
export function apiRoutes(path, hasBridge) {
  const perp = path.startsWith('/api/v4/futures/');
  const all = [];
  const add = (kind, host) => {
    if (kind === 'bridge' && (!hasBridge || host === PERP)) return;
    if (kind === 'direct' && (!perp || host === BACKUP)) return;
    if (host === PERP && !perp) return;
    if (!all.some((r) => r.kind === kind && r.host === host)) all.push(route(kind, host));
  };
  // 手动选的域名永远排第一，连不上才轮到其它线路
  if (source !== 'default') ['direct', 'bridge', 'proxy'].forEach((kind) => add(kind, source));
  add('direct', MAIN);
  add('direct', PERP);
  add('bridge', MAIN);
  add('proxy', '');
  add('proxy', PERP);
  add('proxy', MAIN);
  add('bridge', BACKUP);
  add('proxy', BACKUP);
  return all;
}

export function bindApiSource(select, onError) {
  if (!select) return;
  select.value = source;
  select.addEventListener('change', () => {
    const next = select.value;
    if (!HOSTS.includes(next) || next === source) return;
    try {
      localStorage.setItem(SOURCE_KEY, next);
      // 手动切换要立即生效，不受之前的失败记录影响
      localStorage.removeItem(HEALTH_KEY);
    } catch (_) {
      select.value = source;
      onError('无法保存行情域名，请允许浏览器使用本地存储后重试。');
      return;
    }
    // A fresh page discards old requests, candles and WebSocket callbacks together.
    location.reload();
  });
}
