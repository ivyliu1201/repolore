import { test, expect } from '../runtime.mjs';
import { featureGraph, impactItems, nodeRelations } from '../../../web/modules/graph-data.js';

test('Graph projection preserves hidden implementations and separates unverified edges without DOM', () => {
  const file = { id: 'file', type: 'File', path: 'service.py' };
  const first = { id: 'first', type: 'Symbol', path: 'service.py', line: 1, end_line: 3 };
  const other = { id: 'other', type: 'Symbol', path: 'service.py', line: 10, end_line: 12 };
  const feature = { id: 'feature', type: 'Feature', evidence: [{ path: 'service.py', start: 1, end: 12 }] };
  const nodes = new Map([file, first, other].map(node => [node.id, node]));
  const edges = [
    { source: 'first', target: 'other', type: 'CALLS', status: 'Inferred', path: 'service.py', line: 2 },
    { source: 'first', target: 'first', type: 'CALLS', status: 'Verified', path: 'service.py', line: 3 },
  ];
  const before = structuredClone({ feature, nodes, edges });
  const graph = featureGraph(feature, { files: [file], nodes, edges,
    flow: [{ evidence: [{ path: 'service.py', start: 1, end: 3 }] }], located: null });
  expect(graph.groups.flatMap(group => group.members).map(node => node.id).sort()).toEqual(['file', 'first', 'other']);
  expect(graph.groups.map(group => group.name)).toEqual(['原始碼檔案', '種類未辨識']);
  expect(graph.groups[1]).toMatchObject({members: [first, other], primaryCount: 1});
  expect(graph.edges).toEqual([edges[1]]);
  expect(graph.extra).toEqual([edges[0]]);
  expect({ feature, nodes, edges }).toEqual(before);
});

test('Impact projection distinguishes ambiguous symbols and historical or unsupported positions without DOM', () => {
  const project = { commit: 'current', files: [{ path: 'service.py', line_count: 20 }] };
  const nodes = new Map([
    ['file', { id: 'file', type: 'File', path: 'service.py' }],
    ...['one', 'two'].map(id => [id, { id, type: 'Symbol', name: 'run', path: 'service.py', line: 1, end_line: 3 }]),
  ]);
  const candidate = { path: 'service.py', symbol: 'run', evidence: [{ path: 'service.py', start: 1, end: 3 }] };
  expect(impactItems({ commit: 'current', candidates: [candidate] }, project, nodes)[0])
    .toMatchObject({ node: 'file', location: '符號未唯一定位 · 改以檔案定位' });
  expect(impactItems({ commit: 'old', candidates: [candidate] }, project, nodes)[0])
    .toMatchObject({ node: undefined, location: '歷史版本 · 不套用目前圖譜' });
  expect(impactItems({ commit: 'current', candidates: [{ ...candidate, evidence: [] }] }, project, nodes)[0])
    .toMatchObject({ node: undefined, location: '未定位 · 缺少可靠位置證據' });
});

