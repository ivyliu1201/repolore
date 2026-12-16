import { test, expect } from '../runtime.mjs';
import { createPreparation } from '../../../web/modules/preparation.js';

function preparationFixture(api) {
  const nodes = ['cached', 'retry', 'success'].map(id => ({ id, name: id, path: 'service.py' }));
  const context = { project: { commit: 'current', head: 'current', overview: {}, nodes }, nodes: new Map(nodes.map(n => [n.id, n])),
    epoch: 1, selected: 'retry', panelOpen: false, busy: false,
    selection: { model: 'original', reasoning_effort: 'low' } };
  const explanations = new Map();
  const preparation = createPreparation({ getContext: () => context, api, explanations,
    notify() {}, setProgress() {}, onDetailsChanged() {}, onTurnComplete() {},
    updateExplanationStatus() {}, refreshFlow() {} });
  return { context, explanations, preparation };
}

test('Preparation owns retry state and preserves batch model selection without DOM', async () => {
  const requests = [];
  const answer = node => ({ node, answer: { commit: 'current', summary: node }, model: 'original' });
  const fixture = preparationFixture(async (url, request) => {
    expect(url).toBe('/api/prepare'); requests.push(request);
    if (request.cached_only) return { answers: [answer('cached')], next: ['retry', 'success'] };
    fixture.context.selection = { model: 'next-model', reasoning_effort: 'high' };
    if (requests.length === 2) return { answers: [answer('success')], errors: [{ node: 'retry', error: 'Temporary failure' }],
      attempted: ['retry', 'success'], next: ['retry'] };
    return { answers: [answer('retry')], attempted: ['retry'], next: [] };
  });
  await fixture.preparation.prepareExplanations();
  expect(requests).toHaveLength(3);
  for (const request of requests.slice(1)) expect(request).toMatchObject({ model: 'original', reasoning_effort: 'low', priority_node: 'retry' });
  expect([...fixture.explanations.keys()].sort()).toEqual(['current:cached', 'current:retry', 'current:success']);
  expect(fixture.preparation.result).toMatchObject({ complete: 3, total: 3, failed: 0 });
  expect(fixture.preparation.currentTurn).toBeNull();
});

test('Preparation refuses late cache results after navigation without DOM', async () => {
  const fixture = preparationFixture(async () => {
    fixture.context.epoch++;
    return { answers: [{ node: 'cached', answer: { commit: 'current', summary: 'Old project' } }] };
  });
  await expect(fixture.preparation.prepareExplanations()).rejects.toMatchObject({ name: 'AbortError' });
  expect(fixture.explanations.size).toBe(0);
});

test('a failed background rewrite keeps the old explanation and stops after two attempts', async () => {
  let attempts = 0;
  const fixture = preparationFixture(async (url, request) => {
    if (request.cached_only) return {
      answers: ['cached', 'retry', 'success'].map(node => ({
        node, answer: { commit: 'current', summary: node }, needs_style_refresh: node === 'retry',
      })),
      pending: ['retry'], next: ['retry'],
    };
    attempts++;
    return { answers: [], errors: [{ node: 'retry', error: '來源驗證失敗' }], attempted: ['retry'], next: ['retry'] };
  });
  await fixture.preparation.prepareExplanations();
  expect(attempts).toBe(2);
  expect(fixture.explanations.get('current:retry')).toMatchObject({ summary: 'retry', generation: { needs_style_refresh: true } });
  expect(fixture.preparation.states.get('current:retry').status).toBe('refresh_failed');
  expect(fixture.preparation.result).toMatchObject({ complete: 2, total: 3, failed: 1 });
  expect(fixture.preparation.hasMissingExplanations()).toBe(true);
});

test('F01 interrupted preparation retains cache without spending a failure retry', async () => {
  let turns=0;
  const answer=id=>({node:id,answer:{commit:'current',summary:id}});
  const fixture=preparationFixture(async (url,request)=>{
    if(request.cached_only) return {answers:[answer('cached')],next:['retry','success']};
    turns++;
    expect(request.exclude).toEqual([]);
    if(turns<3) return {interrupted:true,answers:[],errors:[],attempted:['retry','success'],next:['retry','success']};
    return {answers:[answer('retry'),answer('success')],attempted:['retry','success'],next:[]};
  });
  await fixture.preparation.prepareExplanations();
  expect(turns).toBe(3);
  expect(fixture.preparation.result).toMatchObject({complete:3,failed:0,total:3});
});
import { projectAction, mockNodeExplanations, indexedProject, expandGroups, openFeatureReading } from '../helpers.mjs';

