import { test, expect } from '../runtime.mjs';
import { projectAction, mockNodeExplanations, indexedProject, expandGroups } from '../helpers.mjs';

test('P23 deep narrow map switches to a bounded chat without carrying page scroll', async ({ page }) => {
  await indexedProject(page);
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');
  await expect(page.locator('#questionInput')).toBeEnabled({timeout:90000});
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await page.evaluate(() => scrollTo(0,document.documentElement.scrollHeight));
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
  const mapScroll=await page.evaluate(() => scrollY);
  await page.locator('[data-screen="question"]').click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  const form=await page.locator('#questionForm').boundingBox();
  expect(form.y+form.height).toBeLessThanOrEqual(845);
  expect(form.y+form.height).toBeGreaterThanOrEqual(840);
  await page.locator('[data-screen="map"]').click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(mapScroll,0);
});

// Existing rendering scenarios specify per-node answers. Adapt those explicit
// doubles to the additive batch transport; real batching is exercised by P01.

test('U03 dialog close and ask controls remain aligned for long titles at supported sizes', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Symbol');
  feature.name = '現金趨勢分析：跨月份收支累積與年度淨現金流查詢';
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { commit: project.commit, summary: feature.description, evidence: [], risks: [] } } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.locator('#quickLocate').fill(feature.name);
  await page.locator('#locateResults button').first().click();
  const plus = page.locator('.graph-node.selected .node-explain');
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

test.describe('R04 R19 actual window layout', () => {
  test.use({ viewport: null });
  test('chat stays beside navigation and wheel scrolling works after window resize', async ({ page }, info) => {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal', width: 1280, height: 720 } });
    await page.goto('/');
    if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
    await page.getByRole('button', { name: '問答', exact: true }).click();
    const nav = await page.locator('#mainNavigation').boundingBox();
    const chat = await page.locator('#questionPage').boundingBox();
    expect(chat.x - nav.x - nav.width).toBeLessThanOrEqual(16);
    const welcome = await page.locator('.question-welcome').boundingBox();
    // §17.10 uses a centered reading column inside the adjacent chat workspace.
    expect(welcome.width).toBeLessThanOrEqual(880);
    expect(welcome.x).toBeGreaterThanOrEqual(chat.x);
    expect(welcome.x + welcome.width).toBeLessThanOrEqual(chat.x + chat.width);
    expect(Math.abs((welcome.x - chat.x) - (chat.x + chat.width - welcome.x - welcome.width))).toBeLessThanOrEqual(20);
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

test('S04 narrow dialog stays reachable and graph can be dragged', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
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

test('T07 R01 R02 dense maps, relations and responsive geometry', async ({ page }, info) => {
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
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
      await page.setViewportSize(size);
      // Q04 defaults to a catalog on narrow overview; explicitly inspect the graph.
      if (!await page.locator('#graphViewport').isVisible()) await page.locator('#toggleCatalogGraph').click();
      await page.locator('#fitMap').click(); await assertGeometry();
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
  await expect(page.locator('.graph-node.feature')).toHaveCount(1);
  await expect(page.locator('.connections path[data-type="navigation"]')).toHaveCount(16);
  await expect(page.locator('.connections path[data-source="project"]')).toHaveCount(0);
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
