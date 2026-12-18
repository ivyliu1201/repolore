import { test, expect } from '../runtime.mjs';
import { projectAction, mockNodeExplanations, indexedProject, expandGroups, openFeatureReading } from '../helpers.mjs';

test('A09 cold project does not report an empty cache as completed', async ({ page }) => {
  const project = await indexedProject(page);
  const empty = { ...project, commit: null, overview: null, nodes: [], edges: [], needs_index: true };
  let release, indexed = false;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/project', route => route.fulfill({json:{project:indexed ? project : empty}}));
  await page.route('**/api/index', async route => {
    await gate; indexed = true; await route.fulfill({json:{project}});
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).toContainText('正在建立本機索引');
  await expect(page.locator('#cacheState')).toHaveText('尚未索引');
  await expect(page.locator('#cacheState')).not.toContainText('已完成');
  release();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, {timeout:90000});
  await expect(page.locator('.graph-node.feature')).toHaveCount(project.nodes.filter(n => n.type === 'Feature').length);
});

test('A11 explicit single-node refresh keeps old prose after failure and replaces it after retry', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  await page.route('**/api/project', route => route.fulfill({json:{project}}));
  let updates=0;
  await mockNodeExplanations(page, route => {
    const request=route.request().postDataJSON();
    if (request.refresh && ++updates === 1) return route.fulfill({status:503,json:{error:'受控更新失敗'}});
    const claim={text:'流程／新的查證流程',status:'Verified',flow:true,label:'程式來源已查證',evidence:[{path:'service.py',start:1,end:2}]};
    return route.fulfill({json:{answer:{commit:project.commit,summary:request.refresh?'新版說明':'舊版可讀說明',evidence:[],risks:[],...(request.refresh?{reading:{version:1,claims:[claim]}}:{})},model:'synthetic-a'}});
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await openFeatureReading(page, feature.name);
  await expect(page.locator('#featureDescription')).toContainText('舊版可讀說明');
  await page.locator('#featureFlow .flow-refresh').click();
  await expect(page.locator('#featureFlow .feature-reading-status')).toContainText('更新失敗');
  await expect(page.locator('#featureDescription')).toContainText('舊版可讀說明');
  await page.locator('#featureFlow .flow-refresh').click();
  await expect(page.locator('#featureDescription')).toContainText('新版說明');
  await expect(page.locator('#featureFlow')).toContainText('新的查證流程');
  expect(updates).toBe(2);
});

test('P01 U01 opening a method is local and one explicit explanation survives reopening', async ({ page }) => {
  const project = await indexedProject(page);
  const method = project.nodes.find(n => n.type === 'Symbol' && n.name === 'batch_status');
  const calls = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/\/api\/(explanations|explain|prepare)$/.test(request.url())) {
      calls.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
    }
  });
  const open = async () => {
    await openFeatureReading(page, 'Batch status');
    await expandGroups(page);
    await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
  };
  const load = { path: '/api/explanations', body: { commit: project.commit } };
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await open();
  expect(calls).toEqual([load]);
  await expect(page.locator('#nodeStatus')).toHaveText('尚未產生說明');
  await page.locator('#detailPanel').getByRole('button', { name: '產生說明', exact: true }).click();
  await expect(page.locator('#nodeExplanation')).toContainText('處理流程');
  const original = await page.locator('#nodeExplanation').textContent();
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({ path: '/api/explain', body: { commit: project.commit, node: method.id } });
  expect(calls[1].body.refresh).toBeUndefined();
  await page.keyboard.press('Escape');
  await projectAction(page, '#leaveButton');
  await expect(page.locator('#emptyPage')).toBeVisible();
  await projectAction(page, '#folderButton');
  await expect(page.locator('#statusMessage')).toContainText('可以開始問答');
  await open();
  await expect(page.locator('#nodeExplanation')).toHaveText(original);
  expect(calls).toEqual([load, calls[1], load]);
  expect(errors).toEqual([]);
});

