import { test, expect } from '../runtime.mjs';
import { indexedProject, mockNodeExplanations } from '../helpers.mjs';

test('R01 feature has one reading surface with sources and refresh', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  const evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const claims = [{ text: '流程／查詢後回傳目前狀態。', status: 'Verified', kind: 'code', flow: true, evidence }];
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { commit: project.commit, summary: '讀取批次狀態。', claims, reading: { version: 1, claims }, evidence, risks: [] } } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow > ol > li')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '完整節點資料', exact: true })).toHaveCount(0);
  await expect(page.locator('#featureFlow .flow-refresh')).toBeVisible();
  await expect(page.locator('#diagram .graph-node.root')).toHaveCount(0);
  await page.locator('#featureFlow > ol > li details > summary').click();
  await expect(page.locator('#featureFlow .evidence-button').first()).toBeVisible();
  await page.locator('.node-explain[data-explain="' + feature.id + '"]').click();
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('#featureFlow > ol > li')).toHaveCount(1);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    const saved = JSON.parse(sessionStorage.getItem('pua-reading'));
    saved.panelOpen = true; // A saved position from the previous feature-dialog UI.
    sessionStorage.setItem('pua-reading', JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.locator('#featureTitle')).toHaveText(feature.name);
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('#featureFlow > ol > li')).toHaveCount(1);
});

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

test('R06 common toolbar actions have named icons', async ({ page }) => {
  const project = await indexedProject(page); await page.goto('/');
  await page.getByRole('button', { name: project.nodes.find(node => node.type === 'Feature').name, exact: true }).click();
  const button = page.getByRole('button', { name: '定位選取節點', exact: true });
  await expect(button.locator('svg')).toHaveCount(1);
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.getByRole('button', { name: '開始新對話', exact: true }).locator('svg')).toHaveCount(1);
  expect(await page.evaluate(async () => {
    const { nodeTypeLabel } = await import('/modules/dom.js');
    return [{type:'Symbol',kind:'class'}, {type:'Symbol',kind:'method'}, {type:'Symbol'}].map(nodeTypeLabel);
  })).toEqual(['類別', '方法', '種類未辨識']);
});

test('R03 adjacent semantic claims share a heading while preserving order and source pairs', async ({ page }) => {
  await indexedProject(page); await page.goto('/');
  await page.evaluate(async () => {
    const { createAnswerRenderer } = await import('/modules/formatting.js');
    const target = document.createElement('article'); target.id = 'grouped-reading'; document.body.append(target);
    const claims = ['生效條件／第一個條件。', '生效條件／第二個條件。', '其他使用者／不共享。', '生效條件／另一個情境。', '舉例／尚有一本可借。'].map((text, i) =>
      ({ text, status: 'Verified', kind: 'code', evidence: [{ path: 'service.py', start: i + 1, end: i + 1 }] }));
    createAnswerRenderer({ loadSource() {}, readExcerpt: async () => ({}) }).renderAnswer({ commit:'pinned', summary:'判斷依據如下。', claims, risks:[] }, target);
  });
  await expect(page.locator('#grouped-reading .claim-heading')).toHaveText(['生效條件', '其他使用者', '生效條件', '舉例']);
  await expect(page.locator('#grouped-reading .answer-claim-group').first().locator('.answer-point')).toHaveCount(2);
  await expect(page.locator('#grouped-reading .answer-point > div > p')).toHaveText(['第一個條件。', '第二個條件。', '不共享。', '另一個情境。', '尚有一本可借。']);
  expect(await page.locator('#grouped-reading .claim-evidence').evaluateAll(nodes => nodes.map(node => node.dataset.evidence)))
    .toEqual(['pinned:service.py:1:1', 'pinned:service.py:2:2', 'pinned:service.py:3:3', 'pinned:service.py:4:4', 'pinned:service.py:5:5']);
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
