import { actionButton, textElement as el } from './dom.js';

export function confirmSending(project, trigger) {
  const dialog = el('dialog', '', 'pop');
  dialog.setAttribute('aria-labelledby', 'consentTitle');
  const heading = el('h3', '允許此專案送出資料？');
  heading.id = 'consentTitle';
  const fields = el('dl', '');
  const policy = el('a', 'OpenAI 資料政策');
  policy.href = 'https://openai.com/policies/';
  policy.target = '_blank';
  policy.rel = 'noopener noreferrer';
  const destination = el('dd', '透過你的 ChatGPT 帳號送到 Codex，保留及訓練用途依方案與設定而定。');
  destination.append(policy);
  const rounds = project.auto_rounds ?? 2;
  const chat = rounds === 2 ? '、讀不完會自動再讀一輪' : '、最多 ' + rounds + ' 輪';
  const map = rounds === 2 ? '、同樣最多兩輪。' : '、同樣最多 ' + rounds + ' 輪。';
  fields.append(el('dt', '送到哪裡'), destination,
    el('dt', '送什麼'), el('dd', '問題、檔案與符號資訊、程式碼片段、搜尋命中和 Git 歷史。問答每輪最多 ' +
      project.request_source_chars.toLocaleString('zh-TW') + ' 字元' + chat + '；建立功能地圖每輪最多 ' +
      project.map_source_chars.toLocaleString('zh-TW') + ' 字元' + map),
    el('dt', '何時送'), el('dd', '提問、建立或更新功能地圖、產生或更新說明時。此專案只需同意一次。'),
    el('dt', '只在本機'), el('dd', '建立索引、瀏覽、閱讀來源及已存說明與對話。'),
    el('dt', '去哪查看'), el('dd', '在左下角「隱私」查看送出紀錄和管理排除清單。'));
  const actions = el('div', '', 'actions');
  const label = trigger.getAttribute('aria-label') || trigger.textContent;
  actions.append(actionButton('先不要', () => dialog.close(), 'btn'),
    actionButton('確認並' + label, () => dialog.close('accepted'), 'btn send'));
  dialog.append(heading, fields, actions);
  document.body.append(dialog);
  function position() {
    const rect = trigger.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = dialog;
    const below = innerHeight - rect.bottom >= h + 16 || rect.top < h + 16;
    dialog.style.top = Math.max(8, Math.min(innerHeight - h - 8, below ? rect.bottom + 8 : rect.top - h - 8)) + 'px';
    dialog.style.left = Math.max(8, Math.min(innerWidth - w - 8, rect.left)) + 'px';
  }
  dialog.showModal();
  position();
  window.addEventListener('resize', position);
  return new Promise(resolve => dialog.addEventListener('close', () => {
    window.removeEventListener('resize', position);
    dialog.remove();
    resolve(dialog.returnValue === 'accepted');
  }, { once: true }));
}
