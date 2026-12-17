import { test, expect } from '../runtime.mjs';
import { indexedProject, mockNodeExplanations } from '../helpers.mjs';

test('a feature awaiting plain-language copy leads with its catalog purpose and retains the full original', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  feature.description = '一次登記多筆收入或支出。';
  const evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const oldSummary = 'Worker 驗證非空陣列後產生 UUID，最後寫入交易。';
  const risk = '中途失敗時，前面已記下的帳目可能保留。';
  const old = { commit: project.commit, summary: oldSummary, evidence, risks: [risk], claims: [
    { text: 'createBatchTransactions 呼叫 Worker。', status: 'Verified', kind: 'code', evidence },
  ] };
  let release, started = false;
  const waiting = new Promise(resolve => { release = resolve; });
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.route('**/api/explanations', route => route.fulfill({ json: {
      answers: project.nodes.map(node => node.id === feature.id
        ? { node: node.id, answer: old, needs_style_refresh: true }
        : { node: node.id, answer: { commit: project.commit, summary: node.name } }),
      total: project.nodes.length, pending: [feature.id],
    } }));
  await page.route('**/api/explain', async route => {
    expect(route.request().postDataJSON().refresh).toBe(true);
    started = true; await waiting;
    const summary = '把同一天的幾筆收支一起記下來。';
    return route.fulfill({ json: { answer: {
      commit: project.commit, summary, risks: [risk], evidence, claims: [{ text: summary, kind: 'code', status: 'Verified', evidence }],
    } } });
  });
  await page.goto('/');
  try {
    await page.locator('#featureCatalog').getByRole('button', { name: feature.name, exact: true }).click();
    await expect(page.locator('#featureDescription')).toHaveText(feature.description);
    await expect(page.locator('.feature-risks')).toContainText(risk);
    expect(started).toBe(false);
    await page.locator('#featureFlow .flow-refresh').click();
    await expect.poll(() => started).toBe(true);
    await expect(page.locator('#featureFlow .feature-reading-status')).toContainText('更新中');
    const prior = page.locator('#featureFlow .feature-supporting');
    await expect(prior.getByText(oldSummary, { exact: true })).toBeHidden();
    await prior.locator(':scope > summary').press('Enter');
    await expect(prior.getByText(oldSummary, { exact: true })).toBeVisible();
    await expect(prior.locator('.claim-evidence')).toHaveAttribute('data-evidence', project.commit + ':service.py:1:2');
  } finally { release(); }
  await expect(page.locator('#featureDescription')).toHaveText('把同一天的幾筆收支一起記下來。');
  await expect(page.locator('#featureFlow')).not.toContainText(oldSummary);
  await expect(page.locator('#featureFlow')).not.toContainText('把同一天的幾筆收支一起記下來。');
  await expect(page.locator('#featureFlow .feature-risks')).toContainText(risk);
});

test('PM10 feature reading has one catalog entry, visible limits and contextual question', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  const evidence = [{path:'service.py',start:1,end:2}];
  const claims = [{text:'流程／讀取狀態後回傳 ready。',status:'Verified',kind:'code',flow:true,evidence},
    {text:'只有 ready 狀態才能繼續下傳。',status:'Verified',kind:'code',evidence},
    {text:'技術細節／呼叫端必須傳入批次識別碼。',status:'Verified',kind:'code',evidence}];
  await mockNodeExplanations(page, route => route.fulfill({json:{answer:{commit:project.commit,summary:'查詢批次目前狀態，不會修改批次。',claims,reading:{version:1,claims},evidence,risks:['外部排程是否重試尚未確認。']}}}));
  let asks = 0; page.on('request', r => { if(r.url().endsWith('/api/ask')) asks++; });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await expect(page.locator('#featureCatalog .catalog-item').first().getByRole('button')).toHaveCount(1);
  await expect(page.locator('#assistantButton')).toHaveCount(0);
  await page.getByRole('button',{name:feature.name,exact:true}).click();
  await expect(page.locator('#featureDescription')).toContainText('不會修改批次');
  await expect(page.locator('#featureFlow > ol > li')).toHaveCount(1);
  await expect(page.locator('#featureFlow .feature-risks')).toContainText('外部排程是否重試尚未確認');
  await expect(page.locator('#featureFlow > .answer-point')).toContainText('只有 ready 狀態');
  const extra=page.locator('#featureFlow .feature-supporting');
  await expect(page.locator('#featureFlow > ol + .feature-supporting + .feature-sources')).toHaveCount(1);
  await expect(extra.locator('.answer-point')).toBeHidden();
  await extra.locator(':scope > summary').click();
  await expect(extra.getByText('呼叫端必須傳入批次識別碼。', { exact: true })).toBeVisible();
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:info.outputPath('feature-'+width+'.png')});
  }
  await page.locator('#featureFlow .flow-ask').click();
  await expect(page.locator('#questionContext')).toContainText(feature.name);
  await page.locator('#questionInput').fill('保留這份未送出的問題');
  await page.getByRole('button',{name:'功能地圖',exact:true}).click();
  await page.locator('#featureFlow .flow-ask').click();
  await expect(page.locator('#questionInput')).toHaveValue('保留這份未送出的問題');
  expect(asks).toBe(0);
});

