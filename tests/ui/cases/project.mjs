import { test, expect } from '../runtime.mjs';
import { projectAction, mockNodeExplanations, indexedProject, expandGroups, openFeatureReading } from '../helpers.mjs';

test('A04 A14 reading restoration and single switch entry work at five viewport sizes', async ({ page }, info) => {
  await indexedProject(page);
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await page.locator('#quickLocate').fill('batch_status');
  await page.locator('#locateResults button').first().click();
  await page.locator('.graph-node.selected .node-explain').click();
  await page.locator('#technicalDetails > summary').click();
  await page.locator('#viewSource').click();
  await expect(page.locator('#sourceCode')).toContainText('batch_status');
  await page.reload();
  await expect(page.locator('#readerPage')).toBeVisible();
  await expect(page.locator('#sourceCode')).toContainText('batch_status');
  await page.locator('#closeReader').click();
  await expect(page.locator('#detailPanel')).toBeVisible();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await page.keyboard.press('Escape');
  await projectAction(page,'#leaveButton');
  for (const [width,height] of [[1366,768],[1600,900],[1780,900],[1100,760],[390,844]]) {
    await page.setViewportSize({width,height});
    await expect(page.locator('#emptyPage')).toContainText('唯讀分析已提交內容');
    const button=await page.locator('#folderButton').boundingBox();
    expect(button.y+button.height).toBeLessThanOrEqual(height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:info.outputPath('empty-'+width+'.png')});
  }
  await projectAction(page,'#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await expect(page.locator('#projectSwitchButton')).toBeVisible();
  await expect(page.locator('#folderButton')).toBeHidden();
  await expect(page.locator('#leaveButton')).toBeHidden();
});

test('P17 product overview keeps purpose visible while detail and technology start collapsed', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('.project-description')).toBeVisible();
  await expect(page.locator('#techStack')).toBeHidden();
  await page.locator('#toggleOverview').click();
  await expect(page.locator('#techStack')).toBeVisible();
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('.suggested-question')).toHaveCount(3);
  await expect(page.locator('.suggested-question').first()).toContainText('服務誰');
  await page.locator('.suggested-question').first().click();
  await expect(page.locator('#questionInput')).not.toHaveValue('');
  await expect(page.locator('.user-question')).toHaveCount(0);
});

for (const stage of ['index', 'map', 'explanations', 'ask']) {
  for (const action of ['leave', 'select']) {
    test(`R13 ${action} remains available during ${stage} and discards delayed results`, async ({ page }) => {
      const project = await indexedProject(page), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      let blocked, release, calls = 0;
      const entered = new Promise(resolve => blocked = resolve);
      const gate = new Promise(resolve => release = resolve);
      if (stage === 'index') await page.route('**/api/project', route => route.fulfill({ json: { project: { ...project, needs_index: true } } }));
      if (stage !== 'explanations') await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { summary: '已保存說明', evidence: [], risks: [] } } }));
      await page.route(`**/api/${stage}`, async route => {
        calls++; blocked(); await gate;
        await route.fulfill({ json: { project: { ...project, name: '不得顯示的舊結果' }, answers: [{ node: project.nodes[0].id, answer: { commit: project.commit, summary: '過期說明' } }], total: project.nodes.length, pending: [], answer: { summary: '過期回答', evidence: [], risks: [] } } }).catch(() => {});
      });
      await page.goto('/');
      if (stage === 'map') {
        page.once('dialog', dialog => dialog.accept());
        await page.locator('#mapButton').click();
      }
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
      await projectAction(page, action === 'leave' ? '#leaveButton' : '#folderButton');
      if (action === 'leave') await expect(page.locator('#emptyPage')).toBeVisible();
      else await nextEntered;
      release();
      await expect(page.locator('#currentProject')).not.toHaveText('不得顯示的舊結果');
      if (action === 'select') {
        await expect(page.locator('#statusLine')).toHaveClass(/busy/);
        await expect(page.locator('#folderButton')).toBeEnabled();
        await expect(page.locator('#questionInput')).toBeEnabled();
        await expect(page.locator('.send-button')).toBeDisabled();
        await projectAction(page, '#leaveButton');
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

test('UX01 compact first viewport and meaningful overview edges', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('#featureCatalog')).toBeVisible();
  await page.locator('#toggleCatalogGraph').click();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(768);
  const graph = await page.locator('#graphViewport').boundingBox();
  expect(graph.height).toBeGreaterThan(380);
  expect(await page.locator('#graphViewport').evaluate(n => n.scrollHeight <= n.clientHeight + 1)).toBe(true);
  await expect(page.locator('.edge-label').filter({ hasText: /^功能$/ })).toHaveCount(0);
  expect(parseInt(await page.locator('#zoomValue').textContent())).toBeGreaterThanOrEqual(90);
});

