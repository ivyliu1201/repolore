import { test, expect } from './runtime.mjs';

// Existing rendering scenarios specify per-node answers. Adapt those explicit
// doubles to the additive batch transport; real batching is exercised by P01.
async function mockNodeExplanations(page, handler) {
  await page.route('**/api/explain', async route => {
    const body = route.request().postDataJSON();
    if (!body.nodes) return handler(route);
    const answers = [], errors = [];
    for (const node of body.nodes) {
      await handler({
        request: () => ({ postDataJSON: () => ({ ...body, node }) }),
        fulfill: async result => {
          if (result.status && result.status >= 400) errors.push({ node, error: result.json.error });
          else answers.push({ node, answer: { commit: body.commit, ...result.json.answer } });
        },
      });
    }
    await route.fulfill({ json: { answers, errors, pending: [] } });
  });
}

test('P01 real batch HTTP prepares all nodes with fewer requests and reuses saved explanations', async ({ page }, info) => {
  const batches = [], completed = new Set(), failures = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('response', async response => {
    if (!response.url().endsWith('/api/explain')) return;
    const body = response.request().postDataJSON();
    batches.push(body);
    const result = await response.json();
    for (const item of result.answers || []) completed.add(item.node);
    failures.push(...(result.errors || []).map(item => item.error));
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  expect([...completed].sort()).toEqual(project.nodes.map(node => node.id).sort());
  expect(batches.length).toBeLessThan(project.nodes.length);
  expect(batches.every(body => body.nodes.length <= 5 && body.commit === project.commit)).toBe(true);
  expect(failures).toEqual([]);
  await info.attach('batch-http-counts', { body: JSON.stringify({ nodes: project.nodes.length, requests: batches.length }), contentType: 'application/json' });
  const count = batches.length;
  await page.getByRole('button', { name: '查看 Batch status 說明', exact: true }).click();
  await expect(page.locator('#nodeExplanation')).toContainText('處理流程');
  expect(batches.length).toBe(count);
  await page.keyboard.press('Escape');
  await page.locator('#leaveButton').click();
  await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('#statusMessage')).toContainText(`${project.nodes.length} / ${project.nodes.length}`);
  expect(failures).toEqual([]);
});

test('P04 older workers continue using the single-node contract', async ({ page }) => {
  const project = await indexedProject(page);
  delete project.explanation_batch_size;
  const requests = [];
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/explain', route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (body.nodes) return route.fulfill({ status: 400, json: { error: 'Old worker only supports node' } });
    return route.fulfill({ json: { answer: { commit: body.commit, summary: '舊後端的完整說明。', evidence: [], risks: [] } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect(requests.map(body => body.node).sort()).toEqual(project.nodes.map(node => node.id).sort());
  await expect(page.locator('#statusLine')).not.toHaveClass(/error/);
  await expect(page.locator('#statusMessage')).toContainText(`${project.nodes.length} / ${project.nodes.length}`);
});

async function selectModel(page, model, effort = '預設') {
  await page.getByRole('button', { name: '模型與推理程度', exact: true }).click();
  await page.locator('#modelOptions').getByRole('menuitem', { name: model, exact: true }).click();
  await page.locator('#effortOptions').getByRole('menuitemradio', { name: effort, exact: true }).click();
}

test('E01 cascading selection commits atomically, cancels, and supports keyboard and narrow layouts', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await selectModel(page, '測試模型 A', '低');
  const trigger = page.locator('#modelSelect');
  await trigger.click();
  await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
  await expect(trigger).toHaveText('測試模型 A · 低 ▾');
  await expect(page.locator('#effortOptions').getByRole('menuitemradio')).toHaveText(['預設', '中', '高']);
  const panes = await page.locator('#modelMenu').evaluate(menu => {
    const a = menu.querySelector('.model-panel').getBoundingClientRect(), b = menu.querySelector('.effort-panel').getBoundingClientRect();
    return { sideBySide: b.left >= a.right - 1, left: menu.getBoundingClientRect().left, right: menu.getBoundingClientRect().right };
  });
  expect(panes.sideBySide).toBe(true); expect(panes.left).toBeGreaterThanOrEqual(0); expect(panes.right).toBeLessThanOrEqual(1440);
  await page.screenshot({ path: info.outputPath('reasoning-desktop.png') });
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveText('測試模型 A · 低 ▾'); await expect(trigger).toBeFocused();
  await trigger.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitemradio', { name: '低', exact: true })).toBeFocused();
  await page.keyboard.press('End'); await page.keyboard.press('Enter');
  await expect(trigger).toHaveText('測試模型 A · 高 ▾');
  await trigger.click(); await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
  await page.locator('#currentProject').click();
  await expect(page.locator('#modelMenu')).toBeHidden(); await expect(trigger).toHaveText('測試模型 A · 高 ▾');
  for (const width of [601, 600, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await trigger.click(); await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
    const rect = await page.locator('#modelMenu').boundingBox();
    expect(rect.x).toBeGreaterThanOrEqual(0); expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    if (width <= 600) {
      await expect(page.locator('#modelOptions')).toBeHidden();
      await page.getByRole('button', { name: '返回模型', exact: false }).click();
      await expect(page.locator('#modelOptions')).toBeVisible();
      await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
    }
    await page.screenshot({ path: info.outputPath('reasoning-' + width + '.png') });
    await page.keyboard.press('Escape');
  }
  await selectModel(page, '測試模型 B', '預設');
  await expect(trigger).toHaveText('測試模型 B · 預設 ▾');
});

test('E02 automatic explanations keep their initial model and effort throughout the batch', async ({ page }) => {
  const requests = []; let release;
  const first = new Promise(resolve => release = resolve);
  await mockNodeExplanations(page, async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (requests.length === 1) await first;
    await route.fulfill({ json: { answer: { commit: body.commit, summary: '批次固定設定', evidence: [], risks: [] } } });
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect.poll(() => requests.length).toBe(1);
  try { await selectModel(page, '測試模型 B', '高'); } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect(requests.length).toBeGreaterThan(1);
  expect(requests.every(r => r.model === requests[0].model && r.reasoning_effort === requests[0].reasoning_effort)).toBe(true);
  await expect(page.locator('#modelSelect')).toHaveText('測試模型 B · 高 ▾');
});

test('E03 missing model capabilities only offers default and unsent selection is not persisted', async ({ page }) => {
  await page.route('**/api/models', async route => {
    const response = await route.fetch(); const result = await response.json();
    for (const model of result.models) delete model.supported_reasoning_efforts;
    await route.fulfill({ json: result });
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const before = (await (await page.request.get('/api/conversation')).json()).conversation;
  await page.locator('#modelSelect').click();
  await page.getByRole('menuitem', { name: '測試模型 B', exact: true }).click();
  await expect(page.locator('#effortOptions').getByRole('menuitemradio')).toHaveCount(1);
  await page.getByRole('menuitemradio', { name: '預設', exact: true }).click();
  await expect(page.locator('#modelSelect')).toHaveText('測試模型 B · 預設 ▾');
  const after = (await (await page.request.get('/api/conversation')).json()).conversation;
  expect([after.model, after.reasoning_effort]).toEqual([before.model, before.reasoning_effort]);
  await page.reload();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect((await (await page.request.get('/api/conversation')).json()).conversation.model).toBe(before.model);
});

test('U01 prepares every explanation automatically and opens prepared content without another request', async ({ page }) => {
  const requests = []; let release;
  const first = new Promise(resolve => release = resolve);
  let active = 0, maximum = 0;
  await mockNodeExplanations(page, async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    maximum = Math.max(maximum, ++active);
    if (requests.length === 1) await first;
    await route.fulfill({ json: { answer: { commit: body.commit, summary: '已準備的節點說明。', evidence: [], risks: [] } } });
    active--;
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  try {
    await expect(page.locator('#projectCommit')).toHaveText(/[a-f0-9]{12}/, { timeout: 90000 });
    await expect.poll(() => requests.length).toBe(1);
    await expect(page.locator('#statusLine')).toHaveClass(/busy/);
    await expect(page.locator('#statusMessage')).toContainText('0 /');
  } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  expect(requests.map(r => r.node).sort()).toEqual(project.nodes.map(n => n.id).sort());
  expect(requests.every(r => r.commit === project.commit)).toBe(true);
  expect(maximum).toBe(1);
  await expect(page.locator('#statusMessage')).toContainText(`${requests.length} / ${requests.length}`);
  await page.getByRole('button', { name: '查看 Batch status 說明', exact: true }).click();
  await expect(page.locator('#nodeExplanation')).toContainText('已準備的節點說明。');
  expect(requests.length).toBe(project.nodes.length);
});

test('U01 partial failure keeps completed explanations and retries only missing nodes', async ({ page }) => {
  const requests = []; let failed;
  await mockNodeExplanations(page, route => {
    const body = route.request().postDataJSON(); requests.push(body.node);
    if (!failed) { failed = body.node; return route.fulfill({ status: 500, json: { error: 'Synthetic explanation failure' } }); }
    return route.fulfill({ json: { answer: { commit: body.commit, summary: '已準備的說明。', evidence: [], risks: [] } } });
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  expect(requests.length).toBe(project.nodes.length);
  await expect(page.locator('#statusLine')).toHaveClass(/error/);
  await expect(page.locator('#statusMessage')).toContainText('1 個未完成');
  const indexRequests = [];
  page.on('request', request => { if (request.url().endsWith('/api/index')) indexRequests.push(request); });
  await page.locator('#analysisDetails > summary').click();
  await page.getByRole('button', { name: '重試未完成說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  expect(requests.slice(project.nodes.length)).toEqual([failed]);
  expect(indexRequests).toHaveLength(0);
  await expect(page.locator('#statusLine')).not.toHaveClass(/error/);
});

async function indexedProject(page) {
  const headers = { 'X-PUA-Request': '1' };
  let { project } = await (await page.request.get('/api/project')).json();
  if (!project) ({ project } = await (await page.request.post('/api/select-folder', { data: {}, headers })).json());
  if (project.needs_index) ({ project } = await (await page.request.post('/api/index', { data: {}, headers })).json());
  return project;
}

for (const stage of ['index', 'explain', 'ask']) {
  for (const action of ['leave', 'select']) {
    test(`R13 ${action} remains available during ${stage} and discards delayed results`, async ({ page }) => {
      const project = await indexedProject(page), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      let blocked, release, calls = 0;
      const entered = new Promise(resolve => blocked = resolve);
      const gate = new Promise(resolve => release = resolve);
      if (stage === 'index') await page.route('**/api/project', route => route.fulfill({ json: { project: { ...project, needs_index: true } } }));
      if (stage !== 'explain') await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { summary: '已保存說明', evidence: [], risks: [] } } }));
      await page.route(`**/api/${stage}`, async route => {
        calls++; blocked(); await gate;
        await route.fulfill({ json: { project: { ...project, name: '不得顯示的舊結果' }, answers: [], errors: [], pending: [], answer: { summary: '過期回答', evidence: [], risks: [] } } }).catch(() => {});
      });
      await page.goto('/');
      if (stage === 'ask') {
        await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
        await page.getByRole('button', { name: '問答', exact: true }).click();
        await page.locator('#questionInput').fill('等待中的測試問題');
        await page.locator('#questionInput').press('Enter');
      }
      await entered;
      await expect(page.locator('#statusLine')).toHaveClass(/busy/);
      await expect(page.locator('#folderButton')).toBeEnabled();
      await expect(page.locator('#leaveButton')).toBeEnabled();
      // Keep the next project's load pending, so an old finally cannot unlock it.
      let newLoad, finishLoad;
      const nextEntered = new Promise(resolve => newLoad = resolve);
      const nextGate = new Promise(resolve => finishLoad = resolve);
      if (action === 'select') await page.route('**/api/conversation', async route => { newLoad(); await nextGate; await route.continue(); });
      await page.locator(action === 'leave' ? '#leaveButton' : '#folderButton').click();
      if (action === 'leave') await expect(page.locator('#emptyPage')).toBeVisible();
      else await nextEntered;
      release();
      await expect(page.locator('#currentProject')).not.toHaveText('不得顯示的舊結果');
      if (action === 'select') {
        await expect(page.locator('#statusLine')).toHaveClass(/busy/);
        await expect(page.locator('#folderButton')).toBeEnabled();
        await expect(page.locator('#questionInput')).toBeDisabled();
        await page.locator('#leaveButton').click();
        await expect(page.locator('#emptyPage')).toBeVisible();
        finishLoad();
      }
      await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
      await expect(page.locator('#statusMessage')).toHaveText('已返回專案選擇');
      expect(calls).toBe(1);
      expect(errors).toEqual([]);
    });
  }
}

test('U02 repeated feature introduction appears once before and after explanation loading', async ({ page }) => {
  const project = await indexedProject(page);
  const description = '後端提供區間收支累積趨勢：同月按日、跨月按月；亦計算年度逐月淨現金流與累積額。年度趨勢圖及查詢起日決定年份的畫面連動為文件支持，實作未確認。';
  const feature = project.nodes.find(n => n.type === 'Feature'); feature.description = description;
  let release, started = false;
  const waiting = new Promise(resolve => release = resolve);
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await mockNodeExplanations(page, async route => {
    const { node, commit } = route.request().postDataJSON();
    if (node === feature.id) { started = true; await waiting; }
    await route.fulfill({ json: { answer: { commit, summary: description + '\n\n## 處理流程\n保留不同的處理細節。', evidence: [], risks: ['仍待確認圖表連動。'] } } });
  });
  await page.goto('/');
  await expect.poll(() => started).toBe(true);
  await page.getByRole('button', { name: '查看 ' + feature.name + ' 說明', exact: true }).click();
  try {
    expect((await page.locator('#descriptionTab').innerText()).split(description).length - 1).toBe(1);
  } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('#technicalDetails > summary').click();
  expect((await page.locator('#descriptionTab').innerText()).split(description).length - 1).toBe(1);
  await expect(page.locator('#nodeExplanation')).toContainText('保留不同的處理細節。');
  await expect(page.locator('#nodeExplanation')).toContainText('仍待確認圖表連動。');
});

test('U03 dialog close and ask controls remain aligned for long titles at supported sizes', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  feature.name = '現金趨勢分析：跨月份收支累積與年度淨現金流查詢';
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { commit: project.commit, summary: feature.description, evidence: [], risks: [] } } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const plus = page.getByRole('button', { name: '查看 ' + feature.name + ' 說明', exact: true });
  for (const size of [{ width: 1366, height: 768 }, { width: 1600, height: 900 }, { width: 1780, height: 900 }, { width: 1100, height: 760 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size); await plus.click();
    const close = await page.locator('#closeDetail').boundingBox(), ask = await page.locator('#askNode').boundingBox();
    const title = await page.locator('#detailTitle').boundingBox(), dialog = await page.locator('#detailPanel').boundingBox();
    expect(close.x + close.width).toBeGreaterThan(ask.x + ask.width);
    expect(close.x + close.width).toBeLessThanOrEqual(dialog.x + dialog.width);
    expect(close.y - dialog.y).toBeLessThanOrEqual(25);
    expect(title.x + title.width).toBeLessThanOrEqual(close.x);
    expect(ask.y + ask.height).toBeLessThanOrEqual(dialog.y + dialog.height);
    expect(await page.locator('#askNode').evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('dialog-' + size.width + '.png') });
    await page.locator('#closeDetail').click(); await expect(plus).toBeFocused();
  }
  await plus.click(); await page.keyboard.press('Escape'); await expect(plus).toBeFocused();
  await plus.click(); await page.locator('#askNode').click();
  await expect(page.locator('#questionContext')).toContainText(feature.name);
  await expect(page.locator('.user-question')).toHaveCount(0);
});

test('U04 numbered recommendations render one continuous sequence and retain subitems', async ({ page }, info) => {
  await indexedProject(page);
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { summary: '已準備。', evidence: [], risks: [] } } }));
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
  await expect(section).toBeVisible();
  await expect(section.locator('ol')).toHaveCount(1);
  await expect(section.locator('ol > li')).toHaveText(['調整 service.py。保留錯誤處理。', '更新 test_service.py。', '更新 README.md。', '確認第一個入口。', '確認第二個入口。']);
  await expect(section.locator('ul > li')).toHaveText('保留錯誤處理。');
  await expect(section.locator('strong')).toHaveText('service.py');
  await expect(section.locator('code')).toHaveText('test_service.py');
  await page.screenshot({ path: info.outputPath('numbered-plan.png'), fullPage: true });
});

test('D01 D02 D05 D10 plus opens a wide dialog without losing the extended map or source position', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  let explanations = 0;
  page.on('request', request => { if (request.url().endsWith('/api/explain')) explanations++; });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('#detailPanel')).toBeHidden();
  expect(explanations).toBe(0);
  await expandGroups(page);
  await page.locator('#zoomScale').fill('125');
  const plus = page.getByRole('button', { name: '查看 batch_status 說明', exact: true });
  await plus.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => ({ y: scrollY, x: document.querySelector('#graphViewport').scrollLeft }));
  await plus.click();
  const dialog = page.getByRole('dialog', { name: 'batch_status', exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  expect((await dialog.boundingBox()).width).toBeGreaterThan(900);
  expect(await dialog.evaluate(n => n.contains(document.activeElement))).toBe(true);
  await expect(page.locator('#nodeExplanation')).toContainText('處理流程');
  await page.locator('#technicalDetails summary').click();
  await page.locator('.detail-body').evaluate(n => n.scrollTop = n.scrollHeight);
  const reading = await page.locator('.detail-body').evaluate(n => n.scrollTop);
  await page.locator('#viewSource').click();
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('#sourceCode .highlight')).toHaveAttribute('data-line', '1');
  await page.locator('#closeReader').click();
  await expect(dialog).toBeVisible();
  expect(await page.locator('.detail-body').evaluate(n => n.scrollTop)).toBe(reading);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(plus).toBeFocused();
  await expect(page.locator('#zoomValue')).toHaveText('125%');
  expect(await page.evaluate(() => ({ y: scrollY, x: document.querySelector('#graphViewport').scrollLeft }))).toEqual(before);
  expect(await page.locator('#graphViewport').evaluate(n => n.scrollHeight <= n.clientHeight + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath('extended-map.png'), fullPage: true });
});

