'use strict';

// 只接受本机页面明确发起的行情分析。请求头和提示词的固定部分由服务端决定，页面提供行情文本、模型设置和可编辑的那段提示词。
const { destination, localPage, readJson, requestModel } = require('./news-interpret.cjs');

const LIMIT = 512 * 1024;
const TIMEOUT = 300000;
let active = 0;

async function analyze(req, res, send) {
  const reply = (status, value) => {
    if (!res.destroyed && !res.writableEnded) send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');
  };
  if (req.method !== 'POST') return reply(405, { code: 'relay' });
  if (req.url !== '/api/ai/analyze' || !localPage(req, 'x-ai-analysis')) return reply(403, { code: 'relay' });
  if (active >= 4) return reply(429, { code: 'rate' });
  active++;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  const cancel = () => ctrl.abort();
  res.once('close', cancel);
  let stage = 'config';
  try {
    const { config, input, kind = 'market', guide = '' } = await readJson(req, LIMIT);
    const { NewsAiError, validNewsAiConfig } = await import('./src/core/news-ai.js');
    const { GUIDE_MAX, PROMPTS } = await import('./src/core/ai-prompts.js');
    const { askMarketModel } = await import('./src/net/ai-market.js');
    if (typeof input !== 'string' || !input || !Object.hasOwn(PROMPTS, kind) ||
        typeof guide !== 'string' || guide.length > GUIDE_MAX || typeof config?.url !== 'string' || typeof config.model !== 'string' ||
        !validNewsAiConfig(config)) return reply(400, { code: 'config' });
    stage = 'connection';
    try {
      const answer = await askMarketModel(config, input, async (pack) => {
        const address = await destination(pack.url, req.socket.localPort);
        if (!address) throw new NewsAiError('target');
        ctrl.signal.throwIfAborted();
        const { status, ok, body } = await requestModel(pack, address, ctrl.signal);
        return { status, ok, text: () => new Response(body).text() };
      }, { kind, guide });
      reply(200, { ...answer, guided: !!guide });
    } catch (error) {
      if (!(error instanceof NewsAiError)) throw error;
      reply(502, { code: error.code, status: error.status });
    }
  } catch {
    reply(stage === 'config' ? 400 : 502, { code: ctrl.signal.aborted ? 'timeout' : stage });
  } finally {
    clearTimeout(timer);
    res.off('close', cancel);
    active--;
  }
}

module.exports = { analyze };