test('Graph groups identify actual declarations and explain verified relation direction without duplicating nodes', () => {
  const symbol = (id, declaration, line = 20) => ({ id, name: id, type: 'Symbol', declaration, path: 'service.ts', line, end_line: line });
  const entry = symbol('submit', 'method_definition', 1), owner = symbol('Service', 'class_declaration', 2);
  const unknown = symbol('legacy', undefined, 3);
  const model = { id: 'state', name: 'State', type: 'DataModel', path: 'service.ts', line: 4, end_line: 4 };
  const api = { id: 'api', name: 'POST /submit', type: 'API', path: 'service.ts', line: 5, end_line: 5 };
  const callee = symbol('save', 'function_declaration'), caller = symbol('controller', 'method_definition');
  const handler = symbol('handle', 'method_definition'), reader = symbol('read', 'function_declaration'), writer = symbol('write', 'method_definition');
  const endpoint = { ...api, id: 'endpoint', name: 'GET /state', line: 20, end_line: 20 };
  const readModel = { ...model, id: 'input', name: 'Input', line: 20, end_line: 20 };
  const writeModel = { ...readModel, id: 'output', name: 'Output' };
  const inferred = symbol('unverified', 'method_definition'), tester = { ...symbol('test', 'function_declaration'), type: 'Test' };
  const file = { id: 'file', type: 'File', path: 'service.ts' };
  const feature = { id: 'feature', type: 'Feature', evidence: [{ path: 'service.ts', start: 1, end: 5 }] };
  const nodes = new Map([file, entry, owner, unknown, model, api, callee, caller, handler, reader, writer, endpoint, readModel, writeModel, inferred, tester].map(node => [node.id, node]));
  const edge = (source, target, type, extra = {}) => ({ source: source.id, target: target.id, type, status: 'Verified', path: 'service.ts', line: 1, ...extra });
  const edges = [edge(entry, callee, 'CALLS'), edge(entry, callee, 'CALLS', { line: 2 }), edge(callee, model, 'WRITES'),
    edge(caller, entry, 'CALLS'), edge(entry, endpoint, 'HANDLES'), edge(handler, api, 'HANDLES'),
    edge(entry, readModel, 'READS'), edge(reader, model, 'READS'), edge(entry, writeModel, 'WRITES'), edge(writer, model, 'WRITES'),
    edge(inferred, entry, 'CALLS', { status: 'Inferred' }), edge(tester, entry, 'CALLS'), edge(entry, inferred, 'IMPORTS')];
  const original = structuredClone({ feature, nodes, edges });
  const graph = featureGraph(feature, { files: [file], nodes, edges, flow: [], located: null });
  const groupFor = id => graph.groups.find(group => group.members.some(node => node.id === id));
  expect([entry, owner, unknown, api, model].map(node => groupFor(node.id).name)).toEqual(['方法', '類別', '種類未辨識', 'API', '資料模型']);
  expect([callee, caller, endpoint, handler, readModel, reader, writeModel, writer].map(node => groupFor(node.id).name)).toEqual([
    '函式', '方法', 'API', '方法', '資料模型', '函式', '資料模型', '方法',
  ]);
  expect(graph.groups.flatMap(group => group.members).filter(node => node.id === callee.id)).toHaveLength(1);
  const relationships = nodeRelations(callee.id, graph.edges, nodes);
  expect([...relationships.get('誰呼叫它').values()]).toEqual([entry]);
  expect([...relationships.get('寫入').values()]).toEqual([model]);
  expect([...nodeRelations(caller.id, graph.edges, nodes).get('它呼叫誰').values()]).toEqual([entry]);
  expect([...nodeRelations(api.id, graph.edges, nodes).get('被處理').values()]).toEqual([handler]);
  expect(groupFor(entry.id)).toBe(groupFor(caller.id));
  const recursion = nodeRelations(entry.id, [edge(entry, entry, 'CALLS')], nodes);
  expect([...recursion.get('誰呼叫它').keys()]).toEqual([entry.id]);
  expect([...recursion.get('它呼叫誰').keys()]).toEqual([entry.id]);
  expect(graph.extra).toEqual(edges.slice(-3));
  expect(graph.edges).toEqual(edges.slice(0, -3));
  expect({ feature, nodes, edges }).toEqual(original);
});
import { generateIfMissing, projectAction, mockNodeExplanations, indexedProject, expandGroups } from '../helpers.mjs';

test('A supported flow reveals secondary functions inside the same declaration group', async ({ page }) => {
  const project = await indexedProject(page);
  const entry = project.nodes.find(n => n.name === 'batch_status');
  const file = project.nodes.find(n => n.path === entry.path && n.type === 'File');
  const feature = project.nodes.find(n => n.name === 'Batch status');
  const other = project.nodes.find(n => n.name === 'caller');
  feature.evidence = [entry, other].map(n => ({path:n.path, start:n.line, end:n.end_line}));
  project.nodes = [feature, file, entry, other];
  project.edges = [];
  const claim = {text:'流程／取得目前狀態', status:'Verified', kind:'code', flow:true, evidence:[feature.evidence[0]]};
  await page.route('**/api/project', route => route.fulfill({json:{project}}));
  await mockNodeExplanations(page, route => route.fulfill({json:{answer:{
    commit:project.commit, summary:feature.description, claims:[claim], evidence:claim.evidence, risks:[], reading:{claims:[claim], gaps:[]},
  }}}));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, {timeout:90000});
  await page.locator('#featureCatalog').getByRole('button', {name:feature.name,exact:true}).click();
  const group = page.locator('.group-heading');
  await expect(group).toHaveText('函式 · 1／2 · 展開全部');
  await expect(page.locator('.graph-node.method .node-label')).toHaveText([entry.name]);
  await group.click();
  await expect(page.locator('.graph-node.method .node-label')).toHaveText([entry.name, other.name]);
  await group.click();
  await expect(page.locator('.graph-node.method .node-label')).toHaveText([entry.name]);
});

