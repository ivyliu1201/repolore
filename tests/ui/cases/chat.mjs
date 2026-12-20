import { test, expect } from '../runtime.mjs';
import { projectAction, mockNodeExplanations, selectModel, indexedProject } from '../helpers.mjs';

test('T33 one queued question runs after the map without losing the next draft', async ({ page }, info) => {
  await indexedProject(page);
  await page.goto('/');
  const send = page.locator('.send-button'), input = page.locator('#questionInput');
  const hint = page.locator('.question-work-hint');
  const work = async () => (await (await page.request.get('/api/conversation')).json()).work;
  let requests = 0;
  page.on('request', request => { if (request.url().endsWith('/api/ask')) requests++; });
  await expect(page.locator('#mapButton')).toBeEnabled();
  await page.request.post('/__fixture/pause-map');
  try {
    await page.locator('#mapButton').click();
    await page.locator('[data-screen="question"]').click();
    await expect(hint).toHaveText('正在建立功能地圖。現在送出的問題會在完成後自動回答。');
    await expect(send).toBeEnabled();
    await input.fill('查證進度：批次狀態如何取得？');
    await page.screenshot({ path: info.outputPath('map.png') });
    // Hold the POST until both map and question polling have seen an empty server queue.
    let submit;
    const inTransit = new Promise(resolve => submit = resolve);
    await page.route('**/api/ask', async route => { await inTransit; await route.continue(); });
    try {
      await send.click();
      await page.waitForResponse('**/api/conversation');
      await page.waitForResponse('**/api/conversation');
      await expect(send).toBeDisabled();
      await expect(hint).toContainText('已有一題等待中');
    } finally { submit(); }
    await expect.poll(work).toMatchObject({ action: 'map', queued: true });
    await expect(page.locator('.pending-answer')).toContainText('問題已送出，等待功能地圖完成');
    await expect(hint).toHaveText('已有一題等待中，完成後才能再問。');
    await expect(send).toBeVisible();
    await expect(send).toBeDisabled();
    await expect(page.locator('#statusLine .stop-model')).toBeVisible();
    await input.fill('下一題草稿');
    await input.press('Enter');
    await page.screenshot({ path: info.outputPath('queued.png') });
  } finally { await page.request.post('/__fixture/resume-map'); }
  await expect(page.locator('#questionForm .stop-model')).toBeVisible({ timeout: 15000 });
  await expect(hint).toBeEmpty();
  await expect(send).toBeHidden();
  await expect(page.locator('#indexButton')).toBeDisabled();
  await page.screenshot({ path: info.outputPath('answering.png') });
  await expect(page.locator('.answer-summary')).toContainText('Batch status returns ready.', { timeout: 15000 });
  await expect(send).toBeEnabled();
  await expect(input).toHaveValue('下一題草稿');
  await expect(hint).toBeEmpty();
  await expect(page.locator('.user-question')).toHaveCount(1);
  expect(requests).toBe(1);
  await page.screenshot({ path: info.outputPath('idle.png') });

  let release;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/index', async route => { await gate; await route.continue(); });
  const last = page.locator('.agent-answer').last();
  const top = (await last.boundingBox()).y, height = (await page.locator('.composer').boundingBox()).height;
  try {
    await projectAction(page, '#indexButton');
    await expect(hint).toContainText('正在索引');
    await expect(send).toBeEnabled();
    expect((await last.boundingBox()).y).toBe(top);
    expect((await page.locator('.composer').boundingBox()).height).toBe(height);
  } finally { release(); }
  await expect(page.locator('#indexButton')).toBeEnabled();
  await expect(hint).toBeEmpty();
  expect((await last.boundingBox()).y).toBe(top);
});

test('T33 first question during indexing waits for consent and keeps the edited draft', async ({ page }) => {
  const indexed = await indexedProject(page);
  const project = { ...indexed, sending_confirmed: false, needs_index: true };
  const requests = [];
  let release;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/index', async route => {
    await gate;
    await route.fulfill({ json: { project: { ...project, needs_index: false } } });
  });
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (['/api/consent', '/api/ask'].includes(path)) requests.push(path);
  });
  await page.goto('/');
  const input = page.locator('#questionInput');
  try {
    await page.locator('[data-screen="question"]').click();
    await expect(page.locator('.question-work-hint')).toContainText('正在索引');
    await input.fill('索引後的第一題');
    await input.press('Enter');
    await page.getByText('確認並送出問題').click();
    await expect(page.locator('.question-work-hint')).toContainText('已有一題等待中');
    await input.fill('另一題');
    await input.press('Enter');
    expect(requests).toEqual([]);
  } finally { release(); }
  await expect(page.locator('.answer-summary')).toContainText('Batch status returns ready.', { timeout: 15000 });
  await expect(page.locator('.user-question')).toContainText('索引後的第一題');
  await expect(input).toHaveValue('另一題');
  expect(requests).toEqual(['/api/consent', '/api/ask']);
});

