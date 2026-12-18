import { test, expect } from '../runtime.mjs';
import { indexedProject } from '../helpers.mjs';

test('PM04 answer flow keeps source-backed order and concise followup has only three steps', async ({ page }) => {
  const project = await indexedProject(page);
  const evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const claims = ['先送出查詢。', '系統讀取狀態。', '回傳 ready。'].map(text => ({
    text: '流程／' + text, status: 'Verified', kind: 'code', flow: true, evidence,
  }));
  claims.push(...['技術細節／日期解析：保留原始日期條件。', '技術細節／保存錯誤：保留錯誤回傳。'].map(text => ({
    text, status: 'Verified', kind: 'code', evidence,
  })));
  // Real model answers can interleave technical notes with flow claims.
  claims.splice(1, 0, claims.pop());
  let calls = 0;
  await page.route('**/api/ask', route => route.fulfill({ json: {
    answer: { commit: project.commit, unread: [], summary: '查詢後回傳狀態。', claims, reading: { version: 1, claims }, evidence,
      recommendations: calls++ ? ['送出查詢。', '讀取狀態。', '取得結果。'] : [], risks: ['尚未查證外部服務。'] },
    project, message_id: route.request().postDataJSON().message_id, status: 'complete',
  } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await page.locator('#questionInput').fill('請完整說明查詢流程');
  await page.locator('#questionInput').press('Enter');
  const first = page.locator('.agent-answer').first();
  await expect(first.locator('.answer-flow ol > li')).toHaveCount(3);
  await expect(first.locator('.answer-flow')).toHaveCount(1);
  await expect(first.locator('.answer-flow ol > li').nth(1)).toContainText('系統讀取狀態');
  await first.locator('.claim-evidence > summary').first().click();
  await expect(first.locator('.evidence-excerpt')).toContainText("return 'ready'");
  await expect(first).toContainText('尚未查證外部服務');
  await expect(first.locator('.technical-claim > summary')).toHaveText(['技術細節 · 保存錯誤', '技術細節 · 日期解析']);
  await expect(first.locator('.technical-claim .answer-point').first()).toBeHidden();
  await first.getByText('技術細節 · 日期解析', { exact: true }).click();
  await expect(first.locator('.technical-claim .answer-point').last()).toContainText('保留原始日期條件');
  await page.locator('#questionInput').fill('只給三個步驟');
  await page.locator('#questionInput').press('Enter');
  const last = page.locator('.agent-answer').last();
  await expect(last.locator('.answer-section ol > li')).toHaveCount(3);
  await expect(last.locator('.answer-flow')).toHaveCount(0);
  await last.getByText('來源與完整分析', { exact: true }).click();
  await expect(last).toContainText('系統讀取狀態');
});
