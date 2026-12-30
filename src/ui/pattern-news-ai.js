import { normalizeAiConfig } from '../core/ai-analysis.js';
import { NEWS_APIS, NewsAiError, newsEndpoint } from '../core/news-ai.js';
import { newsAiInputs, requestAiNewsAnalysis, validNewsAiConfig } from '../net/ai.js';
import { state } from '../state.js';

let syncBatch;

// 标题刷新只清空过期结果，不触发新的模型请求。
export function syncPatternNewsAi() {
  if (syncBatch) syncBatch();
}

// 仅在这个面板的闭包里覆盖已有设置，不把新密钥交给旧面板的本地存储逻辑。
function createSettings(output, reset) {
  let config = normalizeAiConfig(state.aiConfig);
  let dirty = false;
  const details = document.createElement('details');
  details.className = 'pat-news-ai-config';
  const summary = document.createElement('summary');
  summary.textContent = '新闻解读设置';
  details.append(summary);

  function field(label, id, password = false) {
    const row = document.createElement('label');
    row.textContent = label;
    const input = document.createElement('input');
    input.id = id;
    input.type = password ? 'password' : 'text';
    input.autocomplete = password ? 'new-password' : 'off';
    input.spellcheck = false;
    row.append(input);
    details.append(row);
    return input;
  }
  const url = field('接口地址', 'patNewsAiUrl');
  url.placeholder = 'https://…/v1/responses';
  const protocol = document.createElement('label');
  protocol.textContent = '接口类型';
  const api = document.createElement('select');
  api.id = 'patNewsAiApi';
  for (const [id, text] of Object.entries(NEWS_APIS)) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = text;
    api.append(option);
  }
  protocol.append(api);
  details.append(protocol);
  const model = field('模型名称', 'patNewsAiModel');
  const key = field('接口密钥', 'patNewsAiKey', true);
  const transport = document.createElement('label');
  transport.className = 'pat-news-relay';
  const relay = document.createElement('input');
  relay.id = 'patNewsAiRelay';
  relay.type = 'checkbox';
  transport.append(relay, '通过本机服务转发解读请求');
  const canRelay = typeof location !== 'undefined' && location.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (canRelay) details.append(transport);
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'pat-btn';
  save.textContent = '应用到当前页面';
  const note = document.createElement('small');
  note.setAttribute('role', 'status');
  const hint = document.createElement('small');
  const route = document.createElement('small');
  route.className = 'pat-news-route';
  details.append(save, note, hint);
  output.after(details);
  details.after(route);

  function detected(value) {
    try { return newsEndpoint({ url: value }).api; } catch { return 'responses'; }
  }
  function describe() {
    const mode = relay.checked ? '通过本机服务转发' : '浏览器直连';
    // 只显示路径的协议部分，避免项目标识、密钥和查询参数出现在说明文字里。
    let path = '';
    try {
      const endpoint = newsEndpoint({ url: url.value || config.url, newsApi: api.value });
      const pathname = new URL(endpoint.url).pathname;
      const suffix = pathname.match(/(?:\/v\d+)?\/(?:chat\/completions|responses|messages)$/i)?.[0];
      if (suffix) path = (pathname === suffix ? '' : '…') + suffix;
    } catch {}
    route.textContent = !dirty && validNewsAiConfig(config) ? NEWS_APIS[api.value] + ' · ' + mode + ' · ' + path : '';
    route.hidden = !route.textContent;
    hint.textContent = (path ? '请求路径为 ' + path + '。' : '可以填写根地址或完整接口地址。') + (api.value === 'compatible' ?
      '兼容模式省略结构化格式和输出上限，费用由网关和模型决定。' : '') +
      (relay.checked ? '地址、密钥和新闻将经本机服务发送至所选接口，不保存密钥。' :
        '直连需要接口允许跨域请求。仅本机地址允许 HTTP。');
  }

  function refresh() {
    // 含查询参数或凭据的旧地址不能回显到文本框。
    url.value = /[?#@]/.test(config.url) ? '' : config.url;
    model.value = config.model;
    api.value = config.newsApi || detected(config.url);
    relay.checked = canRelay && !!config.relay;
    key.value = '';
    key.placeholder = config.key && url.value ? '保留当前密钥' : '本地接口可以留空';
    note.textContent = '设置仅在当前页面有效。修改接口地址后请重新输入密钥。';
    dirty = false;
    describe();
  }
  refresh();
  const change = () => { dirty = true; describe(); };
  api.addEventListener('change', change);
  relay.addEventListener('change', change);
  model.addEventListener('input', change);
  key.addEventListener('input', change);
  url.addEventListener('input', () => {
    key.value = '';
    key.placeholder = '请重新输入密钥，本地接口可以留空';
    const explicit = /\/(chat\/completions|responses|messages)\/?(?:[?#]|$)/i.test(url.value.trim());
    if (explicit) {
      const type = detected(url.value);
      if (!(type === 'responses' && api.value === 'compatible')) api.value = type;
    }
    change();
  });
  save.addEventListener('click', () => {
    const sameUrl = url.value.trim() === config.url;
    const next = normalizeAiConfig({
      url: url.value, model: model.value,
      key: key.value.trim() || (sameUrl ? config.key : ''),
    });
    next.newsApi = api.value;
    next.relay = canRelay && relay.checked;
    if (!validNewsAiConfig(next)) {
      note.textContent = '请检查接口地址和模型名称。非本机接口需要 HTTPS 和密钥。';
      return;
    }
    if (next.relay && new URL(newsEndpoint(next).url).search) {
      note.textContent = '本机转发不接受带查询参数的地址。请使用无查询参数的接口地址，或取消本机转发。';
      return;
    }
    reset();
    config = next;
    refresh();
    details.open = false;
  });
  const get = () => {
    if (!dirty && validNewsAiConfig(config)) return config;
    details.open = true;
    note.textContent = dirty ? '请先应用已修改的设置。' : '请先配置接口地址、模型名称和密钥。本地接口可不填密钥。';
    return null;
  };
  function explain(code) {
    if (!['auth', 'forbidden', 'model', 'config', 'network', 'params', 'unsupported', 'path', 'html', 'target', 'relay'].includes(code)) return;
    details.open = true;
    if (code === 'network' && canRelay) note.textContent = '如果接口不允许浏览器跨域，请勾选本机转发并应用。再次解读可能产生费用。';
  }
  return { get, explain };
}

export function bindPatternNewsAi(getNews) {
  const button = document.getElementById('patNewsAi');
  const output = document.getElementById('patNewsAiResult');
  if (!button || !output || syncBatch) return;
  const current = () => newsAiInputs(getNews()?.items);
  let batch = null;
  let pending = null;
  function show(text) {
    output.textContent = text;
    output.hidden = !text;
  }
  function reset() {
    pending?.abort();
    pending = null;
    batch = null;
    button.disabled = false;
    show('');
  }
  syncBatch = () => {
    if (batch !== null && JSON.stringify(current()) !== batch) reset();
  };
  const settings = createSettings(output, reset);
  button.addEventListener('click', async () => {
    if (pending) return;
    const items = current();
    batch = JSON.stringify(items);
    if (!items.length || items.some((item) => !item.title)) return show('暂无可解读的新闻标题。');
    const config = settings.get();
    if (!config) return show('请先完成下方的新闻解读设置。');
    const ctrl = new AbortController();
    pending = ctrl;
    button.disabled = true;
    show('正在解读 ' + items.length + ' 条新闻标题…');
    const timeout = setTimeout(() => ctrl.abort(), 60000);
    try {
      const result = await requestAiNewsAnalysis(config, items, ctrl.signal);
      syncPatternNewsAi();
      if (pending !== ctrl) return;
      if (ctrl.signal.aborted) return show('解读超时，请稍后重试。');
      show('AI 解读 · ' + new Date().toLocaleString('zh-CN', { hour12: false }) + '。' + result);
    } catch (error) {
      syncPatternNewsAi();
      if (pending === ctrl) {
        const reason = ctrl.signal.aborted ? new NewsAiError('timeout') :
          error instanceof NewsAiError ? error : new NewsAiError('invalid');
        show(reason.message);
        settings.explain(reason.code);
      }
    } finally {
      clearTimeout(timeout);
      if (pending === ctrl) {
        pending = null;
        button.disabled = false;
      }
    }
  });
}
