import { test, expect } from '../runtime.mjs';
import { indexedProject, mockNodeExplanations, openFeatureReading } from '../helpers.mjs';

test('Q01 summary sentence is not repeated and grouped citations retain exact ranges', async ({ page }) => {
  const project = await indexedProject(page);
  const text = 'batch_status 回傳 ready。';
  const claim = { text, status: 'Verified', kind: 'code', evidence: [{ path: 'service.py', start: 1, end: 1 }] };
  const claims = [claim, { ...claim, evidence: [{ path: 'service.py', start: 2, end: 2 }] }];
  await page.route('**/api/ask', route => route.fulfill({ json: { answer: { commit: project.commit,
    summary: text + '建議先閱讀此方法。', reading: { claims }, claims, risks: [] }, project,
    message_id: route.request().postDataJSON().message_id, status: 'complete' } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await page.locator('#questionInput').fill('這個方法回傳什麼？');
  await page.locator('#questionInput').press('Enter');
  const answer = page.locator('.agent-answer').last();
  await expect(answer).toContainText('建議先閱讀此方法');
  expect((await answer.innerText()).match(/batch_status 回傳 ready/g)).toHaveLength(1);
  await expect(answer.locator('.claim-evidence').first()).toBeHidden();
  await answer.getByText('來源與完整分析', { exact: true }).click();
  await answer.getByText('查看依據（2）', { exact: true }).click();
  await expect(answer.locator('.claim-evidence > summary')).toHaveText(['service.py:1–1', 'service.py:2–2']);
  await answer.locator('.claim-evidence > summary').last().click();
  await expect(answer.locator('.evidence-excerpt')).toContainText("return 'ready'");
});

test('Q03 legacy flow appears once while supporting evidence and full source remain reachable', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  const evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const claim = { text: '流程／batch_status 回傳 ready。', status: 'Verified', kind: 'code', label: '程式來源已查證 · 靜態閱讀', evidence, flow: true };
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: {
    commit: project.commit, summary: '**用途**\n讀取批次狀態。\n\n**處理流程**\n1. batch_status 回傳 ready。',
    claims: [claim], reading: { version: 1, claims: [claim] }, evidence, risks: ['外部審核服務尚未查證。'],
  } } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await openFeatureReading(page, feature.name);
  await expect(page.locator('#featureFlow')).toContainText('外部審核服務尚未查證');
  await page.locator('#featureDescription').getByText('查看完整流程', { exact: true }).click();
  expect((await page.locator('#featureSummary').innerText()).match(/batch_status 回傳 ready/g)).toHaveLength(1);
  await page.getByText('結論依據與技術補充', { exact: true }).click();
  const citation = page.locator('#featureFlow .claim-evidence').first();
  await citation.locator('summary').click();
  await expect(citation.locator('.evidence-excerpt')).toContainText('return');
  await citation.getByRole('button', { name: '開啟完整來源' }).click();
  await expect(page.locator('#sourceCode')).toContainText('ready');
  await page.locator('#closeReader').click();
  await expect(page.locator('#featureFlow')).toBeVisible();
  await expect(citation.getByRole('button', { name: '開啟完整來源' })).toBeFocused();
  await page.screenshot({ path: info.outputPath('supporting-source.png') });
});

test('Q04 Q05 mobile feature-first reading keeps graph and current analysis state accessible', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  project.overview.summary = '批次作業管理系統。' + '完整說明與技術實作。'.repeat(25);
  project.overview.risks = ['示範系統尚未串接傳輸服務。', '索引為 partial，舊解析器回報不完整。', '資料僅保存在本機。'];
  project.coverage.state = 'complete';
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('#statusMessage')).toContainText('可以開始問答');
  await expect(page.locator('#featureCatalog').getByRole('button', { name: feature.name, exact: true })).toBeInViewport();
  await expect(page.locator('#overviewMore > summary')).toContainText('有未確認事項');
  await expect(page.locator('#overviewRisks')).toBeHidden();
  await page.locator('#overviewMore > summary').click();
  await expect(page.locator('#overviewRisks')).toContainText('示範系統');
  await expect(page.locator('#coverageNotice')).not.toContainText('partial');
  await page.locator('#overviewMore > summary').click();
  await expect(page.locator('#assistantButton')).toBeHidden();
  await expect(page.getByRole('button', { name: '問答', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('mobile-catalog.png') });
  await page.getByRole('button', { name: '查看關係圖', exact: true }).click();
  await expect(page.locator('#graphViewport')).toBeVisible();
  await page.getByRole('button', { name: '返回功能清單', exact: true }).click();
  await page.locator('#featureCatalog').getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('#featureFlow .flow-ask')).toBeVisible();
  await expect(page.locator('#featureFlow')).toBeVisible();
  await expect(page.locator('#graphViewport')).toBeHidden();
  await page.locator('#implementationGraph > summary').click();
  await expect(page.locator('#graphViewport')).toBeVisible();
  await page.locator('#analysisDetails > summary').click();
  await expect(page.locator('#coverage')).toContainText('結構：完成');
  await expect(page.locator('#coverage details').filter({ hasText: '非目前狀態' })).not.toHaveAttribute('open');
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.locator('#analysisDetails > summary').click();
  await page.screenshot({ path: info.outputPath('desktop-feature.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
