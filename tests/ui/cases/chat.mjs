import { test, expect } from '../runtime.mjs';
import { projectAction, mockNodeExplanations, selectModel, indexedProject, expandGroups } from '../helpers.mjs';

test('T10 excluded evidence is marked in overview, features, explanations and answers', async ({ page }) => {
  const project = await indexedProject(page);
  const feature = project.nodes.find(node => node.type === 'Feature');
  const notice = '依據已被排除，此內容不再作為證據。';
  const answer = { commit: project.commit, summary: '已保存的說明。', evidence_excluded: true };
  project.overview.evidence_excluded = true;
  project.overview.features.push({ name: '費率查詢', description: '查詢適用費率。', evidence_excluded: true });
  project.coverage.excluded.push({ path: 'billing/rates.py', reason: 'Excluded path', category: 'custom' });
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer } }));
  await page.route('**/api/ask', route => route.fulfill({ json: {
    project, answer, message_id: route.request().postDataJSON().message_id, status: 'complete',
  } }));
  await page.goto('/');
  await expect(page.locator('.project-description > :first-child')).toHaveText(notice);
  const saved = page.locator('#featureCatalog article').filter({ hasText: '費率查詢' });
  await expect(saved.locator('.coverage-warning')).toBeVisible();
  await expect(saved.locator(':scope > :first-child')).toHaveText(notice);
  await expect(page.locator('#coverage')).toContainText('billing/rates.py — Excluded path（自訂）');
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureDescription > :first-child')).toHaveText(notice);
  await expandGroups(page);
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await expect(page.locator('#nodeExplanation > :first-child')).toHaveText(notice);
  await page.keyboard.press('Escape');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('查詢費率？');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.agent-answer > :first-child')).toHaveText(notice);
});

test('T9 send limit notice precedes answers and node explanations', async ({ page }) => {
  const project = await indexedProject(page);
  const feature = project.nodes.find(node => node.type === 'Feature');
  const notice = '已達本次送出上限，回答只依已取得的證據。';
  const answer = { commit: project.commit, summary: '依現有證據說明。', sent: { items: [], chars: 0, limit_reached: true } };
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer } }));
  await page.route('**/api/ask', route => route.fulfill({ json: {
    project, answer, message_id: route.request().postDataJSON().message_id, status: 'complete',
  } }));
  await page.goto('/');
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureDescription > :first-child')).toBeVisible();
  await expect(page.locator('#featureDescription > :first-child')).toHaveText(notice);
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('這個功能如何運作？');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('#questionInput').press('Enter');
  const warning = page.locator('.agent-answer > :first-child');
  await expect(warning).toBeVisible();
  await expect(warning).toHaveText(notice);
  await expect(page.locator('.agent-answer .answer-summary')).toHaveText(answer.summary);
});