test('D08 D12 D13 compact chat retains assistant, context, notifications and existing controls', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await page.getByRole('button', { name: '小助理', exact: true }).click();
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
  await expect(page.locator('#assistantStatus')).toHaveText('未讀');
  await page.getByRole('button', { name: '小助理', exact: true }).click();
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
  await expect(page.locator('#assistantStatus')).toHaveText('');
  await page.setViewportSize({ width: 390, height: 844 });
  const form = await page.locator('#questionForm').boundingBox();
  expect(form.y + form.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test.describe('R04 R19 actual window layout', () => {
  test.use({ viewport: null });
  test('chat stays beside navigation and wheel scrolling works after window resize', async ({ page }, info) => {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal', width: 1280, height: 720 } });
    await page.goto('/');
    if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
    await page.getByRole('button', { name: '問答', exact: true }).click();
    const nav = await page.locator('#mainNavigation').boundingBox();
    const chat = await page.locator('#questionPage').boundingBox();
    expect(chat.x - nav.x - nav.width).toBeLessThanOrEqual(16);
    const welcome = await page.locator('.question-welcome').boundingBox();
    expect(welcome.x - chat.x).toBeLessThanOrEqual(40);
    await page.locator('#questionInput').fill('請說明批次狀態的輸入、輸出與流程。\n'.repeat(30));
    await page.locator('#questionInput').press('Enter');
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
    for (const size of [{ width: 1280, height: 720 }, { width: 940, height: 540 }]) {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: size });
      await expect.poll(() => page.evaluate(() => innerWidth <= outerWidth && innerHeight < outerHeight)).toBe(true);
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      const form = await page.locator('#questionForm').boundingBox();
      expect(form.x + form.width).toBeLessThanOrEqual(viewport.width);
      expect(form.y + form.height).toBeLessThanOrEqual(viewport.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      const conversation = page.locator('#conversation');
      await conversation.hover();
      await page.mouse.wheel(0, -10000);
      await expect.poll(() => conversation.evaluate(n => n.scrollTop)).toBe(0);
      await page.mouse.wheel(0, 450);
      await expect.poll(() => conversation.evaluate(n => n.scrollTop)).toBeGreaterThan(100);
      await page.screenshot({ path: info.outputPath('actual-window-' + size.width + '.png') });
    }
  });
});

test.beforeEach(async ({ request }) => {
  // A page reload now restores history; independent journeys explicitly start a new conversation.
  const { project } = await (await request.get('/api/project')).json();
  if (project) {
    const response = await request.post('/api/conversation/new', { data: {}, headers: { 'X-PUA-Request': '1' } });
    expect(response.ok()).toBe(true);
  }
});

test('C-B07 C-B12 saved conversation survives reload and starting new keeps the project', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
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

test('C-B05 model changes apply to the next request while the current answer keeps its model', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('#modelSelect')).toBeVisible();
  await selectModel(page, '測試模型 A', '低');
  await page.getByRole('button', { name: '問答', exact: true }).click();
  const sent = []; let release;
  const first = new Promise(resolve => release = resolve);
  await page.route('**/api/ask', async route => {
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) await first;
    await route.continue();
  });
  await page.locator('#questionInput').fill('模型 A 的問題');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toBeVisible();
  try { await selectModel(page, '測試模型 B', '高'); } finally { release(); }
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  await expect(page.locator('.answer-model').last()).toHaveText('模型：synthetic-a · 推理：低');
  await page.locator('#questionInput').fill('模型 B 的問題');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  await expect(page.locator('.answer-model').last()).toHaveText('模型：synthetic-b · 推理：高');
  expect(sent.map(r => [r.model, r.reasoning_effort])).toEqual([['synthetic-a', 'low'], ['synthetic-b', 'high']]);
});

