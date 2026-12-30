import { atr, bandArr, bollCore, ema, macdOf, rsi, swings } from './math.js';
import { pad2 } from './format.js';

export const AI_REASONING_LEVELS = [
  { id: 'default', label: '默认', tip: '不强制附加推理参数，兼容普通模型与默认推理模型' },
  { id: 'none', label: '关闭', tip: '关闭扩展思考（reasoning_effort: none）' },
  { id: 'low', label: '低', tip: '轻量快速推理（reasoning_effort: low）' },
  { id: 'medium', label: '中', tip: '均衡深度与响应速度（reasoning_effort: medium）' },
  { id: 'high', label: '高', tip: '深度多步结构推演（reasoning_effort: high）' },
  { id: 'xhigh', label: '极高', tip: '最高强度推理（reasoning_effort: xhigh）' },
];

export const AI_BAR_COUNT_MIN = 10;
export const AI_BAR_COUNT_MAX = 480;
export const AI_BAR_COUNT_DEFAULT = 60;
export const AI_BAR_COUNT_PRESETS = [30, 60, 120, 180, 480];

export const AI_EXTRA_TF_OPTIONS = [
  { id: '1m', label: '1分钟' },
  { id: '3m', label: '3分钟' },
  { id: '5m', label: '5分钟' },
  { id: '15m', label: '15分钟' },
];

const EXTRA_TF_ORDER = AI_EXTRA_TF_OPTIONS.map((x) => x.id);
const EXTRA_TF_SET = new Set(EXTRA_TF_ORDER);
const REASONING_IDS = new Set(AI_REASONING_LEVELS.map((x) => x.id));

export function normalizeAiBarCount(val) {
  if (val == null || val === '') return AI_BAR_COUNT_DEFAULT;
  const num = Number(val);
  if (!Number.isFinite(num)) return AI_BAR_COUNT_DEFAULT;
  return Math.max(AI_BAR_COUNT_MIN, Math.min(AI_BAR_COUNT_MAX, Math.round(num)));
}

export function normalizeAiExtraTfs(val) {
  const picked = new Set();
  if (Array.isArray(val)) {
    val.forEach((item) => {
      const s = String(item == null ? '' : item).trim().toLowerCase();
      if (EXTRA_TF_SET.has(s)) picked.add(s);
    });
  } else if (val && typeof val === 'object') {
    Object.keys(val).forEach((k) => {
      const s = k.trim().toLowerCase();
      if (val[k] && EXTRA_TF_SET.has(s)) picked.add(s);
    });
  }
  return EXTRA_TF_ORDER.filter((id) => picked.has(id));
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
    extraTfs: normalizeAiExtraTfs(src.extraTfs),
    includeMainTf: src.includeMainTf !== false,
  };
}

export function isMinuteOptionTf(tf) {
  return EXTRA_TF_SET.has(String(tf == null ? '' : tf).trim().toLowerCase());
}

