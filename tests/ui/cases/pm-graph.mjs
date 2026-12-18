import { test, expect } from '../runtime.mjs';
import { nodePreview } from '../../../web/modules/graph-data.js';
import { nodeTypeLabel } from '../../../web/modules/dom.js';

test('PM-G07 node labels use real parser declarations and retain unknown fallback', () => {
  const declarations = ['function_declaration', 'generator_function_declaration', 'variable_declarator',
    'method_definition', 'method_declaration', 'constructor_declaration', 'class_declaration',
    'interface_declaration', 'enum_declaration', 'component', 'unknown'];
  expect(declarations.map(declaration => nodeTypeLabel({ type: 'Symbol', declaration }))).toEqual([
    '函式', '函式', '函式', '方法', '方法', '建構子', '類別', '介面', '列舉', '元件', '種類未辨識',
  ]);
  expect(nodeTypeLabel({ type: 'Symbol', declaration: 'class_declaration', kind: 'method' })).toBe('類別');
  expect(nodeTypeLabel({ type: 'Symbol', kind: 'method' })).toBe('方法');
  expect(nodeTypeLabel({ type: 'Symbol', name: 'looksLikeAFunction' })).toBe('種類未辨識');
  expect(nodeTypeLabel({ type: 'DataModel', declaration: 'interface_declaration' })).toBe('資料模型');
});

test('PM-G05 previews use supported current purpose and never infer purpose from names', () => {
  const node = { id: 'method', type: 'Symbol', name: 'batch_status', path: 'service.py', description: 'batch_status' };
  const purpose = '讀取目前批次狀態。';
  const answer = { commit: 'current', unread: [], summary: '**這個方法是什麼**\n' + purpose + '\n\n**資料輸入**\n沒有參數。',
    claims: [{ text: purpose, status: 'Verified', evidence: [{ path: 'service.py', start: 1, end: 2 }] }] };
  expect(nodePreview(node, answer, 'current')).toBe(purpose);
  expect(nodePreview(node, { ...answer, summary: '**這個方法是什麼**\n' + purpose + '沒有執行背景工作。' }, 'current')).toBe(purpose);
  expect(nodePreview(node, answer, 'other')).toBe('用途尚待確認，點開查看來源與說明。');
  expect(nodePreview(node, { ...answer, claims: [{ ...answer.claims[0], status: 'Inferred' }] }, 'current')).toBe('用途尚待確認，點開查看來源與說明。');
  expect(nodePreview(node, { ...answer, claims: [{ ...answer.claims[0], evidence: [] }] }, 'current')).toBe('用途尚待確認，點開查看來源與說明。');
  expect(nodePreview({ ...node, description: '回傳批次是否就緒。' }, null, 'current')).toBe('回傳批次是否就緒。');
  expect(nodePreview({ ...node, description: 'function batch_status' }, null, 'current')).toBe('用途尚待確認，點開查看來源與說明。');
  const declaration = { ...node, line:1, end_line:2 };
  const behavior = { text:'將狀態寫入回應。', status:'Verified', evidence:[{path:'service.py', start:2, end:2}] };
  expect(nodePreview(declaration, { ...answer, claims:[behavior] }, 'current')).toBe(behavior.text);
  expect(nodePreview(declaration, { ...answer, summary:'會寫入交易。', claims:[{ ...behavior, text:'不會寫入交易。' }] }, 'current')).toBe('不會寫入交易。');
  const routeClaim = { ...behavior, text:'流程／驗證傳入的請求。', evidence:[{path:'service.py', start:1, end:3}] };
  expect(nodePreview({ ...declaration, type:'API' }, { ...answer, claims:[routeClaim] }, 'current')).toBe('驗證傳入的請求。');
  for (const evidence of [[{path:'other.py',start:1,end:2}], [{path:'service.py',start:2,end:4}]]) {
    expect(nodePreview(declaration, { ...answer, claims:[{...behavior,evidence}] }, 'current')).toContain('用途尚待確認');
  }
});
