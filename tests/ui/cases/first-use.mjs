import { test, expect } from '../runtime.mjs';
import { indexedProject, mockNodeExplanations, openFeatureReading } from '../helpers.mjs';

test('first visit explains what a project opens and reveals folder requirements on demand', async ({ page }) => {
  await page.route('**/api/project', route => route.fulfill({ json: { project: null } }));
  await page.goto('/');
  const landing = page.locator('#emptyPage');
  const requirements = landing.locator('details');
  await expect(landing).toContainText('功能怎麼運作');
  await expect(requirements.locator('p')).toBeHidden();
  await page.getByRole('button', { name: '選擇本機資料夾' }).focus();
  await page.keyboard.press('Tab');
  await expect(requirements.locator('summary')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(requirements.locator('p')).toContainText('commit');
  await expect(requirements.locator('p')).toContainText('唯讀分析已提交內容');
  await page.keyboard.press('Enter');
  await expect(requirements.locator('p')).toBeHidden();
});

test('cancelling the first folder picker leaves a clear way to start again', async ({ page }) => {
  await page.route('**/api/project', route => route.fulfill({ json: { project: null } }));
  await page.route('**/api/select-folder', route => route.fulfill({ json: { project: null, cancelled: true } }));
  await page.goto('/');
  const choose = page.getByRole('button', { name: '選擇本機資料夾' });
  await choose.click();
  await expect(page.locator('#statusMessage')).toHaveText('已取消選擇，可重新選擇資料夾');
  await expect(choose).toBeFocused();
  await expect(choose).toBeEnabled();
});

test('folder selection waits for the saved workspace and is available after a load error', async ({ page }) => {
  let release;
  const pending = new Promise(resolve => release = resolve);
  await page.route('**/api/project', async route => {
    await pending;
    await route.fulfill({ status: 503, json: { error: '無法載入專案' } });
  });
  try {
    await page.goto('/');
    await expect(page.locator('#statusMessage')).toContainText('正在開啟工作區');
    await expect(page.locator('#folderButton')).toBeHidden();
  } finally { release(); }
  await expect(page.locator('#statusMessage')).toContainText('無法載入專案');
  await expect(page.getByRole('button', { name: '選擇本機資料夾' })).toBeVisible();
});

test('U06 flow numbering is shown once for fullwidth and halfwidth prefixes', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  const text = ['1. 選檔', '2．確認', '３．保存', '4、顯示結果', '5）返回清單', '3.5 MB 的檔案仍保留數值', '未編號的後續步驟'];
  const expected = ['選檔', '確認', '保存', '顯示結果', '返回清單', '3.5 MB 的檔案仍保留數值', '未編號的後續步驟'];
  const claims = text.map(value => ({ text: '流程／' + value, status: 'Verified', flow: true, label: '程式來源已查證', evidence: [{ path: 'service.py', start: 1, end: 2 }] }));
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { commit: project.commit, summary: '流程測試', reading: { version: 1, claims }, evidence: [], risks: [] } } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow ol > li > strong')).toHaveText(expected);
  await expect(page.locator('#featureFlow ol')).toHaveCSS('list-style-type', 'decimal');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('#featureFlow').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('flow-numbering-' + width + '.png') });
  }
});