async function expandGroups(page) {
  const names = await page.locator('.relation-group').evaluateAll(ns => ns.map(n => n.getAttribute('aria-label')));
  for (const name of names) await page.getByRole('button', { name, exact: true }).click();
}

test('D06 D07 D10 direct feature expansion keeps evidence-backed edges and supplementary relations', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  const data = structuredClone(project), feature = data.nodes.find(n => n.name === 'Batch status');
  feature.evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const makeNode = (id, type, line = 20) => ({ id, type, name: id, path: 'service.py', line, end_line: line + 1, commit: data.commit, status: 'Verified' });
  const nodes = [makeNode('entry_with_a_long_but_readable_name', 'Symbol', 1), makeNode('handler', 'API'), makeNode('shared', 'DataModel'), makeNode('unrelated_same_file', 'Symbol'), makeNode('test_entry', 'Test'), makeNode('uncertain', 'Symbol'), makeNode('imported', 'File')];
  const [entry, handler, shared, unrelated, tester, uncertain, imported] = nodes;
  const file = data.nodes.find(n => n.type === 'File' && n.path === 'service.py');
  data.nodes = [...data.nodes.filter(n => n.type === 'Feature'), file, ...nodes];
  const edge = (source, target, type, extra = {}) => ({ source: source.id, target: target.id, type, status: 'Verified', path: 'service.py', line: 2, commit: data.commit, ...extra });
  const core = [edge(entry, shared, 'CALLS'), edge(handler, shared, 'WRITES'), edge(shared, entry, 'READS'), edge(entry, entry, 'CALLS'), edge(entry, handler, 'HANDLES')];
  const supplementary = [edge(tester, entry, 'CALLS'), edge(tester, entry, 'TESTS'), edge(file, imported, 'IMPORTS'), edge(uncertain, entry, 'CALLS', { status: 'Inferred' }), edge(entry, uncertain, 'READS', { line: null })];
  data.edges = [edge(handler, feature, 'IMPLEMENTS', { status: 'Inferred' }), ...core, ...supplementary, edge(shared, unrelated, 'CALLS')];
  await page.route('**/api/project', route => route.fulfill({ json: { project: data } }));
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { ...project.overview, summary: '已查證的測試來源。' } } }));
  await page.reload();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.graph-node.root')).toHaveCount(1);
  await expect(page.locator('.graph-node.feature')).toHaveCount(9);
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expandGroups(page);
  await expect(page.locator('.graph-node[data-node="shared"]')).toHaveCount(1);
  await expect(page.locator('.graph-node[data-node="unrelated_same_file"],.graph-node.test')).toHaveCount(0);
  const signatures = es => es.map(e => [e.source, e.target, e.type].join('|')).sort();
  const shown = await page.locator('.connections path[data-type]:not([data-type="navigation"])').evaluateAll(ns => ns.map(n => ({ ...n.dataset })));
  expect(signatures(shown)).toEqual(signatures(core));
  await page.locator('#supplementaryRelations summary').click();
  const extra = await page.locator('.supplementary-relation').evaluateAll(ns => ns.map(n => ({ ...n.dataset })));
  expect(signatures(extra)).toEqual(signatures(supplementary));
  await expect(page.locator('#supplementaryRelations')).toContainText('未查證');
  await expect(page.locator('#supplementaryRelations')).toContainText('缺少來源位置');
  await expect(page.locator('#supplementaryRelations').getByRole('button', { name: 'service.py:2–2', exact: true })).toHaveCount(4);
  const supplementaryNode = page.locator('#supplementaryRelations').getByRole('button', { name: 'test_entry', exact: true }).first();
  await supplementaryNode.click();
  await expect(page.getByRole('dialog', { name: 'test_entry', exact: true })).toBeVisible();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.keyboard.press('Escape');
  await expect(supplementaryNode).toBeFocused();
  await page.getByRole('button', { name: 'shared', exact: true }).first().click();
  expect(signatures(await page.locator('.connections path[data-type]:not([data-type="navigation"])').evaluateAll(ns => ns.map(n => ({ ...n.dataset }))))).toEqual(signatures(core));
  // SVG geometry is checked in screen coordinates against all non-endpoint cards and other labels.
  for (const size of [{ width: 1600, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    const collisions = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('.graph-node,.edge-label')].map(n => ({ ...n.dataset, box: n.getBoundingClientRect(), text: n.textContent }));
      const hits = [];
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].box, b = boxes[j].box;
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) hits.push('overlap ' + boxes[i].text + ' / ' + boxes[j].text);
      }
      for (const p of document.querySelectorAll('.connections path[data-type]')) {
        for (let d = 2; d < p.getTotalLength() - 2; d += 3) {
          const point = p.getPointAtLength(d).matrixTransform(p.getScreenCTM());
          for (const n of boxes) {
            if (n.node === p.dataset.source || n.node === p.dataset.target || n.edge === p.dataset.edge) continue;
            const b = n.box;
            if (point.x > b.left + 1 && point.x < b.right - 1 && point.y > b.top + 1 && point.y < b.bottom - 1) { hits.push(p.dataset.type + ' crosses ' + n.text); break; }
          }
        }
      }
      return [...new Set(hits)];
    });
    expect(collisions).toEqual([]);
    await page.screenshot({ path: info.outputPath('direct-relations-' + size.width + '.png'), fullPage: true });
  }
  expect((await (await page.request.get('/api/project')).json()).project.nodes).toEqual(project.nodes);
  expect((await (await page.request.get('/api/project')).json()).project.edges).toEqual(project.edges);
});