export function resolveSelectedAiTfs(opts) {
  const tf = String((opts && opts.tf) || '').trim();
  const checked = normalizeAiExtraTfs(opts && opts.extraTfs);
  const includeMain = !opts || opts.includeMainTf !== false;
  const out = [];
  if (tf && !isMinuteOptionTf(tf) && includeMain) {
    out.push(tf);
  }
  checked.forEach((id) => {
    if (out.indexOf(id) < 0) out.push(id);
  });
  return out;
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

function roundPx(val, digits) {
  const num = parsePriceNum(val);
  if (num == null || num <= 0) return null;
  const d = Number.isInteger(digits) && digits >= 0 ? digits : 2;
  const f = Math.pow(10, d);
  return Math.round(num * f) / f;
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

function fmtBarStamp(sec) {
  if (!Number.isFinite(sec)) return '--';
  const d = new Date(sec * 1000);
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes()) +
    (d.getSeconds() ? ':' + pad2(d.getSeconds()) : '');
}

function summarizeTfBars(bars, digits) {
  if (!Array.isArray(bars) || bars.length < 15) return null;
  const closes = bars.map((b) => b.c);
  const last = bars[bars.length - 1];
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const r14 = rsi(closes, 14);
  const a14 = atr(bars, 14);
  const bc = bollCore(closes, 20);
  const bd = bandArr(bc.mid, bc.sd, 2);
  const i = bars.length - 1;
  const ema9Last = e9[i];
  const ema21Last = e21[i];
  let lean = '震荡';
  if (ema9Last != null && ema21Last != null) {
    if (last.c > ema9Last && ema9Last > ema21Last) lean = '多头排列';
    else if (last.c < ema9Last && ema9Last < ema21Last) lean = '空头排列';
    else if (last.c >= ema21Last) lean = '偏多震荡';
    else lean = '偏空震荡';
  }
  return {
    bars: bars.length,
    close: roundPx(last.c, digits),
    ema9: roundPx(ema9Last, digits),
    ema21: roundPx(ema21Last, digits),
    rsi14: r14 != null ? Number(r14.toFixed(1)) : null,
    atr14: roundPx(a14, digits),
    bollUp: roundPx(bd.up[i], digits),
    bollMid: roundPx(bc.mid[i], digits),
    bollDn: roundPx(bd.dn[i], digits),
    lean: lean,
  };
}

function formatOhlcRows(bars, count, digits) {
  return bars.slice(-count).map((b) => [
    fmtBarStamp(b.t),
    roundPx(b.o, digits),
    roundPx(b.h, digits),
    roundPx(b.l, digits),
    roundPx(b.c, digits),
  ]);
}

function buildTfKlineBlock(bars, barCount, digits) {
  if (!Array.isArray(bars) || !bars.length) return null;
  const sliced = bars.slice(-barCount);
  let winHi = -Infinity;
  let winLo = Infinity;
  sliced.forEach((b) => {
    if (b.h > winHi) winHi = b.h;
    if (b.l < winLo) winLo = b.l;
  });
  const closes = sliced.map((b) => b.c);
  const curSummary = summarizeTfBars(sliced, digits) || {};
  const macd = macdOf(closes);
  const lastIdx = sliced.length - 1;
  const a14 = atr(sliced, 14) || Math.max(0.4, (winHi - winLo) * 0.04);
  const sw = swings(sliced, 2, a14 * 0.8);
  const recentPivots = (sw.pivots || []).slice(-10).map((p) => ({
    type: p.kind === 'h' ? '摆动高点' : '摆动低点',
    price: roundPx(p.price, digits),
    barsAgo: lastIdx - p.i,
  }));
  const rows = formatOhlcRows(sliced, barCount, digits);
  return {
    requestedBars: barCount,
    count: rows.length,
    windowHigh: roundPx(winHi, digits),
    windowLow: roundPx(winLo, digits),
    indicators: Object.assign({}, curSummary, {
      macdDif: macd.dif[lastIdx] != null ? Number(macd.dif[lastIdx].toFixed(3)) : null,
      macdDea: macd.dea[lastIdx] != null ? Number(macd.dea[lastIdx].toFixed(3)) : null,
      macdHist: macd.hist[lastIdx] != null ? Number(macd.hist[lastIdx].toFixed(3)) : null,
    }),
    recentSwingPivots: recentPivots,
    columns: ['time', 'open', 'high', 'low', 'close'],
    rows: rows,
  };
}

export function buildAiPrompts(ctx) {
  const market = (ctx && ctx.market) || { symbol: 'XAUUSD', name: '黄金', digits: 2, tick: 0.01 };
  const digits = Number.isInteger(market.digits) ? market.digits : 2;
  const tf = (ctx && ctx.tf) || '1m';
  const klines = Array.isArray(ctx && ctx.klines) ? ctx.klines : [];
  const ticker = (ctx && ctx.ticker) || null;
  const mtf = (ctx && ctx.mtf) || {};
  const extraKlines = (ctx && ctx.extraKlines) || {};
  const extra = (ctx && ctx.extra) || {};
  const barCount = normalizeAiBarCount(ctx && ctx.barCount);
  const extraTfs = normalizeAiExtraTfs(ctx && ctx.extraTfs);
  const includeMainTf = !ctx || ctx.includeMainTf !== false;
  const selectedTfs = resolveSelectedAiTfs({
    tf: tf,
    extraTfs: extraTfs,
    includeMainTf: includeMainTf,
  });

  const fallbackBar = klines.length ? klines[klines.length - 1] : null;
  const lastPx = roundPx(
    (ticker && ticker.last) != null ? ticker.last : (fallbackBar ? fallbackBar.c : null),
    digits
  );
  if (lastPx == null && !klines.length) {
    throw new Error('当前尚未加载行情数据，请等待行情就绪后再执行 AI 分析');
  }

  const klinesByTimeframe = {};
  const sentBarCounts = {};

  selectedTfs.forEach((tfId) => {
    let srcBars = [];
    if (Array.isArray(extraKlines[tfId]) && extraKlines[tfId].length) {
      srcBars = extraKlines[tfId];
    } else if (tfId === tf && klines.length) {
      srcBars = klines;
    } else if (Array.isArray(mtf[tfId]) && mtf[tfId].length) {
      srcBars = mtf[tfId];
    }
    const block = buildTfKlineBlock(srcBars, barCount, digits);
    if (!block) return;
    klinesByTimeframe[tfId] = block;
    sentBarCounts[tfId] = block.count;
  });

  const actualTfs = Object.keys(klinesByTimeframe);
  const payload = {
    symbol: market.symbol,
    name: market.name,
    priceDigits: digits,
    quote: {
      last: lastPx,
      bid: ticker && ticker.bid != null ? roundPx(ticker.bid, digits) : null,
      ask: ticker && ticker.ask != null ? roundPx(ticker.ask, digits) : null,
      spread: ticker && ticker.bid != null && ticker.ask != null && ticker.ask >= ticker.bid
        ? roundPx(ticker.ask - ticker.bid, digits)
        : null,
      dayOpen: ticker && ticker.open != null ? roundPx(ticker.open, digits) : null,
      prevClose: ticker && ticker.prevClose != null ? roundPx(ticker.prevClose, digits) : null,
      dayHigh: ticker && ticker.high != null ? roundPx(ticker.high, digits) : null,
      dayLow: ticker && ticker.low != null ? roundPx(ticker.low, digits) : null,
    },
  };

  if (Object.keys(extra).length) {
    payload.sessionContext = extra;
  }
  if (actualTfs.length) {
    payload.timeframes = actualTfs;
    payload.klinesByTimeframe = klinesByTimeframe;
  }

  const tfSummaryText = actualTfs.length
    ? ('（传递周期：' + actualTfs.map((k) => k + ' ' + sentBarCounts[k] + '根K线').join('、') + '）')
    : '（当前仅传递实时盘口报价，未附带任何周期 K 线）';

  const systemPrompt = [
    '你是一名严谨的金融价格结构与交易计划分析师，专注于 K 线价格行为（Price Action）、支撑压力互换、多周期结构共振与风险收益比管理。',
    '请严格基于用户提供的实时盘口报价与已传递的 K 线序列进行分析，禁止使用过时的历史记忆价格，也不要臆测未传递的其它周期数据。',
    '所有输出价位必须与当前最新价处于同一真实波动量级，保留 ' + digits + ' 位小数。',
    '你必须且只能输出一个合法的 JSON 对象（不要输出 Markdown 代码块之外的多余解释），JSON 字段规范如下：',
    '{',
    '  "direction": "long" | "short" | "wait",',
    '  "orderType": "回踩做多" | "反弹做空" | "现价做多" | "现价做空" | "突破跟进" | "区间观望",',
    '  "confidence": 0到100的整数,',
    '  "trend": "一句话概括所给行情数据的趋势与结构",',
    '  "entry": 数字（推荐或条件触发的开单价位；即使 direction 为 wait 也请给出最具性价比的挂单/突破参考价）,',
    '  "entryZone": [入场区间下沿数字, 入场区间上沿数字],',
    '  "sl": 数字（明确的结构失效止损价位，做多时 sl < entry，做空时 sl > entry）,',
    '  "tp1": 数字（第一止盈目标位，建议靠近第一关键阻力/支撑，盈亏比合理）,',
    '  "tp2": 数字（第二止盈扩展目标位）,',
    '  "supports": [',
    '    { "price": 数字, "strength": "强" | "中" | "弱", "note": "支撑来源说明，如前低聚类/颈线/均线" }',
    '  ],',
    '  "resistances": [',
    '    { "price": 数字, "strength": "强" | "中" | "弱", "note": "压力来源说明，如前高双顶/订单块/布林上轨" }',
    '  ],',
    '  "trigger": "明确的入场确认信号与止损失效条件（40字以内）",',
    '  "summary": "核心结构分析结论（80字以内，客观简洁）"',
    '}',
    '要求：supports 给出 2~3 个位于现价下方（或正在测试）的关键支撑位；resistances 给出 2~3 个位于现价上方（或正在测试）的关键压力位。',
  ].join('\n');

  const userPrompt = '请分析以下 ' + market.name + ' (' + market.symbol + ') ' + tfSummaryText + '实时行情结构，输出开单价位（入场、止损、TP1、TP2）及关键支撑压力位 JSON：\n' +
    JSON.stringify(payload);

  return {
    systemPrompt: systemPrompt,
    userPrompt: userPrompt,
    lastPx: lastPx,
    digits: digits,
    barCount: barCount,
    extraTfs: extraTfs,
    selectedTfs: actualTfs,
    sentBarCounts: sentBarCounts,
  };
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

function tryParseJsonLenient(str) {
  try {
    return JSON.parse(str);
  } catch (e) {
    // Clean trailing commas before } or ]
    const fixed = str
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\u201c\u201d]/g, '"');
    try {
      return JSON.parse(fixed);
    } catch (e2) {
      return null;
    }
  }
}

