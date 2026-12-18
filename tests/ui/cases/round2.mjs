import { test, expect } from '../runtime.mjs';
import { indexedProject } from '../helpers.mjs';
import { answerMethods } from '../../../web/modules/graph-data.js';

test('R06 method links require named, unique, supported current positions', () => {
  const project = { commit: 'now', files: [{ path: 'a.py', line_count: 20 }] };
  const node = { id: 'one', type: 'Symbol', name: 'save', qualified: 'save', path: 'a.py', line: 1, end_line: 3 };
  const nodes = new Map([[node.id, node]]);
  const answer = { commit: 'now', unread: [], summary: 'save 負責存檔', claims: [{ text: 'save 負責存檔', evidence: [{ path: 'a.py', start: 1, end: 3 }] }] };
  expect(answerMethods(answer, project, nodes)).toEqual(new Map([['save', node]]));
  expect(answerMethods({ ...answer, commit: 'old' }, project, nodes).size).toBe(0);
  expect(answerMethods({ ...answer, summary: 'autosave', claims: [] }, project, nodes).size).toBe(0);
  const other = { ...node, id: 'two', qualified: 'Store.save' };
  nodes.set('two', other);
  expect(answerMethods(answer, project, nodes).size).toBe(0);
  expect(answerMethods({ ...answer, summary: 'Store.save 與 save' }, project, nodes))
    .toEqual(new Map([['Store.save', other]]));
});

test('R01 R02 repair reaches UI once and a failed question preserves project completion', async ({ page }) => {
  const project = await indexedProject(page);
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('候選修正：新增匯出');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.tiers')).toBeVisible();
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

test('R04 R06 compact impact and ordinary method navigation preserve sources and return focus', async ({ page }, info) => {
  const project = await indexedProject(page), method = project.nodes.find(n => n.name === 'batch_status');
  project.overview.summary = '專案用途與流程。'.repeat(100);
  project.overview.risks = ['全域限制。'.repeat(100)];
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/ask', route => {
    const { question, message_id } = route.request().postDataJSON();
    const evidence = [{ path: method.path, start: method.line, end: method.end_line }];
    const answer = { commit: project.commit, unread: [], summary: 'batch_status 回傳狀態。', claims: [{ text: 'batch_status 回傳狀態。', status: 'Verified', evidence }], evidence, risks: [] };
    if (question.includes('修改')) answer.candidates = Array.from({ length: 12 }, (_, i) => ({ path: method.path, symbol: method.name, classification: i % 2 ? '可能修改' : '必須修改', reason: '理由 ' + i + '：保持輸出相容。'.repeat(20), evidence }));
    return route.fulfill({ json: { project, status: 'complete', message_id, answer } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('說明方法');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.answer-methods')).toHaveCount(0);
  const link = page.locator('.answer-summary .symbol-link');
  await expect(link).toHaveCount(1);
  const calls = [];
  page.on('request', r => { if (/\/api\/(ask|explanations|explain|index)$/.test(r.url())) calls.push(r.url()); });
  await link.click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await expect(page.locator('.graph')).toContainText('呼叫端');
  await page.keyboard.press('Escape');
  await expect(link).toBeFocused();
  expect(calls).toEqual([]);
  await page.locator('#questionInput').fill('修改需求');
  await page.locator('#questionInput').press('Enter');
  const positions = page.locator('.position-link');
  for (const size of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await expect(positions).toHaveCount(12);
    await positions.first().scrollIntoViewIfNeeded();
    await expect(positions.first()).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('compact-impact-' + size.width + '.png') });
  }
  await expect(page.locator('.tiers')).toContainText('理由 0');
  await positions.first().click();
  await page.locator('#viewSource').click();
  await expect(page.locator('#sourcePath')).toHaveText(method.path);
  await page.locator('#closeReader').click();
  await page.keyboard.press('Escape');
  await expect(positions.first()).toBeFocused();
});
