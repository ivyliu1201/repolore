import { test, expect } from '../runtime.mjs';
import { indexedProject, mockNodeExplanations } from '../helpers.mjs';

test('PM-G01 legacy feature offers a readable next step without promising a flow', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  let requests = 0;
  await mockNodeExplanations(page, route => {
    requests++;
    return route.fulfill({ json: { answer: { commit: project.commit, summary: '先確認批次狀態，再決定後續處理。', claims: [], evidence: [], risks: [] } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('.graph-node.feature .node-action').first()).toHaveText('探索功能 →');
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('已有此功能的說明，尚未逐步對應來源');
  await expect(page.locator('#featureFlow ol')).toHaveCount(0);
  const completedRequests = requests;
  const read = page.locator('#featureFlow').getByRole('button', { name: '閱讀功能說明', exact: true });
  await read.click();
  await expect(page.locator('#detailTitle')).toHaveText(feature.name);
  await expect(page.locator('#nodeExplanation')).toContainText('先確認批次狀態');
  expect(requests).toBe(completedRequests);
  await page.locator('#closeDetail').click();
  await expect(read).toBeFocused();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('#featureFlow').scrollIntoViewIfNeeded();
    await expect(read).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('feature-next-step-' + width + '.png') });
  }
});

test('PM-G02 preparing feature gains flow guidance and truthful card labels when evidence arrives', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  project.preparation_version = 1;
  const claim = { text: '流程／讀取狀態後回傳 ready。', status: 'Verified', flow: true, kind: 'code', label: '程式來源已查證', evidence: [{ path: 'service.py', start: 1, end: 2 }] };
  const answer = { commit: project.commit, summary: '取得批次目前狀態。', reading: { version: 1, claims: [claim] }, evidence: claim.evidence, risks: [] };
  let release, waiting = false;
  const pending = new Promise(resolve => release = resolve);
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/prepare', async route => {
    if (route.request().postDataJSON().cached_only) {
      return route.fulfill({ json: { answers: project.nodes.filter(node => node.id !== feature.id).map(node => ({ node: node.id, answer: { commit: project.commit, summary: '既有說明。' } })), next: [feature.id] } });
    }
    waiting = true;
    await pending;
    await route.fulfill({ json: { answers: [{ node: feature.id, answer }], attempted: [feature.id], next: [] } });
  });
  await page.goto('/');
  try {
    await expect.poll(() => waiting).toBe(true);
    await page.getByRole('button', { name: feature.name, exact: true }).click();
    await expect(page.locator('#featureFlow')).toContainText('正在準備或等待目前回合完成');
    await expect(page.locator('#featureFlow ol')).toHaveCount(0);
    await expect(page.locator('#featureFlow').getByRole('button', { name: '閱讀簡介與來源', exact: true })).toBeEnabled();
    await page.locator('#breadcrumbs').getByRole('button', { name: '專案總覽', exact: true }).click();
    const label = page.locator('[data-feature-action]').filter({ hasText: '探索功能 →' });
    expect(await label.count()).toBeGreaterThan(0);
  } finally { release(); }
  const card = page.locator('.graph-node.feature').filter({ has: page.getByRole('button', { name: feature.name, exact: true }) });
  await expect(card.locator('.node-action')).toHaveText('查看流程 →');
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('再展開「對應實作與來源」深入查證');
  await expect(page.locator('#featureFlow ol > li > strong')).toHaveText(['讀取狀態後回傳 ready。']);
  await page.locator('#featureFlow details > summary').first().click();
  await page.locator('#featureFlow').getByRole('button', { name: '查看實作 · batch_status', exact: true }).click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
});

test('PM-G03 prepared explanation without flow evidence states its limit without inventing steps', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  let refreshes = 0;
  await mockNodeExplanations(page, route => {
    if (route.request().postDataJSON().refresh) refreshes++;
    return route.fulfill({ json: { answer: { commit: project.commit, summary: '目前只能確認用途。', reading: { version: 1, claims: [] }, evidence: [], risks: [] } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('已完成此功能說明，但目前證據不足以呈現逐步流程');
  await expect(page.locator('#featureFlow ol')).toHaveCount(0);
  await page.locator('#featureFlow').getByRole('button', { name: '閱讀功能說明', exact: true }).click();
  await expect(page.locator('#nodeExplanation')).toContainText('目前只能確認用途');
  expect(refreshes).toBe(0);
});

for (const openReader of [false, true]) test('PM-G04 flow refresh retains reading focus ' + (openReader ? 'through explanation and source' : 'on the map'), async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  const evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const claim = { text: '流程／讀取狀態後回傳 ready。', status: 'Verified', flow: true, kind: 'code', evidence };
  let release, refreshing = false;
  const pending = new Promise(resolve => release = resolve);
  await mockNodeExplanations(page, async route => {
    const request = route.request().postDataJSON();
    if (request.refresh) { refreshing = true; await pending; }
    await route.fulfill({ json: { answer: { commit: project.commit, summary: request.refresh ? '更新後的功能說明。' : '既有功能說明。', evidence, risks: [],
      ...(request.refresh ? { reading: { version: 1, claims: [claim] } } : {}) } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  const read = page.locator('#featureFlow .flow-read');
  await page.locator('#featureFlow .flow-refresh').click();
  try {
    await expect.poll(() => refreshing).toBe(true);
    await expect(read).toBeFocused();
    if (openReader) {
      await read.click();
      await expect(page.locator('#closeDetail')).toBeFocused();
      await page.locator('#flowList .evidence-button').first().click();
      await expect(page.locator('#readerPage')).toBeVisible();
    }
  } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  if (openReader) {
    await expect(page.locator('#readerPage')).toBeVisible();
    await expect(page.locator('#detailPanel')).toBeHidden();
    await page.locator('#closeReader').click();
    await expect(page.locator('#detailPanel')).toBeVisible();
    await page.locator('#closeDetail').click();
  }
  await expect(page.locator('#featureFlow .flow-refresh')).toHaveCount(0);
  await expect(read).toBeFocused();
});