function normalizeDirection(rawDir, entry, sl, tp1) {
  const s = String(rawDir == null ? '' : rawDir).trim().toLowerCase();
  if (/^(long|buy|bull|bullish|up|1)$/.test(s) || /做多|开多|看多|多头|低多/.test(s)) return 'long';
  if (/^(short|sell|bear|bearish|down|-1)$/.test(s) || /做空|开空|看空|空头|高空/.test(s)) return 'short';
  if (/^(wait|hold|flat|neutral|none|0)$/.test(s) || /观望|等待|震荡|暂不/.test(s)) return 'wait';
  if (entry != null && sl != null) {
    if (sl < entry && (tp1 == null || tp1 > entry)) return 'long';
    if (sl > entry && (tp1 == null || tp1 < entry)) return 'short';
  }
  return 'wait';
}

function normalizeOrderType(rawType, dir) {
  const s = String(rawType == null ? '' : rawType).trim();
  const low = s.toLowerCase();
  if (!s) {
    return dir === 'long' ? '结构做多' : (dir === 'short' ? '结构做空' : '区间观望');
  }
  if (low === 'limit_pullback' || low === 'pullback' || low === 'limit') {
    return dir === 'short' ? '反弹做空' : (dir === 'long' ? '回踩做多' : '挂单参考');
  }
  if (low === 'market') {
    return dir === 'short' ? '现价做空' : (dir === 'long' ? '现价做多' : '现价观察');
  }
  if (low === 'breakout') {
    return '突破跟进';
  }
  if (low === 'wait' || low === 'hold') {
    return '区间观望';
  }
  return s.slice(0, 16);
}

