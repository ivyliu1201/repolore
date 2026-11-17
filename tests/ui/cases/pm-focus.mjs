import { test, expect } from '../runtime.mjs';
import { indexedProject, mockNodeExplanations } from '../helpers.mjs';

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
  await expect(extra.locator('.answer-point')).toBeHidden();
  await extra.locator(':scope > summary').click();
  await expect(extra).toContainText('批次識別碼');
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

test('PM11 initial preparation does not present an empty graph or failure warning', async ({page}) => {
  const project=await indexedProject(page);
  await page.route('**/api/project',route=>route.fulfill({json:{project:{...project,commit:null,nodes:[],edges:[],overview:null,coverage:null,needs_index:true}}}));
  let release; const gate=new Promise(resolve=>release=resolve);
  await page.route('**/api/index',async route=>{await gate; await route.fulfill({json:{project}}).catch(()=>{});});
  try {
    await page.goto('/');
    await expect(page.locator('#statusLine')).toHaveClass(/busy/);
    await expect(page.locator('#mapWorkspace')).toBeHidden();
    await expect(page.locator('#coverageNotice')).toBeEmpty();
    await expect(page.locator('.project-description')).toContainText('正在建立專案概述');
    await expect(page.locator('#projectSwitchButton')).toBeEnabled();
  } finally {release();}
});
