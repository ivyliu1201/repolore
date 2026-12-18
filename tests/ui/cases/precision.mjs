import { test, expect } from '../runtime.mjs';
import { indexedProject } from '../helpers.mjs';

test('Q01 summary sentence is not repeated and grouped citations retain exact ranges', async ({ page }) => {
  const project = await indexedProject(page);
  const text = 'batch_status 回傳 ready。';
  const claim = { text, status: 'Verified', kind: 'code', evidence: [{ path: 'service.py', start: 1, end: 1 }] };
  const claims = [claim, { ...claim, evidence: [{ path: 'service.py', start: 2, end: 2 }] }];
  await page.route('**/api/ask', route => route.fulfill({ json: { answer: { commit: project.commit,
    unread: [], summary: text + '建議先閱讀此方法。', reading: { claims }, claims, risks: [] }, project,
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
