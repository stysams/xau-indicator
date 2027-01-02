import { $ } from '../state.js';

// 手机端顶栏只留品种、状态、AI 分析和新闻，其余按钮收进「更多」。宽屏照常排在顶栏里
const CLOSE_AFTER = '#btnResearch, #btnSim, #btnRefresh, #btnPause';

export function bindTopMenu() {
  const btn = $('btnTopMore');
  const box = $('topActions');
  if (!btn || !box) return;
  const set = (open) => {
    box.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', String(open));
  };
  // 行情连不上时，横幅上的按钮直接打开域名列表
  $('btnSwitchSource').addEventListener('click', () => {
    set(true);
    const select = $('apiSource');
    select.focus();
    try { select.showPicker(); } catch (e) { /* 旧浏览器只聚焦，由用户点开 */ }
  });
  btn.addEventListener('click', () => set(!box.classList.contains('is-open')));
  box.addEventListener('click', (e) => { if (e.target.closest(CLOSE_AFTER)) set(false); });
  document.addEventListener('pointerdown', (e) => {
    if (!box.contains(e.target) && !btn.contains(e.target) && !e.target.closest('#btnSwitchSource')) set(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !box.classList.contains('is-open')) return;
    set(false);
    btn.focus();
  });
}
