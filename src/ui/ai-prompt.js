import { GUIDE_MAX, PROMPTS, normalizeGuide, normalizeGuides } from '../core/ai-prompts.js';
import { $, state } from '../state.js';

const KEY = 'gold-minute-ai-prompts';
const kinds = Object.keys(PROMPTS);
let kind = 'market';
let draft = {};

export function loadAiPrompts() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
  state.aiPrompts = normalizeGuides(saved);
}

export const customPromptNames = (guides) => kinds.filter((k) => guides[k]).map((k) => PROMPTS[k].name);

const isDirty = () => kinds.some((k) => normalizeGuide(k, draft[k]) !== state.aiPrompts[k]);

function renderState() {
  const custom = !!normalizeGuide(kind, draft[kind]);
  $('aiPromptCount').textContent = (custom ? '已修改' : '默认内容') + ' · ' + draft[kind].length + ' / ' + GUIDE_MAX + ' 字';
  $('btnAiPromptReset').disabled = !custom;
  $('btnAiPromptSave').disabled = !isDirty();
}

function renderTab() {
  document.querySelectorAll('button[data-ai-prompt]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.aiPrompt === kind));
  });
  $('aiPromptText').value = draft[kind];
  $('aiPromptText').scrollTop = 0;
  $('aiPromptRules').textContent = PROMPTS[kind].rules;
  renderState();
}

export function bindAiPrompts(onSaved) {
  const dlg = $('aiPromptDlg');
  const close = () => {
    if (!isDirty() || window.confirm('提示词有未保存的修改，确定放弃吗？')) dlg.close();
  };
  $('aiPromptText').maxLength = GUIDE_MAX;
  $('btnAiPrompt').addEventListener('click', () => {
    draft = Object.fromEntries(kinds.map((k) => [k, state.aiPrompts[k] || PROMPTS[k].guide]));
    renderTab();
    dlg.showModal();
    // 光标默认落在末尾，会把内容滚到底部
    $('aiPromptText').setSelectionRange(0, 0);
    $('aiPromptText').scrollTop = 0;
  });
  document.querySelectorAll('button[data-ai-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kind = btn.dataset.aiPrompt;
      renderTab();
    });
  });
  $('aiPromptText').addEventListener('input', (e) => {
    draft[kind] = e.target.value;
    renderState();
  });
  $('btnAiPromptReset').addEventListener('click', () => {
    draft[kind] = PROMPTS[kind].guide;
    renderTab();
    $('aiPromptText').focus();
  });
  $('btnAiPromptSave').addEventListener('click', () => {
    state.aiPrompts = normalizeGuides(draft);
    let stored = true;
    try { localStorage.setItem(KEY, JSON.stringify(state.aiPrompts)); } catch (e) { stored = false; }
    dlg.close();
    onSaved(stored);
  });
  $('btnAiPromptClose').addEventListener('click', close);
  // 不支持点击遮罩关闭：在文本框里拖选文字时松手在外面，会误关并丢掉修改
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
}
