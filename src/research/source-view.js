import { beijing } from './metrics.js';
import { amount, empty, html, nfmt, pct, row, statsCells, statsCsv, summaryHeads, table } from './format.js';

const label = {
  enhanced: '多周期增强', available: '仅查白银完整性', silver: '白银同向', delayed: '延迟确认', trailing: '分批跟踪',
};
const headings = { historical: '白银同向对照', early: '前六十天', late: '后三十天', extra: '原回测截止后的补充样本' };
const stamp = (ms) => ms ? beijing(ms / 1000) : '—';
const lag = (ms) => ms == null ? '—' : amount(ms / 1000, 1) + ' 秒';

export function sourceView(data, part, cost) {
  if (!data?.[part]) return { range: '', body: empty('未找到与当前历史对应的外部数据快照。请检查研究文件，或切换到数据源状态。'), csv: [] };
  const { count, matched, continuous, first, last, results } = data[part];
  const range = beijing(first) + ' 至 ' + beijing(last);
  const entries = Object.entries(results[cost]);
  const csv = [['区间', '开始时间（北京时间）', '结束时间（北京时间）', '往返成本（美元）',
    '黄金分钟数', '同分钟匹配数', '白银方向可计算分钟数', '方案', ...summaryHeads, '期末未平仓', '期末待确认']];
  const rows = entries.map(([id, s]) => {
    csv.push([headings[part], beijing(first), beijing(last), cost, count, matched, continuous,
      ...statsCsv(label[id], s), s.open, s.waiting]);
    return row(label[id], ...statsCells(s));
  });
  const low = entries.some(([, s]) => s.n < 100);
  const body = '<h3>' + headings[part] + '</h3>' +
    '<div class="rs-bands"><span>黄金 ' + nfmt(count) + ' 根</span><span>同分钟匹配 ' + nfmt(matched) +
    ' 根</span><span>可计算白银方向 ' + nfmt(continuous) + ' 根（' + pct(continuous / count) + '）</span></div>' +
    table('外部数据独立对照', ['方案', ...summaryHeads], rows) +
    '<p class="rs-note">' + (low ? '<span class="rs-warn">星号表示不足一百笔。样本较少，胜率容易受单笔结果影响。</span> ' : '') +
    '各方案按当前成本独立筛选和回放，从空仓开始，区间末尾未平仓或未确认的信号不计入收益。</p>' +
    '<h3>白银条件如何计算</h3><div class="rs-rules">' +
    '<p><b>仅查完整性</b>　黄金信号出现前，要求白银有六根连续收盘的分钟线，最新一根至少早一分钟收盘。缺失时不补价。</p>' +
    '<p><b>白银同向</b>　在完整性检查基础上，要求白银这五分钟的收盘价变化与黄金信号同向，价格持平也跳过。</p>' +
    '<p><b>历史对照</b>　同一分钟有报价不代表当时已送达。这里未还原真实网络延迟。前六十天和后三十天分别从空仓开始。</p>' +
    (part === 'extra' ? '<p><b>行情衔接</b>　核对了 ' + nfmt(data.overlap) + ' 根重叠黄金分钟线的时间和开高低收。原历史保持不变。</p>' : '') +
    '</div>';
  return { range, body, csv };
}

export function healthView(data) {
  if (!data) return { body: empty('正在检查黄金、白银、日度利率和新闻来源…'), range: '', csv: [] };
  const csv = [['来源', '状态', '数据时间或观察日', '最近检查（北京时间）', '最新收盘价或利率（%）', '收盘分钟数',
    '接口耗时（毫秒）', '新链接数', '首见时差中位数（秒）', '首见时差第九十百分位（秒）']];
  const time = stamp(data.checkedAt);
  const quotes = [['黄金 XAUUSD', data.gold], ['白银 XAGUSD', data.silver]].map(([name, q]) => {
    const close = q && (q.last + 60) * 1000;
    const status = !q ? '不可用' : data.checkedAt - close > 120000 ? '超过两分钟' : '两分钟内';
    csv.push([name, status, stamp(close), time, q?.price, q?.bars.size, q?.elapsed, null, null, null]);
    return row(name, status, stamp(close), amount(q?.price, name.includes('XAG') ? 3 : 2), q?.bars.size ?? '—',
      q ? q.elapsed + ' 毫秒' : '—');
  });
  const common = data.matched == null ? '无法核对时间戳。' : '同分钟匹配 ' + data.matched + ' 根，' +
    (data.gold.last === data.silver.last ? '最后收盘时间一致。' : '最后收盘时间不同。');
  let body = '<h3>分钟行情</h3><p class="rs-note">各请求最近一百根，排除未收盘报价。' + common +
    '接口耗时包含本地代理和缓存。休市时最后收盘时间可能较早。</p>' +
    table('行情检查', ['品种', '距收盘', '最后收盘时间', '收盘价', '已收盘', '接口耗时'], quotes);
  const rates = data.rates;
  body += '<h3>美国国债平价收益率 · 日度</h3>';
  if (rates) {
    body += '<div class="rs-bands"><span>观察日 ' + html(rates.date) + '</span><span>两年期 ' + amount(rates.two) +
      '%</span><span>十年期 ' + amount(rates.ten) + '%</span><span>读取于 ' + stamp(rates.checkedAt) + '</span></div>';
    for (const [name, value] of [['两年期', rates.two], ['十年期', rates.ten]]) {
      csv.push(['美国国债' + name, '日度', rates.date, stamp(rates.checkedAt), value, null, null, null, null, null]);
    }
  } else {
    body += '<p class="rs-note">日度收益率暂时不可用。</p>';
    csv.push(['美国国债', '不可用', null, time, null, null, null, null, null, null]);
  }
  body += '<p class="rs-note">美国财政部公布日度数据。观察日不代表公布时刻，仅作背景参考。</p><h3>新闻首见时差</h3>';
  if (data.news?.length) {
    body += table('新闻来源', ['订阅源', '状态', '检查间隔', '最新发布时间', '新链接数', '中位数', '第九十百分位'],
      data.news.map((s) => {
        const status = s.ok ? '可用' : '不可用';
        csv.push([s.name, status, stamp(s.latest), stamp(s.at), null, null, null, s.n,
          s.medianMs == null ? null : s.medianMs / 1000, s.p90Ms == null ? null : s.p90Ms / 1000]);
        return row(html(s.name), status, s.intervalMs ? (s.intervalMs / 60000) + ' 分钟' : '—', stamp(s.latest), s.n,
          lag(s.medianMs), lag(s.p90Ms));
      })) + '<p class="rs-note">仅统计服务本次启动以来，连续检查中首次出现的最近 128 条新链接。' +
      '时差包含发布至本机发现的全部等待。首次加载和断线重连不计，暂无数据时显示横线。</p>';
  } else {
    csv.push(['新闻订阅', '不可用', null, time, null, null, null, null, null, null]);
    body += '<p class="rs-note">新闻服务不可用或检查记录已过期。</p>';
  }
  return { body, range: '检查于 ' + time, csv };
}