test('T20 stop after reading keeps disclosures and retries the same message', async ({ page }, info) => {
  await indexedProject(page);
  await page.goto('/');
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('.send-button')).toBeEnabled();
  const input = page.locator('#questionInput');
  await input.fill('查證進度後停止');
  await input.press('Enter');
  const pending = page.locator('.pending-answer');
  await expect(pending).toContainText('service.py');
  const stop = await page.locator('#questionForm .stop-model').boundingBox();
  const field = await input.boundingBox();
  expect(stop.x >= field.x && stop.y >= field.y && stop.x + stop.width <= field.x + field.width &&
    stop.y + stop.height <= field.y + field.height).toBe(true);
  await expect(page.locator('.send-button')).toBeHidden();
  await pending.screenshot({ path: info.outputPath('pending.png') });
  await page.setViewportSize({ width: 520, height: 720 });
  await expect(page.locator('#questionForm').getByRole('button', { name: '停止' })).toBeInViewport();
  await pending.screenshot({ path: info.outputPath('pending-narrow.png') });
  let release;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/stop', async route => { await gate; await route.continue(); });
  await page.locator('#questionForm').getByRole('button', { name: '停止' }).click();
  try {
    await expect(page.locator('#questionForm').getByRole('button', { name: '正在停止' })).toBeDisabled();
    await expect(input).toBeEnabled();
  } finally { release(); }
  await expect(page.locator('.agent-answer')).toContainText('已停止');
  await expect(page.locator('.answer-summary')).toHaveCount(0);
  const { conversation } = await (await page.request.get('/api/conversation')).json();
  const { disclosures } = await (await page.request.get('/api/disclosures')).json();
  expect(disclosures.actions.some(row => row.reference === conversation.messages[0].id)).toBe(true);
  await page.getByRole('button', { name: '重試回答' }).click();
  await expect(page.locator('.answer-summary')).toContainText('Batch status returns ready.', { timeout: 15000 });
  await expect(page.locator('.user-question')).toHaveCount(1);
  await expect(page.locator('.retry-answer')).toHaveCount(0);
});

test('T20 status bar stops map generation and preserves the existing map', async ({ page }, info) => {
  const project = await indexedProject(page);
  await page.goto('/');
  await page.locator('#mapButton').click();
  const status = page.locator('#statusLine');
  await expect(status.getByRole('button', { name: '停止' })).toBeVisible();
  await expect(status.locator('#elapsed')).toHaveText(/已用 \d+:\d+/);
  await status.screenshot({ path: info.outputPath('stop-map.png') });
  await status.getByRole('button', { name: '停止' }).click();
  await expect(status).toContainText('已停止');
  await expect(status.locator('#elapsed')).toBeEmpty();
  await expect(status.getByRole('button')).toHaveCount(0);
  await expect(page.locator('#mapButton')).toBeEnabled();
  expect((await (await page.request.get('/api/project')).json()).project.map).toEqual(project.map);
});

test('T10 excluded evidence is marked in overview, features, explanations and answers', async ({ page }) => {
  const project = await indexedProject(page);
  const feature = project.nodes.find(node => node.type === 'Feature');
  const notice = '依據已被排除，此內容不再作為證據。';
  const answer = { commit: project.commit, unread: [], summary: '已保存的說明。', evidence_excluded: true };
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
  const saved = page.locator('#featureCatalog td').filter({ hasText: '費率查詢' });
  await expect(saved.locator('.coverage-warning')).toBeVisible();
  await expect(saved.locator(':scope > :first-child')).toHaveText(notice);
  await expect(page.locator('#coverage')).toContainText('billing/rates.py — Excluded path（自訂）');
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#detailPanel .explain')).toHaveCount(0);
  await page.getByRole('button', { name: 'batch_status', exact: true }).click();
  await page.locator('.node-more > summary').click();
  await expect(page.locator('#nodeExplanation > :first-child')).toHaveText(notice);
  await page.keyboard.press('Escape');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('查詢費率？');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.agent-answer > :first-child')).toHaveText(notice);
});

test('T9 send limit notice follows answers and node explanations', async ({ page }) => {
  const project = await indexedProject(page);
  const feature = project.nodes.find(node => node.type === 'Feature');
  const notice = '讀到上限 ⓘ';
  const answer = { commit: project.commit, unread: [], summary: '依現有證據說明。', sent: { items: [], chars: 0, limit_reached: true } };
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer } }));
  await page.route('**/api/ask', route => route.fulfill({ json: {
    project, answer, message_id: route.request().postDataJSON().message_id, status: 'complete',
  } }));
  await page.goto('/');
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await page.locator('#featureFlow .nd[aria-label="batch_status"]').click();
  await page.locator('.node-more > summary').click();
  await expect(page.locator('#nodeExplanation > :first-child')).toHaveText(answer.summary);
  await expect(page.locator('#nodeExplanation .limit-info')).toHaveText(notice);
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('這個功能如何運作？');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('#questionInput').press('Enter');
  const warning = page.locator('.agent-answer > .disclosure .limit-info');
  await expect(warning).toBeVisible();
  await expect(warning).toHaveText(notice);
  await expect(page.locator('.agent-answer .answer-summary')).toHaveText(answer.summary);
});

