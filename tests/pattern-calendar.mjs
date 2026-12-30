import { CALENDAR_COVERAGE, patternCalendarAt } from '../src/indicators/pattern-calendar.js';
import { assert } from './_lib/assert.mjs';

const sec = (iso) => Date.parse(iso + 'Z') / 1000;
const at = (iso) => patternCalendarAt(sec(iso));

function checkWindow(iso, event, afterMinutes) {
  const t = sec(iso);
  const start = t - 600, end = t + afterMinutes * 60;
  const before = patternCalendarAt(start - 1);
  assert(before.covered && !before.blocked && before.next.startsWith(event), iso + ' 暂停前仍可观察');
  for (const stamp of [start, t, end - 1]) {
    const current = patternCalendarAt(stamp);
    assert(current.blocked && current.event === event, iso + ' 暂停窗口内应显示事件名');
    assert(current.start === start && current.end === end, iso + ' 起止时间错误');
    assert(current.next !== before.next, iso + ' 当前事件和下一事件应分开');
  }
  const after = patternCalendarAt(end);
  assert(!after.blocked && !after.event && after.start === null && after.end === null, iso + ' 暂停到期');
}

checkWindow('2024-12-18T19:00', '美联储利率决议', 60);
checkWindow('2025-10-24T12:30', '美国消费者价格指数', 15);
checkWindow('2025-11-20T13:30', '美国非农就业报告', 15);
checkWindow('2026-03-06T13:30', '美国非农就业报告', 15);
checkWindow('2026-03-11T12:30', '美国消费者价格指数', 15);
checkWindow('2026-06-17T18:00', '美联储利率决议', 60);
checkWindow('2027-11-17T19:00', '美联储利率决议', 60);
assert(!at('2027-10-27T18:00').blocked, '战略讨论会不发布利率决议');
assert(!at('2027-12-08T19:00').blocked, '不能沿用修订前的 12 月议息日');
assert(at('2026-12-29T03:00').next.includes('北京时间 2027-01-08 21:30'), '跨年时下一次非农发布时间应使用北京时间');
assert(at('2026-06-15T00:00').next.includes('北京时间 2026-06-18 02:00'), '按北京日期显示跨日议息时间');
assert(at('2027-12-11T00:00').next === '', '最后一次公布后不推断未知排期');

assert(CALENDAR_COVERAGE.includes('2027-12'), '应有可以显示的覆盖说明');
assert(at('2024-12-01T05:00').covered && at('2028-01-01T04:59:59').covered, '按纽约当地月份划定覆盖边界');
for (const stamp of [sec('2024-12-01T04:59:59'), sec('2028-01-01T05:00'), NaN, null, Date.now()]) {
  const status = patternCalendarAt(stamp);
  assert(!status.covered && !status.next && !status.event && !status.blocked, '未覆盖或时间无效，不能返回有效日历状态');
}

console.log('PASS pattern-calendar');
