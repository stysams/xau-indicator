import { buildNewsRequest, formatNewsAnswer, newsAiInputs, newsAnswer, newsApiError, NewsAiError,
  validateNewsAnswer, validNewsAiConfig } from '../core/news-ai.js';

const MAX_BYTES = 1024 * 1024;
const MAX_TEXT = 16384;

// 及时结束已完成的 SSE 响应，不等待网关关闭长连接。跨块的多字节字符交给同一个解码器。
async function* chunks(res) {
  if (!res.body?.getReader) {
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new NewsAiError('oversize');
    yield text;
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw new NewsAiError('oversize');
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } catch (error) {
    if (error instanceof NewsAiError || error?.name === 'AbortError') throw error;
    if (!res.ok) throw newsApiError(res.status);
    throw new NewsAiError('interrupted');
  } finally {
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function streamParser(count) {
  let eventName = '', data = [], delta = '', finished = '', chat = false, responses = false;
  function dispatch() {
    const name = eventName;
    eventName = '';
    const raw = data.join('\n').trim();
    data = [];
    if (!raw) return;
    if (raw === '[DONE]') {
      if (!chat || responses) throw new NewsAiError('interrupted');
      return newsAnswer(delta, count);
    }
    let event;
    try { event = JSON.parse(raw); } catch { throw new NewsAiError('interrupted'); }
    const type = event?.type || name;
    if (type === 'error' || type === 'response.failed' || event?.error) {
      throw newsApiError(0, event?.response ?? event);
    }
    if (type === 'response.incomplete') {
      return newsAnswer({ ...event.response, status: 'incomplete' }, count);
    }
    if (typeof type === 'string' && type.startsWith('response.')) responses = true;
    if (type === 'response.refusal.delta' || type === 'response.refusal.done') throw new NewsAiError('refused');
    if (type === 'response.output_text.delta' && typeof event.delta === 'string') delta += event.delta;
    if (type === 'response.output_text.done' && typeof event.text === 'string') finished = event.text;
    if (type === 'response.output_item.done' && event.item?.type === 'message' && Array.isArray(event.item.content)) {
      const parts = event.item.content;
      if (parts.some((p) => p?.type === 'refusal')) throw new NewsAiError('refused');
      const text = parts.filter((p) => p?.type === 'output_text' && typeof p.text === 'string').map((p) => p.text).join('');
      if (text) finished = text;
    }
    // 完成事件往往带有完整正文，不能再把它接到前面已收到的增量后面。
    if (type === 'response.completed') return newsAnswer(event.response ?? event, count, finished || delta);
    if (event?.object === 'response' && event.status === 'completed') return newsAnswer(event, count);
    if (event?.choices?.[0]) {
      chat = true;
      const choice = event.choices[0];
      if (choice.finish_reason === 'length') throw new NewsAiError('budget');
      if (choice.delta?.refusal || choice.finish_reason === 'content_filter') throw new NewsAiError('refused');
      if (typeof choice.delta?.content === 'string') delta += choice.delta.content;
      if (!responses && choice.finish_reason === 'stop') return newsAnswer(delta, count);
    }
    if (delta.length > MAX_TEXT || finished.length > MAX_TEXT) throw new NewsAiError('oversize');
  }
  return (line) => {
    if (!line.trim()) return dispatch();
    if (line.startsWith('event:')) {
      const result = data.length ? dispatch() : null;
      eventName = line.slice(6).trim();
      return result;
    }
    if (line.startsWith('data:')) {
      const text = line.slice(5).trimStart();
      // 部分兼容服务在完整的 JSON 事件之间只有一次换行。
      if (data.length && (text.startsWith('{') || text === '[DONE]') && data.at(-1).trimEnd().endsWith('}')) {
        const result = dispatch();
        if (result) return result;
      }
      data.push(text);
    }
  };
}

export async function readNewsResponse(res, count) {
  let buffer = '', streaming = false;
  const parseLine = streamParser(count);
  for await (const chunk of chunks(res)) {
    buffer += chunk;
    if (!res.ok) {
      if (buffer.length > 16384) break;
      continue;
    }
    if (!streaming && /^\s*(?:event:|data:|:|id:|retry:)/.test(buffer)) {
      streaming = true;
      buffer = buffer.trimStart();
    }
    if (!streaming) continue;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const result = parseLine(buffer.slice(0, end).replace(/\r$/, ''));
      if (result) return result;
      buffer = buffer.slice(end + 1);
    }
  }
  if (streaming) {
    const result = parseLine(buffer) || parseLine('');
    if (result) return result;
    throw new NewsAiError('interrupted');
  }
  const raw = buffer.trim();
  let data;
  try { data = JSON.parse(raw); } catch {}
  if (!res.ok) throw newsApiError(res.status, data ?? raw);
  if (!raw) throw new NewsAiError('empty');
  if (/^<(?:!doctype|html|head|body)\b/i.test(raw)) throw new NewsAiError('html');
  if (data?.type === 'response.failed' || data?.type === 'error') throw newsApiError(0, data.response ?? data);
  if (data?.type === 'response.incomplete') return newsAnswer({ ...data.response, status: 'incomplete' }, count);
  return newsAnswer(data?.response ?? data ?? raw, count);
}

// 保留一次点击对应一次请求的语义。任何网络错误都不自动重试、切换端点或改用转发。
export async function requestAiNewsAnalysis(config, items, signal) {
  if (!validNewsAiConfig(config)) throw new NewsAiError('config');
  const input = newsAiInputs(items);
  const req = buildNewsRequest(config, input);
  const common = { method: 'POST', signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  try {
    if (config.relay === true) {
      const res = await fetch('/api/pattern-news/interpret', {
        ...common, mode: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-News-Analysis': '1' },
        body: JSON.stringify({ config: { url: req.url, key: config.key, model: config.model, newsApi: config.newsApi }, items: input }),
      });
      const value = await res.json().catch(() => null);
      if (!res.ok || !value?.answer) throw new NewsAiError(value?.code || 'relay', value?.status);
      return formatNewsAnswer(validateNewsAnswer(value.answer, input.length));
    }
    const res = await fetch(req.url, { ...common, mode: 'cors', headers: req.headers, body: req.body });
    return formatNewsAnswer(await readNewsResponse(res, input.length));
  } catch (error) {
    if (signal?.aborted || error instanceof NewsAiError) throw error;
    throw new NewsAiError(config.relay ? 'relay' : 'network');
  }
}
