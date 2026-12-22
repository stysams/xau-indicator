import { approx, assert } from './_lib/assert.mjs';

globalThis.localStorage = { getItem() { return null; }, setItem() {} };
const { MARKETS } = await import('../src/state.js');
const { cfdSession, deriveTicker, mergeTicker } = await import('../src/net/derive.js');
const at = (s) => Date.parse(s);
const sec = (s) => at(s) / 1000;
const bar = (t, o, h, l, c) => ({ t: sec(t), o, h, l, c });

// 1) 黄金：对照 2026-12-22 同一时刻的 Gate 报价接口（开 3619.42，昨收 3618.81，高 3629.98，低 3567.88，涨跌 -10.53 / -0.29%）
const daily = [bar('2026-12-20T22:00Z', 3660.92, 3690.12, 3612.19, 3618.81), bar('2026-12-21T22:00Z', 3619.42, 3629.98, 3567.88, 3608.28)];
const now = at('2026-12-22T15:20:30Z');
const m1 = [bar('2026-12-22T15:19Z', 3607, 3609, 3606, 3608), bar('2026-12-22T15:20Z', 3608, 3608.5, 3607.5, 3608.28)];
const g = deriveTicker(MARKETS.xau, { main: m1, mtf: { '1d': daily }, tf: '1m' }, now);
assert(g.last === 3608.28 && g.open === 3619.42 && g.prev === 3618.81 && g.high === 3629.98 && g.low === 3567.88, '今开、昨收、高低与报价接口一致');
approx(g.chgAmt, -10.53, { atol: 1e-6 });
assert(g.chg.toFixed(2) === '-0.29', '涨跌幅与报价接口一致');
assert(g.status === 'open' && g.openTime === sec('2026-12-21T23:01Z') && g.closeTime === sec('2026-12-22T21:59Z'), '时段与报价接口一致');
assert(g.settle === 'USD', '结算币种');
const early = deriveTicker(MARKETS.xau, { main: m1, mtf: {}, tf: '1m' }, now);
assert(early.last === 3608.28 && early.prev === null && early.high === null, '日线未到时只给出现价，不编造昨收');
assert(deriveTicker(MARKETS.xau, { main: [], mtf: {}, tf: '1m' }, now) === null, '没有 K 线时不给报价');

// 2) 开收盘状态：周末、每日间歇、提前收盘、节假日、刚开盘、夏令时
const st = (lastBar, t) => cfdSession(lastBar ? { t: sec(lastBar) } : null, at(t));
assert(st('2026-12-18T21:58Z', '2026-12-19T12:00Z').status === 'closed', '周末休市');
assert(st('2026-12-18T21:58Z', '2026-12-19T12:00Z').closeTime === sec('2026-12-18T21:59Z'), '休市时收盘时间取实际最后一根');
assert(st('2026-12-22T21:58Z', '2026-12-22T22:30Z').status === 'closed', '每日间歇');
assert(st('2026-12-22T21:58Z', '2026-12-22T23:02Z').status === 'open', '刚开盘，新 K 线还没到也算开盘');
assert(st('2026-12-24T18:44Z', '2026-12-24T18:50Z').status === 'open', '几分钟没有新 K 线不判休市');
assert(st('2026-12-24T18:44Z', '2026-12-24T19:30Z').status === 'closed', '提前收盘：超过 10 分钟没有新 K 线');
assert(st('2026-12-24T18:44Z', '2026-12-25T12:00Z').status === 'closed', '节假日');
assert(st('2026-07-01T14:59Z', '2026-07-01T15:00:20Z').closeTime === sec('2026-07-01T20:59Z'), '夏令时收盘早一小时');
assert(st(null, '2026-12-22T15:00Z').status === 'open', '还没有 1 分钟 K 线时按时段表');

// 3) 永续：24 小时高低与参考开盘取 1 小时 K 线，资金费按 8 小时整点
const h1 = Array.from({ length: 30 }, (_, i) => ({ t: sec('2026-12-22T15:00Z') - (29 - i) * 3600, o: 100 + i, h: 110 + i, l: 90 + i, c: 101 + i }));
const p = deriveTicker(MARKETS.btc, { main: [{ t: sec('2026-12-22T15:20Z'), o: 130, h: 131, l: 129, c: 130 }], mtf: { '1h': h1 }, tf: '1m' }, now);
assert(p.open === 106 && p.high === 139 && p.low === 96, '只统计最近 24 小时');
assert(p.closeTime === sec('2026-12-22T16:00Z') && p.status === 'open' && p.settle === 'USDT', '下次资金费与结算币种');

// 4) 推送在线时以推送为准，只补昨收与时段；断开后全部改用推导值并清掉过期买卖价
const live = { last: 3610, high: 3631, bid: 3609.95, ask: 3610.05, chg: -0.24, funding: 0.1 };
const on = mergeTicker(live, g, true);
assert(on.last === 3610 && on.high === 3631 && on.bid === 3609.95 && on.prev === 3618.81 && on.status === 'open', '不覆盖推送的报价');
assert(on.low === 3567.88 && on.open === 3619.42, '推送还没给的字段由 K 线补上');
const off = mergeTicker(live, g, false);
assert(off.last === 3608.28 && off.bid === null && off.ask === null && off.funding === 0.1, '断线后不使用过期买卖价');
assert(live.bid === 3609.95, '不改动原对象');

console.log('PASS derive-ticker');