test('D03 D04 D11 long explanations keep flow, limits and exact source references readable', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  const evidence = { path: 'service.py', start: 1, end: 2 };
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: route.request().postDataJSON().node === project.nodes.find(n => n.type === 'File' && n.path === 'service.py').id ? { ...project.overview, summary: '既有檔案說明。', evidence: [], risks: [] } : { ...project.overview,
    summary: '**這個方法是什麼**\n取得固定批次狀態。\n\n**資料輸入**\n無輸入參數。\n\n**資料輸出**\n回傳 ready 字串。\n\n**處理流程**\n1. 進入方法。\n2. 回傳固定狀態，來源 `service.py:1–2`。\n3. 再確認（service.py:1-2）；未查證的 other/service.py:1-2 保留原文。\n\n' + '完整說明內容，不截斷來源與條件。'.repeat(120),
    evidence: [evidence, evidence], risks: ['未確認外部服務；此限制必須直接可見。'] } } }));
  await page.reload();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click(); await expandGroups(page);
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('#nodeExplanation').getByRole('heading', { name: '處理流程', exact: true })).toBeVisible();
  await expect(page.locator('#nodeExplanation details')).toHaveCount(0);
  await expect(page.locator('#nodeExplanation')).toContainText('完整說明內容，不截斷來源與條件。'.repeat(120));
  await expect(page.locator('#detailContext')).toContainText('Batch status');
  await expect(page.locator('#nodeExplanation').getByRole('button', { name: 'service.py:1–2', exact: true })).toHaveCount(2);
  await expect(page.locator('#sourcePairingNotice')).toBeHidden();
  await expect(page.locator('#nodeExplanation')).toContainText('other/service.py:1-2');
  await page.locator('.detail-body').evaluate(n => n.scrollTop = n.scrollHeight);
  await expect(page.locator('#nodeExplanation')).toContainText('未確認外部服務');
  expect(await page.locator('#nodeExplanation').evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('long-explanation.png') });
  await page.keyboard.press('Escape');
  // Earlier cached prose may lack structured sections; it must remain readable without invented fields.
  await page.getByRole('button', { name: '查看 service.py 說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('#nodeExplanation')).toHaveText('既有檔案說明。');
  await expect(page.locator('#nodeExplanation')).not.toContainText('資料輸入');
  await expect(page.locator('#sourcePairingNotice')).toBeVisible();
  await expect(page.locator('#sourcePairingNotice')).toContainText('尚未逐步對應來源');
});