test('T02 R03 two pages, integrated overview and evidence-backed badges', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#projectCommit')).toHaveText(/[a-f0-9]{12}/, { timeout: 90000 });
  await expect(page.locator('#mainNavigation [data-screen]')).toHaveText(['功能地圖', '問答']);
  await expect(page.locator('#mapPage')).toBeVisible();
  await expect(page.locator('#mapPage .project-description')).toContainText('Batch status');
  await expect(page.locator('#techStack .tech-badge')).toContainText(['Python']);
  await expect(page.getByRole('searchbox', {name:'快速定位功能或方法'})).toHaveCount(1);
  await expect(page.locator('#overviewPage')).toHaveCount(0);
  const { project } = await (await page.request.get('/api/project')).json();
  project.overview.claims = [{ text: '技術棧／前端：Vue 3、TypeScript、Vite；文件指定部署於 Cloudflare Pages。', status: 'Verified', evidence: [{ path: 'README.md', start: 1, end: 2 }] }];
  project.coverage.excluded.push({ path: 'frontend/App.vue', reason: '受控排除情境' });
  await page.route('**/api/project', route => route.fulfill({ json: { project } })); await page.reload();
  await expect(page.locator('#techStack .badge-name')).toHaveText(['Vue 3', 'TypeScript', 'Vite', 'Cloudflare Pages']);
  await expect(page.locator('#techStack .badge-category')).toHaveText(['前端', '前端', '前端', '前端']);
  await expect(page.locator('#coverageNotice')).toContainText('部分程式未納入分析');
  await expect(page.locator('#coverageNotice')).toBeHidden();
  await expect(page.locator('#overviewMore > summary')).toContainText('有未確認事項');
  await page.locator('#overviewMore > summary').click();
  await expect(page.locator('#coverageNotice')).toBeVisible();
  // §17 replaces the former one-row technology preview with default collapse.
  project.overview.claims.push({ text: '技術棧／後端：Python、Java、Spring Boot、FastAPI、PostgreSQL、SQLite、Docker。', status: 'Verified', evidence: [{ path: 'README.md', start: 1, end: 2 }] });
  project.overview.claims.push({ text: '技術棧／儲存與執行環境：Firebase Authentication、Supabase、Cloudflare Workers、Node.js、Wrangler。', status: 'Verified', evidence: [{ path: 'README.md', start: 1, end: 2 }] });
  await page.setViewportSize({ width: 1366, height: 768 }); await page.reload();
  await expect(page.locator('#techStack')).toBeHidden();
  await page.locator('#toggleCatalogGraph').click();
  const area = await page.locator('#graphViewport').boundingBox();
  await page.locator('#toggleOverview').click();
  await expect(page.locator('#toggleOverview')).toHaveAttribute('aria-expanded', 'true');
  expect((await page.locator('#techStack').boundingBox()).height).toBeGreaterThan(30);
  expect((await page.locator('#graphViewport').boundingBox()).height).toBeCloseTo(area.height, 0);
  await expect(page.locator('#techStack .badge-name').last()).toBeVisible();
  await page.locator('#toggleOverview').click();
  await expect(page.locator('#techStack')).toBeHidden();
});

test('PM18 overview preserves the complete product introduction and groups limitations', async ({ page }, info) => {
  const project = await indexedProject(page);
  const introduction = '協助使用者理解專案。';
  const details = '\n\n使用者可以先選擇功能，了解操作流程，再查閱方法及來源。\n\n遇到問題時可在原有脈絡中提問，並回到對應來源確認答案。';
  const risk = 'App.vue 不在可讀來源內，無法確認後端能力是否接入主畫面。';
  project.overview.summary = introduction + details;
  project.overview.risks = [risk, risk, '目前僅能確認已提交版本。'];
  project.coverage.excluded.push({ path: 'frontend/App.vue', reason: '受控排除情境' });
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('.project-description')).toHaveText(introduction);
  const disclosure = page.locator('#overviewMore > summary');
  await expect(disclosure).toContainText('有未確認事項');
  await expect(page.locator('#overviewRisks')).toBeHidden();
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#overviewIntroduction h2')).toHaveText('專案介紹');
  await expect(page.locator('#overviewLimitations h2')).toHaveText('限制與未確認');
  await expect(page.locator('#overviewFull p')).toHaveText((introduction + details).split('\n\n'));
  await expect(page.locator('#overviewFull p')).toHaveCount(3);
  await expect(page.locator('.project-description')).toBeHidden();
  await expect(page.locator('#overviewRisks li')).toHaveText([risk, '目前僅能確認已提交版本。']);
  await expect(page.locator('#overviewLimitations #coverageNotice')).toBeVisible();
  await expect(page.locator('#overviewContent > #coverageNotice')).toHaveCount(0);
  await expect(page.locator('#versionNotice')).toBeEmpty();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('#overviewLimitations').scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('overview-limitations-' + width + '.png') });
  }
  await disclosure.click();
  await expect(page.locator('.project-description')).toHaveText(introduction);
  await expect(page.locator('.project-description')).toBeVisible();
});