test('U01 U02 mixed cache readiness and inline flow refresh recover after failure', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  let refreshes = 0;
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await mockNodeExplanations(page, route => {
    const request = route.request().postDataJSON();
    if (request.refresh && ++refreshes === 1) return route.fulfill({ status: 503, json: { error: '受控更新失敗' } });
    const claim = { text: '流程／確認後保存待處理資料', status: 'Verified', flow: true, label: '程式來源已查證', evidence: [{ path: 'service.py', start: 1, end: 2 }] };
    return route.fulfill({ json: { answer: { commit: project.commit, summary: '舊版功能說明', claims: [], evidence: [], risks: [],
      ...(request.refresh ? { reading: { version: 1, claims: [claim] } } : {}) } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('#analysisDetails > summary').click();
  await expect(page.locator('#cacheState')).toContainText('快取齊全');
  await expect(page.locator('#readingState')).toContainText('目前格式已驗證 0 /');
  await expect(page.locator('#readingState')).toContainText('舊格式待更新 ' + project.nodes.length);
  expect(refreshes).toBe(0);
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await page.getByRole('button', { name: '更新此功能流程說明', exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('舊說明與來源仍保留');
  await page.getByRole('button', { name: '更新失敗，重試流程說明', exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('確認後保存待處理資料');
  await expect(page.locator('#readingState')).toContainText('目前格式已驗證 1 /');
  await page.locator('#analysisDetails > summary').click();
  const implementation = page.locator('#featureFlow').getByRole('button', { name: '查看實作 · batch_status', exact: true });
  await expect(implementation).toBeHidden();
  await page.locator('#featureFlow details > summary').first().click();
  await expect(implementation).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('flow-mobile.png') });
  expect(refreshes).toBe(2);
});

for (const width of [1440, 390]) test('U03 U04 real HTTP progress survives reload and long answers start at the conclusion ' + width, async ({ page }, info) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
  await indexedProject(page);
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('查證進度 長回答定位');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toContainText('本題已讀取 1 份來源、1 段內容');
  await page.reload();
  await expect(page.locator('.pending-answer')).toContainText('本題已讀取 1 份來源');
  await expect(page.locator('.pending-answer')).toHaveCount(0, { timeout: 20000 });
  await expect(page.locator('.answer-summary').getByText('這是新答案的開頭結論。', { exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('answer-desktop.png') });
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('#questionInput').fill('查證進度 長回答定位 第二題');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toContainText('本題已讀取 1 份來源、1 段內容');
  await page.locator('#conversation').evaluate(node => { node.scrollTop = 0; });
  await expect(page.locator('.pending-answer')).toHaveCount(0, { timeout: 20000 });
  expect(await page.locator('#conversation').evaluate(node => node.scrollTop)).toBe(0);
  await page.getByRole('button', { name: '閱讀新答案開頭', exact: true }).click();
  await expect(page.locator('.answer-summary').last().getByText('這是新答案的開頭結論。', { exact: true })).toBeInViewport();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('answer-mobile.png') });
});

test('U05 validated context is readable while waiting and technical claims stay expandable', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  const claim = { text: '確認選取資料後再保存。', status: 'Verified', label: '程式來源已查證', evidence: [{ path: 'service.py', start: 1, end: 2 }] };
  const technical = { ...claim, text: '技術細節／batch_status 回傳 ready。' };
  const answer = { commit: project.commit, summary: claim.text, claims: [claim, technical], reading: { version: 1, claims: [claim, technical] }, risks: [] };
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer } }));
  let finish;
  const held = new Promise(resolve => { finish = resolve; });
  await page.route('**/api/ask', async route => {
    await held;
    await route.fulfill({ json: { answer, project, message_id: route.request().postDataJSON().message_id, status: 'complete' } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await openFeatureReading(page, feature.name);
  await page.locator('#featureFlow .flow-ask').click();
  await page.locator('#questionInput').fill('這個功能如何運作？');
  await page.locator('#questionInput').press('Enter');
  try {
    await expect(page.locator('.pending-reference')).toContainText('已查證的節點摘要（非本題答案）');
    await expect(page.locator('.pending-reference')).toContainText(claim.text);
    await page.locator('.pending-reference .claim-evidence > summary').click();
    await expect(page.locator('.pending-reference .evidence-excerpt')).toContainText('def batch_status');
  } finally { finish(); }
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  await expect(page.locator('.agent-answer .technical-claim .answer-point')).toBeHidden();
  await page.locator('.agent-answer .technical-claim > summary').click();
  await expect(page.locator('.agent-answer .technical-claim .answer-point')).toBeVisible();
});