test('U02 repeated feature introduction appears once before and after explanation loading', async ({ page }) => {
  const project = await indexedProject(page);
  const description = '後端提供區間收支累積趨勢：同月按日、跨月按月；亦計算年度逐月淨現金流與累積額。年度趨勢圖及查詢起日決定年份的畫面連動為文件支持，實作未確認。';
  const feature = project.nodes.find(n => n.type === 'Feature'); feature.description = description;
  let release, started = false;
  const waiting = new Promise(resolve => release = resolve);
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/explanations', route => route.fulfill({ json: {
    answers: [], total: project.nodes.length, pending: project.nodes.map(n => n.id),
  } }));
  await page.route('**/api/explain', async route => {
    const { node, commit } = route.request().postDataJSON();
    if (node === feature.id) { started = true; await waiting; }
    await route.fulfill({ json: { answer: { commit, summary: description + '\n\n## 處理流程\n保留不同的處理細節。', evidence: [], risks: ['仍待確認圖表連動。'] } } });
  });
  await page.goto('/');
  await openFeatureReading(page, feature.name);
  await page.locator('#featureFlow').getByRole('button', { name: '產生說明', exact: true }).click();
  await expect.poll(() => started).toBe(true);
  try {
    expect((await page.locator('#featureSummary').innerText()).split(description).length - 1).toBe(1);
  } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect((await page.locator('#featureSummary').innerText()).split(description).length - 1).toBe(1);
  await expect(page.locator('#featureDescription')).toContainText('保留不同的處理細節。');
  await expect(page.locator('#featureFlow')).toContainText('仍待確認圖表連動。');
});

for (const failed of [false, true]) test(`S03 late explanation stays with its node (failed=${failed})`, async ({ page }) => {
  const project = await indexedProject(page);
  const previous = project.nodes.find(node => node.name === 'batch_status');
  const explanation = node => ({ node: node.id, answer: {
    commit: project.commit, summary: node.name + ' 的用途說明。', evidence: [], risks: [],
  } });
  let release;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/explanations', route => route.fulfill({ json: {
    answers: project.nodes.filter(node => node.id !== previous.id).map(explanation),
    pending: [previous.id], total: project.nodes.length,
  } }));
  await page.route('**/api/explain', async route => {
    await gate;
    if (failed) return route.fulfill({ status: 500, json: { error: 'Previous node failed' } });
    await route.fulfill({ json: { answer: explanation(previous).answer } });
  });
  await page.goto('/');
  const open = name => page.getByRole('button', { name: '查看 ' + name + ' 說明', exact: true }).click();
  try {
    await openFeatureReading(page, 'Batch status');
    await expandGroups(page);
    await open('batch_status');
    await page.locator('#detailPanel').getByRole('button', { name: '產生說明', exact: true }).click();
    await expect(page.locator('#nodeStatus')).toHaveText('正在產生說明');
    await page.keyboard.press('Escape');
    await open('service.py');
    await expect(page.locator('#nodeExplanation')).toContainText('service.py 的用途說明。');
  } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('#detailTitle')).toHaveText('service.py');
  await expect(page.locator('#nodeExplanation')).toContainText('service.py 的用途說明。');
  await expect(page.locator('#nodeExplanation')).not.toContainText('batch_status 的用途說明。');
  await expect(page.locator('#nodeExplanation')).not.toContainText('說明尚未完成，可重試或查看來源');
  await page.keyboard.press('Escape');
  await open('batch_status');
  if (failed) {
    await expect(page.locator('#nodeStatus')).toContainText('說明失敗');
    await expect(page.locator('#detailPanel').getByRole('button', { name: '產生說明', exact: true })).toBeEnabled();
  } else {
    await expect(page.locator('#cacheState')).toContainText('快取齊全');
    await expect(page.locator('#nodeExplanation')).toContainText('batch_status 的用途說明。');
  }
});
