import { test, expect } from '../runtime.mjs';
import { indexedProject } from '../helpers.mjs';
import { layoutImpact } from '../../../web/modules/flow-graph.js';
import { answerImpact, impactItems } from '../../../web/modules/graph-data.js';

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

test('A12 A13 impact belongs to the chosen answer and historical candidates stay off current graph', async ({ page }) => {
  const project=await indexedProject(page);
  await page.route('**/api/ask', route => {
    const request=route.request().postDataJSON(), old=request.question.includes('歷史');
    return route.fulfill({json:{project,message_id:request.message_id,status:'complete',answer:{commit:old?'a'.repeat(40):project.commit,
      unread: [], summary:'調整查詢',claims:[],risks:[],candidates:[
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
  await page.locator('.tier.must .position-link').first().click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await page.keyboard.press('Escape');
  await page.locator('.tier.must .position-link').last().click();
  await expect(page.locator('#detailPanel')).toContainText('歷史版本');
  await expect(page.locator('#detailPanel .sym')).toHaveCount(0);
});

test('A07 A08 feature focus and exact local lookup reveal methods without model requests', async ({ page }) => {
  await indexedProject(page);
  const calls = [];
  page.on('request', request => {
    if (/\/api\/(ask|explain|map|consent)$/.test(request.url())) calls.push(request.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.graph [aria-label=batch_status]')).toBeVisible();
  await page.locator('#quickLocate').fill('batch_status');
  await page.locator('.locate-result').first().click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await expect(page.locator('.src pre')).toContainText('ready');
  expect(calls).toEqual([]);
});

test('T19 candidates use the cited declaration range and its indexed node type', () => {
  const path = 'checks.py';
  const ref = { path, start: 12, end: 13 };
  const nodes = [
    { id: 'file', type: 'File', path },
    { id: 'check', type: 'Test', name: 'test_save', path, line: 11, end_line: 14 },
  ];
  const project = { commit: 'now', files: [{ path, line_count: 14 }], nodes, edges: [] };
  const candidate = { path, symbol: 'test_save', classification: '必須修改', evidence: [{ path, start: 1, end: 2 }, ref] };
  const flow = answerImpact({ commit: 'now', candidates: [candidate] }, project, new Map(nodes.map(node => [node.id, node])));
  expect(flow.nodes).toMatchObject([{ id: 'check', column: '測試', ref }]);
});

test('T19 impact limits direct callers and routes only supported relations across layers', () => {
  const ref = { path: 'api.js', start: 1, end: 2 };
  const target = { id: 'save', name: 'save', type: 'Symbol', path: ref.path, line: 1, end_line: 2 };
  const callers = Array.from({ length: 8 }, (_, i) => ({ id: 'caller-' + i, path: 'ui.js' }));
  const nodes = [target, ...callers, { id: 'other', path: 'other.js' }];
  const project = { commit: 'current', files: [{ path: ref.path, line_count: 2 }], nodes,
    layers: { 'api.js': { side: '後端', layer: '入口' }, 'ui.js': { side: '前端', layer: '流程' } },
    edges: [...callers.map(node => ({ type: 'CALLS', source: node.id, target: target.id })),
      { type: 'CALLS', source: 'other', target: callers[0].id },
      ...['HANDLES', 'READS', 'WRITES', 'TESTS'].map(type => ({ type, source: target.id, target: callers[0].id }))] };
  const flow = answerImpact({ commit: project.commit,
    candidates: [{ path: ref.path, symbol: 'save', classification: '必須修改', evidence: [ref] }],
    additions: [{ path: 'new.js', anchors: [ref] }] }, project, new Map(nodes.map(node => [node.id, node])));
  expect(flow.nodes.filter(node => node.kind === 'related').map(node => node.id)).toEqual(callers.slice(0, 6).map(node => node.id));
  expect(flow.columns).toEqual(['前端', '入口']);
  expect(flow.edges.filter(edge => edge.type !== 'CALLS').map(edge => edge.type)).toEqual(['ANCHOR', 'HANDLES', 'READS', 'WRITES']);
  expect(flow.edges[0]).toMatchObject({ target: 'save', source: flow.positions[1].item.id });
  for (const width of [420, 860]) {
    const { paths, boxes } = layoutImpact(flow, width);
    expect(boxes.every(box => box.x > box.half && box.x + box.half < width)).toBe(true);
    expect(boxes.filter(box => box.x === width * .75).map(box => box.node.kind)).toEqual(['must', 'new']);
    expect(paths).toHaveLength(10);
    expect(paths.every(path => path.d.startsWith('M') && !path.d.includes('NaN'))).toBe(true);
  }
});
