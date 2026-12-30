import { beijing } from './metrics.js';
import { amount, colored, empty, html, nfmt, pct, row, statsCells, summaryHeads, table } from './format.js';

const day = (timestamp) => beijing(timestamp, false);
const dates = (from, until) => day(from) + ' 至 ' + day(until - 1);
const line = (label, s) => row(html(label), s.positive + ' / ' + s.active, ...statsCells(s));

function foldDetails(walk, f, name, cost) {
  const { minTrades, ids } = walk;
  const rows = [];
  const csv = [['训练起始日', '验证起始日', '验证结束日', '往返成本（美元）', '候选方案', '选择结果',
    '训练笔数', '训练每笔净收益（R）', '训练得分', '训练未平仓', '训练待确认', '验证笔数', '验证胜率',
    '验证累计净收益（R）', '验证最大回撤（R）', '验证未平仓', '验证待确认']];
  for (const id of ids) {
    const a = f.train[id], b = f.test[id];
    const choice = id === f.pick ? '已采用' : a.n < minTrades ? '样本不足' : a.score <= 0 ? '得分非正' : '未采用';
    rows.push(row(html(name(id)), nfmt(a.n), colored(a.avg, 4), a.n < minTrades ? '—' : colored(a.score, 4),
      id === f.pick ? '<b class="rs-pos">' + choice + '</b>' : choice, b.n, pct(b.win), colored(b.n ? b.sum : null)));
    csv.push([day(f.trainFrom), day(f.from), day(f.until - 1), cost, name(id), choice, a.n, a.avg, a.score, a.open, a.waiting,
      b.n, pct(b.win), b.sum, b.dd, b.open, b.waiting]);
  }
  const body = '<div class="rs-section"><h3>本期选择 · ' + html(name(f.pick)) +
    '</h3><button type="button" data-fold="-1">返回逐期结果</button></div>' +
    '<p class="rs-note">训练期 ' + dates(f.trainFrom, f.from) + '，共 ' + nfmt(f.trainBars) +
    ' 根。验证期 ' + dates(f.from, f.until) + '，共 ' + nfmt(f.testBars) + ' 根。验证结果只用于事后对照。</p>' +
    table('候选方案训练与验证明细', ['候选方案', '训练笔数', '训练每笔', '训练得分', '选择结果', '验证笔数', '验证胜率', '验证累计'], rows);
  return { body, csv };
}

export function walkView(snapshot, id, cost, detail) {
  const { walk, series } = snapshot;
  const name = (key) => !key ? '观望' : key === 'rolling' ? '滚动选择' : series[key].label;
  const { folds, totals } = walk.runs[cost];
  if (!folds.length) return { body: empty('历史长度不足一个完整训练和验证周期。'), csv: [], range: '' };
  const range = dates(folds[0].from, folds.at(-1).until);
  if (detail >= 0) return { ...foldDetails(walk, folds[detail], name, cost), range: dates(folds[detail].from, folds[detail].until) };
  const main = totals[id];
  const summary = [...new Set([id, 'enhanced', 'rolling'])];
  const heads = ['方案', '盈利期 / 有交易期', ...summaryHeads];
  const intro = '<h3>' + folds.length + ' 个验证期 · 每期 ' + walk.testDays + ' 天</h3>' +
    '<p class="rs-note">每期用此前 ' + walk.trainDays + ' 天选方案。至少 ' + walk.minTrades +
    ' 笔，按每笔净收益减一个标准误排序，最高分不为正或样本不足则观望。固定方案独立回放。</p>' +
    table('跨期汇总', heads, summary.map((key) => line(name(key), totals[key]))) +
    '<details><summary>查看全部固定方案</summary>' +
    table('全部固定方案', heads, walk.ids.map((key) => line(name(key), totals[key]))) + '</details>' +
    '<h3>逐期结果 · ' + html(name(id)) + '</h3><p class="rs-note">点击起始日检查训练依据。各期从空仓开始，' +
    '只计期内已结束交易。所选方案期末另有 ' + main.open + ' 笔未平仓、' + main.waiting + ' 笔待确认，均未纳入收益。</p>';
  const csv = [['训练起始日', '验证起始日', '验证结束日', '往返成本（美元）', '验证方案', '采用规则', '训练笔数',
    '训练每笔净收益（R）', '训练得分', '验证笔数', '验证胜率', '每笔净收益（R）', '累计净收益（R）', '最大回撤（R）',
    '同期增强累计净收益（R）', '期末未平仓', '期末待确认']];
  const rows = folds.map((f, i) => {
    const used = id === 'rolling' ? f.pick : id;
    const a = f.train[used], b = f.test[id];
    csv.push([day(f.trainFrom), day(f.from), day(f.until - 1), cost, name(id), name(used), a?.n, a?.avg, a?.score,
      b.n, pct(b.win), b.avg, b.sum, b.dd, f.test.enhanced.sum, b.open, b.waiting]);
    return row('<button type="button" class="rs-drill" data-fold="' + i + '">' + day(f.from) + ' ↗</button>',
      html(name(used)), a ? nfmt(a.n) : '—', b.n, pct(b.win), colored(b.avg, 4), colored(b.sum),
      b.n ? amount(b.dd) + 'R' : '—', colored(f.test.enhanced.sum));
  });
  const body = intro + table('逐期结果', ['验证起始日', '采用规则', '训练笔数', '验证笔数', '验证胜率', '每笔净收益',
    '累计净收益', '最大回撤', '同期增强累计'], rows.reverse()) +
    '<p class="rs-note">只统计完整验证期，末尾不足一期的行情不计入。累计回撤按各期交易顺序连续计算。' +
    '验证期互不重叠，后续训练允许使用已经结束的验证期。该历史样本曾用于策略研究。</p>';
  return { range, body, csv };
}