test('UX19 a busy method stays compact and its distinct call targets remain reachable', async ({ page }) => {
  const project = await indexedProject(page);
  const method = project.nodes.find(n => n.name === 'batch_status');
  const feature = project.nodes.find(n => n.type === 'Feature');
  const targets = ['save', 'validate', 'notify'].map(name => ({ ...method, id:name, name, qualified:name }));
  project.nodes.push(...targets);
  const calls = Array.from({length:18}, (_,i) => ({
    source:method.id, target:targets[i % 3].id, type:'CALLS', status:'Verified',
    path:method.path, line:method.line + i, commit:project.commit,
  }));
  project.edges = [...project.edges.filter(e => e.type !== 'CALLS'), ...calls,
    { ...calls[0], source:targets[0].id, target:method.id }];
  await page.route('**/api/project', route => route.fulfill({json:{project}}));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, {timeout:90000});
  await page.getByRole('button', {name:feature.name,exact:true}).click();
  await expandGroups(page);
  const card = page.locator('.graph-node').filter({has:page.getByRole('button',{name:method.name,exact:true})});
  await expect(card).not.toContainText('validate');
  expect((await card.boundingBox()).height).toBeLessThan(260);
  await expect(page.locator('.connections [data-type="CALLS"],.edge-label[data-type="CALLS"]')).toHaveCount(0);
  await card.locator('.node-select').click();
  await expect(card.locator('.call-directions dt')).toHaveText(['誰呼叫它','它呼叫誰']);
  await expect(card.locator('.call-peer')).toHaveText(['save','save']);
  const more = card.getByRole('button', {name:'它呼叫誰，查看全部 3 個'});
  await more.click();
  await expect(page.locator('#relatedCalls details[open] button')).toHaveText(['save','validate','notify']);
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await page.setViewportSize({width:390,height:844});
  await card.locator('.call-peer').last().click();
  const selected = page.locator('.graph-node.selected');
  await expect(selected.locator('.node-label')).toHaveText('save');
  await expect(selected.locator('.call-peer')).toHaveText([method.name,method.name]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await card.locator('.node-explain').click();
  const group = page.locator('#relatedCalls details').filter({hasText:'它呼叫誰 · 3'});
  await expect(group.locator('button').first()).toBeHidden();
  await group.locator('summary').click();
  await expect(group.locator('button')).toHaveText(['save', 'validate', 'notify']);
  await group.getByRole('button',{name:'validate',exact:true}).click();
  await expect(page.locator('#detailTitle')).toHaveText('validate');
});

test('A07 A08 feature focus and exact local lookup reveal methods without model requests', async ({ page }) => {
  const project = await indexedProject(page);
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, {timeout:90000});
  await page.getByRole('button', {name:'Batch status',exact:true}).click();
  await expect(page.locator('.graph-node.feature')).toHaveCount(1);
  const calls=[];
  page.on('request', r => { if (/\/api\/(ask|explain|explanations|index)$/.test(r.url())) calls.push(r.url()); });
  await page.locator('#quickLocate').fill('batch_status');
  await expect(page.locator('#locateResults')).toContainText('service.py');
  await page.locator('#quickLocate').press('ArrowDown');
  await page.keyboard.press('Enter');
  const node=page.locator('.graph-node.selected');
  await expect(node).toContainText('batch_status');
  await expect(node.locator('.node-select')).toBeFocused();
  expect(await node.evaluate(el => {const r=el.getBoundingClientRect();return r.right>0 && r.left<innerWidth && r.bottom>0 && r.top<innerHeight;})).toBe(true);
  await page.locator('#quickLocate').fill('不存在的能力');
  await expect(page.locator('#locateResults')).toContainText('不代表專案沒有此能力');
  expect(calls).toEqual([]);
  expect((await (await page.request.get('/api/project')).json()).project.edges).toEqual(project.edges);
});

