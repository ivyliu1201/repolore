// Real HTTP/model preparation; no route mocks. Each cold run uses a new volume.
import { chromium } from './runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const output = path.resolve(process.env.PUA_OUTPUT || 'artifacts/preparation/cold-1');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const events = [], errors = [], results = [], reads = [];
let started;
page.on('pageerror', error => errors.push(error.message));
page.on('response', response => {
  if (!/\/api\/(index|prepare|ask)$/.test(response.url())) return;
  reads.push(response.json().then(result => {
    events.push({ action: response.url().split('/').at(-1), seconds: (performance.now() - started) / 1000,
      complete: result.answers?.length, failed: result.errors?.length, pending: result.pending?.length, error: result.error, node_errors: result.errors });
    if (result.answers) results.push(...result.answers);
    console.log(JSON.stringify(events.at(-1)));
  }));
});
let result;
try {
  await page.goto(process.env.PUA_WEB_URL || 'http://127.0.0.1:8768');
  await page.locator('#folderButton').waitFor();
  started = performance.now();
  await page.locator('#folderButton').click();
  let ready = null, first = null;
  while ((performance.now() - started) / 1000 < 600) {
    if (ready === null && await page.locator('#questionInput').isEnabled()) ready = (performance.now() - started) / 1000;
    if (first === null && results.length) first = (performance.now() - started) / 1000;
    if (/節點說明.*已完成/.test(await page.locator('#cacheState').textContent())) break;
    if (/未完成，可重試/.test(await page.locator('#cacheState').textContent())) break;
    await page.waitForTimeout(500);
  }
  const seconds = (performance.now() - started) / 1000;
  const project = (await (await page.request.get(new URL('/api/project', page.url()).href)).json()).project;
  const completed = new Set(results.map(item => item.node));
  result = { seconds, ui_ready_seconds: ready, first_result_seconds: first,
    commit: project?.commit, files: project?.files.length, nodes: project?.nodes.length,
    completed: completed.size, errors, status: await page.locator('#cacheState').textContent(),
    passed: seconds <= 600 && completed.size === project?.nodes.length && errors.length === 0 };
  await page.screenshot({ path: path.join(output, 'overview.png'), fullPage: false });
  await writeFile(path.join(output, 'project.json'), JSON.stringify(project, null, 2));
  await writeFile(path.join(output, 'answers.json'), JSON.stringify(results, null, 2));
  if (!result.passed) { if (await page.locator('#detailPanel').isVisible()) await page.keyboard.press('Escape'); await page.locator('#leaveButton').click(); }
} finally {
  await Promise.allSettled(reads);
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ ...result, events }, null, 2));
  console.log(JSON.stringify(result));
  await browser.close();
}
if (!result?.passed) process.exitCode = 1;