function normalizeStrength(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return '中';
  if (s === 'strong' || s === 'high' || s === 'major' || /强|关键|重/.test(s)) return '强';
  if (s === 'weak' || s === 'low' || s === 'minor' || /弱|次|轻/.test(s)) return '弱';
  return '中';
}

function normalizeSrList(rawList, digits, sortDir) {
  const arr = Array.isArray(rawList) ? rawList : [];
  const seen = new Set();
  const out = [];
  arr.forEach((item) => {
    let price = null;
    let strength = '中';
    let note = '';
    if (typeof item === 'number' || typeof item === 'string') {
      price = roundPx(item, digits);
    } else if (item && typeof item === 'object') {
      price = roundPx(
        item.price != null ? item.price
          : (item.level != null ? item.level : (item.value != null ? item.value : item.px)),
        digits
      );
      strength = normalizeStrength(item.strength || item.grade || item.weight);
      note = String(item.note || item.reason || item.desc || item.label || '').trim();
    }
    if (price == null) return;
    const key = price.toFixed(digits);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ price: price, strength: strength, note: note.slice(0, 60) });
  });
  out.sort((a, b) => (sortDir === 'asc' ? a.price - b.price : b.price - a.price));
  return out.slice(0, 5);
}

function computeRrText(entry, sl, tp1, tp2) {
  if (entry == null || sl == null) return '--';
  const risk = Math.abs(entry - sl);
  if (!(risk > 0)) return '--';
  const parts = [];
  if (tp1 != null) {
    const r1 = Math.abs(tp1 - entry) / risk;
    if (Number.isFinite(r1) && r1 > 0) parts.push('1:' + r1.toFixed(2).replace(/\.?0+$/, ''));
  }
  if (tp2 != null) {
    const r2 = Math.abs(tp2 - entry) / risk;
    if (Number.isFinite(r2) && r2 > 0) parts.push('1:' + r2.toFixed(2).replace(/\.?0+$/, ''));
  }
  return parts.length ? parts.join(' / ') : '--';
}

