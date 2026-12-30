import { pad2 } from '../core/format.js';
import { fromZoned, tzParts } from '../core/session.js';

// 静态日历，2026-12-29 核对。日期为纽约当地公布日，按月日记录，未来排期可能调整。
// 美国劳工统计局的 Employment Situation 和 Consumer Price Index：
// https://www.bls.gov/schedule/2024/home.htm
// https://www.bls.gov/schedule/2025/home.htm
// https://www.bls.gov/schedule/2026/home.htm
// https://www.bls.gov/schedule/2027/home.htm
// 美联储只取有利率决议的例会最后一天。2027 年 10 月仅讨论策略，最后一次决议改在 11 月。
// https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
// https://www.federalreserve.gov/newsevents/pressreleases/monetary20261112a.htm
const releases = [
  {
    year: 2024,
    jobs: '12-06',
    cpi: '12-11',
    fomc: '12-18',
  },
  {
    year: 2025,
    // 10 月和 11 月的发布日按劳工统计局修订后的日程记录。
    jobs: '01-10 02-07 03-07 04-04 05-02 06-06 07-03 08-01 09-05 11-20 12-16',
    cpi: '01-15 02-12 03-12 04-10 05-13 06-11 07-15 08-12 09-11 10-24 12-18',
    fomc: '01-29 03-19 05-07 06-18 07-30 09-17 10-29 12-10',
  },
  {
    year: 2026,
    jobs: '01-09 02-11 03-06 04-03 05-08 06-05 07-02 08-07 09-04 10-02 11-06 12-04',
    cpi: '01-13 02-13 03-11 04-10 05-12 06-10 07-14 08-12 09-11 10-14 11-10 12-10',
    fomc: '01-28 03-18 04-29 06-17 07-29 09-16 10-28 12-09',
  },
  {
    year: 2027,
    jobs: '01-08 02-05 03-05 04-02 05-07 06-04 07-02 08-06 09-03 10-08 11-05 12-03',
    cpi: '01-13 02-11 03-10 04-13 05-12 06-10 07-14 08-11 09-14 10-14 11-10 12-10',
    fomc: '01-27 03-17 04-28 06-09 07-28 09-15 11-17',
  },
];

// 仅在三类事件都核实完整的月份标记为已覆盖。新增排期时一起更新覆盖边界。
export const CALENDAR_COVERAGE = '纽约时间 2024-12 至 2027-12';
const NEW_YORK = 'America/New_York';
const from = fromZoned(NEW_YORK, 2024, 12, 1, 0, 0) / 1000;
const until = fromZoned(NEW_YORK, 2028, 1, 1, 0, 0) / 1000;
const windows = [];

function addDates(year, dates, event, hour, minute, afterMinutes) {
  for (const date of dates.split(' ')) {
    const [month, day] = date.split('-').map(Number);
    const ms = fromZoned(NEW_YORK, year, month, day, hour, minute);
    const bj = tzParts('Asia/Shanghai', new Date(ms));
    const label = event + ' · 北京时间 ' + bj.y + '-' + pad2(bj.mo) + '-' + pad2(bj.d) +
      ' ' + pad2(bj.h) + ':' + pad2(bj.mi);
    windows.push({ event, label, start: ms / 1000 - 600, end: ms / 1000 + afterMinutes * 60 });
  }
}

for (const { year, jobs, cpi, fomc } of releases) {
  addDates(year, jobs, '美国非农就业报告', 8, 30, 15);
  addDates(year, cpi, '美国消费者价格指数', 8, 30, 15);
  addDates(year, fomc, '美联储利率决议', 14, 0, 60);
}
windows.sort((a, b) => a.start - b.start);

// 入参是收盘时刻的 UTC 秒数。暂停区间含起点、不含终点。离线回放与实时提示共用。
export function patternCalendarAt(closeSec) {
  const covered = Number.isFinite(closeSec) && closeSec >= from && closeSec < until;
  if (!covered) return { covered, blocked: false, event: '', next: '', start: null, end: null };
  let lo = 0, hi = windows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (windows[mid].end <= closeSec) lo = mid + 1;
    else hi = mid;
  }
  const current = windows[lo];
  const blocked = !!current && current.start <= closeSec;
  const next = windows[blocked ? lo + 1 : lo];
  return {
    covered,
    blocked,
    event: blocked ? current.event : '',
    next: next ? next.label : '',
    start: blocked ? current.start : null,
    end: blocked ? current.end : null,
  };
}