test('T8 local indexing stays silent and first question requires consent before sending', async ({ page }) => {
  const indexed = await indexedProject(page);
  const project = { ...indexed, sending_confirmed: false, needs_index: true, overview: null };
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/index', route => route.fulfill({ json: { project } }));
  const requests = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (['/api/index', '/api/consent', '/api/ask'].includes(path)) requests.push(path);
  });
  await page.goto('/');
  await expect(page.locator('#statusMessage')).toContainText('本機索引已完成');
  await expect(page.locator('.pop')).toHaveCount(0);
  await page.getByRole('button', { name: '問答', exact: true }).click();
  const input = page.locator('#questionInput');
  await input.fill('這個函式回傳什麼？');
  await input.press('Enter');
  await expect(page.locator('.pop a')).toHaveAttribute('href', 'https://openai.com/policies/');
  await page.getByText('先不要').click();
  await expect(page.locator('#statusMessage')).toContainText('已取消送出');
  expect(requests).toEqual(['/api/index']);
  await expect(input).toHaveValue('這個函式回傳什麼？');
  await expect(page.locator('.user-question')).toHaveCount(0);
  await input.press('Enter');
  await page.getByText('確認並送出問題').click();
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
  expect(requests).toEqual(['/api/index', '/api/consent', '/api/ask']);
});

test('A01 A03 busy reload reconnects history once and preserves editable draft', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  const cachedSummary = '功能既有摘要，不是新問題的答案。';
  const claim = { text: cachedSummary, status: 'Verified', evidence: [{ path: 'service.py', start: 1, end: 2 }] };
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: {
    commit: project.commit, unread: [], summary: cachedSummary, claims: [claim], reading: { version: 1, claims: [claim] }, risks: [],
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
  await expect(page.locator('#featureFlow')).toContainText(feature.description);
  await expect(page.locator('#detailPanel')).not.toContainText(cachedSummary);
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
  await expect(page.locator('.send-button')).toBeHidden();
  await expect(page.locator('#questionForm .stop-model')).toBeVisible();
  await expect(page.locator('.question-work-hint')).toBeEmpty();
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
    answer:{ commit:project.commit,unread: [], summary:'提供使用者確認後的操作。',claims:[claim],reading:{claims:[claim]},verification:['本輪靜態閱讀，未執行。'],recommendations:['從產品說明開始了解。'] },
    project,message_id:route.request().postDataJSON().message_id,status:'complete',model:'synthetic-a',
  } }));
  await page.goto('/');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('應該從哪裡開始了解？');
  await expect(page.locator('.send-button')).toBeEnabled({timeout:90000});
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.agent-answer .answer-point').filter({hasText:'先確認，再存檔'})).toBeVisible();
  await expect(page.locator('.agent-answer .claim-evidence summary')).toBeVisible();
  await expect(page.locator('.agent-answer')).toContainText('建議順序');
  await expect(page.locator('.agent-answer')).not.toContainText('實作順序');
  await expect(page.getByRole('heading', { name: '建議新增' })).toHaveCount(0);
});

test('A05 A06 all five flow steps are visible and repeated citations share a preview', async ({ page }) => {
  const project = await indexedProject(page);
  const claims = ['選檔', '檢查', '轉換', '保存', '回饋'].map(text => ({ text: '流程／' + text, status: 'Verified',
    label: '程式來源已查證', evidence: [{ path: 'service.py', start: 1, end: 2 }] }));
  await page.route('**/api/ask', route => route.fulfill({ json: { answer: { commit: project.commit,
    unread: [], summary: '完整資料流程。', reading: { claims }, claims, risks: [] }, project,
    message_id: route.request().postDataJSON().message_id, status: 'complete' } }));
  await page.goto('/');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('從上傳到保存的完整流程');
  await expect(page.getByRole('button', { name: '送出問題' })).toBeEnabled({timeout:90000});
  await page.locator('#questionInput').press('Enter');
  const answer = page.locator('.agent-answer').last();
  for (const claim of claims) await expect(answer.getByText(claim.text.slice(3), {exact:true})).toBeVisible();
  await expect(answer.locator('.claim-evidence')).toHaveCount(5);
  await answer.locator('.claim-evidence summary').first().click();
  await expect(answer.locator('.evidence-excerpt')).toContainText('return');
  await expect(answer.locator('.evidence-preview')).toContainText('流程／保存');
});