export function buildAiChartLevels(plan, digits) {
  if (!plan || typeof plan !== 'object') return [];
  const d = Number.isInteger(digits) ? digits : (Number.isInteger(plan.digits) ? plan.digits : 2);
  const out = [];
  const dir = plan.direction;
  const entryTag = dir === 'long' ? 'AI 开多' : (dir === 'short' ? 'AI 开空' : 'AI 参考入场');

  if (plan.entry != null && Number.isFinite(plan.entry)) {
    out.push({
      id: 'ai-entry',
      kind: 'entry',
      direction: dir,
      label: entryTag,
      shortLabel: dir === 'long' ? 'AI多' : (dir === 'short' ? 'AI空' : 'AI入'),
      price: roundPx(plan.entry, d),
      zone: Array.isArray(plan.entryZone) && plan.entryZone.length === 2 ? plan.entryZone : null,
      note: plan.orderType || '',
      primary: true,
    });
  }
  if (plan.sl != null && Number.isFinite(plan.sl)) {
    out.push({
      id: 'ai-sl',
      kind: 'sl',
      label: 'AI 止损',
      shortLabel: 'AI损',
      price: roundPx(plan.sl, d),
      note: '结构止损位',
      primary: true,
    });
  }
  if (plan.tp1 != null && Number.isFinite(plan.tp1)) {
    out.push({
      id: 'ai-tp1',
      kind: 'tp1',
      label: 'AI 止盈1',
      shortLabel: 'TP1',
      price: roundPx(plan.tp1, d),
      note: '第一止盈目标',
      primary: true,
    });
  }
  if (plan.tp2 != null && Number.isFinite(plan.tp2) && plan.tp2 !== plan.tp1) {
    out.push({
      id: 'ai-tp2',
      kind: 'tp2',
      label: 'AI 止盈2',
      shortLabel: 'TP2',
      price: roundPx(plan.tp2, d),
      note: '第二止盈目标',
      primary: true,
    });
  }
  (plan.resistances || []).forEach((r, idx) => {
    if (!r || !Number.isFinite(r.price)) return;
    out.push({
      id: 'ai-res-' + (idx + 1),
      kind: 'res',
      index: idx + 1,
      label: 'AI 压力R' + (idx + 1),
      shortLabel: 'R' + (idx + 1),
      price: roundPx(r.price, d),
      strength: r.strength || '中',
      note: r.note || '',
      primary: idx === 0,
    });
  });
  (plan.supports || []).forEach((s, idx) => {
    if (!s || !Number.isFinite(s.price)) return;
    out.push({
      id: 'ai-sup-' + (idx + 1),
      kind: 'sup',
      index: idx + 1,
      label: 'AI 支撑S' + (idx + 1),
      shortLabel: 'S' + (idx + 1),
      price: roundPx(s.price, d),
      strength: s.strength || '中',
      note: s.note || '',
      primary: idx === 0,
    });
  });
  return out.filter((x) => x.price != null && Number.isFinite(x.price));
}

