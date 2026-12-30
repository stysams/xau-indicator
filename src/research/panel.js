// 研究数据仅在首次打开时载入。历史回放失败不应阻断行情与实时观察。
export function bindResearch() {
  const dialog = document.getElementById('research');
  const maximize = document.getElementById('rsMax');
  let controller;
  let drag;
  const wide = () => matchMedia('(min-width: 761px)').matches;
  const position = (x, y) => {
    const bound = (value, max) => Math.min(Math.max(0, value), Math.max(0, max));
    dialog.style.left = bound(x, document.documentElement.clientWidth - dialog.offsetWidth) + 'px';
    dialog.style.top = bound(y, innerHeight - dialog.offsetHeight) + 'px';
    dialog.style.margin = '0';
  };
  function fit() {
    if (!dialog.open || !wide() || !dialog.style.left || dialog.classList.contains('is-max')) return;
    position(parseFloat(dialog.style.left), parseFloat(dialog.style.top));
  }
  function toggleMax() {
    const max = dialog.classList.toggle('is-max');
    maximize.title = max ? '还原窗口' : '最大化';
    maximize.setAttribute('aria-label', maximize.title);
    maximize.setAttribute('aria-pressed', String(max));
    fit();
  }
  const head = document.getElementById('rsHead');
  const grip = document.getElementById('rsGrip');
  function resize(box, dx, dy) {
    const { left, top, width, height } = box;
    dialog.style.width = Math.max(0, Math.min(document.documentElement.clientWidth - left, width + dx)) + 'px';
    dialog.style.height = Math.max(0, Math.min(innerHeight - top, height + dy)) + 'px';
    position(left, top);
  }
  let sizing;
  grip.addEventListener('pointerdown', (e) => {
    if (!wide() || !e.isPrimary || e.button !== 0) return;
    sizing = { id: e.pointerId, box: dialog.getBoundingClientRect(), x: e.clientX, y: e.clientY };
    grip.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  grip.addEventListener('pointermove', (e) => {
    if (sizing?.id !== e.pointerId) return;
    resize(sizing.box, e.clientX - sizing.x, e.clientY - sizing.y);
  });
  grip.addEventListener('lostpointercapture', () => { sizing = null; });
  grip.addEventListener('keydown', (e) => {
    const delta = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[e.key];
    if (!Array.isArray(delta)) return;
    e.preventDefault();
    resize(dialog.getBoundingClientRect(), ...delta);
  });
  head.addEventListener('pointerdown', (e) => {
    if (!wide() || e.button !== 0 || !e.isPrimary || e.target.closest('button') || dialog.classList.contains('is-max')) return;
    const box = dialog.getBoundingClientRect();
    head.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX - box.left, y: e.clientY - box.top };
    e.preventDefault();
  });
  head.addEventListener('pointermove', (e) => {
    if (drag?.id === e.pointerId) position(e.clientX - drag.x, e.clientY - drag.y);
  });
  head.addEventListener('lostpointercapture', () => { drag = null; });
  head.addEventListener('dblclick', (e) => {
    if (wide() && !e.target.closest('button')) toggleMax();
  });
  maximize.addEventListener('click', toggleMax);
  document.getElementById('rsClose').addEventListener('click', () => dialog.close());
  window.addEventListener('resize', fit);
  new ResizeObserver(fit).observe(dialog);

  let loading;
  async function open(target) {
    if (!dialog.open) {
      dialog.showModal();
      fit();
    }
    const view = document.getElementById('rsView');
    if (!controller) view.textContent = '正在载入本地研究数据…';
    try {
      loading ??= import('./views.js').then((module) => module.createResearch());
      controller = await loading;
      await controller.open();
      if (target && dialog.open) {
        target.click();
        target.focus({ preventScroll: true });
      }
    } catch {
      if (!controller) loading = null;
      view.textContent = '研究面板暂时不可用，请检查本地服务并重新打开。';
    }
  }
  const tabs = [...document.querySelectorAll('#rsTabs [data-view]')];
  function route() {
    const name = location.hash === '#research' ? 'overview' : location.hash.match(/^#research-([a-z]+)$/)?.[1];
    const target = tabs.find((b) => b.dataset.view === name);
    if (target) open(target);
  }
  document.querySelectorAll('[data-open-research]').forEach((b) => b.addEventListener('click', () => open()));
  window.addEventListener('hashchange', route);
  route();
}
