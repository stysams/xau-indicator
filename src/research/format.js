export const html = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
export const pct = (v) => v == null ? '—' : (100 * v).toFixed(2) + '%';
export const amount = (v, places = 2) => v == null ? '—' : v.toFixed(places);
export const r = (v, places = 2) => v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(places) + 'R';
const tint = (v) => v < 0 ? 'rs-neg' : v > 0 ? 'rs-pos' : '';
export const colored = (v, places) => '<span class="' + tint(v) + '">' + r(v, places) + '</span>';
export const nfmt = (n) => n.toLocaleString('en-US');
export const empty = (s) => '<div class="rs-empty">' + html(s) + '</div>';
const stat = (label, value, cls = '') => '<div><dt>' + label + '</dt><dd class="' + cls + '">' + value + '</dd></div>';
export const row = (...items) => '<tr>' + items.map((text) => '<td>' + text + '</td>').join('') + '</tr>';
export function table(caption, heads, rows) {
  return '<div class="rs-table" tabindex="0" role="region" aria-label="' + html(caption) + '"><table><thead><tr>' +
    heads.map((h) => '<th scope="col">' + h + '</th>').join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
}

export function kpis(stats) {
  return '<dl class="rs-kpis">' + [
    stat('已结束交易', nfmt(stats.n)), stat('扣费后胜率', pct(stats.win)), stat('平均盈亏比', amount(stats.payoff)),
    stat('每笔净收益', r(stats.avg, 4), tint(stats.avg)), stat('累计净收益', r(stats.sum), tint(stats.sum)),
    stat('最大回撤', amount(stats.dd) + 'R', 'rs-neg'),
  ].join('') + '</dl>';
}

export const summaryHeads = ['样本数', '胜率', '平均盈亏比', '每笔净收益', '累计净收益', '最大回撤'];
export function statsCells(s) {
  return [nfmt(s.n) + (s.n && s.n < 100 ? '<sup title="不足一百笔">*</sup>' : ''), pct(s.win), amount(s.payoff),
    colored(s.avg, 4), colored(s.n ? s.sum : null), s.n ? amount(s.dd) + 'R' : '—'];
}
export function statsCsv(label, s) {
  return [label, s.n, pct(s.win), s.payoff, s.avg, s.n ? s.sum : null, s.n ? s.dd : null];
}
