// Real project acceptance. Reuse the selected project and its existing analysis.
import { chromium, expect } from './runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const output = path.resolve('artifacts/frontend', process.env.PUA_UI_RUN || 'workspace-native');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: false, slowMo: 650 });
const page = await browser.newPage({ baseURL: process.env.PUA_WEB_URL || 'http://127.0.0.1:8766', viewport: { width: 1366, height: 768 } });
const errors = []; page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto('/');
  await expect(page.locator('#mapButton')).toBeEnabled({ timeout: 330000 });
  const { project } = await (await page.request.get('/api/project')).json();
  expect(project.map.status, 'Select an indexed project with a current feature map').toBe('current');
  const features = project.nodes.filter(node => node.type === 'Feature');
  const nodes = new Map(project.nodes.map(node => [node.id, node]));
  const candidates = features.map(feature => {
    const ids = new Set(project.edges.filter(edge => edge.type === 'IMPLEMENTS' && edge.target === feature.id).map(edge => edge.source));
    const endpoints = project.nodes.filter(node => node.type === 'API' && feature.evidence?.some(
      ref => ref.path === node.path && ref.start <= node.line && node.line <= ref.end));
    for (const api of endpoints) ids.add(api.id);
    const method = [...ids].map(id => nodes.get(id)).find(node => node.type === 'Symbol' &&
      (!endpoints.length || (project.symbol_layers?.[node.id] || project.layers[node.path]?.layer) !== '入口'));
    return { feature, ids, method };
  }).filter(row => row.method).sort((a, b) => b.ids.size - a.ids.size);
  expect(candidates.length, 'A mapped method is required').toBeGreaterThan(0);
  const { feature, ids, method } = candidates[0];
  const sources = new Set([...feature.evidence.map(ref => ref.path), ...[...ids].map(id => nodes.get(id).path)]);
  const tests = new Set(project.edges.filter(edge => {
    if (edge.type !== 'IMPORTS') return false;
    const source = nodes.get(edge.source), target = nodes.get(edge.target);
    return source?.type === 'File' && target?.type === 'File' && sources.has(target.path)
      && project.layers[source.path]?.layer === '測試' && project.layers[target.path]?.layer !== '測試';
  }).map(edge => edge.source));
  const evidence = { project: project.name, commit: project.commit, feature: feature.name, implementations: ids.size, sizes: [] };
  for (const size of [{ width: 1366, height: 768 }, { width: 1780, height: 900 }]) {
    await page.setViewportSize(size);
    await page.locator('[data-screen="map"]').click();
    if (await page.locator('#closeDetail').isVisible()) await page.locator('#closeDetail').click();
    const table = page.locator('#featureCatalog');
    await expect(table.locator('.fname')).toHaveCount(features.length);
    const row = table.locator('tr').filter({ has: page.getByRole('button', { name: feature.name, exact: true }).and(page.locator('.fname')) });
    const rendered = await row.locator('.sym').evaluateAll(nodes => nodes.map(node => node.dataset.node));
    for (const id of rendered) expect(ids.has(id) || tests.has(id)).toBe(true);
    for (const id of tests) expect(rendered.filter(item => item === id)).toHaveLength(1);
    for (const id of ids) if (!rendered.includes(id)) {
      const node = nodes.get(id);
      expect(project.symbol_layers?.[id] || project.layers[node.path]?.layer).toBe('入口');
      await expect(row.locator('[data-column="入口"] .sym').first()).toBeVisible();
    }
    await page.screenshot({ path: path.join(output, `overview-${size.width}.png`) });
    await row.locator('.fname').click();
    await expect(page.locator('#detailTitle')).toHaveText(feature.name);
    const sides = new Set(feature.evidence.map(ref => project.layers[ref.path]?.side).filter(Boolean));
    await expect(row.locator('.side-markers .filled')).toHaveCount(sides.size);
    const graph = page.locator('#featureFlow .graph');
    const files = new Set([...ids].map(id => nodes.get(id).path));
    await expect(graph.locator('.nd')).toHaveCount(ids.size > 14 ? files.size : ids.size);
    evidence.sizes.push({ ...size, graph: await graph.boundingBox(), nodes: await graph.locator('.nd').count() });
    await page.screenshot({ path: path.join(output, `feature-${size.width}.png`) });
    if (process.argv.includes('--inspect')) continue;
    // Dense graphs group by file. The expanded matrix retains every individual method.
    await page.locator('#closeDetail').click();
    const index = rendered.indexOf(method.id);
    await row.locator('.sym').nth(index).click();
    await expect(page.locator('.selection-card h4').first()).toContainText(method.name);
    await expect(page.locator('.selection-card .label').first()).toContainText(method.path);
    await expect(page.locator('.src pre i').first()).toHaveText(String(method.line));
    await page.locator('#viewSource').click();
    await expect(page.locator('#sourceCommit')).toHaveAttribute('title', project.commit);
    await expect(page.locator('.code-line.highlight')).toHaveAttribute('data-line', String(method.line));
    await page.locator('#closeReader').click();
    await page.locator('#askNode').click();
    await expect(page.locator('#questionContext')).toContainText(method.name);
    if (await page.locator('.question-welcome').isVisible()) {
      const suggestions = page.locator('.suggested-question');
      await expect(suggestions).toHaveCount(3);
      await suggestions.first().click();
      expect(await page.locator('#questionInput').inputValue()).toContain(method.name);
    }
    const composer = await page.locator('#questionForm').boundingBox();
    expect(composer.y + composer.height).toBeLessThanOrEqual(size.height);
    await page.screenshot({ path: path.join(output, `question-${size.width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(size.height);
  }
  expect(errors).toEqual([]);
  await writeFile(path.join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
} finally { await browser.close(); }