test('UX01 compact first viewport and meaningful overview edges', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(768);
  const graph = await page.locator('#graphViewport').boundingBox();
  expect(graph.height).toBeGreaterThan(380);
  expect(await page.locator('#graphViewport').evaluate(n => n.scrollHeight <= n.clientHeight + 1)).toBe(true);
  await expect(page.locator('.edge-label').filter({ hasText: /^功能$/ })).toHaveCount(0);
  expect(parseInt(await page.locator('#zoomValue').textContent())).toBeGreaterThanOrEqual(90);
});

test('UX02 UX03 dense relationships collapse and preserve readable nodes', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.graph-node.method')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '展開 方法，8 個節點', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '展開 方法，8 個節點', exact: true }).click();
  await expect(page.locator('.graph-node.method')).toHaveCount(8);
  expect(parseInt(await page.locator('#zoomValue').textContent())).toBeGreaterThanOrEqual(90);
  await page.getByRole('button', { name: 'batch_status', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await expect(page.locator('#detailPanel')).toBeVisible();
  expect(await page.locator('.graph-node.dimmed').count()).toBeGreaterThan(0);
  const selectedBox = await page.getByRole('button', { name: 'batch_status', exact: true }).boundingBox();
  const graphBox = await page.locator('#graphViewport').boundingBox();
  expect(selectedBox.x).toBeGreaterThanOrEqual(graphBox.x);
  expect(selectedBox.x + selectedBox.width).toBeLessThanOrEqual(graphBox.x + graphBox.width);
  const position = await page.locator('#graphViewport').evaluate(n => [n.scrollLeft, n.scrollTop]);
  const zoom = await page.locator('#zoomValue').textContent();
  await page.locator('#closeDetail').click();
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('.graph-node.method')).toHaveCount(8);
  await expect(page.locator('#zoomValue')).toHaveText(zoom);
  expect(await page.locator('#graphViewport').evaluate(n => [n.scrollLeft, n.scrollTop])).toEqual(position);
});

test('UX05 contextual questions and shared floating assistant', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('#questionContext')).toContainText('Batch status');
  await expect(page.locator('.suggested-question')).toHaveCount(3);
  await page.locator('.suggested-question').first().click();
  await expect(page.locator('#questionInput')).toHaveValue(/Batch status/);
  await expect(page.locator('.user-question')).toHaveCount(0);
  expect((await page.locator('#questionForm').boundingBox()).y).toBeGreaterThan(650);
  await page.getByRole('button', { name: '功能地圖', exact: true }).click();
  await expect(page.locator('#assistantButton')).toBeVisible();
});

test('T02 R03 two pages, integrated overview and evidence-backed badges', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#projectCommit')).toHaveText(/[a-f0-9]{12}/, { timeout: 90000 });
  await expect(page.locator('#mainNavigation [data-screen]')).toHaveText(['功能地圖', '問答']);
  await expect(page.locator('#mapPage')).toBeVisible();
  await expect(page.locator('#mapPage .project-description')).toContainText('Batch status');
  await expect(page.locator('#techStack .tech-badge')).toContainText(['Python']);
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await expect(page.locator('#overviewPage')).toHaveCount(0);
  const { project } = await (await page.request.get('/api/project')).json();
  project.overview.claims = [{ text: '技術棧／前端：Vue 3、TypeScript、Vite；文件指定部署於 Cloudflare Pages。', status: 'Verified', evidence: [{ path: 'README.md', start: 1, end: 2 }] }];
  project.coverage.excluded.push({ path: 'frontend/App.vue', reason: '受控排除情境' });
  await page.route('**/api/project', route => route.fulfill({ json: { project } })); await page.reload();
  await expect(page.locator('#techStack .badge-name')).toHaveText(['Vue 3', 'TypeScript', 'Vite', 'Cloudflare Pages']);
  await expect(page.locator('#techStack .badge-category')).toHaveText(['前端', '前端', '前端', '前端']);
  await expect(page.locator('#coverageNotice')).toContainText('部分程式未納入分析');
  await expect(page.locator('#coverageNotice')).toBeVisible();
  // A long real-shape claim must remain one row until explicitly expanded.
  project.overview.claims.push({ text: '技術棧／後端：Python、Java、Spring Boot、FastAPI、PostgreSQL、SQLite、Docker。', status: 'Verified', evidence: [{ path: 'README.md', start: 1, end: 2 }] });
  project.overview.claims.push({ text: '技術棧／儲存與執行環境：Firebase Authentication、Supabase、Cloudflare Workers、Node.js、Wrangler。', status: 'Verified', evidence: [{ path: 'README.md', start: 1, end: 2 }] });
  await page.setViewportSize({ width: 1366, height: 768 }); await page.reload();
  const compact = await page.locator('#techStack').boundingBox();
  expect(compact.height).toBeLessThanOrEqual(30);
  const area = await page.locator('#graphViewport').boundingBox();
  await page.locator('#toggleOverview').click();
  await expect(page.locator('#toggleOverview')).toHaveAttribute('aria-expanded', 'true');
  expect((await page.locator('#techStack').boundingBox()).height).toBeGreaterThan(compact.height);
  expect((await page.locator('#graphViewport').boundingBox()).height).toBeCloseTo(area.height, 0);
  await expect(page.locator('#techStack .badge-name').last()).toBeVisible();
  await page.locator('#toggleOverview').click();
  expect((await page.locator('#techStack').boundingBox()).height).toBeLessThanOrEqual(30);
});