test('A12 A13 impact belongs to the chosen answer and historical candidates stay off current graph', async ({ page }) => {
  const project=await indexedProject(page);
  await page.route('**/api/ask', route => {
    const request=route.request().postDataJSON(), old=request.question.includes('歷史');
    return route.fulfill({json:{project,message_id:request.message_id,status:'complete',answer:{commit:old?'a'.repeat(40):project.commit,
      summary:'調整查詢',claims:[],risks:[],candidates:[
        {path:'service.py',symbol:'batch_status',classification:'必須修改',reason:'對齊查詢輸出',evidence:[{path:'service.py',start:1,end:2}]},
        {path:'new-export.js',symbol:'',classification:'需要確認',reason:'建議新增匯出入口',evidence:[]}
      ],impact:['保留既有歷史資料'],recommendations:['先檢查來源']}}});
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await page.locator('[data-screen="question"]').click();
  for (const question of ['新增 CSV','歷史版本的修改']) {
    await page.locator('#questionInput').fill(question);
    await page.locator('#questionInput').press('Enter');
    await expect(page.locator('.pending-answer')).toHaveCount(0);
  }
  const answers=page.locator('.agent-answer');
  await answers.nth(0).getByRole('button',{name:'在圖中查看影響範圍'}).click();
  await expect(page.locator('#impactDetails')).toContainText('新增 CSV');
  await expect(page.locator('.impact-node')).toHaveCount(1);
  await page.locator('.impact-node .node-select').click();
  const caller = page.locator('.impact-node .call-peer').first();
  const callerName = await caller.textContent();
  await caller.click();
  await expect(page.locator('#detailPanel')).toBeVisible();
  await expect(page.locator('#detailTitle')).toHaveText(callerName);
  await page.keyboard.press('Escape');
  await expect(caller).toBeFocused();
  await expect(page.locator('#impactDetails')).toContainText('計畫項');
  await expect(page.locator('.connections .confirmed')).toHaveCount(0);
  await page.locator('#impactScope').getByRole('button',{name:'返回原回答'}).click();
  await answers.nth(1).getByRole('button',{name:'在圖中查看影響範圍'}).click();
  await expect(page.locator('#impactScope')).toContainText('與目前版本不同');
  await expect(page.locator('.impact-node')).toHaveCount(0);
  expect((await (await page.request.get('/api/project')).json()).project.edges).toEqual(project.edges);
});

test('A08 A13 orphan lookup stays reachable and ambiguous symbols fall back to file', async ({ page }) => {
  const project=await indexedProject(page);
  const method=project.nodes.find(n=>n.name==='batch_status');
  project.nodes=project.nodes.filter(n=>n.type!=='Feature');
  project.nodes.push({...method,id:'controlled-overload',qualified:'Other.batch_status'});
  await page.route('**/api/project',route=>route.fulfill({json:{project}}));
  await mockNodeExplanations(page,route=>route.fulfill({json:{answer:{commit:project.commit,summary:'受控說明',evidence:[],risks:[]}}}));
  await page.route('**/api/ask',route=>route.fulfill({json:{project,status:'complete',message_id:route.request().postDataJSON().message_id,
    answer:{commit:project.commit,summary:'受控候選',claims:[],risks:[],candidates:[
      {path:method.path,symbol:'batch_status',classification:'需要確認',reason:'重名，不能猜測',evidence:[{path:method.path,start:1,end:2}]},
      {path:method.path,symbol:'Other.batch_status',classification:'可能修改',reason:'精確限定名稱',evidence:[{path:method.path,start:1,end:2}]}
    ]}}}));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.locator('#quickLocate').fill('batch_status');
  await expect(page.locator('#locateResults button')).toHaveCount(2);
  await page.locator('#locateResults button').first().click();
  await expect(page.locator('.graph-node.selected')).toContainText('batch_status');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('分析修改');
  await page.locator('#questionInput').press('Enter');
  await page.locator('.impact-button').last().click();
  await expect(page.locator('#impactDetails')).toContainText('符號未唯一定位');
  await expect(page.locator('.impact-node.file')).toHaveCount(1);
  await expect(page.locator('.impact-node[data-node="controlled-overload"]')).toHaveCount(1);
  await expect(page.locator('.impact-node')).toHaveCount(2);
});

test('P18 explicit supported flow leads to implementation without inventing graph edges', async ({ page }) => {
  const project = await indexedProject(page);
  const feature = project.nodes.find(n => n.type === 'Feature' && n.path === 'service.py');
  const claim = { text: '流程／取得目前狀態', status: 'Verified', kind: 'code', label: '程式來源已查證 · 靜態閱讀', flow: true, evidence: [{ path: 'service.py', start: 1, end: 2 }] };
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { commit: project.commit, summary: '提供目前的批次狀態。', claims: [claim], evidence: claim.evidence, risks: [], reading: { claims: [claim], gaps: [] } } } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('取得目前狀態');
  await expect(page.locator('#featureFlow')).toContainText('不代表函式呼叫');
  const implementation = page.locator('#featureFlow').getByRole('button', { name: '查看實作 · batch_status', exact: true });
  await page.locator('#featureFlow details > summary').first().click();
  await implementation.click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await page.keyboard.press('Escape');
  await expect(page.locator('#featureFlow')).toBeVisible();
  await expect(implementation).toBeFocused();
  expect((await (await page.request.get('/api/project')).json()).project.edges).toEqual(project.edges);
});

test('D06 D07 D10 direct feature expansion keeps evidence-backed edges and supplementary relations', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  const data = structuredClone(project), feature = data.nodes.find(n => n.name === 'Batch status');
  feature.evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const makeNode = (id, type, line = 20) => ({ id, type, name: id, path: 'service.py', line, end_line: line + 1, commit: data.commit, status: 'Verified' });
  const nodes = [makeNode('entry_with_a_long_but_readable_name', 'Symbol', 1), makeNode('handler', 'API'), makeNode('shared', 'DataModel'), makeNode('unrelated_same_file', 'Symbol'), makeNode('test_entry', 'Test'), makeNode('uncertain', 'Symbol'), makeNode('imported', 'File')];
  const [entry, handler, shared, unrelated, tester, uncertain, imported] = nodes;
  const file = data.nodes.find(n => n.type === 'File' && n.path === 'service.py');
  data.nodes = [...data.nodes.filter(n => n.type === 'Feature'), file, ...nodes];
  const edge = (source, target, type, extra = {}) => ({ source: source.id, target: target.id, type, status: 'Verified', path: 'service.py', line: 2, commit: data.commit, ...extra });
  const core = [edge(entry, shared, 'CALLS'), edge(handler, shared, 'WRITES'), edge(shared, entry, 'READS'), edge(entry, entry, 'CALLS'), edge(entry, handler, 'HANDLES')];
  const supplementary = [edge(tester, entry, 'CALLS'), edge(tester, entry, 'TESTS'), edge(file, imported, 'IMPORTS'), edge(uncertain, entry, 'CALLS', { status: 'Inferred' }), edge(entry, uncertain, 'READS', { line: null })];
  data.edges = [edge(handler, feature, 'IMPLEMENTS', { status: 'Inferred' }), ...core, ...supplementary, edge(shared, unrelated, 'CALLS')];
  await page.route('**/api/project', route => route.fulfill({ json: { project: data } }));
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { ...project.overview, summary: '已查證的測試來源。' } } }));
  await page.reload();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.graph-node.root')).toHaveCount(0);
  await expect(page.locator('.graph-node.feature')).toHaveCount(1);
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expandGroups(page);
  await expect(page.locator('.graph-node[data-node="shared"]')).toHaveCount(1);
  await expect(page.locator('.graph-node[data-node="unrelated_same_file"],.graph-node.test')).toHaveCount(0);
  const signatures = es => es.map(e => [e.source, e.target, e.type].join('|')).sort();
  const shown = await page.locator('.connections path[data-type]:not([data-type="navigation"])').evaluateAll(ns => ns.map(n => ({ ...n.dataset })));
  const drawn = core.filter(edge => edge.type !== 'CALLS');
  expect(signatures(shown)).toEqual(signatures(drawn));
  await page.locator('#supplementaryRelations summary').click();
  const extra = await page.locator('.supplementary-relation').evaluateAll(ns => ns.map(n => ({ ...n.dataset })));
  expect(signatures(extra)).toEqual(signatures(supplementary));
  await expect(page.locator('#supplementaryRelations')).toContainText('未查證');
  await expect(page.locator('#supplementaryRelations')).toContainText('缺少來源位置');
  await expect(page.locator('#supplementaryRelations').getByRole('button', { name: 'service.py:2–2', exact: true })).toHaveCount(4);
  const supplementaryNode = page.locator('#supplementaryRelations').getByRole('button', { name: 'test_entry', exact: true }).first();
  await supplementaryNode.click();
  await expect(page.getByRole('dialog', { name: 'test_entry', exact: true })).toBeVisible();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.keyboard.press('Escape');
  await expect(supplementaryNode).toBeFocused();
  await page.getByRole('button', { name: 'shared', exact: true }).first().click();
  expect(signatures(await page.locator('.connections path[data-type]:not([data-type="navigation"])').evaluateAll(ns => ns.map(n => ({ ...n.dataset }))))).toEqual(signatures(drawn));
  await expect(page.locator('.graph-node.selected .call-directions dt')).toHaveText(['誰呼叫它', '它呼叫誰']);
  // SVG geometry is checked in screen coordinates against all non-endpoint cards and other labels.
  for (const size of [{ width: 1600, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    const collisions = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('.graph-node,.edge-label')].map(n => ({ ...n.dataset, box: n.getBoundingClientRect(), text: n.textContent }));
      const hits = [];
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].box, b = boxes[j].box;
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) hits.push('overlap ' + boxes[i].text + ' / ' + boxes[j].text);
      }
      for (const p of document.querySelectorAll('.connections path[data-type]')) {
        for (let d = 2; d < p.getTotalLength() - 2; d += 3) {
          const point = p.getPointAtLength(d).matrixTransform(p.getScreenCTM());
          for (const n of boxes) {
            if (n.node === p.dataset.source || n.node === p.dataset.target || n.edge === p.dataset.edge) continue;
            const b = n.box;
            if (point.x > b.left + 1 && point.x < b.right - 1 && point.y > b.top + 1 && point.y < b.bottom - 1) { hits.push(p.dataset.type + ' crosses ' + n.text); break; }
          }
        }
      }
      return [...new Set(hits)];
    });
    expect(collisions).toEqual([]);
    await page.screenshot({ path: info.outputPath('direct-relations-' + size.width + '.png'), fullPage: true });
  }
  expect((await (await page.request.get('/api/project')).json()).project.nodes).toEqual(project.nodes);
  expect((await (await page.request.get('/api/project')).json()).project.edges).toEqual(project.edges);
});

