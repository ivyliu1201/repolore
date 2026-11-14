// Real project acceptance. Reuse the selected project and its existing analysis.
import { chromium, expect } from './runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const output = path.resolve('artifacts/frontend', process.env.PUA_UI_RUN || 'workspace-native');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: false, slowMo: 650 });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
const errors = []; page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto('http://127.0.0.1:8766');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 330000 });
  const { project } = await (await page.request.get('http://127.0.0.1:8766/api/project')).json();
  expect(project?.commit).toBeTruthy();
  const features = project.nodes.filter(n => n.type === 'Feature');
  const candidates = features.map(feature => {
    const ids = new Set(project.edges.filter(e => e.type === 'IMPLEMENTS' && e.target === feature.id).map(e => e.source));
    const relations = project.edges.filter(e => !['CONTAINS', 'IMPLEMENTS'].includes(e.type) && (ids.has(e.source) || ids.has(e.target)));
    const nodes = new Set([...ids, ...relations.flatMap(e => [e.source, e.target])]);
    return { feature, ids: [...ids], relations, nodes: [...nodes] };
  }).sort((a, b) => b.nodes.length - a.nodes.length);
  const dense = candidates[0];
  const evidence = { project: project.name, commit: project.commit, totalNodes: project.nodes.length, totalEdges: project.edges.length, feature: dense.feature.name, implementationNodes: dense.ids.length, relatedNodes: dense.nodes.length, relations: dense.relations.length, sizes: [], errors };
  for (const size of [{ width: 1366, height: 768 }, { width: 1780, height: 900 }]) {
    await page.setViewportSize(size); await page.reload();
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 330000 });
    await expect(page.locator('.graph-node.feature')).toHaveCount(features.length);
    await expect(page.locator('#detailPanel')).toBeHidden();
    await page.screenshot({ path: path.join(output, `overview-${size.width}.png`) });
    await page.getByRole('button', { name: dense.feature.name, exact: true }).click();
    await expect(page.locator('#detailPanel')).toBeHidden();
    await page.screenshot({ path: path.join(output, `feature-${size.width}.png`) });
    evidence.sizes.push({ ...size, graph: await page.locator('#graphViewport').boundingBox(), zoom: await page.locator('#zoomValue').textContent(), groups: await page.locator('.relation-group').allTextContents() });
    if (process.argv.includes('--inspect')) continue;
    const method = project.nodes.find(n => dense.ids.includes(n.id) && n.type === 'Symbol');
    expect(method).toBeTruthy();
    const groupNames = await page.locator('.relation-group').evaluateAll(ns => ns.map(n => n.getAttribute('aria-label')));
    for (const name of groupNames) {
      await page.getByRole('button', { name, exact: true }).click();
    }
    const visible = await page.locator('.graph-node[data-node]').evaluateAll(ns => ns.map(n => n.dataset.node));
    expect(visible).toEqual(expect.arrayContaining(dense.nodes));
    await page.screenshot({ path: path.join(output, `expanded-${size.width}.png`) });
    const methodNode = page.locator('.graph-node').filter({ has: page.locator('.node-label', { hasText: method.name }) }).filter({ hasText: method.path });
    await methodNode.first().click();
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 330000 });
    await expect(page.locator('#nodeExplanation')).toContainText('資料輸入');
    await expect(page.locator('#nodeExplanation')).toContainText('資料輸出');
    await expect(page.locator('#nodeExplanation')).toContainText('處理流程');
    await page.screenshot({ path: path.join(output, `method-${size.width}.png`) });
    await page.locator('#technicalDetails summary').click();
    await page.locator('#viewSource').click();
    await expect(page.locator('#sourceCommit')).toContainText(project.commit.slice(0, 12));
    expect(await page.locator('.code-line.highlight').evaluateAll(ns => ns.map(n => Number(n.dataset.line)))).toContain(method.line);
    await page.locator('#closeReader').click();
    await page.locator('#askNode').click();
    await expect(page.locator('#questionContext')).toContainText(method.name);
    await expect(page.locator('.suggested-question')).toHaveCount(3);
    await page.locator('.suggested-question').first().click();
    await expect(page.locator('#questionInput')).toHaveValue(new RegExp(method.name));
    const composer = await page.locator('#questionForm').boundingBox();
    expect(composer.y + composer.height).toBeLessThanOrEqual(size.height);
    await page.screenshot({ path: path.join(output, `question-${size.width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(size.height);
  }
  expect(errors).toEqual([]);
  await writeFile(path.join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
} finally { await browser.close(); }