test('T8 local indexing stays silent and first question requires consent before sending', async ({ page }) => {
  const indexed = await indexedProject(page);
  const project = { ...indexed, sending_confirmed: false, needs_index: true, overview: null };
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/index', route => route.fulfill({ json: { project } }));
  const requests = [], notices = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (['/api/index', '/api/consent', '/api/ask'].includes(path)) requests.push(path);
  });
  page.on('dialog', async dialog => {
    notices.push([dialog.type(), dialog.message()]);
    if (notices.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await page.goto('/');
  await expect(page.locator('#statusMessage')).toContainText('本機索引已完成');
  expect(notices).toHaveLength(0);
  await page.getByRole('button', { name: '問答', exact: true }).click();
  const input = page.locator('#questionInput');
  await input.fill('這個函式回傳什麼？');
  await input.press('Enter');
  await expect(page.locator('#statusMessage')).toContainText('已取消送出');
  expect(notices).toEqual([['confirm', expect.stringContaining('https://openai.com/policies/')]]);
  expect(requests).toEqual(['/api/index']);
  await expect(input).toHaveValue('這個函式回傳什麼？');
  await expect(page.locator('.user-question')).toHaveCount(0);
  await input.press('Enter');
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
  expect(notices).toHaveLength(2);
  expect(requests).toEqual(['/api/index', '/api/consent', '/api/ask']);
});

test('A01 A03 busy reload reconnects history once and preserves editable draft', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  const cachedSummary = '功能既有摘要，不是新問題的答案。';
  const claim = { text: cachedSummary, status: 'Verified', evidence: [{ path: 'service.py', start: 1, end: 2 }] };
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: {
    commit: project.commit, summary: cachedSummary, claims: [claim], reading: { version: 1, claims: [claim] }, risks: [],
  } } }));
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('[data-screen="question"]').click();
  await page.locator('#newConversation').click();
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('#questionInput').fill('先讀歷史');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.send-button')).toBeEnabled({ timeout: 90000 });
  await page.locator('[data-screen="map"]').click();
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureDescription')).toContainText(cachedSummary);
  await page.locator('#featureFlow .flow-ask').click();
  await page.locator('#questionInput').fill('重整等待並讀取來源');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toBeVisible();
  await expect(page.locator('.pending-reference')).toHaveCount(0);
  await expect(page.locator('.agent-answer').last()).not.toContainText(cachedSummary);
  await expect(page.locator('#questionInput')).toBeEnabled();
  await page.locator('#questionInput').fill('下一題草稿');
  await page.reload();
  await expect(page.locator('#questionPage')).toBeVisible();
  await expect(page.locator('.user-question')).toHaveCount(2);
  await expect(page.locator('.pending-answer')).toHaveCount(1);
  await expect(page.locator('.pending-reference')).toHaveCount(0);
  await expect(page.locator('.agent-answer').last()).not.toContainText(cachedSummary);
  await expect(page.locator('#questionInput')).toHaveValue('下一題草稿');
  await expect(page.locator('.send-button')).toBeDisabled();
  await expect(page.locator('.pending-answer')).toHaveCount(0, { timeout: 20000 });
  await expect(page.locator('.user-question')).toHaveCount(2);
  await expect(page.locator('.agent-answer .answer-summary')).toHaveCount(2);
  await expect(page.locator('#questionInput')).toHaveValue('下一題草稿');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('#newConversation').click();
  await expect(page.locator('.user-question')).toHaveCount(0);
});

test('P21 ordinary answers keep their flow and citations visible despite verification notes', async ({ page }) => {
  const project = await indexedProject(page);
  const claim = { text:'流程／先確認，再存檔',status:'Verified',label:'程式來源已查證 · 靜態閱讀',evidence:[{path:'service.py',start:1,end:2}] };
  await page.route('**/api/ask', route => route.fulfill({ json:{
    answer:{ commit:project.commit,summary:'提供使用者確認後的操作。',claims:[claim],reading:{claims:[claim]},verification:['本輪靜態閱讀，未執行。'],recommendations:['從產品說明開始了解。'] },
    project,message_id:route.request().postDataJSON().message_id,status:'complete',model:'synthetic-a',
  } }));
  await page.goto('/');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('應該從哪裡開始了解？');
  await expect(page.locator('.send-button')).toBeEnabled({timeout:90000});
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.agent-answer .answer-point').filter({hasText:'先確認，再存檔'})).toBeVisible();
  await expect(page.locator('.agent-answer .claim-evidence summary')).toBeVisible();
  await expect(page.locator('.agent-answer')).toContainText('閱讀順序');
  await expect(page.locator('.agent-answer')).not.toContainText('實作順序');
  await expect(page.getByRole('heading', { name: '建議新增' })).toHaveCount(0);
});

