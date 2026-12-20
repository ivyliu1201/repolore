import { test, expect } from '../runtime.mjs';
import { indexedProject, openFeatureReading } from '../helpers.mjs';

async function start(page, project) {
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.goto('/');
  await expect(page.locator('#mapButton')).toBeEnabled();
  await expect(page.locator('#statusLine')).not.toHaveClass(/error/);
}

test('T11 local graph precedes consent and explicit map creation', async ({ page, request }, info) => {
  expect((await request.post('/__fixture/unmapped')).ok()).toBe(true);
  const calls = [];
  page.on('request', req => {
    if (/\/api\/(consent|map)$/.test(req.url())) calls.push(new URL(req.url()).pathname);
  });
  try {
    const response = page.waitForResponse('**/api/index');
    await page.goto('/');
    const { project } = await (await response).json();
    expect(project.overview).toBeNull();
    await expect(page.locator('#mapPage')).toContainText(project.files.length + ' 個檔案');
    await expect(page.locator('.bars .brow').first()).toBeVisible();
    const button = page.locator('#mapButton');
    await expect(button).toHaveCSS('background-color', 'rgb(138, 79, 0)');
    await button.click();
    await expect(page.locator('.pop')).toContainText(
      '問答每輪最多 ' + project.request_source_chars.toLocaleString('zh-TW') +
      ' 字元、讀不完會自動再讀一輪；建立功能地圖每輪最多 ' + project.map_source_chars.toLocaleString('zh-TW') + ' 字元、同樣最多兩輪。');
    await page.screenshot({ path: info.outputPath('consent.png') });
    await page.getByText('先不要').click();
    expect(calls).toEqual([]);
    await button.click();
    const created = page.waitForResponse('**/api/map');
    await page.getByText('確認並建立功能地圖').click();
    await expect(page.locator('.matrix')).toBeVisible({ timeout: 15000 });
    expect(calls).toEqual(['/api/consent', '/api/map']);
    const { overview, map_source_chars } = (await (await created).json()).project;
    const { items, chars } = overview.sent;
    const list = page.locator('#mapPage .head .sent-list');
    await expect(list.locator('summary')).toHaveText(`功能地圖 · 讀取 ${items.length} 項 · ${chars.toLocaleString('zh-TW')} 字元`);
    if (map_source_chars) await expect(list.locator('.usage')).toHaveAttribute('title', chars.toLocaleString('zh-TW') + ' / ' + map_source_chars.toLocaleString('zh-TW'));
    else await expect(list.locator('.usage')).toHaveCount(0);
    await expect(list.locator('p').first()).toBeHidden();
    await list.locator('summary').click();
    await expect(list.locator('p')).toHaveCount(items.length);
    await list.getByRole('button', { name: 'service.py:1–2' }).click();
    await expect(page.locator('.src pre')).toContainText('batch_status');
    await page.keyboard.press('Escape');
    const rebuilding = page.waitForRequest('**/api/map');
    await button.click();
    expect((await rebuilding).postDataJSON().rebuild).toBe(true);
    await expect(page.locator('.pop')).toHaveCount(0);
    await expect(button).toBeEnabled({ timeout: 15000 });
    expect(calls).toEqual(['/api/consent', '/api/map', '/api/map']);
  } finally {
    await request.post('/api/select-folder', { data: {}, headers: { 'X-RepoLore-Request': '1' } });
  }
});

test('T21 map distinguishes missing receipts from an update without model calls', async ({ page }) => {
  const project = await indexedProject(page);
  delete project.overview.sent;
  project.map_source_chars = 1000;
  project.map.status = 'outdated';
  await start(page, project);
  await expect(page.locator('.head')).toContainText('上次建立沒有送出紀錄');
  await page.route('**/api/map', route => {
    project.map.status = 'current';
    project.overview.sent = { items: [], chars: 0, limit_reached: false };
    return route.fulfill({ json: { project } });
  });
  await page.locator('#mapButton').click();
  const list = page.locator('.head .sent-list');
  await expect(list.locator('summary')).toHaveText('功能地圖 · 讀取 0 項 · 0 字元');
  await expect(list.locator('.usage i')).toHaveCSS('width', '0px');
  await list.locator('summary').press('Enter');
  await expect(list.locator('p')).toHaveCount(0);
});

test('T21 map receipts use the map commit and show the request limit', async ({ page }, info) => {
  const project = await indexedProject(page);
  project.commit = project.head = 'b'.repeat(40);
  project.map.status = 'outdated';
  project.request_source_chars = 1000;
  project.map_source_chars = 4000;
  project.overview.unread = [{path:'README.md',reason:'說明尚未讀取'}, {path:'test_service.py',reason:'測試尚未讀取'}];
  await page.route('**/api/explanations', route => route.fulfill({ json: { answers: [] } }));
  project.overview.sent = { items: [{ kind: 'read', path: 'service.py', start: 1, end: 2 }], chars: 1200, limit_reached: true };
  await start(page, project);
  const list = page.locator('.head .sent-list');
  await expect(page.locator('#mapPage')).not.toContainText('地圖狀態');
  const limit = page.locator('.head .limit-info');
  await expect(limit).toHaveText('讀到上限 · 還有 2 處未讀 ⓘ');
  await limit.press('Enter');
  await expect(page.locator('.unread button')).toHaveText(['README.md','test_service.py']);
  await expect(page.locator('.unread')).toContainText('測試尚未讀取');
  expect((await page.locator('#mapPage').textContent()).match(/上限/g)).toHaveLength(1);
  await expect(list.locator('.usage i')).toHaveCSS('width', '24px');
  await list.locator('summary').click();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.locator('.head').screenshot({ path: info.outputPath('map-sent-' + width + '.png') });
  }
  const read = page.waitForRequest('**/api/source?*');
  await list.locator('button').click();
  expect(new URL((await read).url()).searchParams.get('commit')).toBe(project.overview.commit);
  await expect(page.locator('.src pre')).toContainText('batch_status');
});

