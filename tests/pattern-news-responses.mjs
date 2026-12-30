// 只使用本地构造的模型响应和地址解析结果。
import assert from 'node:assert/strict';
import { buildNewsRequest, newsEndpoint, NewsAiError, validNewsAiConfig } from '../src/core/news-ai.js';
import { readNewsResponse } from '../src/net/news-ai.js';
import { destination } from '../news-interpret.cjs';

const base = 'https://model.invalid';
const secret = 'fixture-do-not-display';
const config = { url: base, model: 'fixture', key: secret };
for (const suffix of ['', '/', '/v1', '/v1/', '/v1/responses', '/v1/responses/']) {
  assert.equal(newsEndpoint({ url: base + suffix }).url, base + '/v1/responses');
}
assert.equal(newsEndpoint({ url: base + '/team/v1' }).url, base + '/team/v1/responses');
for (const [path, api] of [['chat/completions', 'chat'], ['messages', 'anthropic']]) {
  const url = base + '/v1/' + path;
  assert.equal(newsEndpoint({ url }).api, api);
  assert.equal(newsEndpoint({ url, newsApi: 'responses' }).url, base + '/v1/responses');
  const request = buildNewsRequest({ ...config, url }, [{ title: 'fixture' }]);
  assert.equal(request.url, url);
  assert.ok(Array.isArray(JSON.parse(request.body).messages));
}
for (const url of ['https://user@model.invalid', base + '#fragment', 'http://remote.invalid']) {
  assert.equal(validNewsAiConfig({ ...config, url }), false);
}
assert.equal(validNewsAiConfig({ ...config, key: 'x\nfoo' }), false);
const valid = { index: 1, category: '经济数据', risk: '高', channel: '就业预期', uncertainty: '消息尚待核实' };
const txt = JSON.stringify(valid);
const message = { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: txt }] };
const full = { status: 'completed', output: [{ type: 'reasoning', text: secret }, message] };
const read = (body, status = 200) => readNewsResponse(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }), 1);
const reject = (body, code, status = 200) => assert.rejects(read(body, status), (e) => {
  assert.ok(e instanceof NewsAiError);
  assert.equal(e.code, code);
  assert.equal(e.status, status >= 400 ? status : 0);
  assert.ok(!e.message.includes(secret));
  return true;
});
const fence = String.fromCharCode(96).repeat(3);
for (const body of [valid, full, { output_parsed: valid }, { output_text: txt },
  { output_text: '<think>{"ignore":1}</think>' + fence + 'json\n' + txt + '\n' + fence },
  { choices: [{ message: { content: txt }, finish_reason: 'stop' }] },
  { content: [{ type: 'text', text: txt }] }, { ...valid, index: '1', extra: secret }]) {
  assert.deepEqual(await read(body), valid);
}
const event = (type, data) => 'event: ' + type + '\r\ndata: ' + JSON.stringify({ type, ...data }) + '\r\n\r\n';
const delta = event('response.output_text.delta', { delta: txt.slice(0, 24) }) +
  event('response.output_text.delta', { delta: txt.slice(24) });
const done = event('response.output_text.done', { text: txt });
const completed = event('response.completed', { response: full });
const noOutput = event('response.completed', { response: { status: 'completed', output: [] } });
const stream = ': keepalive\r\n\r\n' + delta + done + event('response.output_item.done', { item: message }) + completed;
const bytes = new TextEncoder().encode(stream);
let cancelled = false;
const split = new ReadableStream({
  start(controller) {
    for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3));
    // 网关可能保持连接。收到完成事件后应主动结束读取。
  },
  cancel() { cancelled = true; },
});
assert.deepEqual(await readNewsResponse(new Response(split), 1), valid);
assert.equal(cancelled, true);
assert.deepEqual(await read(delta + noOutput), valid);
assert.deepEqual(await read(done + noOutput.trim()), valid);
assert.deepEqual(await read(event('response.output_item.done', { item: message }) + noOutput), valid);
assert.deepEqual(await read((delta + noOutput).replace(/^event: .+\r\n/gm, '').replaceAll('\r\n\r\n', '\n')), valid);
await reject(delta + done, 'interrupted');
await reject(delta + 'data: [DONE]\n\n', 'interrupted');
const broken = new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode(delta + done)); },
  pull(controller) { controller.error(new TypeError(secret)); },
});
await assert.rejects(readNewsResponse(new Response(broken), 1), (e) =>
  e.code === 'interrupted' && !e.message.includes(secret));
await reject(delta + event('response.incomplete', { response: { incomplete_details: { reason: 'max_output_tokens' } } }), 'budget');
await reject({ ...full, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }, 'budget');
await reject({ ...full, status: 'cancelled' }, 'incomplete');
await reject({ output: [{ ...message, status: 'incomplete' }] }, 'incomplete');
await reject({ output: [{ ...message, content: [{ type: 'refusal', refusal: secret }] }] }, 'refused');
await reject(event('response.refusal.done', { refusal: secret }), 'refused');
await reject(event('response.failed', { response: { error: { code: 'model_not_found', message: secret } } }), 'model');
await reject('<!doctype html><body>' + secret, 'html');
await reject('', 'empty');
await reject('x'.repeat(1048577), 'oversize');
await reject({ output_text: txt + '\n' + JSON.stringify({ ...valid, risk: '低' }) }, 'invalid');
for (const field of ['category', 'risk', 'channel', 'uncertainty']) await reject({ ...valid, [field]: secret }, field);
for (const index of [0, 2, 4, 1.2, '01']) await reject({ ...valid, index }, 'index');
for (const [status, upstream, code] of [[400, 'invalid_request_error', 'params'], [422, 'text.format', 'unsupported'],
  [401, 'invalid_api_key', 'auth'], [403, '', 'forbidden'], [404, '', 'path'], [404, 'model_not_found', 'model'],
  [429, 'insufficient_quota', 'quota'], [429, '', 'rate'], [502, '', 'upstream'], [504, '', 'timeout']]) {
  await reject({ error: { code: upstream, message: secret } }, code, status);
}
await reject('Unsupported parameter: max_output_tokens', 'unsupported', 400);

const resolve = (...addresses) => async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
const url = base + '/v1/responses';
for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1']) {
  assert.equal(await destination(url, 8787, resolve('1.1.1.1', ip)), null);
}
assert.deepEqual(await destination(url, 8787, resolve('1.1.1.1')), { address: '1.1.1.1', family: 4 });
for (const denied of [url + '?token=x', 'http://127.0.0.1:8787/v1/responses', base + '/not-an-api', 'http://model.invalid/v1/responses']) {
  assert.equal(await destination(denied, 8787, resolve('1.1.1.1')), null);
}
console.log('PASS pattern-news-responses');
