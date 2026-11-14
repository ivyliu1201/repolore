export const $ = selector => document.querySelector(selector);
export const $$ = selector => [...document.querySelectorAll(selector)];
export const icon = name => '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>';
export const types = { Feature: '功能', File: '檔案', Symbol: '方法', API: 'API', DataModel: '資料模型', Test: '測試', Module: '目錄' };
export const statuses = { Verified: '來源可確認', Inferred: '推論', Unresolved: '待確認' };
export const edgeNames = { CONTAINS: '包含', CALLS: '呼叫', IMPORTS: '依賴／匯入', HANDLES: '處理', IMPLEMENTS: '實作', TESTS: '測試', READS: '讀取', WRITES: '寫入' };
export function textElement(tag, text, className) { const element = document.createElement(tag); element.textContent = text; if (className) element.className = className; return element; }
export function actionButton(text, action, className) { const button = textElement('button', text, className); button.type = 'button'; button.addEventListener('click', action); return button; }