test('S01 S02 S03 S04 progressive graph and explanation dialog', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  const features = project.nodes.filter(n => n.type === 'Feature');
  expect(features).toHaveLength(9);
  await expect(page.locator('.graph-node.feature')).toHaveCount(9);
  expect((await page.locator('.graph-node.feature').evaluateAll(nodes => nodes.map(n => n.dataset.node))).sort()).toEqual(features.map(n => n.id).sort());
  await expect(page.locator('#graphPager')).toHaveCount(0);
  await expect(page.locator('.edge-label')).toHaveCount(0);
  await expect(page.locator('.graph-node.file,.graph-node.method')).toHaveCount(0);
  await expect(page.locator('#detailPanel')).toBeHidden();
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expandGroups(page);
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('#breadcrumbs')).toHaveText('專案總覽/Batch status');
  await expect(page.locator('.graph-node.file')).toHaveCount(8);
  await expect(page.locator('.graph-node.method')).toHaveCount(9);
  await expect(page.locator('.graph-node.test')).toHaveCount(0);
  await expect(page.locator('.edge-label').filter({ hasText: '呼叫' })).toHaveCount(2);
  await expect(page.locator('.edge-label').filter({ hasText: '依賴／匯入' })).toHaveCount(0);
  await expect(page.locator('.edge-label')).toHaveCount(2);
  const visibleIds = await page.locator('.graph-node').evaluateAll(ns => ns.map(n => n.dataset.node));
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  const method = page.getByRole('dialog', { name: 'batch_status', exact: true });
  await expect(method).toBeVisible();
  expect(await method.evaluate(n => n.contains(document.activeElement))).toBe(true);
  await expect(page.locator('#breadcrumbs')).toHaveText('專案總覽/Batch status/batch_status');
  expect(await page.locator('.graph-node').evaluateAll(ns => ns.map(n => n.dataset.node))).toEqual(expect.arrayContaining(visibleIds));
  await expect(page.locator('.graph-node.file')).toHaveCount(8);
  await expect(page.locator('.graph-node.method')).toHaveCount(9);
  await expect(page.locator('.graph-node.test')).toHaveCount(0);
  for (const heading of ['這個方法是什麼', '資料輸入', '資料輸出', '處理流程']) await expect(method.locator('#nodeExplanation')).toContainText(heading);
  await expect(method.locator('#technicalDetails')).not.toHaveAttribute('open', '');
  await page.screenshot({ path: info.outputPath('method.png'), fullPage: true });
  await method.locator('#technicalDetails summary').click();
  await method.locator('#viewSource').click();
  await expect(page.locator('#sourceCode .highlight')).toHaveAttribute('data-line', '1');
  await page.locator('#closeReader').click();
  await expect(method).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '查看 caller 說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.locator('#technicalDetails summary').click();
  await page.locator('#viewSource').click();
  await expect(page.locator('#sourceCode .highlight')).toHaveAttribute('data-line', String(project.nodes.find(n => n.name === 'caller').line));
  await page.locator('#closeReader').click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(method).toBeHidden();
  await expect(page.getByRole('button', { name: '查看 batch_status 說明', exact: true })).toBeFocused();
  await page.locator('#breadcrumbs button').last().click();
  await expect(page.locator('#breadcrumbs')).toHaveText('專案總覽/Batch status');
  await page.locator('#breadcrumbs button').last().click();
  await expect(page.locator('.graph-node.feature')).toHaveCount(9);
  await expect(page.locator('#detailPanel')).toBeHidden();
});

test('S03 changing selection during automatic explanation preserves the current details', async ({ page }) => {
  const project = await indexedProject(page), selected = project.nodes.find(n => n.name === 'batch_status');
  let release, started = false; const waiting = new Promise(resolve => release = resolve);
  await mockNodeExplanations(page, async route => {
    const body = route.request().postDataJSON();
    if (body.node === selected.id) { started = true; await waiting; await route.fulfill({ status: 500, json: { error: 'Previous node failed' } }); }
    else await route.fulfill({ json: { answer: { ...project.overview, summary: '已完成的其他節點說明。' } } });
  });
  await page.goto('/');
  await expect.poll(() => started).toBe(true);
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expandGroups(page);
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await expect(page.locator('#statusLine')).toHaveClass(/busy/);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '查看 service.py 說明', exact: true }).click();
  release();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('#detailTitle')).toHaveText('service.py');
  await expect(page.locator('#nodeExplanation')).toContainText('已完成的其他節點說明。');
  await expect(page.locator('#nodeExplanation')).not.toContainText('說明尚未完成，可重試或查看來源');
});

test('S04 narrow dialog stays reachable and graph can be dragged', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expandGroups(page);
  const graph = page.locator('#graphViewport');
  const toolbar = await page.locator('.map-actions').boundingBox(), heading = await page.locator('.canvas-heading').boundingBox();
  expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(heading.y);
  await page.locator('#zoomScale').fill('125');
  await graph.scrollIntoViewIfNeeded();
  await graph.evaluate(n => n.scrollTo(0, 0));
  await page.evaluate(() => scrollTo(0, document.querySelector('#graphViewport').getBoundingClientRect().top + scrollY - 80));
  const box = await graph.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 140); await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y + 40, { steps: 5 }); await page.mouse.up();
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(50);
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  const inspector = await page.locator('#detailPanel').boundingBox();
  expect(inspector.y).toBeGreaterThanOrEqual(0);
  expect(inspector.y + inspector.height).toBeLessThanOrEqual(845);
  await page.locator('#closeDetail').click();
  await expect(page.locator('#detailPanel')).toBeHidden();
  const selected = await page.getByRole('button', { name: 'batch_status', exact: true }).boundingBox();
  expect(selected.y).toBeGreaterThanOrEqual(0);
  expect(selected.y + selected.height).toBeLessThanOrEqual(845);
});

test('U01 S06 S07 S09 collapsible overview, left navigation and zoom scale', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('#toggleOverview')).toHaveText('');
  await expect(page.locator('#toggleOverview svg')).toBeVisible();
  await expect(page.locator('#mapTitle,#mapScope')).toHaveCount(0);
  await page.locator('#toggleOverview').click();
  await expect(page.locator('#overviewContent')).toBeVisible();
  await expect(page.locator('#toggleOverview')).toHaveAttribute('aria-expanded', 'true');
  await page.locator('#toggleOverview').click();
  await expect(page.locator('#overviewContent')).toBeVisible();
  expect(await page.locator('.project-overview').evaluate(n => getComputedStyle(n).overflowY)).toBe('visible');
  const nav = await page.locator('#mainNavigation').boundingBox(), content = await page.locator('#appLayout').boundingBox();
  expect(nav.x + nav.width).toBeLessThanOrEqual(content.x + 1);
  const before = (await page.locator('#graphViewport').boundingBox()).width;
  await page.locator('#toggleNavigation').click();
  expect((await page.locator('#graphViewport').boundingBox()).width).toBeLessThan(before);
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await expect(page.locator('#questionPage')).toBeVisible();
  await page.getByRole('button', { name: '功能地圖', exact: true }).click();
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expandGroups(page);
  await page.locator('#fitMap').click();
  const area = await page.locator('#graphViewport').boundingBox();
  const nodes = await page.locator('.graph-node').evaluateAll(ns => ns.map(n => { const r=n.getBoundingClientRect(); return { x:r.x, y:r.y, right:r.right, bottom:r.bottom }; }));
  expect(parseInt(await page.locator('#zoomValue').textContent())).toBe(100);
  for (const n of nodes) expect(n.right - n.x).toBeGreaterThanOrEqual(180);
  expect(area.height).toBeGreaterThan(300);
  const slider = page.getByRole('slider', { name: '圖譜縮放比例' });
  await slider.fill('125');
  await expect(page.locator('#zoomValue')).toHaveText('125%');
  await expect(slider).toHaveValue('125');
});

