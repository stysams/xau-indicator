import {
  buildAiPrompts,
  buildAiRequest,
  extractAiText,
  isReasoningUnsupportedError,
  parseAiAnalysis,
} from '../core/ai-analysis.js';

function extractErrorMessage(status, rawText) {
  if (rawText) {
    try {
      const j = JSON.parse(rawText);
      if (j && typeof j === 'object') {
        if (j.error && typeof j.error === 'object' && typeof j.error.message === 'string') {
          return j.error.message;
        }
        if (typeof j.error === 'string') return j.error;
        if (typeof j.message === 'string') return j.message;
        if (typeof j.detail === 'string') return j.detail;
      }
    } catch (e) {}
    const trimmed = String(rawText).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (trimmed) return trimmed.slice(0, 180);
  }
  return 'HTTP ' + status;
}

async function sendAiHttp(reqPack, signal) {
  let res;
  let usedDirect = false;
  try {
    res = await fetch('/api/ai/proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AI-Proxy': '1',
      },
      body: JSON.stringify({
        url: reqPack.url,
        method: 'POST',
        headers: reqPack.headers,
        body: reqPack.body,
      }),
      signal: signal,
    });
    if (res.status === 404 || res.status === 405) {
      usedDirect = true;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    usedDirect = true;
  }

  if (usedDirect) {
    res = await fetch(reqPack.url, {
      method: 'POST',
      headers: reqPack.headers,
      body: reqPack.body,
      signal: signal,
    });
  }

  const rawText = await res.text();
  return {
    ok: res.ok,
    status: res.status,
    rawText: rawText,
  };
}

export { newsAiInputs, validNewsAiConfig } from '../core/news-ai.js';
export { requestAiNewsAnalysis } from './news-ai.js';

export async function requestAiMarketAnalysis(config, marketContext, opts) {
  const signal = opts && opts.signal;
  const prompts = buildAiPrompts(Object.assign({}, marketContext, {
    barCount: marketContext && marketContext.barCount != null
      ? marketContext.barCount
      : (config && config.barCount),
    extraTfs: marketContext && marketContext.extraTfs != null
      ? marketContext.extraTfs
      : (config && config.extraTfs),
    includeMainTf: marketContext && marketContext.includeMainTf != null
      ? marketContext.includeMainTf
      : (!config || config.includeMainTf !== false),
  }));

  let reqPack = buildAiRequest({
    url: config.url,
    key: config.key,
    model: config.model,
    reasoning: config.reasoning,
    systemPrompt: prompts.systemPrompt,
    userPrompt: prompts.userPrompt,
    omitReasoning: false,
  });

  let resp = await sendAiHttp(reqPack, signal);
  let downgradedReasoning = false;

  if (!resp.ok && reqPack.usedReasoning && isReasoningUnsupportedError(resp.status, resp.rawText)) {
    reqPack = buildAiRequest({
      url: config.url,
      key: config.key,
      model: config.model,
      reasoning: config.reasoning,
      systemPrompt: prompts.systemPrompt,
      userPrompt: prompts.userPrompt,
      omitReasoning: true,
    });
    resp = await sendAiHttp(reqPack, signal);
    downgradedReasoning = true;
  }

  if (!resp.ok) {
    throw new Error('AI 请求失败（' + resp.status + '）：' + extractErrorMessage(resp.status, resp.rawText));
  }

  let data;
  try {
    data = JSON.parse(resp.rawText);
  } catch (e) {
    // 部分网关直接返回纯文本或 SSE 流片段，尝试兼容提取
    if (resp.rawText && resp.rawText.indexOf('data:') >= 0) {
      const chunks = [];
      resp.rawText.split(/\r?\n/).forEach((line) => {
        const s = line.trim();
        if (!s.startsWith('data:')) return;
        const body = s.slice(5).trim();
        if (!body || body === '[DONE]') return;
        try {
          const ev = JSON.parse(body);
          const part = extractAiText(ev);
          if (part) chunks.push(part);
        } catch (err) {}
      });
      data = chunks.join('');
    } else {
      data = resp.rawText;
    }
  }

  const contentText = extractAiText(data);
  if (!contentText || !contentText.trim()) {
    throw new Error('AI 接口返回内容为空，请检查模型 ID 或推理配额');
  }

  const plan = parseAiAnalysis(contentText, {
    digits: prompts.digits,
    refPrice: prompts.lastPx,
  });

  return Object.assign({}, plan, {
    downgradedReasoning: downgradedReasoning,
    usedReasoning: downgradedReasoning ? null : reqPack.usedReasoning,
    model: String(config.model || '').trim(),
    barCount: prompts.barCount,
    extraTfs: prompts.extraTfs,
    selectedTfs: prompts.selectedTfs,
    sentBarCounts: prompts.sentBarCounts,
  });
}