test('T11 changed implementation uses map commit and no current symbol links', async ({ page }) => {
  const project = await indexedProject(page);
  const original = project.commit;
  project.commit = project.head = 'b'.repeat(40);
  const feature = project.nodes.find(node => node.name === 'Batch status');
  Object.assign(feature, { implementation_changed: true, evidence_commit: original });
  project.map = { status: 'outdated', commit: original, changed_features: [feature.name] };
  project.edges = project.edges.filter(edge => edge.target !== feature.id);
  await page.route('**/api/explanations', route => route.fulfill({ json: { answers: [] } }));
  await start(page, project);
  await expect(page.locator('.head')).not.toContainText(original.slice(0, 7));
  await expect(page.locator('#projectCommit')).toHaveText('bbbbbbb');
  await expect(page.locator('#projectCommit')).toHaveAttribute('title',project.commit);
  await expect(page.locator('#mapButton')).toHaveText('1 個功能有變動 · 更新');
  await expect(page.locator('tr.changed')).toContainText('實作有變動');
  await openFeatureReading(page, feature.name);
  await expect(page.locator('#featureFlow .nd')).toHaveCount(0);
  await expect(page.locator('.feature-sources summary')).toContainText('舊版 ' + original.slice(0,7));
  await page.locator('.feature-sources summary').click();
  const source = page.waitForRequest('**/api/source?*');
  await page.locator('#featureFlow .evidence-button').first().click();
  expect(new URL((await source).url()).searchParams.get('commit')).toBe(original);
  await expect(page.locator('#sourceCode')).toContainText('batch_status');
});

function layered(project, side = '後端') {
  // Documents such as README.md stay unclassified, as the indexer reports them.
  for (const path in project.layers) if (!path.endsWith('.md')) project.layers[path] = { side, layer: '流程', source: 'local' };
  project.layers['service.py'] = { side, layer: '規則', source: 'model' };
  return project;
}

async function checkGraphWidth(page, panelWidth, scrolls = false) {
  await expect(page.locator('#detailPanel')).toHaveCSS('width', panelWidth + 'px');
  const dimensions = await page.locator('#detailPanel .graph').evaluate(graph => {
    const svg = graph.querySelector('svg');
    const style = getComputedStyle(graph);
    return {
      inner: graph.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      width: svg.getBoundingClientRect().width, original: svg.viewBox.baseVal.width,
      minimum: parseFloat(getComputedStyle(svg).minWidth), overflow: graph.scrollWidth - graph.clientWidth,
    };
  });
  const { inner, width, original, minimum, overflow } = dimensions;
  expect(minimum).toBeCloseTo(original * 0.6, 1);
  expect(inner < minimum).toBe(scrolls);
  expect(Math.abs(width - Math.max(inner, minimum))).toBeLessThanOrEqual(2);
  expect(overflow > 1).toBe(scrolls);
  return original;
}