test('PM15 legacy structured summary keeps one flow in the feature reader', async ({page}) => {
  const project=await indexedProject(page), feature=project.nodes.find(n=>n.type==='Feature');
  const evidence=[{path:'service.py',start:1,end:2}];
  const claims=[{text:'流程／讀取狀態後回傳 ready。',status:'Verified',kind:'code',flow:true,evidence}];
  await mockNodeExplanations(page, route=>route.fulfill({json:{answer:{commit:project.commit,summary:'**處理流程**\n1. 讀取狀態後回傳 ready。',reading:{version:1,claims},evidence,risks:[]}}}));
  await page.goto('/'); await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await page.getByRole('button',{name:feature.name,exact:true}).click();
  await expect(page.locator('#featureDescription ol > li')).toHaveCount(1);
  await expect(page.locator('#featureFlow > ol')).toHaveCount(0);
  await page.locator('.feature-supporting > summary').click();
  await expect(page.locator('.feature-supporting .claim-evidence')).toBeVisible();
});

test('feature reading separates legacy technical sections from purpose and visible limits', async ({ page }) => {
  const project = await indexedProject(page), feature = project.nodes.find(node => node.type === 'Feature');
  const evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const summary = '**這個方法是什麼**\n查詢批次狀態。\n\n**資料輸入**\n需要 batch_id。\n\n**資料輸出**\n回傳 ready。\n\n**處理流程**\n1. 讀取登記資料。\n2. 顯示結果。\n\n**使用限制**\n無法查詢已刪除的批次。';
  await mockNodeExplanations(page, route => route.fulfill({ json: { answer: {
    commit: project.commit, summary, reading: { version: 1, claims: [] }, evidence, risks: [],
  } } }));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  const intro = page.locator('#featureDescription');
  await expect(intro.getByText('查詢批次狀態。', { exact: true })).toBeVisible();
  await expect(intro.getByText('無法查詢已刪除的批次。', { exact: true })).toBeVisible();
  await expect(intro.getByText('需要 batch_id。', { exact: true })).toBeHidden();
  const technical = intro.getByText('查看技術細節', { exact: true });
  await technical.focus();
  await technical.press('Enter');
  await expect(intro.getByText('需要 batch_id。', { exact: true })).toBeVisible();
  const flow = intro.getByText('查看完整流程', { exact: true });
  await flow.click();
  await expect(intro.locator('ol > li')).toHaveText(['讀取登記資料。', '顯示結果。']);
  await expect(page.locator('#featureFlow')).not.toContainText('證據不足以呈現逐步流程');
  await page.locator('#featureFlow .flow-refresh').click();
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
  await expect(intro.getByText('需要 batch_id。', { exact: true })).toBeVisible();
  await expect(intro.locator('ol > li').first()).toBeVisible();
  await page.locator('#featureFlow .feature-sources > summary').click();
  await page.locator('#featureFlow .feature-sources .evidence-button').first().click();
  await expect(page.locator('#readerPage')).toBeVisible();
});

