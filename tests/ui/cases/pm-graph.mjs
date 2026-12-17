import { test, expect } from '../runtime.mjs';
import { indexedProject, mockNodeExplanations, expandGroups } from '../helpers.mjs';
import { featurePreview, nodePreview } from '../../../web/modules/graph-data.js';
import { nodeTypeLabel } from '../../../web/modules/dom.js';

test('PM-G07 node labels use real parser declarations and retain unknown fallback', () => {
  const declarations = ['function_declaration', 'generator_function_declaration', 'variable_declarator',
    'method_definition', 'method_declaration', 'constructor_declaration', 'class_declaration',
    'interface_declaration', 'enum_declaration', 'component', 'unknown'];
  expect(declarations.map(declaration => nodeTypeLabel({ type: 'Symbol', declaration }))).toEqual([
    '函式', '函式', '函式', '方法', '方法', '建構子', '類別', '介面', '列舉', '元件', '種類未辨識',
  ]);
  expect(nodeTypeLabel({ type: 'Symbol', declaration: 'class_declaration', kind: 'method' })).toBe('類別');
  expect(nodeTypeLabel({ type: 'Symbol', kind: 'method' })).toBe('方法');
  expect(nodeTypeLabel({ type: 'Symbol', name: 'looksLikeAFunction' })).toBe('種類未辨識');
  expect(nodeTypeLabel({ type: 'DataModel', declaration: 'interface_declaration' })).toBe('資料模型');
});

test('PM-G05 previews use supported current purpose and never infer purpose from names', () => {
  expect(featurePreview(null)).toBe('');
  expect(featurePreview('一次儲存多筆收支；表單清空為文件支持，畫面實作未確認。')).toBe('一次儲存多筆收支。畫面實作待確認。');
  const documented = '比較收入與支出；圖表與摘要均為文件支持，畫面實作未確認。';
  expect(featurePreview(documented)).toBe(documented);
  const longDescription = '查看這個月的收支。' + '報表依日期排列各項金額。'.repeat(8) + '僅能查詢有權限的帳戶。';
  expect(featurePreview(longDescription)).toBe('查看這個月的收支。僅能查詢有權限的帳戶。');
  const node = { id: 'method', type: 'Symbol', name: 'batch_status', path: 'service.py', description: 'batch_status' };
  const purpose = '讀取目前批次狀態。';
  const answer = { commit: 'current', summary: '**這個方法是什麼**\n' + purpose + '\n\n**資料輸入**\n沒有參數。',
    claims: [{ text: purpose, status: 'Verified', evidence: [{ path: 'service.py', start: 1, end: 2 }] }] };
  expect(nodePreview(node, answer, 'current')).toBe(purpose);
  expect(nodePreview(node, { ...answer, summary: '**這個方法是什麼**\n' + purpose + '沒有執行背景工作。' }, 'current')).toBe(purpose);
  expect(nodePreview(node, answer, 'other')).toBe('用途尚待確認，點開查看來源與說明。');
  expect(nodePreview(node, { ...answer, claims: [{ ...answer.claims[0], status: 'Inferred' }] }, 'current')).toBe('用途尚待確認，點開查看來源與說明。');
  expect(nodePreview(node, { ...answer, claims: [{ ...answer.claims[0], evidence: [] }] }, 'current')).toBe('用途尚待確認，點開查看來源與說明。');
  expect(nodePreview({ ...node, description: '回傳批次是否就緒。' }, null, 'current')).toBe('回傳批次是否就緒。');
  expect(nodePreview({ ...node, description: 'function batch_status' }, null, 'current')).toBe('用途尚待確認，點開查看來源與說明。');
  const declaration = { ...node, line:1, end_line:2 };
  const behavior = { text:'將狀態寫入回應。', status:'Verified', evidence:[{path:'service.py', start:2, end:2}] };
  expect(nodePreview(declaration, { ...answer, claims:[behavior] }, 'current')).toBe(behavior.text);
  expect(nodePreview(declaration, { ...answer, summary:'會寫入交易。', claims:[{ ...behavior, text:'不會寫入交易。' }] }, 'current')).toBe('不會寫入交易。');
  const routeClaim = { ...behavior, text:'流程／驗證傳入的請求。', evidence:[{path:'service.py', start:1, end:3}] };
  expect(nodePreview({ ...declaration, type:'API' }, { ...answer, claims:[routeClaim] }, 'current')).toBe('驗證傳入的請求。');
  for (const evidence of [[{path:'other.py',start:1,end:2}], [{path:'service.py',start:2,end:4}]]) {
    expect(nodePreview(declaration, { ...answer, claims:[{...behavior,evidence}] }, 'current')).toContain('用途尚待確認');
  }
});