test('T34 frontend selection, responsive flow and keyboard return', async ({ page }, info) => {
  const project = layered(await indexedProject(page));
  const feature = project.nodes.find(n => n.name === 'Batch status');
  const [entry, client, ...others] = Array.from({ length: 5 }, (_, i) => project.nodes.find(n => n.name === 'process_' + i));
  const api = project.nodes.find(n => n.name === 'batch_status');
  const spec = project.nodes.find(n => n.name === 'process_5');
  project.edges = [entry, client, ...others, api, spec].map(node => ({ type: 'IMPLEMENTS', source: node.id, target: feature.id }));
  project.layers[entry.path] = { side: '前端', layer: '入口' };
  for (const node of [client, ...others]) {
    project.layers[node.path].side = '前端';
    project.edges.push({ type: 'CALLS', source: entry.id, target: node.id, status: 'Verified', path: entry.path, line: 1 });
  }
  api.type = 'API';
  spec.type = 'Test';
  project.edges.push({ type: 'CALLS', source: client.id, target: api.id, status: 'Verified', path: client.path, line: 1 },
    { type: 'TESTS', source: spec.id, target: api.id });
  await start(page, project);
  await page.locator('.matrix [data-column="前端"] .sym').filter({ hasText: entry.name }).click();
  const graph = page.locator('#featureFlow .graph');
  const block = node => graph.getByRole('button', { name: node.name, exact: true });
  const reset = page.getByRole('button', { name: '顯示完整流程' });
  await expect(reset).toBeVisible();
  await expect(block(entry)).toHaveAttribute('aria-pressed', 'true');
  await expect(graph.locator('.nd')).toHaveCount(5);
  await expect(block(api)).toHaveCount(0);
  await expect(graph.locator('.section')).toHaveCount(0);
  await expect(page.locator('.selection-card pre')).toContainText(entry.name);
  const original = await checkGraphWidth(page, 520);
  expect(original).toBeGreaterThan(520);
  const panel = page.locator('#detailPanel');
  await panel.screenshot({ path: info.outputPath('focused-520.png') });
  const handle = page.getByRole('separator', { name: '調整詳情寬度' });
  const { x, y } = await handle.boundingBox();
  await page.mouse.move(x + 2, y + 40);
  await page.mouse.down();
  await page.mouse.move(page.viewportSize().width - 900, y + 40);
  expect(await checkGraphWidth(page, 900)).toBe(original);
  await panel.screenshot({ path: info.outputPath('focused-900.png') });
  await page.mouse.move(page.viewportSize().width - 420, y + 40);
  expect(await checkGraphWidth(page, 420, true)).toBe(original);
  await page.mouse.move(page.viewportSize().width - 520, y + 40);
  await page.mouse.up();
  await reset.click();
  await expect(reset).toBeHidden();
  await expect(graph.locator('.section')).toHaveText(['前端', '後端']);
  await expect(graph.locator('.nd')).toHaveCount(7);
  await expect(block(entry)).toBeFocused();
  await checkGraphWidth(page, 520);
  await page.keyboard.press('Enter');
  await expect(block(entry)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(block(client)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(block(client)).toBeFocused();
  await expect(graph.locator('.nd')).toHaveCount(3);
  await expect(graph.locator('.section')).toHaveText(['前端', '後端']);
  await block(api).press('Enter');
  await expect(block(api)).toHaveAttribute('aria-pressed', 'true');
  await expect(block(spec)).toBeVisible();
  await expect(graph.locator('.ln.test')).toHaveCSS('stroke-dasharray', '3px, 3px');
  await page.keyboard.press('Escape');
  await expect(block(api)).toBeFocused();
  await expect(graph.locator('.nd')).toHaveCount(7);
  await expect(reset).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('T18 backend layers and verified count', async ({ page }, info) => {
  const project = layered(await indexedProject(page));
  await start(page, project);
  await expect(page.locator('.matrix th:not(:first-child)')).toHaveText(['流程', '規則']);
  await expect(page.locator('.layer-info')).toHaveAttribute('title', '1 個檔案由模型查證分層，其餘依程式碼與路徑推論');
  await expect(page.locator('.matrix td:nth-child(3) .sym')).toHaveText('batch_status');
  await page.screenshot({ path: info.outputPath('map.png') });
});

test('T18 frontend columns and unclassified implementations', async ({ page }) => {
  const project = layered(await indexedProject(page), '前端');
  project.layers['service.py'].layer = null;
  await start(page, project);
  await expect(page.locator('.matrix th:not(:first-child)')).toHaveText(['狀態與流程', '其他']);
  await expect(page.locator('.matrix td:last-child .sym')).toHaveText('batch_status');
});

test('T18 mixed flow, typed edges, compact selection and node context', async ({ page }, info) => {
  const project = layered(await indexedProject(page));
  project.layers['pipeline_0.py'].side = '前端';
  const nodes = ['batch_status', 'process_0', 'process_1', 'process_2', 'process_3', 'process_4', 'process_5', 'process_6']
    .map(name => project.nodes.find(n => n.name === name));
  const kinds = ['CALLS', 'HANDLES', 'READS', 'WRITES', 'TESTS', 'IMPORTS'];
  kinds.forEach((type, i) => project.edges.push({ source: nodes[i].id, target: nodes[i+1].id, type, status: 'Verified', path: nodes[i].path, line: 1 }));
  nodes[2].type = 'API';
  nodes[3].type = 'DataModel';
  nodes[4].type = 'Test';
  project.layers[nodes[2].path].layer = '入口';
  project.layers[nodes[3].path].layer = '資料';
  project.layers[nodes[4].path].layer = '測試';
  await start(page, project);
  await expect(page.locator('.matrix th').nth(1)).toHaveText('前端');
  for (const [index, column] of [[2, 2], [3, 5], [4, 6]]) {
    await expect(page.locator('.matrix tbody tr').first().locator('td').nth(column).locator('.sym')).toHaveText(nodes[index].name);
  }
  await openFeatureReading(page, 'Batch status');
  await expect(page.locator('.compact tbody tr').first().locator('.side-markers .filled')).toHaveText(['前', '後']);
  await expect(page.locator('.compact tbody tr').nth(1).locator('.side-markers .filled')).toHaveCount(0);
  await expect(page.locator('.graph .section')).toHaveText(['前端', '後端']);
  await expect(page.locator('.graph .nd')).toHaveCount(8);
  await expect(page.locator('.graph .ln')).toHaveCount(5);
  await expect(page.locator('.graph .test')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('mixed-flow.png') });
  await page.locator('.compact tbody tr').nth(1).locator('td').last().click();
  await expect(page.locator('#detailTitle')).toHaveText('分類圖表');
  await openFeatureReading(page, 'Batch status');
  await page.locator('.graph [aria-label="batch_status"]').press('Enter');
  await expect(page.locator('#detailTitle')).toHaveText('Batch status');
  await expect(page.locator('.selection-card h4').first()).toHaveText('batch_status');
  await expect(page.locator('.peers').last()).toContainText('process_0');
  await page.locator('.node-more summary').first().click();
  await expect(page.locator('#detailPanel .hist')).toContainText('Synthetic UI fixture');
  await expect(page.locator('.src pre')).toContainText('return');
  await page.screenshot({ path: info.outputPath('node.png') });
  await page.locator('#askNode').click();
  await expect(page.locator('#questionContext')).toContainText('batch_status');
  await page.locator('#questionContext').click();
  await expect(page.locator('#questionContext')).toBeHidden();
  await expect(page.locator('.user-question')).toHaveCount(0);
});

test('T18 fourteen symbols stay separate and fifteen merge by file', async ({ page }) => {
  const project = layered(await indexedProject(page));
  const feature = project.nodes.find(n => n.name === 'Batch status');
  const method = project.nodes.find(n => n.name === 'batch_status');
  const peer = project.nodes.find(n => n.name === 'process_0');
  project.edges = [];
  const add = i => {
    const node = { ...(i === 0 ? peer : method), id: 'sample' + i, name: 'run' + i };
    project.nodes.push(node);
    project.edges.push({ source: node.id, target: feature.id, type: 'IMPLEMENTS' });
    if (i) project.edges.push({ source: node.id, target: 'sample0', type: 'CALLS' });
  };
  for (let i = 0; i < 14; i++) add(i);
  await start(page, project);
  await openFeatureReading(page, feature.name);
  await expect(page.locator('.graph .nd')).toHaveCount(14);
  await expect(page.locator('.graph .ln')).toHaveCount(13);
  add(14);
  await page.reload();
  await expect(page.locator('.graph .nd')).toHaveCount(2);
  await expect(page.locator('.graph .ln')).toHaveCount(1);
  await page.locator('.nd[aria-label="service.py"]').click();
  await expect(page.locator('.selection-card h4').first()).toHaveText('service.py');
  await expect(page.locator('.nd[aria-label="service.py"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.graph .ln')).toHaveCount(1);
  await page.locator('#closeDetail').click();
  await page.locator('.matrix .sym[data-node="sample1"]').click();
  await expect(page.locator('.graph .nd')).toHaveCount(2);
  await expect(page.locator('.nd[aria-label="run1"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.nd[aria-label="run0"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.nd[aria-label="service.py"]')).toBeFocused();
});

test('T18 changed files, filtered structure and incremental map update', async ({ page }) => {
  const project = layered(await indexedProject(page));
  const feature = project.nodes.find(n => n.name.endsWith('階段 0'));
  project.map = { status: 'outdated', commit: 'a'.repeat(40), changed_features: [feature.name] };
  project.files.find(f => f.path === 'service.py').implementation_changed = true;
  await page.route('**/api/map', route => route.fulfill({ json: { project } }));
  await start(page, project);
  await expect(page.locator('tr.changed .flag')).toHaveText('實作有變動');
  await expect(page.locator('tr.changed .sym.changed')).toHaveText('process_0');
  await expect(page.locator('.sym.changed')).toHaveCount(3);
  await page.locator('#toggleStructure').click();
  await page.locator('#changedFiles').click();
  await expect(page.locator('.tree .file')).toHaveCount(2);
  await page.locator('.tree button[title="service.py"]').click();
  await expect(page.locator('#detailTitle')).toHaveText('service.py');
  await expect(page.locator('.compact tr.changed .side-markers .filled')).toHaveText('後');
  const update = page.waitForRequest('**/api/map');
  await page.getByText('1 個功能有變動 · 更新').click();
  expect((await update).postDataJSON().rebuild).toBe(false);
});

test('T18 panels release space and Escape closes details at desktop sizes', async ({ page }, info) => {
  await start(page, await indexedProject(page));
  const width = () => page.locator('#mapPage').evaluate(el => el.offsetWidth);
  for (const [w, h] of [[1440, 900], [1280, 800]]) {
    await page.setViewportSize({ width: w, height: h });
    const full = await width();
    await page.locator('#toggleStructure').click();
    await openFeatureReading(page, 'Batch status');
    await expect.poll(width).toBe(full - 770);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(w);
    expect(await page.locator('#projectCommit').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('both-' + w + '.png') });
    await page.keyboard.press('Escape');
    await expect(page.locator('#detailPanel')).toBeHidden();
    await expect.poll(width).toBe(full - 250);
    await page.locator('#toggleDetail').click();
    await expect(page.locator('#detailPanel')).toBeVisible();
    await page.locator('#closeDetail').click();
    await page.locator('#closeStructure').click();
    await expect.poll(width).toBe(full);
  }
});

test('T18 pinned full source restores node position and expands additional callers', async ({ page }) => {
  const project = await indexedProject(page);
  const target = project.nodes.find(n => n.name === 'caller');
  project.edges = Array.from({ length: 9 }, (_, i) => {
    const peer = { ...target, id: 'peer' + i, name: 'uninterruptedidentifierforcaller' + i };
    project.nodes.push(peer);
    return { type: 'CALLS', source: peer.id, target: target.id, path: peer.path, line: 1, status: 'Verified' };
  });
  await start(page, project);
  await page.locator('#quickLocate').fill('caller');
  await page.locator('.locate-result').first().click();
  await expect(page.locator('.graph .nd')).toHaveCount(8);
  expect(await checkGraphWidth(page, 520)).toBeGreaterThan(520);
  await page.locator('.graph [aria-label="+3"]').click();
  await expect(page.locator('.more-peers button')).toHaveCount(3);
  const open = page.locator('#viewSource');
  await open.scrollIntoViewIfNeeded();
  const position = () => page.locator('.detail-body').evaluate(el => el.scrollTop);
  const before = await position();
  await open.click();
  await expect(page.locator('#sourceCommit')).toHaveAttribute('title', project.commit);
  await expect(page.locator('.highlight .line-number')).toHaveText(String(target.line));
  await expect(page.locator('.code-line').first()).toContainText('batch_status');
  await page.locator('#closeReader').click();
  await expect(open).toBeFocused();
  await expect.poll(position).toBe(before);
});

test('T18 consent gates explanation and preserves cached generation metadata', async ({ page }) => {
  const project = await indexedProject(page);
  project.sending_confirmed = false;
  project.request_source_chars = 321;
  const requests = [];
  await page.route('**/api/explanations', route => route.fulfill({ json: { answers: [] } }));
  await page.route('**/api/consent', route => {
    requests.push('consent');
    return route.fulfill({ json: { project: { ...project, sending_confirmed: true } } });
  });
  await page.route('**/api/explain', route => {
    requests.push('explain');
    return route.fulfill({ json: { model: 'synthetic-x', answer: { commit: project.commit, unread: [], summary: '測試說明' } } });
  });
  await start(page, project);
  await page.locator('.sym').filter({ hasText: 'batch_status' }).click();
  await page.locator('.node-more > summary').click();
  await page.locator('#retryExplanation').click();
  await expect(page.locator('.pop')).toContainText('321 字元');
  expect(requests).toEqual([]);
  await page.getByText('確認並產生說明').click();
  await expect(page.locator('.explain')).toContainText('測試說明');
  expect(requests).toEqual(['consent', 'explain']);
  await page.locator('#closeDetail').click();
  await page.locator('#toggleDetail').click();
  await expect(page.locator('.explain')).toContainText(project.commit.slice(0, 7) + ' · synthetic-x');
});

test('T18 privacy aggregates disclosures, saves all patterns and confirms clearing', async ({ page }, info) => {
  const project = await indexedProject(page);
  project.exclusions = ['old/**'];
  const files = Array.from({ length: 12 }, (_, i) => ({ path: 'src/' + i + '.py', count: i + 1 }));
  project.files.push(...files, { path: 'src/local.py' });
  const changes = [];
  let clears = 0;
  project.coverage.excluded.push({path:'ignored',reason:'Excluded path',category:'default'});
  const actions = [{action:'map',created_at:'2026-12-01T00:00:00Z',chars:116622}, { action: 'chat', created_at: '2026-12-01T00:00:00Z', chars: null }];
  await page.route('**/api/disclosures', route => route.fulfill({ json: { disclosures: { files, actions } } }));
  await page.route('**/api/exclusions', route => {
    project.exclusions = route.request().postDataJSON().patterns;
    changes.push(project.exclusions);
    return route.fulfill({ json: { project } });
  });
  await page.route('**/api/disclosures/clear', route => {
    clears++;
    return route.fulfill({ json: { disclosures: { files: [], actions: [] } } });
  });
  await start(page, project);
  await page.locator('[data-screen=privacy]').click();
  await expect(page.locator('.bars .brow').filter({ hasText: 'src/' })).toContainText('12 / 13');
  await expect(page.locator('#privacyPage')).not.toContainText('Excluded path');
  await expect(page.locator('.recent-actions tbody tr').first()).toContainText('116,622');
  await expect(page.locator('.recent-actions tbody td').last()).toHaveText('—');
  await page.screenshot({ path: info.outputPath('privacy.png') });
  await page.getByLabel('自訂排除').fill('src/local.py');
  await page.getByText('新增排除').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('#privacyPage')).toContainText('src/local.py');
  await page.locator('tr').filter({ hasText: 'old/**' }).getByText('移除').click();
  await expect.poll(() => changes).toEqual([['old/**', 'src/local.py'], ['src/local.py']]);
  await page.getByText('清除送出紀錄', { exact: true }).click();
  await expect(page.locator('dialog.clear')).toContainText('不會刪除對話');
  await page.getByText('取消', { exact: true }).click();
  expect(clears).toBe(0);
  await page.getByText('清除送出紀錄', { exact: true }).click();
  await page.getByText('確認清除').click();
  await expect(page.locator('.recent-actions table')).toHaveCount(0);
  expect(clears).toBe(1);
});

test('T18 filenames and model markup remain inert text', async ({ page }) => {
  const project = await indexedProject(page);
  const payload = '<img src=x onerror=window.executed=1>';
  project.files.push({ path: payload });
  project.overview.summary = payload;
  project.nodes.find(n => n.name === 'batch_status').name = payload;
  await start(page, project);
  await expect(page.locator('.project-description')).toContainText(payload);
  await page.locator('#toggleStructure').click();
  await expect(page.locator('.tree')).toContainText(payload);
  await openFeatureReading(page, 'Batch status');
  await expect(page.locator('.graph')).toContainText(payload);
  await expect(page.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.executed)).toBeUndefined();
});