test('a missing purpose falls back to the catalog while preserving a cached limit and its source', async ({ page }) => {
  const project = await indexedProject(page), features = project.nodes.filter(node => node.type === 'Feature');
  const evidence = [{ path: 'service.py', start: 1, end: 2 }];
  const claims = [{ text: '生效條件／必須有查詢權限。', kind: 'code', status: 'Verified', evidence }];
  await mockNodeExplanations(page, route => {
    const { node } = route.request().postDataJSON();
    return route.fulfill({ json: { answer: { commit: project.commit,
      ...(node === features[0].id ? { summary: '## 使用限制\n無法讀取已刪除的批次。' } : {}),
      reading: { version: 1, claims }, evidence, risks: [] } } });
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
  for (const feature of features.slice(0, 2)) {
    const card = page.locator('#featureCatalog').getByRole('button', { name: feature.name, exact: true });
    await card.click();
    await expect(page.locator('#featureDescription > p').first()).toHaveText(feature.description);
    await expect(page.getByText('必須有查詢權限。', { exact: true }).first()).toBeVisible();
    if (feature === features[0]) await expect(page.getByText('無法讀取已刪除的批次。', { exact: true })).toBeVisible();
    const source = page.locator('#featureFlow .claim-evidence').first();
    await expect(source).toHaveAttribute('data-evidence', project.commit + ':service.py:1:2');
    if (feature === features[1]) {
      const refreshed = page.waitForResponse(response =>
        response.url().endsWith('/api/explain') && response.request().postDataJSON().refresh === true);
      await page.locator('#featureFlow .flow-refresh').click();
      await refreshed;
      await expect(page.locator('#featureFlow .flow-refresh')).toBeEnabled();
      await expect(page.locator('#featureDescription > p').first()).toHaveText(feature.description);
    }
    await page.locator('#breadcrumbs').getByRole('button', { name: '專案總覽', exact: true }).click();
  }
});

test('PM16 narrow feature reading expands implementation graph only when requested', async ({page}) => {
  const project=await indexedProject(page),feature=project.nodes.find(n=>n.type==='Feature');
  await page.setViewportSize({width:390,height:844});
  await page.goto('/'); await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await page.getByRole('button',{name:feature.name,exact:true}).click();
  await expect(page.locator('#graphViewport')).toBeHidden();
  await page.locator('#implementationGraph > summary').click();
  await expect(page.locator('#graphViewport')).toBeVisible();
  await expect.poll(async () => {
    const box=await page.locator('.graph-node.feature').boundingBox();
    const viewport=await page.locator('#graphViewport').boundingBox();
    return Boolean(box && viewport && box.width>100 && box.x>=viewport.x && box.x+box.width<=viewport.x+viewport.width);
  }).toBe(true);
  await page.locator('#implementationGraph > summary').click();
  await page.locator('#quickLocate').fill('batch_status');
  await page.locator('#locateResults button').first().click();
  await expect(page.locator('#graphViewport')).toBeVisible();
  await expect(page.locator('.graph-node.selected')).toContainText('batch_status');
});

test('PM11 initial indexing does not present an empty graph or failure warning', async ({page}) => {
  const project=await indexedProject(page);
  await page.route('**/api/project',route=>route.fulfill({json:{project:{...project,commit:null,nodes:[],edges:[],overview:null,coverage:null,needs_index:true}}}));
  let release; const gate=new Promise(resolve=>release=resolve);
  await page.route('**/api/index',async route=>{await gate; await route.fulfill({json:{project}}).catch(()=>{});});
  try {
    await page.goto('/');
    await expect(page.locator('#statusLine')).toHaveClass(/busy/);
    await expect(page.locator('#mapWorkspace')).toBeHidden();
    await expect(page.locator('#coverageNotice')).toBeEmpty();
    await expect(page.locator('.project-description')).toContainText('完成後會自動顯示');
    await expect(page.locator('#overviewMore')).toBeHidden();
    await expect(page.locator('#toggleOverview')).toBeHidden();
    await expect(page.locator('#projectSwitchButton')).toBeEnabled();
  } finally {release();}
});
