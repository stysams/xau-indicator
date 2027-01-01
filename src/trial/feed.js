import { n } from '../core/format.js';
import { ensureBars, barsReady, markStaleBars, pushBar } from '../net/kstore.js';
import { parseStreamName, rowSymbol } from '../net/rest.js';
import { mkt, state, streamTfs } from '../state.js';

// 试验页的行情：历史走现有 K 线仓库，推送只订阅 K 线。
// 不复用 net/ws.js，它会连带加载主页面的全部界面模块
// 实测上限：CFD 每次最多 500 根，永续 1000 根
const depth = () => (mkt().kind === 'perp' ? 1000 : 500);
const SILENT_MS = 60000;

// 1 小时形态要日线定方向，KC 档要 4 小时线
const sideTfs = () => (state.tf === '1h' ? ['1d'] : []).concat(state.patternMode === 'kc' ? ['4h'] : []);

export function createFeed({ onHistory, onBar, onStatus }) {
  let ws = null;
  let directFailed = false;
  let backoff = 1000;
  let retry = 0;
  let msgAt = 0;

  async function load() {
    const { tf, reqId } = state;
    try {
      const bars = await ensureBars(tf, depth());
      if (reqId !== state.reqId || tf !== state.tf || !bars) return;
      onHistory(bars);
      for (const side of sideTfs()) {
        if (side !== tf && !barsReady(side, 240)) await ensureBars(side, 240);
      }
      if (reqId === state.reqId && tf === state.tf) onHistory(state.mtf[tf]);
    } catch (e) {
      if (reqId === state.reqId && tf === state.tf) onStatus('行情读取失败：' + e.message, true);
    }
  }

  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ time: Math.floor(Date.now() / 1000), ...obj }));
  }

  function close() {
    clearTimeout(retry);
    const old = ws;
    ws = null;
    state.wsOk = false;
    if (old) old.close();
  }

  function connect() {
    close();
    const perp = mkt().kind === 'perp';
    const channel = perp ? 'futures' : 'tradfi';
    const direct = !directFailed;
    const url = direct
      ? 'wss://fx-ws.gateio.ws/v4/ws/' + (perp ? 'usdt' : 'tradfi')
      : (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/' + channel;
    const cur = new WebSocket(url);
    let opened = false;
    ws = cur;
    setTimeout(() => { if (ws === cur && cur.readyState === 0) cur.close(); }, 8000);
    cur.addEventListener('open', () => {
      if (ws !== cur) return;
      opened = true;
      backoff = 1000;
      msgAt = Date.now();
      state.wsOk = true;
      markStaleBars(msgAt);
      streamTfs().filter((tf) => tf !== '10s').forEach((tf) => {
        send({ channel: channel + '.candlesticks', event: 'subscribe', payload: [tf, mkt().symbol] });
      });
      load();
    });
    cur.addEventListener('message', (ev) => {
      if (ws !== cur) return;
      msgAt = Date.now();
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.event !== 'update' || msg.channel !== channel + '.candlesticks') return;
      [].concat(msg.result || []).forEach((row) => {
        const { interval, symbol } = parseStreamName(row.n);
        if ((symbol || rowSymbol(row)) !== mkt().symbol) return;
        const bar = { t: n(row.t), o: n(row.o), h: n(row.h), l: n(row.l), c: n(row.c), v: n(row.v ?? row.volume ?? row.amount) };
        if (!bar.t || bar.c == null) return;
        pushBar(interval, bar);
        if (interval === state.tf) onBar(bar);
      });
    });
    cur.addEventListener('close', () => {
      if (ws !== cur) return;
      if (!opened && direct) directFailed = true;
      state.wsOk = false;
      onStatus('推送断开，正在重连', true);
      retry = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 15000);
    });
  }

  setInterval(() => send({ channel: (mkt().kind === 'perp' ? 'futures' : 'tradfi') + '.ping' }), 20000);
  setInterval(() => {
    if (state.wsOk && Date.now() - msgAt > SILENT_MS) connect();
    if (!barsReady(state.tf, depth()) || sideTfs().some((tf) => !barsReady(tf, 240))) load();
  }, 8000);

  return { load, connect };
}