test('UX02 UX03 dense relationships collapse and preserve readable nodes', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.graph-node.method')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '展開 函式，9 個節點', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '展開 函式，9 個節點', exact: true }).click();
  await expect(page.locator('.graph-node.method')).toHaveCount(9);
  expect(parseInt(await page.locator('#zoomValue').textContent())).toBeGreaterThanOrEqual(90);
  await page.getByRole('button', { name: 'batch_status', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await expect(page.locator('#detailPanel')).toBeVisible();
  expect(await page.locator('.graph-node.dimmed').count()).toBeGreaterThan(0);
  const selectedBox = await page.getByRole('button', { name: 'batch_status', exact: true }).boundingBox();
  const graphBox = await page.locator('#graphViewport').boundingBox();
  expect(selectedBox.x).toBeGreaterThanOrEqual(graphBox.x);
  expect(selectedBox.x + selectedBox.width).toBeLessThanOrEqual(graphBox.x + graphBox.width);
  const position = await page.locator('#graphViewport').evaluate(n => [n.scrollLeft, n.scrollTop]);
  const zoom = await page.locator('#zoomValue').textContent();
  await page.locator('#closeDetail').click();
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('.graph-node.method')).toHaveCount(9);
  await expect(page.locator('#zoomValue')).toHaveText(zoom);
  expect(await page.locator('#graphViewport').evaluate(n => [n.scrollLeft, n.scrollTop])).toEqual(position);
});