test('P22 three-step follow-up keeps three actions and risk visible with supporting material collapsed', async ({ page }) => {
  const project = await indexedProject(page);
  const claim={text:'查證依據：先確認再存檔。',status:'Verified',evidence:[{path:'service.py',start:1,end:2}]};
  await page.route('**/api/ask', route => route.fulfill({json:{
    answer:{commit:project.commit,unread: [], summary:'優先做以下三步。',claims:[claim],reading:{claims:[claim],gaps:['專案有未納入或未解析的來源'],next_step:'可自行新增不含機密的說明文件'},risks:['失敗時可能部分存檔。'],recommendations:['定義確認規則。','對齊前後端。','驗證取消與重試。']},
    project,message_id:route.request().postDataJSON().message_id,status:'complete',model:'synthetic-a',
  }}));
  await page.goto('/');
  await page.locator('[data-screen="question"]').click();
  await page.locator('#questionInput').fill('那請只給我三個最重要的步驟。');
  await expect(page.locator('.send-button')).toBeEnabled({timeout:90000});
  await page.locator('#questionInput').press('Enter');
  const answer=page.locator('.agent-answer').last();
  await expect(answer.locator('ol > li')).toHaveCount(3);
  await answer.locator('.guidance > summary').click();
  await expect(answer.getByText('失敗時可能部分存檔。',{exact:true})).toBeVisible();
  await expect(answer.locator('.answer-point')).toBeHidden();
  await expect(answer).not.toContainText('專案有未納入或未解析的來源');
  await answer.locator('summary').filter({hasText:/^依據與送出/}).click();
  await expect(answer.locator('.answer-point')).toBeVisible();
  await expect(answer).not.toContainText(/專案有未納入或未解析的來源|可自行新增不含機密的說明文件/);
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
  const section = page.locator('.answer-section').filter({ has: page.getByRole('heading', { name: '做法', exact: true }) });
  await expect(section).toBeVisible({ timeout: 90000 });
  await expect(section.locator('ol > li:visible')).toHaveCount(3);
  await section.getByText('還有 2 項').click();
  await expect(section.locator('ol')).toHaveCount(2);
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
  await page.getByRole('button', { name: '詢問此功能', exact: true }).click();
  await expect(page.locator('#questionContext')).toContainText('Batch status');
  await expect(page.locator('.user-question')).toHaveCount(0);
  await expect(page.locator('.question-heading')).toHaveCount(0);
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
  await expect(page.locator('.question-scope')).toContainText('Batch status');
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
  await page.getByRole('button', { name: '詢問此功能', exact: true }).click();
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
  await expect(page.locator('.agent-answer .tiers')).toBeVisible();
  for (const path of ['service.py', 'test_service.py', 'README.md']) await expect(page.locator('.agent-answer .tiers')).toContainText(path);
  await expect(page.getByRole('heading', { name: '做法', exact: true })).toBeVisible();
  const additions = page.locator('.addition');
  await expect(additions.locator('.position-link code')).toHaveText(['docs/migration.md', 'service.py', 'format_status']);
  await expect(additions.first()).toContainText('從專案說明連到遷移指南。');
  await page.locator('.tier.must .more > summary').click();
  await expect(additions.locator('.shared-citation')).toBeVisible();
  await additions.locator('.claim-evidence summary').click();
  await expect(additions.locator('.evidence-preview')).toContainText('README.md · commit');
  await expect(page.locator('.agent-answer ol')).not.toContainText('docs/migration.md');
  await page.locator('.agent-answer .sent-list > summary').click();
  await expect(page.getByRole('heading', { name: '驗證方式', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('change-plan.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const cells = page.locator('.tier .position').first().locator(':scope > *');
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
  await page.getByRole('button', { name: '詢問此功能', exact: true }).click();
  await expect(page.locator('#questionContext')).toContainText('Batch status');
  await expect(page.locator('.user-question')).toHaveCount(0);
  let release; const waiting = new Promise(resolve => release = resolve); let asks = 0;
  await page.route('**/api/ask', async route => { asks++; await waiting; await route.continue(); });
  await page.locator('#questionInput').fill('這個功能的流程'); await page.locator('#questionInput').press('Enter');
  await page.getByRole('button', { name: '功能地圖', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#toggleDetail')).toBeEnabled();
  await expect(page.locator('#leaveButton')).toBeEnabled();
  await expect(page.locator('#folderButton')).toBeEnabled();
  await expect(page.locator('#indexButton')).toBeDisabled();
  await page.locator('#toggleStructure').click();
  release();
  await expect(page.locator('#answerNotification')).toBeVisible();
  await expect(page.locator('#mapPage')).toBeVisible();
  await expect(page.locator('#toggleStructure')).toHaveAttribute('aria-pressed', 'true');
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
  await page.locator('.agent-answer summary').filter({ hasText: /^依據與送出/ }).click();
  await expect(page.locator('.agent-answer .sent-list > p').getByRole('button', { name: 'service.py:1–2', exact: true })).toHaveCount(1);
  await expect(page.locator('.agent-answer .evidence-button')).toHaveCount(0);
  await expect(page.locator('.agent-answer .claim-evidence')).toHaveCount(1);
  await page.locator('.agent-answer .claim-evidence summary').click();
  await expect(page.locator('.agent-answer').getByRole('button', { name: '在詳情查看來源', exact: true })).toBeVisible();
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
    await route.fulfill({ json: { answer: { commit: project.commit, unread: [], summary: '問題已回答。', claims: [], risks: [], recommendations: [] },
      project, message_id: route.request().postDataJSON().message_id, model: 'synthetic-a', status: 'complete' } });
  });
  const input = page.locator('#questionInput');
  await input.fill('如何查詢狀態？');
  await input.press('Enter');
  try {
    await expect(page.locator('.pending-answer')).toContainText(action === 'map' ? '等待功能地圖完成' : '等待目前分析完成');
    await expect(page.locator('.question-work-hint')).toContainText('已有一題等待中');
    await expect(page.locator('.send-button')).toBeDisabled();
    queued = false;
    await expect(page.locator('.pending-answer')).toContainText('等待查證進度回報');
  } finally { release(); }
  await expect(page.locator('.answer-summary').last()).toContainText('問題已回答');
  await input.fill('立即追問');
  await input.press('Enter');
  await expect(page.locator('.answer-summary')).toHaveCount(2);
  await expect(page.locator('.pending-answer')).toHaveCount(0);
});

const service = { path: 'service.py', start: 1, end: 2 };
const candidate = { path: service.path, symbol: 'batch_status', classification: '可能修改', reason: '補上狀態。', evidence: [service] };

async function openChat(page, project, answer) {
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/ask', route => route.fulfill({ json: {
    status: 'complete', project, answer: { commit: project.commit, unread: [], ...answer },
    message_id: route.request().postDataJSON().message_id,
  } }));
  await page.goto('/');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('[data-screen=question]').click();
  await page.locator('#questionInput').fill('如何調整查詢？');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.answer-summary')).toHaveText(answer.summary);
}