test('PM-G06 method purpose is readable before opening from graph and search', async ({ page }) => {
  const project = await indexedProject(page), method = project.nodes.find(node => node.name === 'batch_status');
  const feature = project.nodes.find(node => node.type === 'Feature' && node.path === method.path);
  const purpose = '讀取批次目前狀態，供畫面判斷是否就緒。';
  const evidence = [{ path: method.path, start: method.line, end: method.end_line }];
  await mockNodeExplanations(page, route => {
    const isMethod = route.request().postDataJSON().node === method.id;
    const summary = isMethod ? '**這個方法是什麼**\n' + purpose + '\n\n**資料輸入**\n沒有參數。' : '既有節點說明。';
    return route.fulfill({ json: { answer: { commit: project.commit, summary, claims: isMethod ? [{ text: purpose, status: 'Verified', evidence }] : [], evidence, risks: [] } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expandGroups(page);
  const card = page.locator('.graph-node').filter({ has: page.getByRole('button', { name: method.name, exact: true }) });
  await expect(card.locator('.node-purpose')).toHaveText(purpose);
  await expect(page.locator('#detailPanel')).toBeHidden();
  await expect(page.locator('.group-heading')).toContainText(['原始碼檔案', '函式']);
  const requests = [];
  page.on('request', request => { if (/\/api\/(ask|explain|explanations|index)$/.test(request.url())) requests.push(request.url()); });
  await page.locator('#quickLocate').fill('畫面判斷');
  await expect(page.locator('#locateResults .locate-purpose')).toHaveText([purpose]);
  await expect(page.locator('#locateResults .locate-meta')).toContainText(method.path);
  await page.locator('#quickLocate').press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(card.locator('.node-select')).toBeFocused();
  await card.locator('.node-explain').click();
  await expect(page.locator('#detailTitle')).toHaveText(method.name);
  await page.keyboard.press('Escape');
  await expect(card.locator('.node-explain')).toBeFocused();
  expect(requests).toEqual([]);
  expect((await (await page.request.get('/api/project')).json()).project.edges).toEqual(project.edges);
});

test('PM-G01 legacy feature offers a readable next step without promising a flow', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  let requests = 0;
  await mockNodeExplanations(page, route => {
    requests++;
    return route.fulfill({ json: { answer: { commit: project.commit, summary: '先確認批次狀態，再決定後續處理。', claims: [], evidence: [], risks: [] } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('.graph-node.feature .node-action').first()).toHaveText('探索功能 →');
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('已有此功能的說明，尚未逐步對應來源');
  await expect(page.locator('#featureFlow ol')).toHaveCount(0);
  const completedRequests = requests;
  const read = page.locator('#featureFlow .flow-ask');
  await expect(page.locator('#featureTitle')).toHaveText(feature.name);
  await expect(page.locator('#featureDescription')).toContainText('先確認批次狀態');
  expect(requests).toBe(completedRequests);
  await expect(page.locator('#detailPanel')).toBeHidden();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('#featureFlow').scrollIntoViewIfNeeded();
    await expect(read).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('feature-next-step-' + width + '.png') });
  }
});

test('PM-G02 explicitly requested feature gains flow guidance and truthful card labels when evidence arrives', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  const claim = { text: '流程／讀取狀態後回傳 ready。', status: 'Verified', flow: true, kind: 'code', label: '程式來源已查證', evidence: [{ path: 'service.py', start: 1, end: 2 }] };
  const answer = { commit: project.commit, summary: '取得批次目前狀態。', reading: { version: 1, claims: [claim] }, evidence: claim.evidence, risks: [] };
  let release, waiting = false;
  const pending = new Promise(resolve => release = resolve);
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/explanations', route => route.fulfill({ json: {
    answers: [], pending: project.nodes.map(node => node.id), total: project.nodes.length,
  } }));
  await page.route('**/api/explain', async route => {
    expect(route.request().postDataJSON().node).toBe(feature.id);
    waiting = true;
    await pending;
    await route.fulfill({ json: { answer } });
  });
  await page.goto('/');
  try {
    await page.getByRole('button', { name: feature.name, exact: true }).click();
    await expect(page.locator('#featureFlow')).toContainText('尚未產生說明');
    expect(waiting).toBe(false);
    await page.getByRole('button', { name: '產生說明', exact: true }).click();
    await expect.poll(() => waiting).toBe(true);
    await expect(page.locator('#featureFlow')).toContainText('正在產生說明');
    await expect(page.locator('#featureFlow ol')).toHaveCount(0);
    await expect(page.locator('#featureFlow .flow-ask')).toBeEnabled();
    await expect(page.locator('#featureFlow .feature-sources')).toBeVisible();
    await page.locator('#breadcrumbs').getByRole('button', { name: '專案總覽', exact: true }).click();
    const label = page.locator('[data-feature-action]').filter({ hasText: '探索功能 →' });
    expect(await label.count()).toBeGreaterThan(0);
  } finally { release(); }
  const card = page.locator('.catalog-item').filter({ has: page.getByRole('button', { name: feature.name, exact: true }) });
  await expect(card.locator('.node-action')).toHaveText('查看流程 →');
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('流程順序不代表函式呼叫關係');
  await expect(page.locator('#featureFlow ol > li > strong')).toHaveText(['讀取狀態後回傳 ready。']);
  await page.locator('#featureFlow details > summary').first().click();
  await page.locator('#featureFlow').getByRole('button', { name: '查看實作 · batch_status', exact: true }).click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
});