test('T19 privacy distinguishes empty exclusions', async ({ page }) => {
  const project = await indexedProject(page);
  project.exclusions = [];
  project.coverage.excluded = [];
  const files = [{ path: 'README.md', count: 2 }, { path: 'service.py', count: 5 }];
  await page.route('**/api/disclosures', route => route.fulfill({ json: { disclosures: { files, actions: [] } } }));
  await start(page, project);
  await page.locator('[data-screen=privacy]').click();
  await expect(page.getByText('目前沒有被排除的檔案')).toBeVisible();
});

test('T23 focused feature selection, depth, layers and explicit context', async ({ page }, info) => {
  const project = layered(await indexedProject(page));
  const feature = project.nodes.find(n => n.name === 'Batch status');
  feature.name = '批次新增';
  const [entry, middle, validate, leaf, outside] = ['batch_status','process_0','process_1','process_2','process_3']
    .map(name => project.nodes.find(n => n.name === name));
  project.layers[entry.path].layer = '入口';
  project.layers['pipeline_6.py'].side = '前端';
  validate.name = 'validateBatchCreateRequest';
  project.symbol_layers = { [validate.id]: '規則' };
  const endpoint = { ...entry, id: 'endpoint', type: 'API', name: 'POST /api/transactions/batch' };
  project.nodes.push(endpoint);
  project.edges = project.edges.filter(e => e.type === 'IMPLEMENTS' && e.source !== outside.id);
  project.edges.push({ type: 'HANDLES', source: entry.id, target: endpoint.id });
  for (const [source, target] of [[entry,middle],[middle,validate],[validate,leaf],[middle,outside]]) {
    project.edges.push({ type:'CALLS', source:source.id, target:target.id, path:source.path, line:1, status:'Verified' });
  }
  await start(page, project);
  await expect(page.locator('#statusLine')).toBeVisible();
  await expect(page.locator('#elapsed')).toBeEmpty();
  await expect(page.locator('#statusLine')).toBeHidden({timeout:6000});
  expect(await page.locator('#statusLine').evaluate(el => el.offsetHeight)).toBe(0);
  const first = page.locator('.matrix tbody tr').first();
  await expect(first.locator('[data-column="入口"] .sym')).toHaveText(endpoint.name);
  await expect(first.locator('[data-column="規則"] .sym')).toHaveText(validate.name);
  await expect(page.locator('#mapPage')).not.toContainText('上限');
  const blocks = page.locator('.graph .nd');
  const visibleIds = () => blocks.evaluateAll(nodes => nodes.map(n => n.dataset.node).sort());
  const block = node => blocks.filter({has:page.locator('title').filter({hasText:node.name})}).first();
  for (const size of [{width:1440,height:900},{width:390,height:844}]) {
    await page.setViewportSize(size);
    const capture = async name => {
      expect(await page.evaluate(() => [...document.querySelectorAll('html,#mapPage,.matrix,.detail:not([inert]) .detail-body,#privacyPage')]
        .every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
      await page.screenshot({path: info.outputPath(name + size.width + '.png')});
    };
    await capture('map');
    await openFeatureReading(page, feature.name);
    await expect(block(validate)).toHaveAttribute('data-layer','規則');
    await expect(block(validate).locator('.stripe')).toHaveCSS('fill','rgb(128, 82, 164)');
    await expect(page.locator('.graph .section')).toHaveText(['前端','後端']);
    await page.locator('#detailPanel').evaluate(el => Promise.all(el.parentElement.getAnimations().map(a => a.finished)));
    const before = await visibleIds();
    const order = await Promise.all([endpoint, entry, middle, validate, leaf].map(async n => (await block(n).boundingBox()).y));
    expect(order.slice(1).every((y,i) => y > order[i])).toBe(true);
    await block(middle).press('Enter');
    await expect(page.locator('.selection-card pre')).toContainText('return');
    expect(await visibleIds()).toEqual([entry.id, middle.id, validate.id, outside.id].sort());
    await expect(page.locator('.graph .ln')).toHaveCount(3);
    await expect(block(middle)).toBeFocused();
    await expect(block(middle)).toHaveAttribute('aria-pressed','true');
    await expect(block(leaf)).toHaveCount(0);
    await expect(page.locator('.graph .section')).toHaveCount(0);
    await expect(page.locator('.peers .external')).toHaveText(outside.name);
    await capture('selected');
    await page.locator('.peers').last().getByText(validate.name).click();
    await expect(block(validate)).toHaveAttribute('aria-pressed','true');
    expect(await visibleIds()).toEqual([middle.id, validate.id, leaf.id].sort());
    await expect(page.locator('.graph .ln')).toHaveCount(2);
    await block(validate).click();
    expect(await visibleIds()).toEqual(before);
    await expect(block(validate)).toBeFocused();
    await expect(block(validate)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.selection-card')).toBeHidden();
    await block(middle).click();
    await page.keyboard.press('Escape');
    await expect(block(middle)).toBeFocused();
    expect(await visibleIds()).toEqual(before);
    await expect(page.locator('.selection-card')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('#detailPanel')).toBeHidden();
    await page.locator('[data-screen=privacy]').click();
    await expect(page.locator('.exclusions')).toBeVisible();
    await capture('privacy');
    await page.locator('[data-screen=map]').click();
  }
  await openFeatureReading(page, feature.name);
  await block(middle).click();
  await page.locator('[data-screen=question]').click();
  await expect(page.locator('#questionContext')).toBeHidden();
  await page.locator('#toggleDetail').click();
  await page.locator('#askNode').click();
  await expect(page.locator('#questionContext')).toContainText(middle.name);
  await page.locator('#questionContext').click();
  await expect(page.locator('#questionContext')).toBeHidden();
});

function missingFrontend(project) {
  layered(project);
  project.entry_paths = { 前端: ['App.vue', ...Array.from({ length: 12 }, (_, i) => 'pages/View' + i + '.vue')] };
  for (const path of project.entry_paths.前端) project.layers[path] = { layer: '入口', side: '前端' };
  project.overview.summary = '批次查詢工具讓操作人員確認資料的處理進度。\n\n系統彙整各階段的結果，提供批次狀態查詢與分類統計。';
  project.overview.risks = ['外部排程服務位於另一個專案，無法確認批次啟動時間。'];
  project.map_source_chars = 200000;
  return project;
}

test('T30 analysis scope keeps version, consent and index checks together', async ({ page }) => {
  const project = missingFrontend(await indexedProject(page));
  project.sending_confirmed = false;
  await start(page, project);
  const next = page.getByRole('button', { name: '補讀前端' });
  await expect(next).toBeDisabled();
  project.sending_confirmed = true;
  project.head = 'b'.repeat(40);
  project.needs_index = true;
  let checked = false;
  await page.route('**/api/index', route => {
    if (checked) {
      project.commit = project.head;
      project.needs_index = false;
    }
    return route.fulfill({ json: { project } });
  });
  await page.reload();
  const scope = page.locator('.side-coverage');
  await expect(scope).toContainText('索引待更新');
  await expect(page.locator('.head p.coverage-warning')).toHaveCount(0);
  await expect(scope.locator('.check-index')).toBeEnabled();
  await expect(next).toBeDisabled();
  checked = true;
  await scope.getByRole('button', { name: '檢查更新' }).click();
  await expect(scope).not.toContainText('索引待更新');
  await expect(page.locator('#mapButton')).toBeEnabled();
  await expect(next).toBeDisabled();
});

test('T30 structure collapses all folders and expands the changed path', async ({ page }) => {
  const project = await indexedProject(page);
  project.files.push({ path: 'web/views/App.vue', implementation_changed: true }, { path: 'docs/guide.md' });
  await start(page, project);
  await page.locator('#toggleStructure').click();
  const tree = page.locator('#fileTree');
  await expect(tree.locator('details')).toHaveCount(3);
  await expect(tree.locator('details[open]')).toHaveCount(0);
  await page.locator('#changedFiles').click();
  await expect(tree.locator('details[open]')).toHaveCount(2);
  await expect(tree.locator('.file')).toHaveText('App.vue');
  await expect(tree.locator('.file')).toBeVisible();
  await page.locator('#allFiles').click();
  await expect(tree.locator('details[open]')).toHaveCount(0);
});

test('T30 analysis status keeps diagnostics inside the file list', async ({ page }) => {
  const project = await indexedProject(page);
  project.coverage.excluded = [{ path: 'excluded.vue', reason: '排除', category: 'custom' }];
  project.coverage.limitations = ['靜態關係僅供參考'];
  project.overview.risks = ['解析器備註'];
  await start(page, project);
  await page.locator('#projectSwitchButton').click();
  await page.getByText('分析狀態', { exact: true }).click();
  const status = page.locator('#coverage');
  await expect(status.locator(':scope > *')).toHaveCount(2);
  await expect(status.locator('p')).toHaveText('結構：完成 · 概述：完成');
  await expect(status.locator('summary')).toHaveText(project.coverage.files + ' 份檔案 · 1 份排除');
  await expect(status.locator('ul')).toBeHidden();
  await status.locator('summary').click();
  await expect(status.locator('li')).toHaveText(['excluded.vue — 排除（自訂）', '靜態關係僅供參考']);
});

test('T30 missing backend and two missing sides each offer one action', async ({ page }) => {
  const project = layered(await indexedProject(page), '前端');
  project.entry_paths = { 後端: ['api.py'], 前端: ['App.vue'] };
  project.layers['api.py'] = { layer: '入口', side: '後端' };
  project.layers['App.vue'] = { layer: '入口', side: '前端' };
  await start(page, project);
  const next = page.locator('.head .continue-reading');
  await expect(next).toHaveText('補讀後端');
  await expect(next).toBeEnabled();
  for (const node of project.nodes) {
    if (node.type === 'Feature') node.evidence = [{ path: 'README.md', start: 1, end: 2 }];
  }
  await page.reload();
  await expect(next).toHaveText('補讀前後端');
  await expect(page.locator('.missing-side summary')).toHaveText(['後端未讀到（1 個入口檔）', '前端未讀到（1 個入口檔）']);
});

test('T30 limit and missing side share one continuation', async ({ page }) => {
  const project = missingFrontend(await indexedProject(page));
  project.overview.sent = { items: [], chars: 100, rounds: 2, limit_reached: true };
  await start(page, project);
  await expect(page.locator('.head .continue-reading')).toHaveText('補讀前端');
  await expect(page.locator('.head')).not.toContainText('再讀一輪');
  await expect(page.locator('.head .limit-info')).toBeVisible();
  await page.route('**/api/map', route => {
    expect(route.request().postDataJSON().continue).toBe(true);
    project.overview.sent = { items: [], chars: 180, rounds: 3, limit_reached: false };
    return route.fulfill({ json: { project } });
  });
  await page.locator('.head .continue-reading').click();
  await expect(page.locator('.head .sent-list summary')).toContainText('共 3 輪');
  await expect(page.locator('.head .continue-reading')).toHaveText('補讀前端');
});

test('T24 T30 continuing a map adds the frontend implementation to the original feature', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const project = missingFrontend(await indexedProject(page));
  const feature = project.nodes.find(node => node.type === 'Feature');
  const sentBefore = project.overview.sent;
  expect(sentBefore.limit_reached).toBe(false);
  let release;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/map', async route => {
    await gate;
    const request = route.request().postDataJSON();
    expect(request.continue).toBe(true);
    expect(request.rebuild).toBeFalsy();
    const node = { id: 'vue-submit', type: 'Symbol', name: 'submitBatch', path: 'App.vue', line: 2, end_line: 4 };
    project.nodes.push(node);
    feature.evidence.push({ path: node.path, start: 2, end: 4 });
    project.edges.push({ type: 'IMPLEMENTS', source: node.id, target: feature.id });
    project.layers[node.path] = { layer: '入口', side: '前端', source: 'model' };
    project.overview.risks = [];
    const read = { kind: 'read', path: node.path, start: 2, end: 4 };
    project.overview.sent = { items: [...sentBefore.items, read], chars: sentBefore.chars + 80, rounds: 2, limit_reached: false };
    return route.fulfill({ json: { project } });
  });
  await start(page, project);
  const cell = page.locator('#featureCatalog tbody tr').filter({ hasText: feature.name }).locator('[data-column="前端"]');
  await expect(cell.getByText('submitBatch')).toHaveCount(0);
  await expect(cell).toHaveText('—');
  const heading = page.getByRole('heading', { name: '專案用途' });
  expect(await heading.evaluate(el => Number(getComputedStyle(el).fontWeight))).toBeGreaterThanOrEqual(600);
  const size = el => parseFloat(getComputedStyle(el).fontSize);
  expect(await heading.evaluate(size)).toBeGreaterThan(await page.locator('.project-description p').first().evaluate(size));
  const scope = page.locator('.side-coverage');
  await expect(scope.locator('.coverage-warning')).toHaveText('前端未讀到（13 個入口檔）');
  expect((await page.locator('body').innerText()).match(/未讀到|未納入|可自行新增說明文件/g)).toEqual(['未讀到']);
  const next = scope.getByRole('button', { name: '補讀前端' });
  await expect(next).toHaveAttribute('title', '最多再送 200,000 字元');
  await expect(next).toBeEnabled();
  const label = await page.getByText('分析範圍', { exact: true }).boundingBox();
  const action = await next.boundingBox();
  expect(label.y).toBeGreaterThanOrEqual(action.y);
  expect(label.y + label.height).toBeLessThanOrEqual(action.y + action.height);
  await page.screenshot({ path: info.outputPath('map-1280x800.png') });
  await scope.locator('summary').click();
  await expect(scope.locator('code')).toHaveText(project.entry_paths.前端);
  await scope.locator('summary').click();
  const sent = page.waitForRequest('**/api/map');
  await next.click();
  try {
    expect((await sent).postDataJSON().continue).toBe(true);
    await expect(next).toBeDisabled();
    expect((await next.boundingBox()).width).toBe(action.width);
  } finally { release(); }
  await expect(cell.getByText('submitBatch')).toBeVisible();
  await expect(page.locator('.head .sent-list summary')).toContainText('共 2 輪');
  await expect(scope).toHaveText('後端 8 個功能 · 前端 1 個功能');
  await expect(scope.locator('.coverage-warning, button')).toHaveCount(0);
  await expect(page.locator('.limits')).toHaveCount(0);
  await expect(next).toHaveCount(0);
});

