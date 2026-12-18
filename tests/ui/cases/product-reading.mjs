import { test, expect } from '../runtime.mjs';
import { indexedProject } from '../helpers.mjs';

test('R03 known claim labels become readable headings without altering sources', async ({ page }) => {
  await indexedProject(page); await page.goto('/');
  await page.evaluate(async () => {
    const { createAnswerRenderer } = await import('/modules/formatting.js');
    const target = document.createElement('article'); target.id = 'reading-fixture'; document.body.append(target);
    const render = createAnswerRenderer({ loadSource() {}, readExcerpt: async () => ({}) });
    for (const text of ['生效條件／必須帶相同 user_id。', '其他使用者／不共用個人偏好。', '程式已實作／回傳分類。', '文件約定／另行建立交易。', '/api/test 不應被當作標題']) {
      target.append(render.renderClaim({ text, status: 'Verified', kind: 'code', evidence: [{path:'service.py',start:1,end:2}] }, 'pinned'));
    }
  });
  await expect(page.locator('#reading-fixture .claim-heading')).toHaveText(['生效條件', '其他使用者', '程式已實作', '文件約定']);
  await expect(page.locator('#reading-fixture')).not.toContainText('生效條件／');
  await expect(page.locator('#reading-fixture')).toContainText('/api/test 不應被當作標題');
  await expect(page.locator('#reading-fixture [data-evidence="pinned:service.py:1:2"]')).toHaveCount(5);
});

test('R03 adjacent semantic claims share a heading while preserving order and source pairs', async ({ page }) => {
  await indexedProject(page); await page.goto('/');
  await page.evaluate(async () => {
    const { createAnswerRenderer } = await import('/modules/formatting.js');
    const target = document.createElement('article'); target.id = 'grouped-reading'; document.body.append(target);
    const claims = ['生效條件／第一個條件。', '生效條件／第二個條件。', '其他使用者／不共享。', '生效條件／另一個情境。', '舉例／尚有一本可借。'].map((text, i) =>
      ({ text, status: 'Verified', kind: 'code', evidence: [{ path: 'service.py', start: i + 1, end: i + 1 }] }));
    createAnswerRenderer({ loadSource() {}, readExcerpt: async () => ({}) }).renderAnswer({ commit:'pinned', unread: [], summary:'判斷依據如下。', claims, risks:[] }, target);
  });
  await expect(page.locator('#grouped-reading .claim-heading')).toHaveText(['生效條件', '其他使用者', '生效條件', '舉例']);
  await expect(page.locator('#grouped-reading .answer-claim-group').first().locator('.answer-point')).toHaveCount(2);
  await expect(page.locator('#grouped-reading .answer-point > div > p')).toHaveText(['第一個條件。', '第二個條件。', '不共享。', '另一個情境。', '尚有一本可借。']);
  expect(await page.locator('#grouped-reading .claim-evidence').evaluateAll(nodes => nodes.map(node => node.dataset.evidence)))
    .toEqual(['pinned:service.py:1:1', 'pinned:service.py:2:2', 'pinned:service.py:3:3', 'pinned:service.py:4:4', 'pinned:service.py:5:5']);
});

test('R03 numbered points use the first line as a heading without repeating its number', async ({ page }) => {
  await indexedProject(page); await page.goto('/');
  await page.evaluate(async () => {
    const { createAnswerRenderer } = await import('/modules/formatting.js');
    const target = document.createElement('article'); target.id = 'numbered-reading'; document.body.append(target);
    const render = createAnswerRenderer({ loadSource() {}, readExcerpt: async () => ({}) });
    for (const text of ['🔴 1. 避免重複記帳\n逐筆寫入可能部分成功。', '**2. 提高金額精確度**\n改用整數。', '影響範圍／只改報表。', '單行重點沒有標題。']) {
      target.append(render.renderClaim({ text, status: 'Verified', kind: 'code', evidence: [{ path: 'service.py', start: 1, end: 2 }] }, 'pinned', true, new Map(), true));
    }
  });
  await expect(page.locator('#numbered-reading .claim-heading')).toHaveText(['🔴 避免重複記帳', '提高金額精確度', '影響範圍', '重點']);
  await expect(page.locator('#numbered-reading .answer-point > div')).toHaveText(['逐筆寫入可能部分成功。', '改用整數。', '只改報表。', '單行重點沒有標題。']);
});

for (const edited of [false, true]) test('R06 new conversation resets context and ' + (edited ? 'preserves a draft typed while waiting' : 'clears only the unchanged old draft'), async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await page.locator('#featureFlow .flow-ask').click();
  await expect(page.locator('.question-welcome h2')).toHaveText(feature.name);
  await page.locator('#questionInput').fill('上一段對話的草稿');
  let release, started = false, asks = 0;
  const pending = new Promise(resolve => release = resolve);
  await page.route('**/api/conversation/new', async route => { started = true; await pending; await route.continue(); });
  page.on('request', request => { if (request.url().endsWith('/api/ask')) asks++; });
  await page.locator('#newConversation').click();
  try {
    await expect.poll(() => started).toBe(true);
    await expect(page.locator('.send-button')).toBeDisabled();
    if (edited) await page.locator('#questionInput').fill('等待期間寫下的新問題');
    await page.locator('#questionInput').press('Enter');
    expect(asks).toBe(0);
  } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('#questionContext')).toBeHidden();
  await expect(page.locator('.question-welcome h2')).toHaveText(project.name);
  await expect(page.locator('.suggested-question')).toContainText([project.name, project.name, project.name]);
  await expect(page.locator('#questionInput')).toHaveValue(edited ? '等待期間寫下的新問題' : '');
  await expect(page.locator('.user-question')).toHaveCount(0);
  expect(asks).toBe(0);
});
