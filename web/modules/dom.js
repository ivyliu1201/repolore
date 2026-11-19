export const $ = selector => document.querySelector(selector);
export const $$ = selector => [...document.querySelectorAll(selector)];
export const icon = name => '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>';
export const types = { Feature: '功能', File: '檔案', Symbol: '種類未辨識', API: 'API', DataModel: '資料模型', Test: '測試', Module: '目錄' };
export function nodeTypeLabel(node) {
  if (node?.type !== 'Symbol') return types[node?.type] || node?.type || '節點';
  const labels = {
    class: '類別', class_declaration: '類別', interface_declaration: '介面', enum_declaration: '列舉',
    function: '函式', function_definition: '函式', function_declaration: '函式', generator_function_declaration: '函式',
    // The JS/TS parser emits variable_declarator symbols only for function expressions and arrows.
    variable_declarator: '函式', method: '方法', method_definition: '方法', method_declaration: '方法',
    constructor_declaration: '建構子', component: '元件',
  };
  return labels[node.declaration] || labels[node.kind] || types.Symbol;
}
export function iconButton(label, name, action, className = '') {
  const button = actionButton('', action, 'icon-button ' + className);
  button.innerHTML = icon(name); button.setAttribute('aria-label', label); button.title = label;
  return button;
}
export const statuses = { Verified: '來源可確認', Inferred: '推論', Unresolved: '待確認' };
export const edgeNames = { CONTAINS: '包含', CALLS: '呼叫', IMPORTS: '依賴／匯入', HANDLES: '處理', IMPLEMENTS: '實作', TESTS: '測試', READS: '讀取', WRITES: '寫入' };
export function textElement(tag, text, className) { const element = document.createElement(tag); element.textContent = text; if (className) element.className = className; return element; }
export function actionButton(text, action, className) { const button = textElement('button', text, className); button.type = 'button'; button.addEventListener('click', action); return button; }