test('T25b mixed project keeps unlinked test cells and hides absent backend rules', async ({ page }) => {
  const project = layered(await indexedProject(page));
  project.layers['service.py'].side = '前端';
  project.layers['test_service.py'].layer = '測試';
  project.edges = project.edges.filter(edge => edge.type !== 'IMPORTS');
  await start(page, project);
  await expect(page.locator('.matrix th:not(:first-child)')).toHaveText(['前端', '流程', '測試']);
  await expect(page.locator('.matrix [data-column="測試"]')).toHaveText(
    project.nodes.filter(node => node.type === 'Feature').map(() => '—'));
});

test('T25b imported test opens its file and appears on the selection card only for that source', async ({ page }) => {
  const project = await indexedProject(page);
  project.edges = project.edges.filter(edge => edge.type !== 'TESTS');
  const path = 'frontend/tests/submit.test.ts';
  const target = project.nodes.find(node => node.type === 'File' && node.path === 'pipeline_1.py');
  project.layers[target.path] = { side: '前端', layer: '流程' };
  project.layers[path] = { side: '前端', layer: '測試' };
  project.files.push({ path, line_count: 1, language: 'TypeScript' });
  project.nodes.push({ id: path, name: path, type: 'File', path });
  project.edges.push({ type: 'IMPORTS', source: path, target: target.id });
  await start(page, project);
  const rows = page.locator('.matrix tbody tr');
  const frontend = rows.first().locator('[data-column="前端"] .sym').filter({ hasText: 'submit.test.ts' });
  await expect(frontend).toHaveText('submit.test.ts');
  await expect(frontend).toHaveAttribute('title', path);
  const testFile = rows.first().locator('[data-column="測試"] .sym');
  await expect(testFile).toHaveText('test_service.py');
  await expect(testFile).toHaveAttribute('title', 'test_service.py');
  await expect(rows.nth(1).locator('[data-column="測試"]')).toHaveText('—');
  await testFile.click();
  await expect(page.locator('#detailTitle')).toHaveText('test_service.py');
  await expect(page.locator('.src pre')).toContainText('from service import batch_status');
  await page.locator('#closeDetail').click();
  await openFeatureReading(page, 'Batch status');
  await expect(page.locator('#featureFlow .nd')).toHaveCount(8);
  await page.locator('.graph [aria-label="batch_status"]').click();
  await page.locator('.node-more > summary').click();
  const linked = page.locator('.node-more > .sym');
  await expect(linked).toHaveText('test_service.py');
  await linked.click();
  await expect(page.locator('.selection-card h4').first()).toHaveText('test_service.py');
  await expect(page.locator('#featureFlow .nd')).toHaveCount(1);
  await page.getByRole('button', { name: '顯示完整流程' }).click();
  await expect(page.locator('#featureFlow .nd')).toHaveCount(8);
  await page.locator('.graph [aria-label="process_0"]').click();
  await page.locator('.node-more > summary').click();
  await expect(page.locator('.node-more')).toContainText('未找到已連結的測試');
});