test('T19 plan groups positions, opens anchors and returns to the same conversation position', async ({ page }, info) => {
  const project = await indexedProject(page);
  const method = project.nodes.find(node => node.name === 'batch_status' && node.type === 'Symbol');
  const caller = project.nodes.find(node => node.name === 'caller' && node.type === 'Symbol');
  project.edges = [{ type: 'CALLS', source: caller.id, target: method.id, status: 'Verified', path: caller.path, line: caller.line }];
  project.layers = { 'service.py': { side: '後端', layer: '流程' }, 'pipeline_0.py': { side: '後端', layer: '規則' } };
  const other = { path: 'pipeline_0.py', start: 1, end: 2 };
  await openChat(page, project, {
    unread: [], summary: '新增格式轉換，保留現有查詢。', candidates: [
      { ...candidate, path: other.path, symbol: 'process_0', evidence: [other] },
      { ...candidate, classification: '需要確認', reason: '確認查詢回傳值。' },
    ],
    additions: [{ path: 'format.py', reason: '集中處理格式。', anchors: [service] }],
    // Keep the plan scrollable even on a tall viewport with all receipts closed.
    recommendations: ['修改格式。', '執行測試。', Array.from({length:10}, (_,i) => '- 核對第 ' + i + ' 個呼叫端的格式與資料契約。').join('\n')], verification: ['核對回傳值。'], risks: ['舊用戶端。'], impact: ['查詢結果格式。'],
  });
  const answer = page.locator('.agent-answer');
  await expect(answer.locator(':scope > .answer-summary + .impact-heading + .impact-graph + .answer-section + .tiers + .plan-steps')).toBeVisible();
  await expect(answer.locator('.answer-section').first()).toHaveText('查詢結果格式。');
  await expect(answer.locator('.impact-graph .lay')).toHaveText(['流程', '規則']);
  await expect(answer.locator('.nd')).toHaveCount(3);
  for (const kind of ['maybe', 'confirm', 'new']) await expect(answer.locator('.nd.' + kind)).toHaveCount(1);
  await expect(answer.locator('.nd.new rect')).toHaveCSS('stroke-dasharray', '4px, 3px');
  await expect(answer.locator('.anchor')).toHaveCSS('stroke-dasharray', '4px, 3px');
  await expect(answer.locator('.tier h4')).toHaveText(['必須修改＋新增1', '可能修改1', '需要確認1']);
  await expect(answer.locator('.must .position-link')).toHaveText('format.py新增');
  await expect(answer.locator('.plan-steps h3')).toHaveText(['做法', '先決定']);
  const scroll = () => page.locator('#conversation').evaluate(el => el.scrollTop);
  const fits = () => page.evaluate(() => [document.documentElement, ...document.querySelectorAll('#questionPage,#conversation,.impact-graph')]
    .every(el => el.scrollWidth <= el.clientWidth + 1));
  for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size);
    await expect.poll(fits).toBe(true);
    await page.locator('#conversation').evaluate(el => el.scrollTop = 35);
    const top = await scroll();
    expect(top).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath('plan-' + size.width + '.png') });
    await answer.locator('.tier.maybe .position-link').click();
    await expect(page.locator('#detailTitle')).toHaveText('process_0');
    await expect.poll(fits).toBe(true);
    expect(await scroll()).toBe(top);
    await answer.locator('.nd.new').click();
    await expect(page.locator('#detailTitle')).toHaveText('batch_status');
    await answer.locator('.nd.maybe').press('Enter');
    await expect(page.locator('#detailTitle')).toHaveText('process_0');
    await expect(page.locator('.src pre')).toContainText('return 0');
    await page.screenshot({ path: info.outputPath('plan-detail-' + size.width + '.png') });
    await page.locator('#viewSource').click();
    await expect(page.locator('#sourcePath')).toHaveText(other.path);
    await page.locator('#closeReader').click();
    await expect(page.locator('#viewSource')).toBeFocused();
    expect(await scroll()).toBe(top);
    await page.keyboard.press('Escape');
    await answer.locator('.nd.maybe').press('Enter');
    await expect(page.locator('#detailTitle')).toHaveText('process_0');
    await page.keyboard.press('Escape');
    await expect(answer.locator('.nd.maybe')).toBeFocused();
    expect(await scroll()).toBe(top);
  }
});

