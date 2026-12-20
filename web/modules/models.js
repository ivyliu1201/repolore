import { $, textElement } from './dom.js';

export const effortLabel = value => ({ none: '無', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '極高' }[value] || value || '預設');
export const modelSelection = state => ({ model: state.model || null, reasoning_effort: state.reasoningEffort || null });

export function selectionLabel(value, model) {
  const effective = model?.effective_reasoning_effort;
  return !value && effective ? '預設（' + effortLabel(effective) + '）' : effortLabel(value);
}

export function createModels({ state, api }) {
  const control = $('#modelControl'), trigger = $('#modelSelect'), menu = $('#modelMenu');
  const models = $('#modelOptions'), efforts = $('#effortOptions');
  let catalog = [], configuredDefault = null, pendingModel = null;

  function selectedModel(id) {
    return catalog.find(item => item.id === (id || configuredDefault)) || (!id ? catalog.find(item => item.default) : null);
  }
  function displaySelection() {
    const model = selectedModel(state.model);
    const name = state.model ? model?.name || state.model : 'Codex 預設';
    trigger.textContent = name + ' · ' + selectionLabel(state.reasoningEffort, model) + ' ▾';
    trigger.title = trigger.textContent + '；變更從下一次請求生效';
  }
  function closeMenu(focus = false) {
    menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); pendingModel = null;
    if (focus) trigger.focus();
  }
  function positionMenu() {
    if (menu.hidden) return;
    const anchor = trigger.getBoundingClientRect(), width = menu.getBoundingClientRect().width;
    const left = anchor.left + width <= innerWidth - 12 ? anchor.left : anchor.right - width;
    menu.style.left = Math.max(12, Math.min(left, innerWidth - width - 12)) + 'px';
    menu.style.top = Math.min(anchor.bottom + 6, Math.max(12, innerHeight - menu.offsetHeight - 12)) + 'px';
  }
  function modelButton(id) { return [...models.children].find(button => button.dataset.model === id); }
  function showModels() {
    menu.dataset.stage = 'models'; $('#effortPanel').hidden = true;
    for (const button of models.children) button.setAttribute('aria-expanded', 'false');
    positionMenu(); modelButton(pendingModel ?? state.model ?? '')?.focus();
  }
  function showEfforts(id) {
    pendingModel = id;
    const model = selectedModel(id);
    $('#effortHeading').textContent = (model?.name || id || 'Codex 預設') + ' · 推理程度';
    efforts.replaceChildren();
    const values = [null, ...new Set((model?.supported_reasoning_efforts || []).filter(value => typeof value === 'string' && value))];
    for (const value of values) {
      const selected = id === (state.model || '') && value === (state.reasoningEffort || null);
      const label = selectionLabel(value, model);
      const button = textElement('button', label + (selected ? ' ✓' : ''), 'model-option');
      button.type = 'button'; button.dataset.effort = value || '';
      button.setAttribute('role', 'menuitemradio'); button.setAttribute('aria-checked', String(selected));
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => {
        state.model = id || null; state.reasoningEffort = value;
        displaySelection(); closeMenu(true);
        $('#modelFeedback').textContent = '已選擇 ' + trigger.textContent.replace(' ▾', '') + '，下次請求生效';
      });
      efforts.append(button);
    }
    for (const button of models.children) button.setAttribute('aria-expanded', String(button.dataset.model === id));
    $('#effortPanel').hidden = false; menu.dataset.stage = 'efforts'; positionMenu();
    (efforts.querySelector('[aria-checked="true"]') || efforts.firstElementChild)?.focus();
  }
  function openMenu() {
    models.replaceChildren();
    const entries = [{ id: '', name: 'Codex 預設' }, ...catalog];
    if (state.model && !catalog.some(item => item.id === state.model)) entries.push({ id: state.model, name: state.model + '（目前不可用）' });
    for (const model of entries) {
      const selected = model.id === (state.model || '');
      const button = textElement('button', model.name + (selected ? ' ✓' : '') + ' ›', 'model-option');
      button.type = 'button'; button.dataset.model = model.id;
      button.setAttribute('role', 'menuitem'); button.setAttribute('aria-label', model.name);
      button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-controls', 'effortOptions');
      button.addEventListener('click', () => showEfforts(model.id)); models.append(button);
    }
    menu.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    $('#modelHint').textContent = state.busy ? '分析中，變更從下次請求生效' : '選擇模型後，再選擇推理程度';
    showModels();
  }
  trigger.addEventListener('click', () => menu.hidden ? openMenu() : closeMenu());
  trigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); openMenu(); }
  });
  $('#backToModels').addEventListener('click', showModels);
  menu.addEventListener('keydown', event => {
    const list = event.target.closest('[role="menu"]');
    if (!list) return;
    const buttons = [...list.querySelectorAll('button')], index = buttons.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (event.key === 'ArrowRight' && list === models) {
      event.preventDefault(); showEfforts(document.activeElement.dataset.model);
    } else if (event.key === 'ArrowLeft' && list === efforts) { event.preventDefault(); showModels(); }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) { event.preventDefault(); closeMenu(true); }
  });
  document.addEventListener('pointerdown', event => { if (!control.contains(event.target)) closeMenu(); });
  control.addEventListener('focusout', event => { if (event.relatedTarget && !control.contains(event.relatedTarget)) closeMenu(); });
  window.addEventListener('resize', positionMenu);
  window.addEventListener('scroll', positionMenu, true);

  function resetModels() {
    closeMenu(); catalog = []; configuredDefault = null;
    state.model = null; state.reasoningEffort = null; displaySelection();
    control.hidden = !state.project;
  }
  async function loadModels(savedModel = null, savedEffort = null) {
    closeMenu();
    const result = await api('/api/models');
    catalog = result.models; configuredDefault = result.default;
    state.model = savedModel || state.model || result.default || null;
    state.reasoningEffort = savedEffort || null;
    displaySelection(); control.hidden = false;
  }
  return { loadModels, resetModels };
}
