// Reopen real, validated answers to inspect the final frontend without another model call.
import { chromium, expect } from './runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const output = path.resolve(process.env.PUA_OUTPUT || 'artifacts/productization/layout-final');
await mkdir(output, { recursive:true });
const browser = await chromium.launch({ headless:false });
const page = await browser.newPage({ viewport:{width:1600,height:900} });
page.setDefaultTimeout(25000);
const errors=[], evidence=[], warm={trace_started_after_measurement:true};
let tracing=false;
page.on('pageerror', e => errors.push(e.message));
const shot = name => page.screenshot({path:path.join(output,name+'.png')});
try {
  await page.goto(process.env.PUA_WEB_URL || 'http://127.0.0.1:8773');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('.send-button')).toBeEnabled({timeout:20000});
  if (process.env.PUA_LAYOUT_REUSE !== '1') {
  if (await page.locator('#projectSwitchButton').isVisible()) await page.locator('#projectSwitchButton').click(); await page.locator('#leaveButton').click();
  await expect(page.locator('#emptyPage')).toBeVisible();
  warm.started_at=new Date().toISOString();
  const reopening=performance.now();
  await page.locator('#folderButton').click();
  await expect(page.locator('.send-button')).toBeEnabled({timeout:20000});
  warm.seconds=(performance.now()-reopening)/1000;
  warm.finished_at=new Date().toISOString();
  await writeFile(path.join(output,'warm.json'),JSON.stringify(warm,null,2));
  expect(warm.seconds).toBeLessThanOrEqual(10);
  }
  await page.context().tracing.start({screenshots:true,snapshots:true}); tracing=true;
  const project=(await (await page.request.get(new URL('/api/project',page.url()).href)).json()).project;
  const aiFeature=project.nodes.find(n => n.type==='Feature' && /AI|自然語言/.test(n.name));
  const feature=project.nodes.find(n => n.type==='Feature' && /收入與支出/.test(n.name));
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('.user-question')).toHaveCount(6);
  // The archived baseline has no flow/inline-preview UI; compare its warm open
  // with the same timer and model/conversation checks, without new-UI assertions.
  if (process.env.PUA_BASELINE !== '1') {
  const answer=page.locator('.agent-answer').nth(1);
  await expect(answer.locator('.answer-point').first()).toBeVisible();
  await expect(page.locator('.agent-answer').first()).toContainText('閱讀順序');
  for (const [width,height] of [[1366,768],[1600,900],[1780,900],[1100,760],[390,844]]) {
    await page.setViewportSize({width,height});
    await page.locator('[data-screen="map"]').click();
    if (await page.locator('#breadcrumbs button').count()) await page.locator('#breadcrumbs button').first().click();
    await page.evaluate(() => scrollTo(0,0));
    await expect(page.locator('#techStack')).toBeHidden();
    await shot('overview-'+width);
    await page.getByRole('button',{name:aiFeature.name,exact:true}).click();
    await page.locator('#featureFlow').scrollIntoViewIfNeeded();
    const focusedGraph = await page.locator('#graphViewport').evaluate(n => ({
      height: n.scrollHeight, width: n.scrollWidth,
      nodes: n.querySelectorAll('.graph-node').length,
      collapsed: n.querySelectorAll('.relation-group[aria-expanded="false"]').length,
    }));
    await shot('document-flow-'+width);
    for (let i=0; i<100 && await page.locator('.relation-group[aria-expanded="false"]').count(); i++) {
      await page.locator('.relation-group[aria-expanded="false"]').first().click();
    }
    await page.locator('#zoomScale').fill('125');
    await expect(page.locator('#zoomValue')).toHaveText('125%');
    await page.locator('#zoomScale').fill('100');
    await page.getByRole('button',{name:'parseQuickAddRequest',exact:true}).scrollIntoViewIfNeeded();
    const expandedGraph = await page.locator('#graphViewport').evaluate(n => ({
      height: n.scrollHeight, width: n.scrollWidth, nodes: n.querySelectorAll('.graph-node').length,
    }));
    await shot('ai-dense-'+width);
    await page.locator('#breadcrumbs button').first().click();
    await page.getByRole('button',{name:feature.name,exact:true}).click();
    await page.locator('#featureFlow').scrollIntoViewIfNeeded();
    await shot('flow-'+width);
    const implementation=page.locator('#featureFlow button').filter({hasText:'查看實作'}).first();
    const implementationGroup=implementation.locator('..');
    if (await implementationGroup.evaluate(n => n.tagName==='DETAILS' && !n.open)) await implementationGroup.locator('summary').click();
    await expect(implementation).toBeVisible();
    const methodLabel=await implementation.textContent();
    await implementation.click();
    await expect(page.locator('#detailPanel')).toBeVisible();
    await shot('method-'+width);
    await page.keyboard.press('Escape');
    await expect(implementation).toBeFocused();
    for (let i=0; i<100 && await page.locator('.relation-group[aria-expanded="false"]').count(); i++) {
      await page.locator('.relation-group[aria-expanded="false"]').first().click();
    }
    await page.locator('#zoomScale').fill('100');
    await page.locator('#graphViewport').scrollIntoViewIfNeeded();
    const viewport=page.locator('#graphViewport');
    await viewport.evaluate(n => n.scrollLeft=Math.max(0,n.scrollWidth-n.clientWidth)/2);
    await page.getByRole('button',{name:'createBatchTransactions',exact:true}).scrollIntoViewIfNeeded();
    await shot('dense-'+width);
    const featureTrigger=page.getByRole('button',{name:'查看 '+feature.name+' 說明',exact:true});
    await featureTrigger.scrollIntoViewIfNeeded();
    const position=await viewport.evaluate(n => [n.scrollLeft,n.scrollTop]);
    await featureTrigger.click();
    await shot('feature-'+width);
    const cite=page.locator('#featureFlow .claim-evidence').first();
    for (const parent of await cite.locator('xpath=ancestor::details').all()) {
      if (!await parent.evaluate(element => element.open)) await parent.locator(':scope > summary').click();
    }
    await cite.locator('summary').click();
    await expect(cite.locator('.evidence-excerpt')).toBeVisible();
    await cite.scrollIntoViewIfNeeded();
    await shot('citation-'+width);
    const full=cite.getByRole('button',{name:'開啟完整來源',exact:true});
    await full.click();
    await expect(page.locator('#sourceCommit')).toHaveAttribute('title',project.commit);
    await shot('source-'+width);
    await page.locator('#closeReader').click();
    await expect(full).toBeFocused();
    await page.keyboard.press('Escape');
    await expect.poll(() => viewport.evaluate(n => [n.scrollLeft,n.scrollTop])).toEqual(position);
    await page.locator('[data-screen="question"]').click();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await answer.locator('.answer-point').first().scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => scrollY)).toBe(0);
    const questionBox=await page.locator('#questionForm').boundingBox();
    expect(questionBox.y+questionBox.height).toBeLessThanOrEqual(height+1);
    expect(questionBox.y+questionBox.height).toBeGreaterThanOrEqual(height-4);
    await shot('chat-'+width);
    await page.locator('.agent-answer').nth(4).scrollIntoViewIfNeeded();
    await shot('change-'+width);
    await page.locator('.agent-answer').last().scrollIntoViewIfNeeded();
    await shot('three-steps-'+width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    evidence.push({width,height,method:methodLabel,commit:project.commit,ai_graph:{focused:focusedGraph,expanded:expandedGraph}});
  }
  }
  expect(errors).toEqual([]);
  await page.reload();
  await expect(page.locator('.send-button')).toBeEnabled({timeout:20000});
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('.user-question')).toHaveCount(6);
  await writeFile(path.join(output,'findings.json'),JSON.stringify({passed:true,warm,evidence,errors},null,2));
} catch(error) {
  await shot('failure');
  await writeFile(path.join(output,'findings.json'),JSON.stringify({failure:String(error),warm,evidence,errors},null,2));
  throw error;
} finally {
  if (tracing) await page.context().tracing.stop({path:path.join(output,'trace.zip')});
  await browser.close();
}