test('U02 S08 grouped core relations preserve all supplementary evidence', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.connections path[data-type="CALLS"]')).toHaveCount(0);
  await expandGroups(page);
  await expect(page.locator('.group-heading')).toHaveText(['實作檔案 · 8', '方法 · 8', '直接關係 · 1']);
  await expect(page.locator('.edge-label[data-type="CALLS"]')).toHaveCount(2);
  await expect(page.locator('.edge-label[data-type="TESTS"],.edge-label[data-type="IMPORTS"],.edge-label[data-type="CONTAINS"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'batch_status', exact: true }).click();
  await expect(page.locator('.edge-label.selected-edge[data-type="CALLS"]')).toHaveCount(1);
  await page.locator('#supplementaryRelations summary').click();
  await expect(page.locator('.supplementary-relation[data-type="TESTS"]')).toHaveCount(1);
  await expect(page.locator('.supplementary-relation[data-type="IMPORTS"]')).toHaveCount(2);
  await page.locator('#breadcrumbs').getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.edge-label[data-type="CALLS"]')).toHaveCount(2);
  await expect(page.locator('#detailPanel')).toBeHidden();
});

test('T04 R14 R15 R19 immediate keyboard submission and growing composer', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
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
  await expect(page.locator('.agent-answer')).toContainText('正在分析');
  await expect(input).toHaveValue('');
  release();
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
});

test('T05 R16 visible change plan with code tests and documentation', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '問答', exact: true }).click();
  await page.locator('#questionInput').fill('新增狀態欄位'); await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.agent-answer')).toContainText('可行性與建議方向');
  await expect(page.locator('.agent-answer table')).toBeVisible();
  for (const path of ['service.py', 'test_service.py', 'README.md']) await expect(page.locator('.agent-answer table')).toContainText(path);
  await expect(page.getByRole('heading', { name: '實作順序', exact: true })).toBeVisible();
  await expect(page.locator('.agent-answer ol')).toContainText('建議新增 docs/migration.md');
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
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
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

test('T07 R05 R10 R11 R12 R13 source, cache, cancellation and timing regression', async ({ page }, info) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: '分類圖表', exact: true }).click();
  await expect(page.locator('#featureDescription')).toContainText('文件支持，實作未確認');
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('.graph-node.file')).toHaveCount(1);
  await expect(page.locator('.graph-node.method')).toHaveCount(0);
  await expect(page.locator('.connections .inferred')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '查看 README.md 說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.locator('#technicalDetails summary').click();
  await page.getByRole('button', { name: '查看來源', exact: true }).click();
  await expect(page.locator('#documentContent h1')).toHaveText('批次查詢說明');
  while (await page.locator('#nextSource').isVisible()) {
    await page.locator('#nextSource').click(); await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  }
  await expect(page.locator('#documentContent')).toContainText('最後一段文件。');
  expect(await page.evaluate(() => window.unsafeDocument)).toBeUndefined();
  expect(await page.locator('#documentContent').evaluate(n => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('document.png'), fullPage: true });
  await page.locator('#closeReader').click();
  await expect(page.getByRole('dialog', { name: 'README.md' })).toBeVisible();
  await expect(page.locator('#technicalDetails')).toHaveAttribute('open', '');
  await page.keyboard.press('Escape');
  const commit = await page.locator('#projectCommit').textContent();
  await page.locator('#leaveButton').click();
  await expect(page.getByRole('heading', { name: '尚未選擇專案', exact: true })).toBeVisible();
  let indexes = 0; page.on('request', request => { if (request.url().endsWith('/api/index')) indexes++; });
  await page.locator('#folderButton').click();
  await expect(page.locator('#projectCommit')).toHaveText(commit);
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  expect(indexes).toBe(0); await expect(page.locator('.agent-answer')).toHaveCount(0);
  await page.locator('#analysisDetails summary').first().click();
  await page.locator('#indexButton').click(); await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect(indexes).toBe(1); await expect(page.locator('.graph-node.feature')).toHaveCount(9);
  await page.route('**/api/select-folder', route => route.fulfill({ json: { cancelled: true } }));
  await page.locator('#folderButton').click(); await expect(page.locator('#projectCommit')).toHaveText(commit);
  await page.unroute('**/api/select-folder');
  await page.route('**/api/select-folder', route => route.fulfill({ status: 400, json: { error: '無有效 Git commit' } }));
  await page.locator('#folderButton').click(); await expect(page.locator('#projectCommit')).toHaveText(commit);
  await expect(page.locator('#statusLine')).toHaveClass(/error/); expect(errors).toEqual([]);
});

test('T07 R14 R15 R19 composition, duplicate prevention, retry and reading position', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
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
  await page.getByRole('button', { name: '重試回答' }).dblclick();
  await expect(page.locator('.agent-answer')).toContainText('Batch status returns ready.');
  expect(asks).toBe(2); await expect(page.locator('.user-question')).toHaveCount(1);
  await page.locator('.agent-answer summary').click();
  await expect(page.locator('.agent-answer').getByRole('button', { name: 'service.py:1–2', exact: true })).toHaveCount(1);
  for (let i = 0; i < 4; i++) {
    await input.fill('請繼續說明批次狀態 ' + i); await input.press('Enter');
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  }
  let release; const waiting = new Promise(resolve => release = resolve);
  await page.unroute('**/api/ask');
  await page.route('**/api/ask', async route => { await waiting; await route.continue(); });
  await input.fill('閱讀舊訊息時回覆'); await input.press('Enter');
  await page.locator('#conversation').evaluate(n => n.scrollTop = 0);
  release(); await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  expect(await page.locator('#conversation').evaluate(n => n.scrollTop)).toBe(0);
  await input.fill('長輸入\n'.repeat(40));
  expect(await input.evaluate(n => n.scrollHeight > n.clientHeight)).toBe(true);
  expect((await input.boundingBox()).y + (await input.boundingBox()).height).toBeLessThan(page.viewportSize().height);
  await page.screenshot({ path: info.outputPath('chat.png'), fullPage: true });
  await input.fill('短'); expect((await input.boundingBox()).height).toBeLessThanOrEqual(48);
});