test('T19 optional-only plan omits empty cards and columns', async ({ page }) => {
  await openChat(page, await indexedProject(page), { summary: '只需檢查狀態。', candidates: [candidate] });
  await expect(page.locator('.tier')).toHaveCount(1);
  await expect(page.locator('.tier.maybe')).toContainText(candidate.reason);
  await expect(page.locator('.impact-graph .nd')).toHaveCount(1);
  await expect(page.locator('.plan-steps,.agent-answer .answer-section,.addition')).toHaveCount(0);
});

test('T19 model markup in reasons and proposed paths stays inert', async ({ page }) => {
  const payload = '<img src=x onerror=window.unsafePlan=1>';
  await openChat(page, await indexedProject(page), { summary: '顯示路徑。',
    candidates: [{ ...candidate, reason: payload, classification: '必須修改' }],
    additions: [{ path: payload, anchors: [service], reason: '建議位置' }] });
  await expect(page.locator('.tier .position').first()).toContainText(payload);
  await expect(page.locator('.addition code')).toHaveText(payload);
  await expect(page.locator('.impact-graph .new title')).toContainText(payload);
  await expect(page.locator('.impact-graph .related').filter({ hasText: 'caller' })).toHaveCount(1);
  await expect(page.locator('.agent-answer img')).toHaveCount(0);
  expect(await page.evaluate(() => window.unsafePlan)).toBeUndefined();
});

test('T19 ordinary answer preserves evidence and links the collapsed disclosure list', async ({ page }) => {
  const project = await indexedProject(page);
  project.request_source_chars = 4000;
  await openChat(page, project, { summary: '查詢結果見 service.py。', claims: [{ text: '回傳固定狀態。', status: 'Verified', kind: 'code', evidence: [service] }],
    sent: { items: [{ kind: 'read', ...service }, { kind: 'search', path: 'service.py', line: 2 },
      { kind: 'metadata', tool: 'dependencies', calls: 2 }], chars: 1200, limit_reached: true } });
  const answer = page.locator('.agent-answer');
  await expect(answer.locator('.impact-graph')).toHaveCount(0);
  await expect(answer.locator('.claim-status')).toHaveText('依據 1');
  await expect(answer.locator('.points-status')).toContainText('已確認');
  await expect(answer.locator('.continue-reading')).toHaveCount(0);
  await expect(page.locator('.answer-next-questions')).toBeHidden();
  await answer.locator('.answer-summary').getByRole('button', { name: 'service.py' }).click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await page.keyboard.press('Escape');
  await answer.locator('.claim-evidence summary').click();
  await answer.getByText('在詳情查看來源').click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await page.keyboard.press('Escape');
  const sent = answer.locator('.sent-list');
  await expect(sent.locator('summary')).toContainText('讀取 3 項 · 1,200 字元');
  await expect(answer.locator('.limit-info')).toContainText('讀到上限');
  await expect(sent.locator('.usage i')).toHaveCSS('width', '24px');
  await expect(sent.locator('p').first()).toBeHidden();
  await sent.locator('summary').click();
  await expect(sent.locator(':scope > p')).toHaveText(['read · service.py:1–2', 'search · service.py:2', 'dependencies · 2 次']);
  await sent.getByText('service.py:2', { exact: true }).click();
  await expect(page.locator('.src pre i')).toHaveText('2');
  await expect(page.locator('#questionPage')).toBeVisible();
});

