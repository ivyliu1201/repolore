import { test, expect } from '../runtime.mjs';
import { projectAction, indexedProject, selectModel } from '../helpers.mjs';

test('E01 cascading selection commits atomically, cancels, and supports keyboard and narrow layouts', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await selectModel(page, '測試模型 A', '低');
  const trigger = page.locator('#modelSelect');
  await trigger.click();
  await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
  await expect(trigger).toHaveText('測試模型 A · 低 ▾');
  await expect(page.locator('#effortOptions').getByRole('menuitemradio')).toHaveText(['預設（中）', '中', '高']);
  const panes = await page.locator('#modelMenu').evaluate(menu => {
    const a = menu.querySelector('.model-panel').getBoundingClientRect(), b = menu.querySelector('.effort-panel').getBoundingClientRect();
    return { sideBySide: b.left >= a.right - 1, left: menu.getBoundingClientRect().left, right: menu.getBoundingClientRect().right };
  });
  expect(panes.sideBySide).toBe(true); expect(panes.left).toBeGreaterThanOrEqual(0); expect(panes.right).toBeLessThanOrEqual(1440);
  await page.screenshot({ path: info.outputPath('reasoning-desktop.png') });
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveText('測試模型 A · 低 ▾'); await expect(trigger).toBeFocused();
  await trigger.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitemradio', { name: '低', exact: true })).toBeFocused();
  await page.keyboard.press('End'); await page.keyboard.press('Enter');
  await expect(trigger).toHaveText('測試模型 A · 高 ▾');
  await trigger.click(); await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
  await page.locator('#currentProject').click();
  await expect(page.locator('#modelMenu')).toBeHidden(); await expect(trigger).toHaveText('測試模型 A · 高 ▾');
  for (const width of [601, 600, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await trigger.click(); await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
    const rect = await page.locator('#modelMenu').boundingBox();
    expect(rect.x).toBeGreaterThanOrEqual(0); expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    if (width <= 600) {
      await expect(page.locator('#modelOptions')).toBeHidden();
      await page.getByRole('button', { name: '返回模型', exact: false }).click();
      await expect(page.locator('#modelOptions')).toBeVisible();
      await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
    }
    await page.screenshot({ path: info.outputPath('reasoning-' + width + '.png') });
    await page.keyboard.press('Escape');
  }
  await selectModel(page, '測試模型 B', '預設（中）');
  await expect(trigger).toHaveText('測試模型 B · 預設（中） ▾');
});

test('E02 each explicit explanation uses the model and effort selected when sent', async ({ page }) => {
  const requests = []; let release;
  const first = new Promise(resolve => release = resolve);
  const project = await indexedProject(page);
  await page.route('**/api/explanations', route => route.fulfill({ json: {
    answers: [], pending: project.nodes.map(node => node.id), total: project.nodes.length,
  } }));
  await page.route('**/api/explain', async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (requests.length === 1) await first;
    await route.fulfill({ json: { answer: { commit: body.commit, unread: [], summary: '單次模型設定', evidence: [], risks: [] } } });
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await page.locator('#featureFlow .nd[aria-label="batch_status"]').click();
  await page.locator('.node-more > summary').click();
  await selectModel(page, '測試模型 A', '低');
  expect(requests).toHaveLength(0);
  await page.getByRole('button', { name: '產生說明', exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  try { await selectModel(page, '測試模型 B', '高'); } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ model: 'synthetic-a', reasoning_effort: 'low' });
  await page.locator('#retryExplanation').click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toMatchObject({ model: 'synthetic-b', reasoning_effort: 'high', refresh: true });
  await expect(page.locator('#modelSelect')).toHaveText('測試模型 B · 高 ▾');
});

test('E03 missing model capabilities only offers default and unsent selection is not persisted', async ({ page }) => {
  await page.route('**/api/models', async route => {
    const response = await route.fetch(); const result = await response.json();
    for (const model of result.models) {
      delete model.supported_reasoning_efforts;
      delete model.effective_reasoning_effort;
    }
    await route.fulfill({ json: result });
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const before = (await (await page.request.get('/api/conversation')).json()).conversation;
  await page.locator('#modelSelect').click();
  await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
  await expect(page.locator('#effortOptions').getByRole('menuitemradio')).toHaveCount(1);
  await page.getByRole('menuitemradio', { name: '預設', exact: true }).click();
  await expect(page.locator('#modelSelect')).toHaveText('測試模型 B · 預設 ▾');
  const after = (await (await page.request.get('/api/conversation')).json()).conversation;
  expect([after.model, after.reasoning_effort]).toEqual([before.model, before.reasoning_effort]);
  await page.reload();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect((await (await page.request.get('/api/conversation')).json()).conversation.model).toBe(before.model);
});

test('C-B05 model changes apply to the next request while the current answer keeps its model', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('#modelSelect')).toBeVisible();
  await selectModel(page, '測試模型 A', '低');
  await page.getByRole('button', { name: '問答', exact: true }).click();
  const sent = []; let release;
  const first = new Promise(resolve => release = resolve);
  await page.route('**/api/ask', async route => {
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) await first;
    await route.continue();
  });
  await page.locator('#questionInput').fill('模型 A 的問題');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toBeVisible();
  try { await selectModel(page, '測試模型 B', '高'); } finally { release(); }
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  await expect(page.locator('.answer-model').last()).toHaveText('模型：synthetic-a · 推理：低');
  await page.locator('#questionInput').fill('模型 B 的問題');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  await expect(page.locator('.answer-model').last()).toHaveText('模型：synthetic-b · 推理：高');
  expect(sent.map(r => [r.model, r.reasoning_effort])).toEqual([['synthetic-a', 'low'], ['synthetic-b', 'high']]);
});