test('A05 A06 all five flow steps are visible and repeated citations share a preview', async ({ page }) => {
  const project = await indexedProject(page);
  const claims = ['選檔', '檢查', '轉換', '保存', '回饋'].map(text => ({ text: '流程／' + text, status: 'Verified',
    label: '程式來源已查證', evidence: [{ path: 'service.py', start: 1, end: 2 }] }));
  await page.route('**/api/ask', route => route.fulfill({ json: { answer: { commit: project.commit,
    summary: '完整資料流程。', reading: { claims }, claims, risks: [] }, project,
    message_id: route.request().postDataJSON().message_id, status: 'complete' } }));
  await page.goto('/');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('從上傳到保存的完整流程');
  await expect(page.getByRole('button', { name: '送出問題' })).toBeEnabled({timeout:90000});
  await page.locator('#questionInput').press('Enter');
  const answer = page.locator('.agent-answer').last();
  for (const claim of claims) await expect(answer.getByText(claim.text, {exact:true})).toBeVisible();
  await expect(answer.locator('.claim-evidence')).toHaveCount(1);
  await answer.locator('.claim-evidence summary').click();
  await expect(answer.locator('.evidence-excerpt')).toContainText('return');
  await expect(answer.locator('.evidence-preview')).toContainText('流程／保存');
});

test('P22 three-step follow-up keeps three actions and risk visible with supporting material collapsed', async ({ page }) => {
  const project = await indexedProject(page);
  const claim={text:'查證依據：先確認再存檔。',status:'Verified',evidence:[{path:'service.py',start:1,end:2}]};
  await page.route('**/api/ask', route => route.fulfill({json:{
    answer:{commit:project.commit,summary:'優先做以下三步。',claims:[claim],reading:{claims:[claim],gaps:['專案級缺口'],next_step:'自行補充去敏文件'},risks:['失敗時可能部分存檔。'],recommendations:['定義確認規則。','對齊前後端。','驗證取消與重試。']},
    project,message_id:route.request().postDataJSON().message_id,status:'complete',model:'synthetic-a',
  }}));
  await page.goto('/');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('那請只給我三個最重要的步驟。');
  await expect(page.locator('.send-button')).toBeEnabled({timeout:90000});
  await page.locator('#questionInput').press('Enter');
  const answer=page.locator('.agent-answer').last();
  await expect(answer.locator('ol > li')).toHaveCount(3);
  await expect(answer.getByText('失敗時可能部分存檔。',{exact:true})).toBeVisible();
  await expect(answer.locator('.answer-point')).toBeHidden();
  await expect(answer.getByText('自行補充去敏文件',{exact:true})).toBeHidden();
  await answer.locator('summary').filter({hasText:/^來源與完整分析$/}).click();
  await expect(answer.locator('.answer-point')).toBeVisible();
  await expect(answer.getByText('自行補充去敏文件',{exact:true})).toBeVisible();
});

