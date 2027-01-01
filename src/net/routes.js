// 行情线路的健康记录。某条线路连不上就先绕开，冷却时间随连续失败次数加长；
// 记在本机，下次打开页面直接走可用线路，不必再等一次超时。
export const HEALTH_KEY = 'gold-minute-api-health';
const BASE_MS = 15000;
const MAX_MS = 600000;
const RETRY_ALL_MS = 5000;

let health = read();
let leaving = false;

function read() {
  try { return JSON.parse(localStorage.getItem(HEALTH_KEY)) || {}; } catch (e) { return {}; }
}

function save() {
  try { localStorage.setItem(HEALTH_KEY, JSON.stringify(health)); } catch (e) {}
}

// 关页或刷新会中断进行中的请求，那不是线路故障
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => { leaving = true; });
  window.addEventListener('pageshow', () => { leaving = false; });
  window.addEventListener('online', () => resetRoutes());
}

const isDown = (id, now) => !!health[id] && health[id].until > now;

// 返回可以尝试的线路。全部在冷却时隔 5 秒整体重试一轮，期间返回空数组
export function usableRoutes(routes, now) {
  const up = routes.filter((r) => !isDown(r.id, now));
  if (up.length) return up;
  const lastFail = Math.max(...routes.map((r) => health[r.id].at));
  return now - lastFail >= RETRY_ALL_MS ? routes : [];
}

export function routeFailed(route, reason) {
  if (leaving) return;
  const now = Date.now();
  const old = health[route.id];
  // 并发请求会同时失败，只算一次
  if (isDown(route.id, now) && now - old.at < RETRY_ALL_MS) return;
  const fails = Math.min((old ? old.fails : 0) + 1, 10);
  health[route.id] = { fails, at: now, until: now + Math.min(MAX_MS, BASE_MS * 2 ** (fails - 1)), reason };
  save();
}

export function routeWorked(route) {
  if (!health[route.id]) return;
  delete health[route.id];
  save();
}

export function resetRoutes() {
  health = {};
  save();
}

// 各域名最近一次失败的原因，用于报错
export function failureSummary(routes) {
  const seen = new Map();
  routes.forEach((r) => { if (health[r.id]) seen.set(r.label, health[r.id].reason); });
  // 服务默认域名多半就是主站，原因相同时不重复列
  if (seen.size > 1 && seen.get('服务默认域名') === seen.get('api.gateio.ws')) seen.delete('服务默认域名');
  return [...seen].map(([label, reason]) => label + ' ' + reason).join('；');
}
