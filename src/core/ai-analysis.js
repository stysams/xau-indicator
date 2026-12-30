export const AI_REASONING_LEVELS = [
  { id: 'default', label: '默认', tip: '不强制附加推理参数，兼容普通模型与默认推理模型' },
  { id: 'none', label: '关闭', tip: '关闭扩展思考（reasoning_effort: none）' },
  { id: 'low', label: '低', tip: '轻量快速推理（reasoning_effort: low）' },
  { id: 'medium', label: '中', tip: '均衡深度与响应速度（reasoning_effort: medium）' },
  { id: 'high', label: '高', tip: '深度多步结构推演（reasoning_effort: high）' },
  { id: 'xhigh', label: '极高', tip: '最高强度推理（reasoning_effort: xhigh）' },
];

export const AI_BAR_COUNT_MIN = 60;
export const AI_BAR_COUNT_MAX = 480;
export const AI_BAR_COUNT_DEFAULT = 360;

const REASONING_IDS = new Set(AI_REASONING_LEVELS.map((x) => x.id));

export function normalizeAiBarCount(val) {
  if (val == null || val === '') return AI_BAR_COUNT_DEFAULT;
  const num = Number(val);
  if (!Number.isFinite(num)) return AI_BAR_COUNT_DEFAULT;
  return Math.max(AI_BAR_COUNT_MIN, Math.min(AI_BAR_COUNT_MAX, Math.round(num)));
}

export function normalizeAiReasoning(val) {
  const s = String(val == null ? '' : val).trim().toLowerCase();
  if (s === 'auto' || s === '') return 'default';
  if (s === 'minimal') return 'low';
  if (s === 'off' || s === 'disabled') return 'none';
  return REASONING_IDS.has(s) ? s : 'default';
}

export function normalizeAiConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    url: typeof src.url === 'string' ? src.url.trim() : '',
    key: typeof src.key === 'string' ? src.key.trim() : '',
    model: typeof src.model === 'string' ? src.model.trim() : '',
    reasoning: normalizeAiReasoning(src.reasoning != null ? src.reasoning : src.reasoningEffort),
    barCount: normalizeAiBarCount(src.barCount),
    relay: src.relay === true,
    rememberKey: src.rememberKey === true,
  };
}

export function resolveAiEndpoint(rawUrl) {
  let s = String(rawUrl == null ? '' : rawUrl).trim();
  if (!s) throw new Error('请先填写 AI 接口 URL');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(s);
    s = (isLocal ? 'http://' : 'https://') + s;
  }
  let u;
  try {
    u = new URL(s);
  } catch (e) {
    throw new Error('接口 URL 格式无效：' + rawUrl);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('接口 URL 仅支持 http 或 https 协议');
  }

  const cleanPath = u.pathname.replace(/\/+$/, '');
  let flavor = 'chat';
  if (/\/chat\/completions$/i.test(cleanPath)) {
    flavor = 'chat';
    u.pathname = cleanPath;
  } else if (/\/responses$/i.test(cleanPath)) {
    flavor = 'responses';
    u.pathname = cleanPath;
  } else if (/\/messages$/i.test(cleanPath)) {
    flavor = 'anthropic';
    u.pathname = cleanPath;
  } else if (!cleanPath || cleanPath === '/') {
    flavor = 'chat';
    u.pathname = '/v1/chat/completions';
  } else {
    flavor = 'chat';
    u.pathname = cleanPath + '/chat/completions';
  }

  return {
    url: u.toString(),
    flavor: flavor,
    host: u.host,
    isLocal: /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname),
  };
}

export function parsePriceNum(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val !== 'string') return null;
  const cleaned = val.trim().replace(/^[$¥€£]/, '').replace(/,/g, '').trim();
  if (!cleaned) return null;
  const direct = Number(cleaned);
  if (Number.isFinite(direct)) return direct;
  const m = cleaned.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

const ANTHROPIC_BUDGETS = {
  low: 2048,
  medium: 6144,
  high: 12288,
  xhigh: 20480,
};