test('U04 numbered recommendations render one continuous sequence and retain subitems', async ({ page }, info) => {
  await indexedProject(page);
  await page.route('**/api/ask', async route => {
    const response = await route.fetch(), result = await response.json();
    result.answer.recommendations = ['1. 調整 **service.py**。\n\n- 保留錯誤處理。', '2. 更新 `test_service.py`。', '更新 README.md。', '1. 確認第一個入口。\n2. 確認第二個入口。'];
    await route.fulfill({ json: result });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await page.locator('#questionInput').fill('新增狀態欄位'); await page.locator('#questionInput').press('Enter');
  const section = page.locator('.answer-section').filter({ has: page.getByRole('heading', { name: '實作順序', exact: true }) });
  await expect(section).toBeVisible({ timeout: 90000 });
  await expect(section.locator('ol')).toHaveCount(1);
  await expect(section.locator('ol > li')).toHaveText(['調整 service.py。保留錯誤處理。', '更新 test_service.py。', '更新 README.md。', '確認第一個入口。', '確認第二個入口。']);
  await expect(section.locator('ul > li')).toHaveText('保留錯誤處理。');
  await expect(section.locator('strong')).toHaveText('service.py');
  await expect(section.locator('code')).toHaveText('test_service.py');
  await page.screenshot({ path: info.outputPath('numbered-plan.png'), fullPage: true });
});

test('D08 D12 D13 compact chat retains context, navigation notifications and existing controls', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('#questionContext')).toContainText('Batch status');
  await expect(page.locator('.user-question')).toHaveCount(0);
  expect((await page.locator('.question-heading').boundingBox()).height).toBeLessThanOrEqual(62);
  await expect(page.locator('#modelSelect')).toBeVisible();
  await expect(page.locator('#newConversation')).toBeVisible();
  let release; const waiting = new Promise(resolve => release = resolve);
  await page.route('**/api/ask', async route => { await waiting; await route.continue(); });
  await page.locator('#questionInput').fill('請說明目前功能'); await page.locator('#questionInput').press('Enter');
  await page.getByRole('button', { name: '功能地圖', exact: true }).click();
  release();
  await expect(page.locator('#answerNotification')).toBeVisible();
  await expect(page.locator('#questionStatus')).toHaveText('未讀');
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
  await expect(page.locator('#questionStatus')).toHaveText('');
  await page.setViewportSize({ width: 390, height: 844 });
  const form = await page.locator('#questionForm').boundingBox();
  expect(form.y + form.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('C-B07 C-B12 saved conversation survives reload and starting new keeps the project', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await selectModel(page, '測試模型 B', '高');
  await page.locator('#questionInput').fill('保存的專案問題');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  const originalCount = await page.locator('.user-question').count();
  await page.reload();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('.user-question')).toHaveCount(originalCount);
  await expect(page.locator('.user-question').last()).toContainText('保存的專案問題');
  await expect(page.locator('#modelSelect')).toHaveText('測試模型 B · 高 ▾');
  await expect(page.locator('.answer-model').last()).toHaveText('模型：synthetic-b · 推理：高');
  for (const size of [{ width: 1366, height: 768 }, { width: 1780, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await expect(page.locator('#modelSelect')).toBeVisible();
    await expect(page.getByRole('button', { name: '開始新對話', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('conversation-' + size.width + '.png'), fullPage: true });
  }
  const commit = await page.locator('#projectCommit').textContent();
  await page.getByRole('button', { name: '開始新對話', exact: true }).click();
  await expect(page.locator('.user-question')).toHaveCount(0);
  await expect(page.locator('#projectCommit')).toHaveText(commit);
  await page.reload();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('.user-question')).toHaveCount(0);
});

test('UX05 contextual questions use the single persistent navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('#questionContext')).toContainText('Batch status');
  await expect(page.locator('.suggested-question')).toHaveCount(3);
  await page.locator('.suggested-question').first().click();
  await expect(page.locator('#questionInput')).toHaveValue(/Batch status.*舉一個例子/);
  await expect(page.locator('#questionContext')).toContainText('Batch status');
  await expect(page.locator('.user-question')).toHaveCount(0);
  expect((await page.locator('#questionForm').boundingBox()).y).toBeGreaterThan(650);
  await page.getByRole('button', { name: '功能地圖', exact: true }).click();
  await expect(page.locator('#assistantButton')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '問答', exact: true })).toBeVisible();
});

test('T04 R14 R15 R19 immediate keyboard submission and growing composer', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  const input = page.getByRole('textbox', { name: '專案問題', exact: true });
  expect((await input.boundingBox()).height).toBeLessThanOrEqual(48);
  await input.fill('多行問題\n'.repeat(12));
  expect((await input.boundingBox()).height).toBeGreaterThan(48);
  await input.fill('這個函式回傳什麼？');
  expect((await input.boundingBox()).height).toBeLessThanOrEqual(48);
  let release; const waiting = new Promise(resolve => release = resolve);
  await page.route('**/api/ask', async route => { await waiting; await route.continue(); });
  await input.press('Enter');
  await expect(page.locator('.user-question')).toContainText('這個函式回傳什麼？');
  // The intercepted request has not reached the model; U03 reports no progress yet.
  await expect(page.locator('.pending-answer')).toContainText('問題已送出，等待查證進度回報');
  await expect(input).toHaveValue('');
  release();
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
});

