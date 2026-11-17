import { test, expect } from '../runtime.mjs';
import { indexedProject, mockNodeExplanations } from '../helpers.mjs';

test('M01 selecting a feature starts at its purpose and flow instead of skipping to the graph', async ({ page }, info) => {
  const project = await indexedProject(page), feature = project.nodes.find(n => n.type === 'Feature');
  const claims = Array.from({length:6}, (_, i) => ({text:'流程／步驟 ' + (i+1) + '：' + '確認資料後讀取狀態，並保留查證來源。'.repeat(10), status:'Verified', flow:true, kind:'code', evidence:[{path:'service.py',start:1,end:2}]}));
  await mockNodeExplanations(page, route => route.fulfill({json:{answer:{commit:project.commit,summary:'讀取批次狀態。',reading:{version:1,claims},claims,evidence:claims[0].evidence,risks:[]}}}));
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, {timeout:90000});
  await page.getByRole('button',{name:feature.name,exact:true}).click();
  await expect(page.locator('#featureFlow > h3')).toBeInViewport();
  await expect(page.locator('#featureFlow > h3')).toBeFocused();
  await expect(page.locator('#featureFlow > ol > li')).toHaveCount(6);
  await expect(page.locator('#featureDescription')).toBeInViewport();
  await page.screenshot({path:info.outputPath('flow-start.png')});
});

test('M02 catalog and graph remain accessible on desktop and phone with readable source roundtrip', async ({ page }, info) => {
  const project=await indexedProject(page), feature=project.nodes.find(n=>n.type==='Feature');
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await expect(page.locator('#catalogHeading h2')).toHaveText('功能');
  await expect(page.locator('.workspace-kicker,.empty-eyebrow,.empty-journey')).toHaveCount(0);
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    const card=page.locator('#featureCatalog').getByRole('button',{name:feature.name,exact:true});
    await expect(card).toBeVisible();
    await expect(page.locator('#graphViewport')).toBeHidden();
    await page.locator('#toggleCatalogGraph').click();
    await expect(page.locator('#graphViewport')).toBeVisible();
    await page.locator('#toggleCatalogGraph').click();
    await expect(card).toBeVisible();
    await card.click();
    const explain=page.locator('#featureFlow .flow-read');
    await explain.click();
    await page.locator('#technicalDetails > summary').click();
    await page.locator('#sourceList button').first().click();
    await expect(page.locator('#readerPage')).toBeVisible();
    await page.locator('#closeReader').click();
    await page.locator('#closeDetail').click();
    await expect(explain).toBeFocused();
    await page.locator('#breadcrumbs').getByRole('button',{name:'專案總覽',exact:true}).click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:info.outputPath('catalog-'+width+'.png')});
  }
});

test('M03 M04 local search ranks exact symbols, bounds results, supports keyboard and preserves drafts', async ({ page }) => {
  const project=await indexedProject(page);
  const original=project.nodes.find(n=>n.type==='Symbol');
  project.nodes.push(...Array.from({length:85},(_,i)=>({...original,id:'search-'+i,name:'targetMore'+i,description:'搜尋用途 資料驗證'})), {...original,id:'exact-target',name:'target',description:'搜尋用途 資料驗證'});
  project.preparation_version=1;
  await page.route('**/api/project',route=>route.fulfill({json:{project}}));
  await page.route('**/api/prepare',route=>route.fulfill({json:{answers:project.nodes.map(n=>({node:n.id,answer:{commit:project.commit,summary:'已保存的說明。'}})),next:[]}}));
  let asked=0; page.on('request',r=>{if(r.url().endsWith('/api/ask'))asked++;});
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await page.getByRole('button',{name:'問答',exact:true}).click();
  await page.locator('#questionInput').fill('保留尚未送出的問題');
  await page.keyboard.press('Control+k');
  await expect(page.locator('#quickLocate')).toBeFocused();
  await page.locator('#quickLocate').fill('target');
  await expect(page.locator('#locateResults .locate-result')).toHaveCount(30);
  await expect(page.locator('#locateResults .locate-result').first()).toContainText('target ·');
  await page.getByRole('button',{name:'顯示更多結果',exact:true}).click();
  await expect(page.locator('#locateResults .locate-result')).toHaveCount(60);
  await page.locator('#quickLocate').fill('搜尋用途 資料驗證');
  await expect(page.locator('#locateResults .locate-result')).toHaveCount(30);
  await page.locator('#quickLocate').press('ArrowDown');
  await expect(page.locator('#locateResults .locate-result').first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#locateResults .locate-result').nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#locateResults')).toBeHidden();
  await expect(page.locator('#quickLocate')).toBeFocused();
  await page.getByRole('button',{name:'問答',exact:true}).click();
  await expect(page.locator('#questionInput')).toHaveValue('保留尚未送出的問題');
  await page.keyboard.press('Control+k');
  await page.locator('#quickLocate').fill('target');
  await page.locator('#quickLocate').press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('.graph-node.selected')).toHaveAttribute('data-node','exact-target');
  await page.locator('.graph-node.selected .node-explain').click();
  await expect(page.locator('#closeDetail')).toBeFocused();
  await page.keyboard.press('Control+k');
  await expect(page.locator('#closeDetail')).toBeFocused();
  await expect(page.locator('#detailPanel')).toBeVisible();
  expect(asked).toBe(0);
});