test('T19 progress shows only observed stages, locations and actual counts', async ({ page }, info) => {
  await indexedProject(page);
  await page.goto('/');
  await expect(page.locator('.send-button')).toBeEnabled();
  await page.locator('[data-screen=question]').click();
  let id, release;
  const gate = new Promise(resolve => release = resolve);
  const progress = { stage: 'model', latest: { kind: 'read', ...service }, chars: 1234, limit: 8000, ranges_read: 3, files_read: 2 };
  await page.route('**/api/ask', async route => {
    id = route.request().postDataJSON().message_id;
    await gate;
    await route.continue();
  });
  await page.route('**/api/conversation', route => route.fulfill({ json: { conversation: { messages: [{ id, progress }] } } }));
  await page.locator('#questionInput').fill('查詢哪些來源？');
  await page.locator('#questionInput').press('Enter');
  const pending = page.locator('.pending-answer');
  try {
    await expect(pending.locator('.phases span')).toHaveText(['讀取來源']);
    await expect(pending).toContainText('讀取 service.py 1–2');
    await expect(pending).toContainText('本題已讀取 2 份來源、3 段內容 · 1,234 / 8,000 字元');
    await expect(pending.locator('.answer-elapsed')).not.toHaveText('已用 0 秒');
    progress.stage = 'validation';
    progress.latest = { kind: 'search', path: 'README.md' };
    await expect(pending.locator('.phases span')).toHaveText(['讀取來源', '驗證引用']);
    await expect(pending).toContainText('搜尋 README.md');
    await expect(pending).not.toContainText('%');
    await page.screenshot({ path: info.outputPath('pending.png') });
    progress.stage = 'repair';
    await expect(pending.locator('.phases span')).toHaveText(['讀取來源', '驗證引用', '修正一次']);
  } finally { release(); }
  await expect(page.locator('.answer-summary')).toBeVisible();
});