test('T05 R16 visible change plan with code tests and documentation', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await page.locator('#questionInput').fill('新增狀態欄位'); await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.agent-answer')).toContainText('可行性與建議方向');
  await expect(page.locator('.agent-answer table')).toBeVisible();
  for (const path of ['service.py', 'test_service.py', 'README.md']) await expect(page.locator('.agent-answer table')).toContainText(path);
  await expect(page.getByRole('heading', { name: '實作順序', exact: true })).toBeVisible();
  const additions = page.locator('.answer-section').filter({ has: page.getByRole('heading', { name: '建議新增' }) });
  await expect(additions.locator('code')).toHaveText(['docs/migration.md', 'service.py', 'format_status']);
  await expect(additions).toContainText('從專案說明連到遷移指南。');
  await expect(additions.locator('.shared-citation')).toBeVisible();
  await additions.locator('.claim-evidence summary').click();
  await expect(additions.locator('.evidence-preview')).toContainText('README.md · commit');
  await expect(page.locator('.agent-answer ol')).not.toContainText('docs/migration.md');
  await expect(page.getByRole('heading', { name: '驗證方式', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('change-plan.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const cells = page.locator('.candidate-table tr').nth(1).locator('td');
  await cells.first().scrollIntoViewIfNeeded();
  const positions = await cells.evaluateAll(items => items.map(item => { const box = item.getBoundingClientRect(); return { x: box.x, width: box.width, y: box.y }; }));
  expect(positions.every(position => Math.abs(position.x - positions[0].x) < 1 && position.width > 190)).toBe(true);
  expect(positions[0].y).toBeLessThan(positions[1].y);
  expect(positions[1].y).toBeLessThan(positions[2].y);
  await page.screenshot({ path: info.outputPath('change-plan-390.png') });
});

test('T06 R08 R17 R18 question navigation, background answer and unread notification', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expandGroups(page);
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('#questionContext')).toContainText('Batch status');
  await expect(page.locator('.user-question')).toHaveCount(0);
  let release; const waiting = new Promise(resolve => release = resolve); let asks = 0;
  await page.route('**/api/ask', async route => { asks++; await waiting; await route.continue(); });
  await page.locator('#questionInput').fill('這個功能的流程'); await page.locator('#questionInput').press('Enter');
  await page.getByRole('button', { name: '功能地圖', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#relationsButton')).toBeEnabled();
  await expect(page.locator('#leaveButton')).toBeEnabled();
  await expect(page.locator('#folderButton')).toBeEnabled();
  await expect(page.locator('#indexButton')).toBeDisabled();
  await page.locator('#zoomIn').click();
  const zoom = await page.locator('#zoomValue').textContent();
  release();
  await expect(page.locator('#answerNotification')).toBeVisible();
  await expect(page.locator('#mapPage')).toBeVisible();
  await expect(page.locator('#zoomValue')).toHaveText(zoom);
  expect(asks).toBe(1);
  await expect(page.locator('#answerNotification')).toBeHidden({ timeout: 7000 });
  await expect(page.locator('#questionStatus')).toContainText('未讀');
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
  await page.getByRole('button', { name: '功能地圖', exact: true }).click();
  await expect(page.locator('#questionStatus')).not.toContainText('未讀');
});

test('T07 R14 R15 R19 composition, duplicate prevention, retry and reading position', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  const input = page.locator('#questionInput'); let asks = 0;
  page.on('request', request => { if (request.url().endsWith('/api/ask')) asks++; });
  await input.fill('  '); await input.press('Enter'); expect(asks).toBe(0);
  await input.fill('組字'); await input.dispatchEvent('compositionstart');
  await input.press('Enter'); expect(asks).toBe(0); await input.dispatchEvent('compositionend');
  // A synthetic composition event does not install a real IME; reset before independently checking Shift+Enter.
  await input.fill('組字');
  await input.press('Shift+Enter'); expect(asks).toBe(0); await expect(input).toHaveValue('組字\n');
  let attempt = 0;
  await page.route('**/api/ask', async route => {
    if (++attempt === 1) await route.fulfill({ status: 500, json: { error: 'Synthetic model failure' } });
    else await route.continue();
  });
  await input.fill('這個方法回傳什麼？'); await input.press('Enter');
  await expect(page.locator('.agent-answer')).toContainText('Synthetic model failure');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  const elapsed = await page.locator('#elapsed').textContent();
  await page.waitForTimeout(1100); await expect(page.locator('#elapsed')).toHaveText(elapsed);
  const retryResponse = page.waitForResponse(r => r.url().endsWith('/api/ask'));
  await page.getByRole('button', { name: '重試回答' }).dblclick();
  await retryResponse;
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
  expect(asks).toBe(2); await expect(page.locator('.user-question')).toHaveCount(1);
  await page.locator('.agent-answer summary').filter({ hasText: /^來源與完整分析$/ }).click();
  await expect(page.locator('.agent-answer').getByRole('button', { name: 'service.py:1–2', exact: true })).toHaveCount(0);
  await expect(page.locator('.agent-answer .claim-evidence')).toHaveCount(1);
  await page.locator('.agent-answer .claim-evidence summary').click();
  await expect(page.locator('.agent-answer').getByRole('button', { name: '開啟完整來源', exact: true })).toBeVisible();
  for (let i = 0; i < 4; i++) {
    await input.fill('請繼續說明批次狀態 ' + i); await input.press('Enter');
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  }
  let release; const waiting = new Promise(resolve => release = resolve);
  await page.unroute('**/api/ask');
  await page.route('**/api/ask', async route => { await waiting; await route.continue(); });
  await input.fill('閱讀舊訊息時回覆'); await input.press('Enter');
  await page.locator('#conversation').evaluate(n => n.scrollTop = 0);
  release(); await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect(await page.locator('#conversation').evaluate(n => n.scrollTop)).toBe(0);
  await input.fill('長輸入\n'.repeat(40));
  expect(await input.evaluate(n => n.scrollHeight > n.clientHeight)).toBe(true);
  expect((await input.boundingBox()).y + (await input.boundingBox()).height).toBeLessThan(page.viewportSize().height);
  await page.screenshot({ path: info.outputPath('chat.png'), fullPage: true });
  await input.fill('短'); expect((await input.boundingBox()).height).toBeLessThanOrEqual(48);
});

for (const action of ['explain', 'map']) test(`B04 B05 queued question follows remote status and a follow-up can start immediately (${action})`, async ({ page }) => {
  const project = await indexedProject(page);
  await page.goto('/');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('[data-screen="question"]').click();
  let queued = true, release;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/conversation', route => route.fulfill({ json: {
    conversation: { messages: [] }, work: { alive: true, queued, action: queued ? action : 'ask' },
  } }));
  await page.route('**/api/ask', async route => {
    await gate;
    await route.fulfill({ json: { answer: { commit: project.commit, summary: '問題已回答。', claims: [], risks: [], recommendations: [] },
      project, message_id: route.request().postDataJSON().message_id, model: 'synthetic-a', status: 'complete' } });
  });
  const input = page.locator('#questionInput');
  await input.fill('如何查詢狀態？');
  await input.press('Enter');
  try {
    await expect(page.locator('.pending-answer')).toContainText(action === 'map' ? '等待功能地圖完成' : '等待目前分析完成');
    queued = false;
    await expect(page.locator('.pending-answer')).toContainText('等待查證進度回報');
  } finally { release(); }
  await expect(page.locator('.answer-summary').last()).toContainText('問題已回答');
  await input.fill('立即追問');
  await input.press('Enter');
  await expect(page.locator('.answer-summary')).toHaveCount(2);
  await expect(page.locator('.pending-answer')).toHaveCount(0);
});