test('T25 route, symbol breaks and adjustable details survive reopening', async ({ page }) => {
  const project = layered(await indexedProject(page));
  const feature = project.nodes.find(n => n.name === 'Batch status');
  const handler = project.nodes.find(n => n.name === 'batch_status');
  feature.entry = 'POST /api/transactions/batch';
  project.layers[handler.path].layer = '入口';
  const method = project.nodes.find(n => n.name === 'process_0');
  method.name = 'validateBatch_upload';
  await start(page, project);
  const row = page.locator('.matrix tbody tr').first();
  await expect(row.locator('[data-column="入口"] .sym')).toHaveText(feature.entry);
  await expect(row.locator('.sym').filter({ hasText: method.name }).locator('wbr')).toHaveCount(2);
  await openFeatureReading(page, feature.name);
  await expect(page.locator('#featureFlow .flow-label').filter({ hasText: feature.entry })).toBeVisible();
  await expect(page.locator('#featureFlow .flow-label').filter({ hasText: method.name }).locator('wbr')).toHaveCount(2);
  await expect(page.locator('#detailPanel .explain')).toHaveCount(0);
  const handle = page.getByRole('separator', { name: '調整詳情寬度' });
  const panel = page.locator('#detailPanel');
  await expect(panel).toHaveCSS('width', '520px');
  await handle.press('ArrowLeft');
  await expect(panel).toHaveCSS('width', '540px');
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + 2, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(100, 100);
  await expect(panel).toHaveCSS('width', '900px');
  await page.mouse.move(page.viewportSize().width - 200, 100);
  await page.mouse.up();
  await expect(panel).toHaveCSS('width', '420px');
  await page.reload();
  await expect(panel).toHaveCSS('width', '420px');
  await page.locator('#featureFlow .nd').first().click();
  await expect(page.locator('.selection-card pre')).toHaveCSS('white-space', 'pre');
});

test('T25 map progress and retry after a missed side without a limit', async ({ page }) => {
  const project = await indexedProject(page);
  await start(page, project);
  let release;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/conversation', route => route.fulfill({ json: { conversation: { map_progress: {
    stage: 'model', round: 2, sides: { 後端: { read: 9, total: 24 }, 前端: { read: 3, total: 16 } },
    latest: { path: 'App.vue', start: 7 },
  } } } }));
  await page.route('**/api/map', async route => {
    await gate;
    project.overview.sent = { items: [], chars: 200, limit_reached: false, incomplete_round: 2 };
    await route.fulfill({ json: { project } });
  });
  await page.locator('#mapButton').click();
  try {
    await expect(page.locator('#statusLine')).toContainText('第 2 輪 · 補讀未讀部分 · 後端 已讀 9／24 檔 · 前端 已讀 3／16 檔 · App.vue:7');
    await expect(page.locator('.stop-model')).toHaveCount(1);
  } finally { release(); }
  await expect(page.locator('.head .disclosure')).toContainText('第 2 輪未完成，可重試');
  await expect(page.locator('.head .continue-reading')).toHaveText('重試');
});
