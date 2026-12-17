import { test, expect } from '../runtime.mjs';
import { indexedProject } from '../helpers.mjs';
import { answerMethods, groupRelations } from '../../../web/modules/graph-data.js';

test('R06 method links require named, unique, supported current positions', () => {
  const project = { commit: 'now', files: [{ path: 'a.py', line_count: 20 }] };
  const node = { id: 'one', type: 'Symbol', name: 'save', qualified: 'save', path: 'a.py', line: 1, end_line: 3 };
  const nodes = new Map([[node.id, node]]);
  const answer = { commit: 'now', summary: 'save 負責存檔', claims: [{ text: 'save 負責存檔', evidence: [{ path: 'a.py', start: 1, end: 3 }] }] };
  expect(answerMethods(answer, project, nodes)).toEqual([node]);
  expect(answerMethods({ ...answer, commit: 'old' }, project, nodes)).toEqual([]);
  expect(answerMethods({ ...answer, summary: 'autosave', claims: [] }, project, nodes)).toEqual([]);
  nodes.set('two', { ...node, id: 'two' });
  expect(answerMethods(answer, project, nodes)).toEqual([]);
});

test('R05 relation grouping retains every symbol and distinct evidence', () => {
  const edges = Array.from({ length: 16 }, (_, i) => ({ source: 'a', target: 'b', type: 'IMPORTS', status: 'Verified', path: 'a.ts', line: 1, symbol: 'name' + i }));
  edges.push({ ...edges[0], line: 2 });
  const before = structuredClone(edges), groups = groupRelations(edges, () => '匯入');
  expect(groups.map(g => g.length)).toEqual([16, 1]);
  expect(groups.flat()).toEqual(before);
  expect(edges).toEqual(before);
});

test('R01 R02 repair reaches UI once and a failed question preserves project completion', async ({ page }) => {
  const project = await indexedProject(page);
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('候選修正：新增匯出');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.candidate-table')).toBeVisible();
  await expect(page.locator('.user-question')).toHaveCount(1);
  await expect(page.locator('.agent-answer')).toContainText('建議新增');
  await page.locator('#questionInput').fill('測試失敗');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.retry-answer')).toBeVisible();
  const after = (await (await page.request.get('/api/project')).json()).project;
  expect(after.coverage.semantic_state).toBe('complete');
  expect(after.overview).toEqual(project.overview);
  expect(after.nodes).toEqual(project.nodes);
});

test('R05 duplicate import rows expand symbol differences without changing the graph', async ({ page }) => {
  const project = await indexedProject(page);
  const storedEdges = structuredClone(project.edges);
  const edge = project.edges.find(e => e.type === 'IMPORTS' && e.path === 'service.py');
  project.edges = project.edges.filter(e => e !== edge);
  project.edges.push(...Array.from({ length: 16 }, (_, i) => ({ ...edge, symbol: 'symbol_' + i, alias: 'local_' + i })));
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await page.locator('#supplementaryRelations > summary').click();
  const row = page.locator('.supplementary-relation').filter({ hasText: '16 筆關係' });
  await expect(row).toHaveCount(1);
  await expect(row.getByText('符號：symbol_15 · 別名：local_15', { exact: true })).toBeHidden();
  await row.locator('summary').click();
  await expect(row.getByText('符號：symbol_15 · 別名：local_15', { exact: true })).toBeVisible();
  expect((await (await page.request.get('/api/project')).json()).project.edges).toEqual(storedEdges);
});

test('R04 R06 compact impact and ordinary method navigation preserve sources and return focus', async ({ page }, info) => {
  const project = await indexedProject(page), method = project.nodes.find(n => n.name === 'batch_status');
  project.overview.summary = '專案用途與流程。'.repeat(100);
  project.overview.risks = ['全域限制。'.repeat(100)];
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/ask', route => {
    const { question, message_id } = route.request().postDataJSON();
    const evidence = [{ path: method.path, start: method.line, end: method.end_line }];
    const answer = { commit: project.commit, summary: 'batch_status 回傳狀態。', claims: [{ text: 'batch_status 回傳狀態。', status: 'Verified', evidence }], evidence, risks: [] };
    if (question.includes('修改')) answer.candidates = Array.from({ length: 12 }, (_, i) => ({ path: method.path, symbol: method.name, classification: i % 2 ? '可能修改' : '必須修改', reason: '理由 ' + i + '：保持輸出相容。'.repeat(20), evidence }));
    return route.fulfill({ json: { project, status: 'complete', message_id, answer } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('說明方法');
  await page.locator('#questionInput').press('Enter');
  const link = page.locator('.answer-methods button');
  await expect(link).toHaveCount(1);
  const calls = [];
  page.on('request', r => { if (/\/api\/(ask|explanations|explain|index)$/.test(r.url())) calls.push(r.url()); });
  await link.click();
  await expect(page.locator('.graph-node.selected')).toContainText('batch_status');
  await expect(page.locator('.graph-node.selected .call-directions')).toContainText('誰呼叫它');
  await expect(page.locator('#diagram [data-type="CALLS"]')).toHaveCount(0);
  await expect(page.locator('.project-description')).toBeHidden();
  await page.locator('#impactScope').getByRole('button', { name: '返回原回答' }).click();
  await expect(link).toBeFocused();
  expect(calls).toEqual([]);
  await page.locator('#questionInput').fill('修改需求');
  await page.locator('#questionInput').press('Enter');
  await page.locator('.impact-button').click();
  for (const size of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await page.evaluate(() => scrollTo(0, 0));
    await expect(page.locator('#impactScope')).toContainText('必須修改 6 · 可能修改 6');
    expect((await page.locator('#graphViewport').boundingBox()).y).toBeLessThan(size.height - 100);
    const candidate = await page.locator('.impact-node').first().boundingBox();
    expect(candidate.x).toBeGreaterThanOrEqual(0);
    expect(candidate.x + candidate.width).toBeLessThanOrEqual(size.width);
    expect(candidate.y + candidate.height).toBeLessThan(size.height);
    await expect(page.locator('#impactDetails .impact-item')).toHaveCount(12);
    await expect(page.locator('#impactDetails .impact-item').first()).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('compact-impact-' + size.width + '.png'), fullPage: true });
  }
  await page.locator('.impact-node .node-select').click();
  await expect(page.locator('#impactDetails > .impact-item').first()).toBeVisible();
  await expect(page.locator('#impactDetails')).toContainText('理由 0');
  await page.locator('#impactDetails > .impact-item .evidence-button').first().click();
  await expect(page.locator('#sourcePath')).toHaveText(method.path);
  await page.locator('#closeReader').click();
  await page.locator('#impactScope').getByRole('button', { name: '返回原回答' }).click();
  await expect(page.locator('.impact-button')).toBeFocused();
});