test('A09 cold project does not report empty preparation as completed', async ({ page }) => {
  const project = await indexedProject(page);
  const empty = { ...project, commit: null, overview: null, nodes: [], edges: [], needs_index: true };
  let release, indexed = false;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/project', route => route.fulfill({json:{project:indexed ? project : empty}}));
  await page.route('**/api/index', async route => {
    await gate; indexed = true; await route.fulfill({json:{project}});
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).toContainText('正在閱讀專案');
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

test('P01 real preparation HTTP prepares all nodes with fewer requests and reuses saved explanations', async ({ page }, info) => {
  const batches = [], completed = new Set(), failures = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('response', async response => {
    if (!response.url().endsWith('/api/prepare')) return;
    const body = response.request().postDataJSON();
    batches.push(body);
    const result = await response.json();
    for (const item of result.answers || []) completed.add(item.node);
    failures.push(...(result.errors || []).map(item => item.error));
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  await expect.poll(() => [...completed].sort(), { timeout: 90000 }).toEqual(project.nodes.map(node => node.id).sort());
  expect(batches.length).toBeLessThan(project.nodes.length);
  expect(batches[0].cached_only).toBe(true);
  expect(batches.every(body => body.commit === project.commit)).toBe(true);
  expect(failures).toEqual([]);
  await info.attach('batch-http-counts', { body: JSON.stringify({ nodes: project.nodes.length, requests: batches.length }), contentType: 'application/json' });
  const count = batches.length;
  await openFeatureReading(page, 'Batch status');
  await expect(page.locator('#featureDescription')).toContainText('處理流程');
  expect(batches.length).toBe(count);
  await page.keyboard.press('Escape');
  await projectAction(page, '#leaveButton');
  await projectAction(page, '#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await expect(page.locator('#statusMessage')).toContainText('可以開始問答');
  await expect(page.locator('#cacheState')).toContainText(`${project.nodes.length} / ${project.nodes.length}`);
  expect(batches.slice(count)).toHaveLength(1);
  expect(batches[count].cached_only).toBe(true);
  expect(failures).toEqual([]);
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
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  try {
    await expect(page.locator('#projectCommit')).toHaveText(/[a-f0-9]{12}/, { timeout: 90000 });
    await expect.poll(() => requests.length).toBe(1);
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
    await expect(page.locator('#cacheState')).toContainText('0 /');
    await expect(page.locator('#statusMessage')).toContainText('可以先閱讀功能或提問');
  } finally { release(); }
  await expect(page.locator('#cacheState')).toContainText('快取齊全', { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  expect(requests.map(r => r.node).sort()).toEqual(project.nodes.map(n => n.id).sort());
  expect(requests.every(r => r.commit === project.commit)).toBe(true);
  expect(maximum).toBe(1);
  await expect(page.locator('#statusMessage')).toContainText('可以開始問答');
  await expect(page.locator('#cacheState')).toContainText(`${requests.length} / ${requests.length}`);
  await openFeatureReading(page, 'Batch status');
  await expect(page.locator('#featureDescription')).toContainText('已準備的節點說明。');
  expect(requests.length).toBe(project.nodes.length);
});

test('U01 partial failure keeps completed explanations and retries only missing nodes', async ({ page }) => {
  const requests = []; let failed;
  await mockNodeExplanations(page, route => {
    const body = route.request().postDataJSON(); requests.push(body.node);
    failed ??= body.node;
    if (body.node === failed && requests.filter(id => id === failed).length <= 2) { return route.fulfill({ status: 500, json: { error: 'Synthetic explanation failure' } }); }
    return route.fulfill({ json: { answer: { commit: body.commit, summary: '已準備的說明。', evidence: [], risks: [] } } });
  });
  await page.goto('/');
  if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  const { project } = await (await page.request.get('/api/project')).json();
  await expect(page.locator('#statusLine')).toHaveClass(/error/);
  expect(requests.length).toBe(project.nodes.length + 1);
  await expect(page.locator('#statusMessage')).toContainText('部分說明未完成');
  await expect(page.locator('#cacheState')).toContainText((project.nodes.length - 1) + ' / ' + project.nodes.length + ' · 未完成，可重試');
  const indexRequests = [];
  page.on('request', request => { if (request.url().endsWith('/api/index')) indexRequests.push(request); });
  await page.locator('#analysisDetails > summary').click();
  await page.getByRole('button', { name: '重試未完成說明', exact: true }).click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('#cacheState')).toContainText('快取齊全');
  expect(requests.slice(project.nodes.length + 1)).toEqual([failed]);
  expect(indexRequests).toHaveLength(0);
  await expect(page.locator('#statusLine')).not.toHaveClass(/error/);
});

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
  await openFeatureReading(page, feature.name);
  try {
    expect((await page.locator('#featureSummary').innerText()).split(description).length - 1).toBe(1);
  } finally { release(); }
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  expect((await page.locator('#featureSummary').innerText()).split(description).length - 1).toBe(1);
  await expect(page.locator('#featureDescription')).toContainText('保留不同的處理細節。');
  await expect(page.locator('#featureFlow')).toContainText('仍待確認圖表連動。');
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
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '查看 service.py 說明', exact: true }).click();
  release();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(page.locator('#detailTitle')).toHaveText('service.py');
  await expect(page.locator('#nodeExplanation')).toContainText('已完成的其他節點說明。');
  await expect(page.locator('#nodeExplanation')).not.toContainText('說明尚未完成，可重試或查看來源');
});

test('S03 a late successful explanation stays with its original node', async ({ page }) => {
  const project = await indexedProject(page);
  const previous = project.nodes.find(node => node.name === 'batch_status');
  const explanation = node => ({ node: node.id, answer: {
    commit: project.commit, summary: node.name + ' 的用途說明。', evidence: [], risks: [],
  } });
  let release;
  const gate = new Promise(resolve => release = resolve);
  await page.route('**/api/prepare', async route => {
    if (route.request().postDataJSON().cached_only) return route.fulfill({ json: {
      answers: project.nodes.filter(node => node.id !== previous.id).map(explanation),
      pending: [previous.id], next: [previous.id],
    } });
    await gate;
    await route.fulfill({ json: { answers: [explanation(previous)], attempted: [previous.id], pending: [] } });
  });
  const started = page.waitForRequest(request => request.url().endsWith('/api/prepare') && !request.postDataJSON().cached_only);
  await page.goto('/');
  const open = name => page.getByRole('button', { name: '查看 ' + name + ' 說明', exact: true }).click();
  try {
    await started;
    await page.getByRole('button', { name: 'Batch status', exact: true }).click();
    await expandGroups(page);
    await open('batch_status');
    await page.keyboard.press('Escape');
    await open('service.py');
    await expect(page.locator('#nodeExplanation')).toContainText('service.py 的用途說明。');
  } finally { release(); }
  await expect(page.locator('#cacheState')).toContainText('快取齊全');
  await expect(page.locator('#detailTitle')).toHaveText('service.py');
  await expect(page.locator('#nodeExplanation')).toContainText('service.py 的用途說明。');
  await expect(page.locator('#nodeExplanation')).not.toContainText('batch_status 的用途說明。');
  await page.keyboard.press('Escape');
  await open('batch_status');
  await expect(page.locator('#nodeExplanation')).toContainText('batch_status 的用途說明。');
});

test('B04 B05 preparation permits questions and source reading between turns', async ({ page }) => {
  const project = await indexedProject(page);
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
  await expect(page.locator('#statusMessage')).toContainText('可以先閱讀功能或提問');
  await openFeatureReading(page, nodes[0].name);
  await expect(page.locator('#featureDescription')).toContainText('已驗證的節點用途');
  await page.locator('#featureFlow .feature-sources > summary').click();
  await page.locator('#featureFlow .feature-sources .evidence-button').first().click();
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
  // A prompt follow-up owns the worker before another background turn starts.
  expect(turns).toBe(1);
  await page.locator('#questionInput').fill('立即追問');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  expect(turns).toBe(1);
  await expect(page.locator('#cacheState')).toContainText('3 / 3 · 快取齊全', { timeout: 15000 });
  expect(turns).toBe(2);
  await page.locator('#questionInput').fill('已完成說明仍保持完成嗎？');
  await page.locator('#questionInput').press('Enter');
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  await expect(page.locator('#cacheState')).toContainText('3 / 3 · 快取齊全');
});

for (const persistent of [false, true]) test(`B03 preparation retries invalid nodes once (${persistent ? 'persistent' : 'transient'})`, async ({ page }) => {
  const project = await indexedProject(page);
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
  await expect(page.locator('#cacheState')).toContainText(persistent ? '未完成，可重試' : '1 / 1 · 快取齊全');
  expect(turns).toBe(2);
});
