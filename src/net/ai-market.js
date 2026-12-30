import { extractAiText, isReasoningUnsupportedError } from '../core/ai-analysis.js';
import { buildMarketRequest } from '../core/ai-market.js';
import { composePrompt } from '../core/ai-prompts.js';
import { NewsAiError, newsApiError, validNewsAiConfig } from '../core/news-ai.js';

const MAX_BYTES = 1024 * 1024;

const TEXT = {
  config: '请填写接口地址和模型名称。非本机接口需要 HTTPS 和密钥。',
  network: '浏览器未收到响应。接口可能不允许跨域，请在设置中勾选「通过本机服务转发」后重试。',
  unsupported: '接口拒绝了请求参数，请把推理强度改为「默认」，或更换模型。',
  timeout: '分析超时。可降低推理强度、减少 K 线根数，或更换响应更快的模型。',
  refused: '模型拒绝了本次分析。',
  budget: '模型达到输出上限，结果不完整。请降低推理强度或更换模型。',
  incomplete: '响应尚未完成，未使用不完整的结果。',
  empty: '接口已响应，但没有正文。请检查模型名称或网关设置。',
  outdated: '本机转发服务还是旧版本，请重启 node serve.js 后重新分析。',
  relay: '本机转发不可用。请重启 node serve.js，并从 http://127.0.0.1 打开页面。',
};

export function marketErrorText(error) {
  if (!(error instanceof NewsAiError)) return error && error.message ? error.message : String(error);
  return (error.status ? 'HTTP ' + error.status + ' · ' : '') + (TEXT[error.code] || new NewsAiError(error.code).message);
}

// 个别网关无视非流式请求，仍以 SSE 返回增量。
function joinStream(raw) {
  return raw.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => {
    try { return JSON.parse(line.slice(5)).choices?.[0]?.delta?.content || ''; } catch { return ''; }
  }).join('');
}

function answerText(status, ok, raw) {
  let data;
  try { data = JSON.parse(raw); } catch { /* 下面按原文处理 */ }
  if (!ok) {
    const error = newsApiError(status, data ?? raw);
    error.reasoning = isReasoningUnsupportedError(status, raw);
    throw error;
  }
  if (/^\s*<(?:!doctype|html|head|body)\b/i.test(raw)) throw new NewsAiError('html');
  if (data?.error || data?.status === 'failed') throw newsApiError(0, data);
  const choice = data?.choices?.[0];
  if (data?.incomplete_details?.reason === 'max_output_tokens' || choice?.finish_reason === 'length' ||
      data?.stop_reason === 'max_tokens') throw new NewsAiError('budget');
  if (data?.status === 'incomplete') throw new NewsAiError('incomplete');
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter' || data?.stop_reason === 'refusal') {
    throw new NewsAiError('refused');
  }
  const text = data === undefined ? joinStream(raw) : extractAiText(data);
  if (!text.trim()) throw new NewsAiError('empty');
  return text;
}

// kind 为 market（短线分析）或 day（日内点位），guide 是用户改过的提示词，空则用默认。
// 浏览器直连与本机转发共用。只有接口明确拒绝推理参数时才去掉该参数重发一次，其他失败不重试。
export async function askMarketModel(config, input, send, { kind = 'market', guide = '' } = {}) {
  const run = async (omit) => {
    const res = await send(buildMarketRequest(config, input, composePrompt(kind, guide), omit));
    const raw = await res.text();
    if (raw.length > MAX_BYTES) throw new NewsAiError('oversize');
    return answerText(res.status, res.ok, raw);
  };
  try {
    return { text: await run(false), downgraded: false };
  } catch (error) {
    if (!error.reasoning) throw error;
    return { text: await run(true), downgraded: true };
  }
}

export async function requestMarketAnalysis(config, input, signal, prompt = {}) {
  if (!validNewsAiConfig(config)) throw new NewsAiError('config');
  const common = { method: 'POST', signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  try {
    if (config.relay) {
      const { url, key, model, reasoning } = config;
      const res = await fetch('/api/ai/analyze', {
        ...common, mode: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-AI-Analysis': '1' },
        body: JSON.stringify({ config: { url, key, model, reasoning }, input, ...prompt }),
      });
      const value = await res.json().catch(() => null);
      if (!res.ok || typeof value?.text !== 'string') throw new NewsAiError(value?.code || 'relay', value?.status);
      // 旧版本机服务会忽略自定义提示词
      if (prompt.guide && !value.guided) throw new NewsAiError('outdated');
      return value;
    }
    return await askMarketModel(config, input, (req) => fetch(req.url, { ...common, mode: 'cors', headers: req.headers, body: req.body }), prompt);
  } catch (error) {
    if (signal?.aborted || error instanceof NewsAiError) throw error;
    throw new NewsAiError(config.relay ? 'relay' : 'network');
  }
}

export async function fetchMarketNews(signal) {
  try {
    const res = await fetch('/api/pattern-news', { signal, cache: 'no-store' });
    const data = res.ok ? await res.json() : null;
    return data && Array.isArray(data.items) && data.sources?.some((s) => s.ok) ? data : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}
