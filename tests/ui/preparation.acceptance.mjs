// Real HTTP/model preparation; no route mocks. Each cold run uses a new volume.
import { chromium, expect } from './runtime.mjs';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const output = path.resolve(process.env.PUA_OUTPUT || 'artifacts/preparation/cold-1');
const baseline = process.env.PUA_BASELINE === '1';
const limit = baseline ? 1800 : 600;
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
function workerCommand(args) {
  const volume = process.env.PUA_VOLUME;
  if (!volume) throw new Error('Warm verification requires the explicitly scoped PUA_VOLUME');
  const names = execFileSync('docker', ['ps', '--filter', 'volume=' + volume, '--format', '{{.Names}}'], {encoding:'utf8'}).trim().split(/\r?\n/).filter(Boolean);
  if (names.length !== 1) throw new Error('Expected exactly one test worker for ' + volume);
  return execFileSync('docker', ['exec', names[0], ...args], {encoding:'utf8', maxBuffer:16 * 1024 * 1024});
}
const workerFile = file => workerCommand(['cat', '/data/' + file]);
const telemetry = () => workerFile('project.timings.jsonl').trim().split('\n').map(JSON.parse);
const cacheDigests = () => JSON.parse(workerCommand(['python', '-c', "import json,hashlib; items=json.load(open('/data/project.explanations.json')); print(json.dumps([{'node':x['node'],'sha256':hashlib.sha256(json.dumps(x,sort_keys=True).encode()).hexdigest()} for x in items]))"]));
try {
  await page.goto(process.env.PUA_WEB_URL || 'http://127.0.0.1:8768');
  await page.locator('#folderButton').waitFor();
  started = performance.now();
  await page.locator('#folderButton').click();
  let ready = null, first = null, feature = null, selected = null, featureReady = null;
  while ((performance.now() - started) / 1000 < limit) {
    if (ready === null && await page.locator('#questionInput').isEnabled()) ready = (performance.now() - started) / 1000;
    if (first === null && results.length) first = (performance.now() - started) / 1000;
    if (!feature && ready !== null) {
      const snapshot = (await (await page.request.get(new URL('/api/project', page.url()).href)).json()).project;
      feature = snapshot.nodes.find(n => n.type === 'Feature' && /上傳|upload/i.test(n.name)) || snapshot.nodes.find(n => n.type === 'Feature');
      if (feature) {
        await page.getByRole('button', { name: feature.name, exact: true }).click();
        selected = (performance.now() - started) / 1000;
      }
    }
    if (featureReady === null && results.some(item => item.node === feature?.id)) featureReady = (performance.now() - started) / 1000;
    if (ready !== null && results.length && /節點說明.*已完成/.test(await page.locator('#cacheState').textContent())) break;
    if (/未完成，可重試/.test(await page.locator('#cacheState').textContent())) break;
    await page.waitForTimeout(500);
  }
  const seconds = (performance.now() - started) / 1000;
  const project = (await (await page.request.get(new URL('/api/project', page.url()).href)).json()).project;
  const completed = new Set(results.map(item => item.node));
  const expected = new Set(project?.nodes.map(node => node.id));
  const complete = Boolean(project?.commit && !project.needs_index && expected.size && completed.size === expected.size && [...completed].every(id => expected.has(id)));
  result = { baseline, limit, seconds, ui_ready_seconds: ready, first_result_seconds: first,
    selected_feature: feature?.name, selected_seconds: selected, selected_feature_ready_seconds: featureReady,
    model: await page.locator('#modelSelect').textContent(),
    commit: project?.commit, files: project?.files.length, nodes: project?.nodes.length,
    completed: completed.size, errors, status: await page.locator('#cacheState').textContent(),
    passed: seconds <= limit && complete && errors.length === 0 };
  await page.screenshot({ path: path.join(output, 'overview.png'), fullPage: false });
  await writeFile(path.join(output, 'project.json'), JSON.stringify(project, null, 2));
  await writeFile(path.join(output, 'answers.json'), JSON.stringify(results, null, 2));
  if (result.passed && !baseline) {
    const before = telemetry();
    await writeFile(path.join(output, 'timings-cold.json'), JSON.stringify(before, null, 2));
    if (await page.locator('#detailPanel').isVisible()) await page.keyboard.press('Escape');
    if (await page.locator('#projectSwitchButton').isVisible()) await page.locator('#projectSwitchButton').click();
    await page.locator('#leaveButton').click();
    await expect(page.locator('#emptyPage')).toBeVisible();
    const warm = performance.now(), count = results.length;
    await page.locator('#folderButton').click();
    await expect(page.locator('#cacheState')).toContainText('已完成', {timeout:20000});
    await expect(page.locator('.send-button')).toBeEnabled();
    const warmSeconds = (performance.now() - warm) / 1000;
    const after = telemetry();
    const warmNodes = new Set(results.slice(count).map(item => item.node));
    result.warm = {seconds:warmSeconds, completed:warmNodes.size,
      model_calls:after.filter(r => r.stage === 'model').length - before.filter(r => r.stage === 'model').length};
    result.passed = warmSeconds <= 10 && result.warm.model_calls === 0 && warmNodes.size === expected.size && [...expected].every(id => warmNodes.has(id));
    await writeFile(path.join(output, 'timings-warm.json'), JSON.stringify(after, null, 2));
  }
  if (result.passed && process.env.PUA_LEGACY_REFRESH === '1') {
    const before = cacheDigests(), calls = telemetry();
    await page.getByRole('button', {name:feature.name, exact:true}).click();
    await page.getByRole('button', {name:'查看 ' + feature.name + ' 說明', exact:true}).click();
    await expect(page.locator('#nodeStatus')).toContainText('舊說明可讀');
    await page.screenshot({path:path.join(output, 'legacy-before.png')});
    const refreshed = page.waitForResponse(r => r.url().endsWith('/api/explain'), {timeout:300000});
    await page.locator('#retryExplanation').click();
    const updated = await (await refreshed).json();
    expect(updated.error).toBeUndefined();
    await expect(page.locator('#nodeStatus')).toContainText('目前格式已驗證');
    await page.screenshot({path:path.join(output, 'legacy-after.png')});
    const after = cacheDigests();
    expect(after.filter(x => x.node !== feature.id)).toEqual(before.filter(x => x.node !== feature.id));
    const addedCalls = telemetry().filter(x => x.stage === 'model').length - calls.filter(x => x.stage === 'model').length;
    expect(addedCalls).toBe(1);
    result.legacy_refresh = {node:feature.id, unchanged:before.length - 1, model_calls:addedCalls};
    await writeFile(path.join(output, 'legacy-updated.json'), JSON.stringify(updated, null, 2));
  }
  if (!result.passed) { if (await page.locator('#detailPanel').isVisible()) await page.keyboard.press('Escape'); if (await page.locator('#projectSwitchButton').isVisible()) await page.locator('#projectSwitchButton').click(); await page.locator('#leaveButton').click(); }
} catch (error) {
  result = {...result, passed:false, failure:String(error)};
  await page.screenshot({path:path.join(output, 'failure.png')}).catch(() => {});
  throw error;
} finally {
  await Promise.allSettled(reads);
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ ...result, events }, null, 2));
  console.log(JSON.stringify(result));
  await browser.close();
}
if (!result?.passed) process.exitCode = 1;
