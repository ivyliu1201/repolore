export const $ = selector => document.querySelector(selector);
export const $$ = selector => [...document.querySelectorAll(selector)];
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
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
export function textElement(tag, text, className) { const element = document.createElement(tag); element.textContent = text; if (className) element.className = className; return element; }
export function actionButton(text, action, className) { const button = textElement('button', text, className); button.type = 'button'; button.addEventListener('click', action); return button; }

export function symbolText(element, name) {
  const parts = name.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[_/])/);
  element.replaceChildren(parts[0]);
  for (const part of parts.slice(1)) element.append(document.createElement('wbr'), part);
}
