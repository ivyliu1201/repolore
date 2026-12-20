import { test, expect } from '../runtime.mjs';
import { generateIfMissing, projectAction, indexedProject, openEvidenceParents, openFeatureReading } from '../helpers.mjs';

test('P19 paired claim previews exact committed lines and returns from full source', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await openFeatureReading(page, 'Batch status');
  await page.locator('#featureFlow .nd[aria-label="batch_status"]').click();
  await page.locator('.node-more > summary').click();
  await generateIfMissing(page, '#detailPanel');
  const citation = page.locator('#nodeExplanation .claim-evidence').first();
  await openEvidenceParents(citation);
  await citation.locator('summary').click();
  await expect(citation.locator('.evidence-excerpt')).toContainText('return');
  await expect(citation).toContainText('支持的結論');
  await expect(citation).toContainText('commit');
  const full = citation.getByRole('button', { name: '開啟完整來源', exact: true });
  await full.click();
  await expect(page.locator('#sourceCode')).toContainText('return');
  await page.locator('#closeReader').click();
  await expect(page.locator('#featureFlow')).toBeVisible();
  await expect(full).toBeFocused();
});

test('P20 mismatched excerpt stays unreadable', async ({ page }) => {
  const project = await indexedProject(page);
  // Use a distinct range so the node snippet cache cannot satisfy the citation request.
  const node = project.nodes.find(n => n.name === 'batch_status');
  const claim = { text: '固定狀態', status: 'Verified', evidence: [{ path: 'service.py', start: 2, end: 2 }] };
  await page.route('**/api/explanations', route => route.fulfill({ json: { answers: [{
    node: node.id, answer: { commit: project.commit, summary: '查詢', claims: [claim], risks: [] },
  }] } }));
  await page.route('**/api/project', route => route.fulfill({ json:{ project } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout:90000 });
  await openFeatureReading(page, 'Batch status');
  await page.locator('#featureFlow .nd[aria-label="batch_status"]').click();
  await page.locator('.node-more > summary').click();
  await generateIfMissing(page, '#detailPanel');
  await page.route('**/api/source?*', route => route.fulfill({ json:{ commit:'wrong',path:'service.py',start:1,end:2,text:'WRONG VERSION' } }));
  const citation = page.locator('#nodeExplanation .claim-evidence').first();
  await openEvidenceParents(citation);
  await citation.locator('summary').click();
  await expect(citation).toContainText('來源版本或位置不符');
  await expect(citation.locator('.evidence-excerpt')).toHaveCount(0);
  await expect(citation).not.toContainText('WRONG VERSION');
});

test('T07 R05 R10 R11 R12 R13 source, cache, cancellation and timing regression', async ({ page }, info) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '分類圖表', exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('依文件記載，分類圖表呈現各分類的分布。');
  await expect(page.locator('#featureFlow')).not.toContainText('實作未確認');
  await page.locator('#toggleStructure').click();
  await page.locator('.tree .file').filter({ hasText: 'README.md' }).click();
  await page.locator('#viewSource').click();
  await expect(page.locator('#documentContent h1')).toHaveText('批次查詢說明');
  while (await page.locator('#nextSource').isVisible()) {
    await page.locator('#nextSource').click();
    await expect(page.locator('#nextSource')).toBeEnabled();
  }
  await expect(page.locator('#documentContent')).toContainText('最後一段文件。');
  expect(await page.evaluate(() => window.unsafeDocument)).toBeUndefined();
  expect(await page.locator('#documentContent').evaluate(n => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('document.png'), fullPage: true });
  await page.locator('#closeReader').click();
  await expect(page.locator('#detailTitle')).toHaveText('README.md');
  await page.keyboard.press('Escape');
  const commit = await page.locator('#projectCommit').textContent();
  await projectAction(page, '#leaveButton');
  await expect(page.getByRole('heading', { name: '開啟專案', exact: true })).toBeVisible();
  let indexes = 0; page.on('request', request => { if (request.url().endsWith('/api/index')) indexes++; });
  await projectAction(page, '#folderButton');
  await expect(page.locator('#projectCommit')).toHaveText(commit);
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  expect(indexes).toBe(0); await expect(page.locator('.agent-answer')).toHaveCount(0);
  await page.locator('#projectSwitchButton').click();
  await page.locator('#indexButton').click(); await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect(indexes).toBe(1); await expect(page.locator('.fname')).toHaveCount(9);
  const rebuilding = page.waitForRequest('**/api/map');
  await page.getByRole('button', { name: '重新建立', exact: true }).click();
  expect((await rebuilding).postDataJSON().rebuild).toBe(true);
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect(indexes).toBe(1);
  await expect(page.locator('.fname')).toHaveCount(9);
  await page.route('**/api/select-folder', route => route.fulfill({ json: { cancelled: true } }));
  await projectAction(page, '#folderButton'); await expect(page.locator('#projectCommit')).toHaveText(commit);
  await page.unroute('**/api/select-folder');
  await page.route('**/api/select-folder', route => route.fulfill({ status: 400, json: { error: '無有效 Git commit' } }));
  await projectAction(page, '#folderButton'); await expect(page.locator('#projectCommit')).toHaveText(commit);
  await expect(page.locator('#statusLine')).toHaveClass(/error/); expect(errors).toEqual([]);
});