test('U01 S06 S07 S09 collapsible overview, left navigation and zoom scale', async ({ page }) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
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
  await page.locator('#toggleCatalogGraph').click();
  await expect(page.locator('#toggleNavigation')).toHaveAttribute('aria-expanded', 'true');
  const before = (await page.locator('#graphViewport').boundingBox()).width;
  await page.locator('#toggleNavigation').click();
  expect((await page.locator('#graphViewport').boundingBox()).width).toBeGreaterThan(before);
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

test('T11 local graph precedes consent and explicit map creation', async ({ page, request }) => {
  const opened = await request.post('/__fixture/unmapped');
  expect(opened.ok()).toBe(true);
  const calls = [], notices = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (['/api/index', '/api/consent', '/api/map'].includes(path)) calls.push([path, req.postDataJSON()]);
  });
  page.on('dialog', dialog => {
    notices.push(dialog.message());
    return notices.length === 1 ? dialog.dismiss() : dialog.accept();
  });
  try {
    const indexed = page.waitForResponse('**/api/index');
    await page.goto('/');
    const local = (await (await indexed).json()).project;
    expect(local.map.status).toBe('missing');
    expect(local.overview).toBeNull();
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
    const button = page.locator('#mapButton');
    await expect(button).toHaveText('建立功能地圖');
    await expect(button).toBeEnabled();
    await expect(page.locator('.graph-node.file').first()).toBeVisible();
    await expect(page.locator('.graph-node.feature, .catalog-item')).toHaveCount(0);
    await expect(page.locator('#questionInput')).toBeEnabled();
    expect(notices).toHaveLength(0);
    await button.click();
    await expect(page.locator('#statusMessage')).toContainText('已取消送出');
    expect(calls.map(([path]) => path)).toEqual(['/api/index']);
    expect(notices[0]).toContain('ChatGPT');
    await button.click();
    await expect(button).toHaveText('重新建立功能地圖', { timeout: 15000 });
    await expect(page.locator('#featureCatalog')).toContainText('Batch status');
    expect(calls.map(([path]) => path)).toEqual(['/api/index', '/api/consent', '/api/map']);
    expect(calls[1][1]).toEqual({ accepted: true });
    expect(calls[2][1].rebuild).toBe(false);
    await button.click();
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 15000 });
    expect(calls.map(([path]) => path)).toEqual(['/api/index', '/api/consent', '/api/map', '/api/map']);
    expect(calls[3][1].rebuild).toBe(true);
    expect(notices).toHaveLength(3);
    expect(notices[2]).not.toContain('ChatGPT');
    for (const notice of notices) {
      expect(notice).toContain('模型會自行選擇讀取哪些片段');
      expect(notice).toContain('單次請求有送出上限');
      expect(notice).toContain('/api/disclosures');
    }
  } finally {
    await request.post('/api/select-folder', { data: {}, headers: { 'X-PUA-Request': '1' } });
  }
});

test('T11 changed implementation uses map commit and no current symbol links', async ({ page }) => {
  const project = await indexedProject(page);
  const original = project.commit;
  project.commit = project.head = 'b'.repeat(40);
  const feature = project.nodes.find(node => node.name === 'Batch status');
  Object.assign(feature, { implementation_changed: true, evidence_commit: original });
  project.map = { status: 'outdated', commit: original, changed_features: [feature.name] };
  project.edges = project.edges.filter(edge => edge.target !== feature.id);
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/explanations', route => route.fulfill({ json: { answers: [], pending: [] } }));
  await page.goto('/');
  await expect(page.locator('#mapVersion')).toHaveText('功能地圖版本 ' + original.slice(0, 12) + '，目前 bbbbbbbbbbbb');
  await expect(page.locator('#mapButton')).toHaveText('更新功能地圖');
  await expect(page.locator('#featureCatalog .catalog-item').filter({ hasText: feature.name })).toContainText('實作有變動');
  await openFeatureReading(page, feature.name);
  await expect(page.locator('#featureDescription')).toContainText('實作有變動');
  await expect(page.locator('.graph-node.method, .graph-node.file')).toHaveCount(0);
  await page.locator('.feature-sources summary').click();
  const source = page.waitForRequest('**/api/source?*');
  await page.locator('.feature-sources .evidence-button').first().click();
  expect(new URL((await source).url()).searchParams.get('commit')).toBe(original);
  await expect(page.locator('#sourceCode')).toContainText('batch_status');
});