test('PM-G03 cached explanation without flow evidence states its limit without inventing steps', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  let refreshes = 0;
  await mockNodeExplanations(page, route => {
    if (route.request().postDataJSON().refresh) refreshes++;
    return route.fulfill({ json: { answer: { commit: project.commit, summary: '目前只能確認用途。', reading: { version: 1, claims: [] }, evidence: [], risks: [] } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await expect(page.locator('#featureFlow')).toContainText('已完成此功能說明，但目前證據不足以呈現逐步流程');
  await expect(page.locator('#featureFlow ol')).toHaveCount(0);
  await expect(page.locator('#featureDescription')).toContainText('目前只能確認用途');
  expect(refreshes).toBe(0);
});

for (const openReader of [false, true]) test('PM-G04 flow refresh retains reading focus ' + (openReader ? 'through explanation and source' : 'on the map'), async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  const evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const claim = { text: '流程／讀取狀態後回傳 ready。', status: 'Verified', flow: true, kind: 'code', evidence };
  let release, refreshing = false;
  const pending = new Promise(resolve => release = resolve);
  await mockNodeExplanations(page, async route => {
    const request = route.request().postDataJSON();
    if (request.refresh) { refreshing = true; await pending; }
    await route.fulfill({ json: { answer: { commit: project.commit, summary: request.refresh ? '更新後的功能說明。' : '既有功能說明。', evidence, risks: [],
      ...(request.refresh ? { reading: { version: 1, claims: [claim] } } : {}) } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  const read = page.locator('#featureFlow .flow-ask');
  await page.locator('#featureFlow .flow-refresh').click();
  try {
    await expect.poll(() => refreshing).toBe(true);
    await expect(read).toBeFocused();
    if (openReader) {
      await page.locator('#featureFlow .feature-sources > summary').click();
      await page.locator('#featureFlow .feature-sources .evidence-button').first().click();
      await expect(page.locator('#readerPage')).toBeVisible();
    }
  } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  if (openReader) {
    await expect(page.locator('#readerPage')).toBeVisible();
    await expect(page.locator('#detailPanel')).toBeHidden();
    await page.locator('#closeReader').click();
    await expect(page.locator('#featureFlow')).toBeVisible();
    await expect(page.locator('#featureFlow .feature-sources .evidence-button').first()).toBeFocused();
  }
  await expect(page.locator('#featureFlow .flow-refresh')).toBeEnabled();
  if (!openReader) await expect(read).toBeFocused();
});
