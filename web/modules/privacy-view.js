import { $, actionButton, textElement as el } from './dom.js';
import { directoryBars } from './map-view.js';

const time = value => value ? new Date(value).toLocaleString('zh-TW') : '—';
const categories = { default: '預設', custom: '自訂', too_large: '過大', sensitive: '機密' };
const actions = { chat: '問答', ask: '問答', overview: '建立地圖', map: '功能地圖', map_update: '更新地圖', explain: '產生說明' };

function table(heading, labels, rows) {
  const section = el('section', ''), table = el('table', '', 'tbl');
  const header = table.createTHead().insertRow();
  for (const label of labels) header.append(el('th', label));
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().append(value ?? '—');
  }
  section.append(el('h2', heading), rows.length ? table : el('p', '尚無紀錄'));
  return section;
}

export function createPrivacy({ state, api, runBusy, applyProject, loadExplanations, loadConversation, notify }) {
  const page = $('#privacyPage');
  let version = 0;
  function save(patterns) {
    runBusy('更新排除清單並重建本機索引中', async () => {
      const { project } = await api('/api/exclusions', { patterns });
      applyProject(project);
      await loadConversation();
      await loadExplanations();
      notify('排除清單與本機索引已更新');
    });
  }

  function render({ files, actions: recent }) {
    const { sending_confirmed_at, exclusions: patterns, coverage } = state.project;
    const content = el('div', '', 'page');
    content.append(el('h1', '隱私'), el('p', sending_confirmed_at ? '送出同意時間 ' + time(sending_confirmed_at) : '尚未同意送出'),
      el('h2', '各目錄曾送出檔案數／檔案總數'), directoryBars(state.project.files, new Set(files.map(file => file.path))));
    const columns = el('div', '', 'cols2');
    const top = [...files].sort((a,b) => b.count - a.count).slice(0, 10);
    columns.append(table('送出最多次的檔案', ['檔案', '次數'], top.map(file => [el('code', file.path), file.count])),
      table('最近的送出', ['動作', '時間', '字元數'], recent.map(item => [actions[item.action] || item.action, time(item.created_at), item.chars])));
    const rows = patterns.map(pattern => [el('code', pattern), '自訂',
      actionButton('移除', () => save(patterns.filter(value => value !== pattern)), 'link')]);
    for (const file of coverage?.excluded || []) {
      if (file.category === 'custom' && patterns.includes(file.path)) continue;
      rows.push([el('code', file.path), categories[file.category] || file.reason, file.reason]);
    }
    const add = el('form', '', 'exclusions');
    const input = el('input', '');
    input.required = true;
    input.placeholder = '相對路徑或規則';
    input.setAttribute('aria-label', '自訂排除');
    add.append(input, el('button', '新增排除', 'btn'));
    add.addEventListener('submit', event => {
      event.preventDefault();
      const value = input.value.trim();
      if (value && !patterns.includes(value)) save([...patterns, value]);
    });
    const clear = el('dialog', '', 'clear');
    clear.append(el('p', '確定清除本專案的送出紀錄？此操作不會刪除對話。'),
      actionButton('取消', () => clear.close(), 'btn'),
      actionButton('確認清除', () => {
        clear.close();
        runBusy('清除送出紀錄中', async () => {
          const { disclosures } = await api('/api/disclosures/clear', {});
          render(disclosures);
          notify('已清除送出紀錄');
        });
      }, 'btn'));
    content.append(columns, actionButton('清除送出紀錄', () => clear.showModal(), 'btn'), clear,
      table('排除清單', ['路徑', '來源', ''], rows), add);
    page.replaceChildren(content);
  }
  async function loadPrivacy() {
    const request = ++version;
    page.replaceChildren(el('p', '讀取本機紀錄中…'));
    try {
      const { disclosures } = await api('/api/disclosures');
      if (version === request) render(disclosures);
    } catch (error) {
      if (version === request && error.name !== 'AbortError') page.textContent = error.message;
    }
  }
  return loadPrivacy;
}