test('T23 ordinary and planning answers retain every passage, with inline links and compact receipts', async ({ page }, info) => {
  const project = await indexedProject(page);
  const claims = [
    { text: '確認狀態／batch_status 回傳固定值。', status: 'Verified', evidence: [service] },
    { text: '驗證流程／process_0 可能影響呼叫端。', status: 'Inferred', evidence: [service, {path:'README.md',start:1,end:2}] },
    { text: '仍需確認部署順序。', status: 'Unresolved', evidence: [] },
  ];
  const general = {
    commit: project.commit, summary: '先確認批次查詢的回傳值，再調整狀態欄位。', claims,
    recommendations: ['先閱讀查詢入口。'], risks: ['舊版呼叫端可能不相容。'], verification: ['比對兩版回應。'],
    sent: {items:[{kind:'read', ...service}], chars:12345, limit_reached:true},
    unread: [{path:'test_service.py',reason:'未讀取測試內容。'}],
  };
  const plan = {
    ...general, summary:'調整查詢輸出，並保留原本的介面。', impact:['影響批次狀態查詢。'],
    candidates:[candidate, ...Array.from({length:4}, (_,i) => ({
      path:'pipeline_' + i + '.py', symbol:'process_' + i, reason:'調整第 ' + i + ' 階段的回傳格式。',
      classification:'必須修改', evidence:[{path:'pipeline_' + i + '.py', start:1, end:2}],
    }))],
    additions:[{path:'new_status.py', symbol:'format_status', reason:'集中處理顯示格式。', anchors:[service]}],
    recommendations:['定義欄位。','調整查詢。','更新呼叫端。','同步說明文件。'],
    risks:['是否保留欄位？','預設值為何？','欄位能否留空？'],
  };
  await page.route('**/api/ask', route => {
    const {question, message_id} = route.request().postDataJSON();
    return route.fulfill({json:{project, message_id, model:'synthetic-a',reasoning_effort:'low',
      status:'complete',answer:question.includes('修改') ? plan : general}});
  });
  await page.goto('/');
  await expect(page.locator('#mapButton')).toBeEnabled();
  await page.locator('[data-screen=question]').click();
  const input = page.locator('#questionInput');
  for (const [question, data, name] of [['有哪些風險？',general,'general'],['如何修改？',plan,'plan']]) {
    await input.fill(question);
    await input.press('Enter');
    const answer = page.locator('.agent-answer').last();
    await expect(answer.locator('.answer-summary')).toHaveText(data.summary);
    for (const size of [{width:1440,height:900},{width:390,height:844}]) {
      await page.setViewportSize(size);
      const box = await input.boundingBox(), send = await page.locator('.send-button').boundingBox();
      expect(send.x >= box.x && send.y >= box.y && send.x + send.width <= box.x + box.width &&
        send.y + send.height <= box.y + box.height).toBe(true);
      expect(await page.evaluate(() => [...document.querySelectorAll('html,#conversation,.agent-answer,.composer,.impact-graph')]
        .every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
      await answer.evaluate(el => el.scrollIntoView({block:'start'}));
      await page.screenshot({path:info.outputPath(name + size.width + '.png')});
    }
    await page.setViewportSize({width:1440,height:900});
    expect((await answer.textContent()).match(/上限/g)).toHaveLength(1);
    await expect(answer.locator('.limit-info')).toHaveText('讀到上限 · 還有 1 處未讀 ⓘ');
    await answer.locator('.limit-info').click();
    await expect(answer.locator('.unread button')).toHaveText('test_service.py');
    await answer.locator('.sent-list > summary').click();
    await expect(answer.locator('.answer-model')).toBeVisible();
    await expect(answer.locator('.version code')).toHaveAttribute('title',project.commit);
    if (data === general) {
      await expect(answer.locator('.claim-status')).toHaveText(['已確認 · 依據 1','推論 · 依據 2']);
      await answer.locator('.claim-status').last().click();
      await expect(answer.locator('.claim-sources .claim-evidence')).toHaveCount(2);
      await answer.locator('.symbol-link').filter({hasText:'process_0'}).click();
      await expect(page.locator('#detailTitle')).toHaveText('process_0');
      await page.keyboard.press('Escape');
      continue;
    }
    const passages = [plan.summary,...plan.claims.map(c => c.text),
      ...[...plan.candidates,...plan.additions].flatMap(item => [item.path,item.symbol,item.reason]),
      ...plan.recommendations,...plan.impact,...plan.risks,...plan.verification,...plan.unread.flatMap(item => [item.path,item.reason])];
    const content = await answer.textContent();
    for (const passage of passages) expect(content).toContain(passage);
    const card = answer.locator('.tier.must');
    await expect(card.locator('.position:visible')).toHaveCount(3);
    await card.getByText('還有 2 項').click();
    await expect(card.locator('.position:visible')).toHaveCount(5);
    await expect(answer.locator('.plan-steps .more > summary')).toHaveText(['還有 1 項','還有 1 項']);
  }
});

test('T24 only the latest answer can be continued, stopped and retried in place', async ({ page }) => {
  const project = await indexedProject(page);
  project.request_source_chars = 120000;
  const limited = { summary: '第二輪回答', sent: { items: [], chars: 50, rounds: 2, limit_reached: true } };
  await openChat(page, project, limited);
  const input = page.locator('#questionInput');
  await input.fill('補充另一題');
  const asked = page.waitForRequest('**/api/ask');
  await input.press('Enter');
  const id = (await asked).postDataJSON().message_id;
  const answers = page.locator('.agent-answer');
  await expect(answers.locator('.limit-info')).toHaveCount(2);
  await expect(answers.first().locator('.continue-reading')).toHaveCount(0);
  const latest = answers.last();
  const next = latest.getByRole('button', { name: '再讀一輪' });
  await expect(next).toHaveAttribute('title', '最多再送 120,000 字元');

  let stop, attempts = 0;
  const stopped = new Promise(resolve => stop = resolve);
  await page.route('**/api/stop', async route => {
    await route.fulfill({ json: { stopped: true } });
    stop();
  });
  await page.route('**/api/ask/continue', async route => {
    expect(route.request().postDataJSON().message_id).toBe(id);
    if (++attempts === 1) {
      await stopped;
      return route.fulfill({ status: 503, json: { error: '已停止，可重試' } });
    }
    const answer = { commit: project.commit, summary: '完整回答', sent: { items: [], chars: 85, rounds: 3, limit_reached: false } };
    return route.fulfill({ json: { project, answer, message_id: id, status: 'complete' } });
  });
  await next.click();
  const pending = latest.locator('.pending-answer');
  await expect(pending.locator('.answer-elapsed')).toBeVisible();
  await expect(page.locator('.question-work-hint')).toBeEmpty();
  await expect(latest.locator('.answer-summary')).toHaveText(limited.summary);
  await pending.getByRole('button', { name: '停止' }).click();
  await expect(latest.locator('.continue-error')).toContainText('繼續查證已停止，可重試');
  await expect(latest.locator('.answer-summary')).toHaveText(limited.summary);
  await latest.getByRole('button', { name: '重試', exact: true }).click();
  await expect(latest.locator('.answer-summary')).toHaveText('完整回答');
  await expect(latest.locator('.answer-summary')).toBeFocused();
  await expect(latest.locator('.sent-list summary')).toContainText('85 字元 · 共 3 輪');
  await expect(answers).toHaveCount(2);
  await expect(answers.locator('.continue-reading')).toHaveCount(0);
});

test('T25 incomplete automatic answer keeps its evidence, single status and retry', async ({ page }) => {
  const project = await indexedProject(page);
  await openChat(page, project, {
    summary: '批次尚待確認。', followups: [],
    claims: ['建議重試批次', '先核對資料'].map(text => ({ text, status: 'Inferred', evidence: [service] })),
    sent: { items: [], chars: 110000, limit_reached: true, incomplete_round: 2 },
  });
  const answer = page.locator('.agent-answer');
  await expect(answer.locator('.numbered .claim-status')).toHaveText(['依據 1', '依據 1']);
  await answer.locator('.sent-list > summary').click();
  await expect(answer.locator('.points-status')).toHaveText('所有重點皆為推論');
  await expect(page.locator('.answer-next-questions')).toBeHidden();
  await expect(answer.locator('.disclosure')).toContainText('第 2 輪未完成，可重試');
  await expect(answer.locator('.continue-reading')).toHaveText('重試');
});
