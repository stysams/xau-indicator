import { state } from '../state.js';
import { newsView } from '../indicators/pattern-news.js';

const PERIOD = 60000;
const MIN_WAIT = 2000;
const TIMEOUT = 9000;
const PAUSE_KEY = 'gold-minute-enhanced-news-pause';
let activeRequest = null;
let nextCheck = 0;
let wakeTimer = null;
let onChange;
// 打开新闻面板时各品种、各周期都更新。面板关闭后，只有多周期增强档需要继续读取。
const needed = () => !state.paused && (state.newsOpen || (state.mkt === 'xau' && state.tf === '1m' &&
  state.ind.pattern && state.patternMode === 'enhanced'));

export function currentPatternNews() {
  return newsView(state.patternNews, Date.now(), state.patternNewsPause);
}

function nextPoll(feed, startedAt, now) {
  const { checkedAt, nextCheckAt } = feed;
  // 慢源返回前另一个源可能已经到期，因此以本次请求的开始时间判断期限是否有效。
  if (feed.failed || !Number.isSafeInteger(nextCheckAt) || !(checkedAt > 0 && checkedAt <= now) ||
      nextCheckAt <= startedAt || nextCheckAt > checkedAt + PERIOD || nextCheckAt < now - TIMEOUT) {
    return now + PERIOD;
  }
  return Math.max(now + MIN_WAIT, nextCheckAt);
}

// 行情安静时也能按服务端最早到期时间唤醒。只有绑定面板并且确有需要时才设定定时器。
function schedulePoll() {
  if (!onChange || !needed() || wakeTimer !== null) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    return syncPatternNews();
  }, Math.max(0, Math.min(PERIOD, nextCheck - Date.now())));
}

export function syncPatternNews() {
  if (!needed()) {
    activeRequest?.abort();
    activeRequest = null;
    clearTimeout(wakeTimer);
    wakeTimer = null;
    return;
  }
  if (activeRequest) return;
  const startedAt = Date.now();
  if (startedAt < nextCheck && nextCheck - startedAt <= PERIOD) return schedulePoll();
  clearTimeout(wakeTimer);
  wakeTimer = null;
  const request = new AbortController();
  activeRequest = request;
  const timer = setTimeout(() => request.abort(), TIMEOUT);
  return fetch('/api/pattern-news', { signal: request.signal, cache: 'no-store' })
    .then(async (res) => {
      if (!res.ok) throw Error('新闻服务暂不可用');
      const data = await res.json();
      if (!Array.isArray(data.sources) || !Array.isArray(data.items) || !Number.isFinite(data.checkedAt)) {
        throw Error('新闻数据格式无效');
      }
      return data;
    })
    .catch(() => ({ failed: true, checkedAt: Date.now() }))
    .then((feed) => {
      if (activeRequest !== request || !needed()) return;
      state.patternNews = feed;
      nextCheck = nextPoll(feed, startedAt, Date.now());
      onChange?.();
    })
    .finally(() => {
      clearTimeout(timer);
      if (activeRequest === request) {
        activeRequest = null;
        schedulePoll();
      }
    });
}

// 用户填好 Token 后手动检查，不等下一次定时。
export function recheckNews() {
  nextCheck = 0;
  return syncPatternNews();
}

export function bindPatternNews(refresh) {
  onChange = refresh;
  const toggle = document.getElementById('patNewsPause');
  try { state.patternNewsPause = localStorage.getItem(PAUSE_KEY) === '1'; } catch {}
  toggle.checked = state.patternNewsPause;
  toggle.addEventListener('change', () => {
    state.patternNewsPause = toggle.checked;
    try { localStorage.setItem(PAUSE_KEY, toggle.checked ? '1' : '0'); } catch {}
    refresh();
  });
  syncPatternNews();
}
