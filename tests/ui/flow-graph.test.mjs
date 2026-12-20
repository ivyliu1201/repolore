import assert from 'node:assert/strict';
import test from 'node:test';
import { featureFlow, focusFlow, neighborhood } from '../../web/modules/flow-graph.js';
import { classify } from '../../web/modules/layers.js';

function fixture() {
  const layers = {
    page: ['前端', '入口'], form: ['前端', '流程'], client: ['前端', '資料'],
    api: ['後端', '入口'], handler: ['後端', '流程'], db: ['後端', '資料'],
    spec: ['後端', '測試'], isolated: ['後端', '規則'], outside: ['前端', '流程'],
  };
  const project = {
    layers: Object.fromEntries(Object.entries(layers).map(([path, [side, layer]]) => [path, { side, layer }])),
    edges: [
      ['CALLS', 'page', 'form'], ['CALLS', 'form', 'client'], ['CALLS', 'client', 'api'],
      ['HANDLES', 'handler', 'api'], ['READS', 'handler', 'db'], ['WRITES', 'handler', 'db'],
      ['TESTS', 'spec', 'handler'], ['IMPORTS', 'isolated', 'db'], ['CALLS', 'outside', 'page'],
    ].map(([type, source, target]) => ({ type, source, target, path: source, line: 1, status: 'Verified' })),
  };
  const nodes = new Map(Object.keys(layers).map(id => [id, { id, path: id, name: id, type: id === 'api' ? 'API' : 'Symbol' }]));
  const implementations = new Map([...nodes].map(([id, node]) => [id, classify(node, project)]));
  implementations.delete('outside');
  const flow = featureFlow({ implementations }, project, new Map());
  const focus = id => focusFlow(flow, id, neighborhood(nodes.get(id), project, nodes));
  return { flow, focus };
}

function rows(flow) {
  return flow.sections.map(({ title, rows }) =>
    [title, ...[...rows].map(([depth, nodes]) => [depth, ...nodes.map(node => node.id)])]);
}

test('a component keeps only its direct frontend calls without mutating the full flow', () => {
  const { flow, focus } = fixture();
  const original = structuredClone(flow);
  const result = focus('form');
  assert.deepEqual(rows(result), [['前端', [0, 'page'], [1, 'form'], [2, 'client']]]);
  assert.deepEqual(result.edges, flow.edges.slice(0, 2));
  assert.deepEqual(flow, original);
});

test('client focus restarts depth and includes the backend API but not its handler', () => {
  const { flow, focus } = fixture();
  const result = focus('client');
  assert.deepEqual(rows(result), [['前端', [0, 'form'], [1, 'client']], ['後端', [0, 'api']]]);
  assert.deepEqual(result.edges, flow.edges.slice(1, 3));
});

test('an isolated selection stays visible and imports do not add nodes', () => {
  const result = fixture().focus('isolated');
  assert.deepEqual(rows(result), [['後端', [0, 'isolated']]]);
  assert.deepEqual(result.edges, []);
});

test('handler focus retains both data relations and the TESTS type for dashed lines', () => {
  const { flow, focus } = fixture();
  const result = focus('handler');
  assert.deepEqual(rows(result), [['後端', [0, 'api'], [1, 'handler'], [2, 'db'], [3, 'spec']]]);
  assert.deepEqual(result.edges, flow.edges.slice(3, 7));
  assert.equal(result.edges.at(-1).type, 'TESTS');
});

test('verified calls can cross the feature boundary in either direction', () => {
  const { focus } = fixture();
  for (const id of ['page', 'outside']) {
    const result = focus(id);
    assert.equal(result.edges.filter(e => e.type === 'CALLS' && e.source === 'outside' && e.target === 'page').length, 1);
    const ids = result.sections.flatMap(section => [...section.rows.values()].flat().map(node => node.id));
    assert.deepEqual(ids.sort(), id === 'page' ? ['form', 'outside', 'page'] : ['outside', 'page']);
  }
});