test('S01 S02 S03 S04 progressive graph and explanation dialog', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  const features = project.nodes.filter(n => n.type === 'Feature');
  expect(features).toHaveLength(9);
  await expect(page.locator('.graph-node.feature')).toHaveCount(9);
  expect((await page.locator('.graph-node.feature').evaluateAll(nodes => nodes.map(n => n.dataset.node))).sort()).toEqual(features.map(n => n.id).sort());
  await expect(page.locator('#graphPager')).toHaveCount(0);
  await expect(page.locator('.edge-label')).toHaveCount(0);
  await expect(page.locator('.graph-node.file,.graph-node.method')).toHaveCount(0);
  await expect(page.locator('#detailPanel')).toBeHidden();
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expandGroups(page);
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('#breadcrumbs')).toHaveText('專案總覽/Batch status');
  await expect(page.locator('.graph-node.file')).toHaveCount(8);
  await expect(page.locator('.graph-node.method')).toHaveCount(9);
  await expect(page.locator('.graph-node.test')).toHaveCount(0);
  await expect(page.locator('.edge-label,.connections path[data-type="CALLS"]')).toHaveCount(0);
  const visibleIds = await page.locator('.graph-node').evaluateAll(ns => ns.map(n => n.dataset.node));
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  const method = page.getByRole('dialog', { name: 'batch_status', exact: true });
  await expect(method).toBeVisible();
  expect(await method.evaluate(n => n.contains(document.activeElement))).toBe(true);
  await expect(page.locator('#breadcrumbs')).toHaveText('專案總覽/Batch status/batch_status');
  expect(await page.locator('.graph-node').evaluateAll(ns => ns.map(n => n.dataset.node))).toEqual(expect.arrayContaining(visibleIds));
  await expect(page.locator('.graph-node.file')).toHaveCount(8);
  await expect(page.locator('.graph-node.method')).toHaveCount(9);
  await expect(page.locator('.graph-node.test')).toHaveCount(0);
  await generateIfMissing(page, '#detailPanel');
  for (const heading of ['這個方法是什麼', '資料輸入', '資料輸出', '處理流程']) await expect(method.locator('#nodeExplanation')).toContainText(heading);
  await expect(method.locator('.method-contract > summary')).toBeVisible();
  await expect(method.getByText('無輸入參數。', { exact: true })).toBeHidden();
  await method.locator('.method-contract > summary').click();
  await expect(method.getByText('無輸入參數。', { exact: true })).toBeVisible();
  await expect(method.locator('#technicalDetails')).not.toHaveAttribute('open', '');
  await page.screenshot({ path: info.outputPath('method.png'), fullPage: true });
  await method.locator('#technicalDetails > summary').click();
  await method.locator('#viewSource').click();
  await expect(page.locator('#sourceCode .highlight')).toHaveAttribute('data-line', '1');
  await page.locator('#closeReader').click();
  await expect(method).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '查看 caller 說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.locator('#technicalDetails > summary').click();
  await page.locator('#viewSource').click();
  await expect(page.locator('#sourceCode .highlight')).toHaveAttribute('data-line', String(project.nodes.find(n => n.name === 'caller').line));
  await page.locator('#closeReader').click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(method).toBeHidden();
  await expect(page.getByRole('button', { name: '查看 batch_status 說明', exact: true })).toBeFocused();
  await page.locator('#breadcrumbs button').last().click();
  await expect(page.locator('#breadcrumbs')).toHaveText('專案總覽/Batch status');
  await page.locator('#breadcrumbs button').last().click();
  await expect(page.locator('.graph-node.feature')).toHaveCount(9);
  await expect(page.locator('#detailPanel')).toBeHidden();
});

test('U02 S08 grouped core relations preserve all supplementary evidence', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.connections path[data-type="CALLS"]')).toHaveCount(0);
  await expandGroups(page);
  await expect(page.locator('.group-heading')).toHaveText(['原始碼檔案 · 8', '函式 · 9']);
  await expect(page.locator('.edge-label[data-type="CALLS"]')).toHaveCount(0);
  await expect(page.locator('.edge-label[data-type="TESTS"],.edge-label[data-type="IMPORTS"],.edge-label[data-type="CONTAINS"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'batch_status', exact: true }).click();
  await expect(page.locator('.graph-node.selected .call-directions')).toContainText('誰呼叫它');
  await page.locator('#supplementaryRelations summary').click();
  await expect(page.locator('.supplementary-relation[data-type="TESTS"]')).toHaveCount(1);
  await expect(page.locator('.supplementary-relation[data-type="IMPORTS"]')).toHaveCount(2);
  await page.locator('#breadcrumbs').getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.edge-label[data-type="CALLS"],.call-directions')).toHaveCount(0);
  await expect(page.locator('#detailPanel')).toBeHidden();
});
