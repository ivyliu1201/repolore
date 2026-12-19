import assert from 'node:assert/strict';
import test from 'node:test';
import { featureFlow } from '../../web/modules/flow-graph.js';
import { projectLayers } from '../../web/modules/layers.js';

const backend = layer => ({ side: '後端', layer });
const frontend = layer => ({ side: '前端', layer });
const file = path => ({ id: path, type: 'File', path, name: path });
const feature = (id, ...paths) => ({ id, type: 'Feature', name: id, evidence: paths.map(path => ({ path })) });
const edge = (type, source, target) => ({ type, source, target });

function project(layers, nodes = [], edges = [], symbol_layers = {}) {
  const files = Object.keys(layers).map(file);
  return { layers, files, nodes: [...files, ...nodes], edges, symbol_layers };
}

function matrix(data) {
  return projectLayers(data, new Map(data.nodes.map(node => [node.id, node])));
}

function cell(table, id, column) {
  return table.rows.get(id).cells[table.columns.indexOf(column)].map(node => node.path);
}

test('unlinked backend layers stay visible while frontend layers do not create backend columns', () => {
  const data = project({
    'worker/src/index.ts': backend('入口'), 'worker/test/a.test.ts': backend('測試'),
    'frontend/validate.ts': frontend('規則'), 'other.ts': backend(null),
  }, [feature('A'), { id: 'run', type: 'Symbol', path: 'other.ts' },
    { id: 'parse', type: 'Symbol', path: 'frontend/validate.ts' }], [], { run: '流程', parse: '資料' });
  const table = matrix(data);
  assert.deepEqual(table.visible, ['前端', '入口', '流程', '測試']);
  assert.deepEqual(cell(table, 'A', '測試'), []);
  data.layers['worker/test/a.test.ts'] = frontend('測試');
  assert.deepEqual(matrix(data).visible, ['前端', '入口', '流程']);
});

test('single-side labels follow files and symbols, unclassified requires a row item', () => {
  const data = project({ 'main.ts': backend('入口'), 'other.ts': backend(null) },
    [feature('A'), { id: 'check', type: 'Symbol', path: 'main.ts' }], [], { check: '規則' });
  assert.deepEqual(matrix(data).visible, ['入口', '規則']);
  data.layers = { 'main.ts': frontend('入口'), 'other.ts': frontend(null) };
  assert.deepEqual(matrix(data).visible, ['頁面', '邏輯']);
  data.layers['other.ts'] = backend(null);
  assert.deepEqual(matrix(data).sides, ['前端']);
  data.edges.push(edge('IMPLEMENTS', 'other.ts', 'A'));
  assert.deepEqual(matrix(data).visible, ['頁面', '邏輯', '其他']);
});

test('file imports join evidence and implementations once per row without changing the graph', () => {
  const source = 'worker/src/transactions.ts', other = 'worker/src/db.ts', page = 'frontend/Form.vue';
  const apiTest = 'worker/test/a.test.ts', uiTest = 'frontend/tests/form.test.ts';
  const data = project({
    [source]: backend('資料'), [other]: backend('資料'), [page]: frontend('入口'),
    [apiTest]: backend('測試'), [uiTest]: frontend('測試'), 'helper.ts': backend('規則'),
  }, [feature('A', source, page), feature('B', 'helper.ts'), feature('C'), feature('D', source),
    { id: 'persist', type: 'Symbol', path: other }], [
    edge('IMPLEMENTS', 'persist', 'A'), edge('IMPLEMENTS', 'persist', 'C'),
    edge('IMPORTS', apiTest, source), edge('IMPORTS', apiTest, source), edge('IMPORTS', apiTest, other),
    edge('IMPORTS', uiTest, page), edge('IMPORTS', 'helper.ts', page), edge('IMPORTS', apiTest, 'persist'),
    edge('IMPORTS', 'helper.ts', apiTest), edge('TESTS', apiTest, 'helper.ts'),
  ]);
  const original = structuredClone(data);
  const table = matrix(data);
  assert.deepEqual(cell(table, 'A', '測試'), [apiTest]);
  assert.deepEqual(cell(table, 'A', '前端'), [uiTest]);
  assert.deepEqual(cell(table, 'B', '測試'), []);
  assert.deepEqual(cell(table, 'C', '測試'), [apiTest]);
  assert.deepEqual(cell(table, 'D', '測試'), [apiTest]);
  assert.deepEqual([...table.testsFor(source)].map(node => node.path), [apiTest]);
  assert.deepEqual([...table.testsFor('helper.ts')], []);
  const flow = featureFlow(table.rows.get('A'), data, new Map());
  assert.deepEqual(flow.sections.flatMap(section => [...section.rows.values()].flat().map(n => n.id)), ['persist']);
  assert.deepEqual(data, original);
});

test('files without a side count toward the main columns they are placed in', () => {
  const data = project({ 'web/App.vue': frontend('入口'), 'server.ts': backend('入口'),
    'shared/db.ts': { source: 'local', side: null, layer: '資料' } }, [feature('A')], [], {});
  assert.ok(matrix(data).visible.includes('資料'));
});

test('named imports link a test only to the features that use that symbol', () => {
  const source = 'api/orders.ts', spec = 'tests/orders.test.ts';
  const data = project({ [source]: backend('資料'), [spec]: backend('測試') },
    [feature('A', source), feature('B', source),
      { id: 'create', type: 'Symbol', name: 'createOrder', path: source },
      { id: 'list', type: 'Symbol', name: 'listOrders', path: source }],
    [edge('IMPLEMENTS', 'create', 'A'), edge('IMPLEMENTS', 'list', 'B'),
      { ...edge('IMPORTS', spec, source), symbol: 'createOrder' }]);
  const table = matrix(data);
  assert.deepEqual(cell(table, 'A', '測試'), [spec]);
  assert.deepEqual(cell(table, 'B', '測試'), []);
  assert.deepEqual([...table.testsFor(source, 'listOrders')], []);
});