export function parseAiAnalysis(rawText, opts) {
  const digits = Number.isInteger(opts && opts.digits) ? opts.digits : 2;
  const candidates = extractJsonCandidates(rawText);
  let obj = null;
  for (let i = 0; i < candidates.length; i++) {
    const parsed = tryParseJsonLenient(candidates[i]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      obj = parsed;
      break;
    }
  }
  if (!obj) {
    throw new Error('未能从 AI 响应中解析出有效的 JSON 分析结果');
  }

  // Unwrap nested wrapper if model returned { analysis: { ... } } or { data: { ... } }
  if (!obj.entry && !obj.supports && !obj.resistances && !obj.direction) {
    const inner = obj.analysis || obj.plan || obj.data || obj.result;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) obj = inner;
  }

  let entryZone = null;
  const rawZone = obj.entryZone || obj.entry_zone || obj.openZone;
  if (Array.isArray(rawZone) && rawZone.length >= 2) {
    const z1 = roundPx(rawZone[0], digits);
    const z2 = roundPx(rawZone[1], digits);
    if (z1 != null && z2 != null) {
      entryZone = [Math.min(z1, z2), Math.max(z1, z2)];
    }
  }

  let entry = roundPx(
    obj.entry != null ? obj.entry
      : (obj.entryPrice != null ? obj.entryPrice
        : (obj.entry_price != null ? obj.entry_price : obj.openPrice)),
    digits
  );
  if (entry == null && entryZone) {
    entry = roundPx((entryZone[0] + entryZone[1]) / 2, digits);
  }

  const sl = roundPx(
    obj.sl != null ? obj.sl
      : (obj.stopLoss != null ? obj.stopLoss
        : (obj.stop_loss != null ? obj.stop_loss : obj.stop)),
    digits
  );

  let tp1 = roundPx(
    obj.tp1 != null ? obj.tp1
      : (obj.takeProfit1 != null ? obj.takeProfit1 : obj.take_profit_1),
    digits
  );
  let tp2 = roundPx(
    obj.tp2 != null ? obj.tp2
      : (obj.takeProfit2 != null ? obj.takeProfit2 : obj.take_profit_2),
    digits
  );
  const rawTp = obj.tp != null ? obj.tp : (obj.takeProfit != null ? obj.takeProfit : (obj.take_profit != null ? obj.take_profit : obj.targets));
  if (Array.isArray(rawTp)) {
    if (tp1 == null && rawTp[0] != null) tp1 = roundPx(rawTp[0], digits);
    if (tp2 == null && rawTp[1] != null) tp2 = roundPx(rawTp[1], digits);
  } else if (tp1 == null && rawTp != null) {
    tp1 = roundPx(rawTp, digits);
  }

  const direction = normalizeDirection(
    obj.direction != null ? obj.direction : (obj.side != null ? obj.side : obj.bias),
    entry,
    sl,
    tp1
  );
  const directionLabel = direction === 'long' ? '做多' : (direction === 'short' ? '做空' : '观望');
  const orderType = normalizeOrderType(obj.orderType || obj.order_type || obj.setupType, direction);

  const rawConf = parsePriceNum(obj.confidence != null ? obj.confidence : obj.score);
  const confidence = rawConf != null
    ? Math.max(0, Math.min(100, Math.round(rawConf <= 1 && rawConf > 0 ? rawConf * 100 : rawConf)))
    : null;

  const supports = normalizeSrList(
    obj.supports || obj.support || obj.supportLevels || obj.support_levels,
    digits,
    'desc'
  );
  const resistances = normalizeSrList(
    obj.resistances || obj.resistance || obj.resistanceLevels || obj.resistance_levels,
    digits,
    'asc'
  );

  const computedRr = computeRrText(entry, sl, tp1, tp2);
  const rr = computedRr !== '--'
    ? computedRr
    : (typeof obj.rr === 'string' && obj.rr.trim() ? obj.rr.trim().slice(0, 24) : '--');

  const plan = {
    direction: direction,
    directionLabel: directionLabel,
    orderType: orderType,
    confidence: confidence,
    trend: String(obj.trend || obj.structure || '').trim().slice(0, 120),
    entry: entry,
    entryZone: entryZone,
    sl: sl,
    tp1: tp1,
    tp2: tp2,
    rr: rr,
    supports: supports,
    resistances: resistances,
    trigger: String(obj.trigger || obj.condition || obj.invalidation || '').trim().slice(0, 140),
    summary: String(obj.summary || obj.reason || obj.analysis || '').trim().slice(0, 260),
    digits: digits,
  };
  plan.levels = buildAiChartLevels(plan, digits);

  if (!plan.levels.length) {
    throw new Error('AI 未返回任何有效的开单或支撑压力价位');
  }

  return plan;
}