export function buildAiRequest(opts) {
  const endpoint = resolveAiEndpoint(opts && opts.url);
  const model = String((opts && opts.model) || '').trim();
  if (!model) throw new Error('请先填写模型 ID');
  const key = String((opts && opts.key) || '').trim();
  if (!key && !endpoint.isLocal) {
    throw new Error('请先填写 API Key');
  }
  const reasoning = normalizeAiReasoning(opts && opts.reasoning);
  const omitReasoning = !!(opts && opts.omitReasoning);
  const systemPrompt = String((opts && opts.systemPrompt) || '');
  const userPrompt = String((opts && opts.userPrompt) || '');

  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };

  let bodyObj;
  if (endpoint.flavor === 'anthropic') {
    if (key) {
      headers['x-api-key'] = key;
      headers['Authorization'] = 'Bearer ' + key;
    }
    headers['anthropic-version'] = '2023-06-01';
    bodyObj = {
      model: model,
      max_tokens: 4096,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    };
    if (!omitReasoning && reasoning !== 'default' && reasoning !== 'none') {
      const budget = ANTHROPIC_BUDGETS[reasoning] || 6144;
      bodyObj.max_tokens = budget + 4096;
      bodyObj.thinking = { type: 'enabled', budget_tokens: budget };
    }
  } else if (endpoint.flavor === 'responses') {
    if (key) headers['Authorization'] = 'Bearer ' + key;
    bodyObj = {
      model: model,
      instructions: systemPrompt,
      input: userPrompt,
    };
    if (!omitReasoning && reasoning !== 'default') {
      bodyObj.reasoning = { effort: reasoning };
    }
  } else {
    if (key) headers['Authorization'] = 'Bearer ' + key;
    bodyObj = {
      model: model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
    };
    if (!omitReasoning && reasoning !== 'default') {
      bodyObj.reasoning_effort = reasoning;
      // OpenAI o1/o3/gpt-5 等推理模型在携带 reasoning_effort 时部分接口不允许非 1 的 temperature
      if (reasoning !== 'none') delete bodyObj.temperature;
    }
  }

  return {
    url: endpoint.url,
    flavor: endpoint.flavor,
    headers: headers,
    body: JSON.stringify(bodyObj),
    usedReasoning: (!omitReasoning && reasoning !== 'default') ? reasoning : null,
  };
}

export function isReasoningUnsupportedError(status, rawBody) {
  if (status !== 400 && status !== 422) return false;
  const text = String(rawBody || '').toLowerCase();
  if (!text) return false;
  const mentionsParam = /reasoning_effort|reasoning|thinking|budget_tokens/.test(text);
  const mentionsUnsupported = /unknown|unrecognized|unsupported|invalid|not support|extra_forbidden|unexpected/.test(text);
  return mentionsParam && mentionsUnsupported;
}

function joinParts(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => {
    if (typeof part === 'string') return part;
    if (!part || typeof part !== 'object') return '';
    if (part.type === 'thinking' || part.type === 'reasoning') return '';
    if (typeof part.text === 'string') return part.text;
    if (typeof part.content === 'string') return part.content;
    return '';
  }).filter(Boolean).join('\n');
}

export function extractAiText(data) {
  if (typeof data === 'string') return data;
  if (!data || typeof data !== 'object') return '';

  // OpenAI / DeepSeek / OpenRouter Chat Completions
  if (Array.isArray(data.choices) && data.choices.length) {
    const c0 = data.choices[0] || {};
    const msg = c0.message || c0.delta || c0;
    const txt = joinParts(msg.content);
    if (txt && txt.trim()) return txt;
    if (typeof c0.text === 'string' && c0.text.trim()) return c0.text;
  }

  // OpenAI Responses API
  if (typeof data.output_text === 'string' && data.output_text.trim()) {
    return data.output_text;
  }
  if (Array.isArray(data.output)) {
    const parts = [];
    data.output.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      if (item.type === 'reasoning') return;
      if (typeof item.text === 'string') parts.push(item.text);
      if (Array.isArray(item.content)) {
        const sub = joinParts(item.content);
        if (sub) parts.push(sub);
      }
    });
    if (parts.length) return parts.join('\n');
  }

  // Anthropic Messages API
  if (Array.isArray(data.content)) {
    const txt = joinParts(data.content);
    if (txt && txt.trim()) return txt;
  }

  if (data.result && typeof data.result === 'string') return data.result;
  return '';
}

export function extractJsonCandidates(rawText) {
  const stripped = String(rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .trim();

  const candidates = [];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRe.exec(stripped)) !== null) {
    if (m[1] && m[1].trim()) candidates.push(m[1].trim());
  }

  // Balanced-brace scan for top-level JSON objects
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          candidates.push(stripped.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  if (stripped.startsWith('{') && stripped.endsWith('}')) {
    candidates.unshift(stripped);
  }
  return candidates;
}