test('T07 R01 R02 dense maps, relations and responsive geometry', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  const assertGeometry = async () => {
    const boxes = await page.locator('.graph-node,.edge-label').evaluateAll(nodes => nodes.map(n => {
      const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, name: n.textContent };
    }));
    for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
      const x = boxes[a], y = boxes[b];
      expect(x.right <= y.x || y.right <= x.x || x.bottom <= y.y || y.bottom <= x.y, x.name + ' overlaps ' + y.name).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  };
  for (const count of [0, 1, 9, 25]) {
    const data = structuredClone(project), feature = data.nodes.find(n => n.type === 'Feature');
    data.nodes = data.nodes.filter(n => n.type !== 'Feature');
    for (let i = 0; i < count; i++) data.nodes.push({ ...feature, id: 'dense-' + i, name: '長名稱功能資料處理與彙整 ' + i });
    await page.route('**/api/project', route => route.fulfill({ json: { project: data } }));
    await page.reload(); await expect(page.locator('.graph-node.feature')).toHaveCount(count);
    for (const size of [{ width: 1366, height: 768 }, { width: 1780, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size); await page.locator('#fitMap').click(); await assertGeometry();
      expect(parseInt(await page.locator('#zoomValue').textContent())).toBeGreaterThanOrEqual(90);
      expect(parseInt(await page.locator('#zoomValue').textContent())).toBeLessThanOrEqual(100);
      await page.screenshot({ path: info.outputPath(`map-${count}-${size.width}.png`), fullPage: true });
      if (count) { await page.locator('#zoomIn').click(); await assertGeometry(); }
    }
    await page.unroute('**/api/project');
  }
  await page.setViewportSize({ width: 1440, height: 960 }); await page.reload();
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expandGroups(page);
  const feature = project.nodes.find(n => n.name === 'Batch status');
  const seeds = project.edges.filter(e => e.type === 'IMPLEMENTS' && e.target === feature.id).map(e => e.source);
  const calls = project.edges.filter(e => e.type === 'CALLS' && e.status === 'Verified' && e.path && e.line &&
    (seeds.includes(e.source) || seeds.includes(e.target)) && !project.nodes.some(n => n.type === 'Test' && [e.source, e.target].includes(n.id)));
  await expect(page.locator('.connections path[data-type="CALLS"]')).toHaveCount(calls.length);
  await expect(page.locator('.connections path[data-type="navigation"]')).toHaveCount(25);
  for (const edge of calls) {
    const found = await page.locator('.connections path[data-source]').evaluateAll((paths, edge) => paths.some(p => p.dataset.source === edge.source && p.dataset.target === edge.target && p.dataset.type === edge.type && p.hasAttribute('marker-end')), edge);
    expect(found).toBe(true);
  }
  await assertGeometry(); await page.screenshot({ path: info.outputPath('relations.png'), fullPage: true });
  await page.getByRole('button', { name: 'caller', exact: true }).click();
  await expect(page.locator('.edge-label.selected-edge').filter({ hasText: '呼叫' })).toHaveCount(2); await assertGeometry();
  await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('.edge-label[data-type="IMPLEMENTS"],.edge-label[data-type="CONTAINS"]')).toHaveCount(0);
  await assertGeometry();
  for (const size of [{ width: 1100, height: 760 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size); await assertGeometry();
    await expect(page.locator('#detailTitle')).toHaveText('batch_status');
    const dialog = await page.locator('#detailPanel').boundingBox();
    expect(dialog.x).toBeGreaterThanOrEqual(0); expect(dialog.x + dialog.width).toBeLessThanOrEqual(size.width);
    await page.screenshot({ path: info.outputPath(`dialog-${size.width}.png`), fullPage: true });
  }
});

test('B04 B05 negotiated preparation permits questions and source reading between turns', async ({ page }) => {
  const project = await indexedProject(page);
  project.preparation_version = 1;
  const nodes = ['Feature', 'Symbol', 'File'].map(type => project.nodes.find(n => n.path === 'service.py' && n.type === type));
  project.nodes = nodes;
  const answer = id => ({ node: id, answer: { commit: project.commit, summary: '已驗證的節點用途與流程。', evidence: [{ path: 'service.py', start: 1, end: 2 }], risks: [] } });
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  let releasePreparation, releaseQuestion, turns = 0, asking = false;
  const preparationGate = new Promise(resolve => releasePreparation = resolve);
  const questionGate = new Promise(resolve => releaseQuestion = resolve);
  await page.route('**/api/prepare', async route => {
    const request = route.request().postDataJSON();
    if (request.cached_only) return route.fulfill({ json: { answers: [answer(nodes[0].id)], errors: [], pending: nodes.slice(1).map(n => n.id) } });
    turns++;
    expect(asking).toBe(false);
    if (turns === 1) await preparationGate;
    const node = nodes[turns];
    await route.fulfill({ json: { answers: [answer(node.id)], errors: [], attempted: [node.id], pending: turns === 1 ? [nodes[2].id] : [] } });
  });
  await page.route('**/api/ask', async route => {
    asking = true;
    await preparationGate; await questionGate;
    asking = false;
    await route.fulfill({ json: { answer: { commit: project.commit, summary: '前景問題已優先回答。', claims: [], risks: [], recommendations: [] }, project,
      message_id: route.request().postDataJSON().message_id, model: 'synthetic-a', status: 'complete' } });
  });
  await page.goto('/');
  await expect.poll(() => turns).toBe(1);
  await page.getByRole('button', { name: '查看 ' + nodes[0].name + ' 說明', exact: true }).click();
  await expect(page.locator('#nodeExplanation')).toContainText('已驗證的節點用途');
  await page.locator('#flowList .evidence-button').first().click();
  await expect(page.locator('#sourceCode')).toContainText('batch_status');
  await expect(page.locator('#sourceCommit')).toHaveAttribute('title', project.commit);
  await page.locator('#closeReader').click();
  await page.keyboard.press('Escape');
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('#questionInput')).toBeEnabled();
  await page.locator('#questionInput').fill('準備中仍可詢問嗎？');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toContainText('等待目前');
  await expect.poll(() => asking).toBe(true);
  releasePreparation();
  await expect(page.locator('.pending-answer')).toContainText('正在分析');
  expect(turns).toBe(1);
  releaseQuestion();
  await expect(page.locator('.answer-summary').last()).toContainText('前景問題已優先回答');
  await expect(page.locator('#cacheState')).toContainText('3 / 3 · 已完成');
  expect(turns).toBe(2);
  await page.locator('#questionInput').fill('已完成說明仍保持完成嗎？');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  await expect(page.locator('#cacheState')).toContainText('3 / 3 · 已完成');
});

for (const persistent of [false, true]) test(`B03 preparation retries invalid nodes once (${persistent ? 'persistent' : 'transient'})`, async ({ page }) => {
  const project = await indexedProject(page);
  project.preparation_version = 1;
  const node = project.nodes.find(n => n.type === 'Symbol' && n.path === 'service.py');
  project.nodes = [node]; project.edges = [];
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  let turns = 0;
  await page.route('**/api/prepare', route => {
    const request = route.request().postDataJSON();
    if (request.cached_only) return route.fulfill({ json: { answers: [], errors: [], pending: [node.id], next: [node.id] } });
    turns++;
    expect(request.exclude).toEqual([]);
    const invalid = persistent || turns === 1;
    return route.fulfill({ json: { answers: invalid ? [] : [{ node: node.id, answer: { commit: project.commit, summary: '有效說明', evidence: [], risks: [] } }],
      errors: invalid ? [{ node: node.id, error: '來源驗證失敗' }] : [], attempted: [node.id], pending: [], next: invalid ? [node.id] : [] } });
  });
  await page.goto('/');
  await expect(page.locator('#cacheState')).toContainText(persistent ? '未完成，可重試' : '1 / 1 · 已完成');
  expect(turns).toBe(2);
});
