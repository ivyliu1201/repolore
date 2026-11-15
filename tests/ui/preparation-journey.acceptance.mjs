// Visible real-model journey against preparation_server; no API/model mocks.
import { chromium, expect } from './runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const output = path.resolve(process.env.PUA_OUTPUT || 'artifacts/preparation/journey');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
await page.context().tracing.start({ screenshots: true, snapshots: true });
await page.addInitScript(() => {
  window.acceptanceClicks = [];
  document.addEventListener('click', event => {
    const target = event.target.closest('button,a');
    if (target) window.acceptanceClicks.push({ at: Date.now(), id: target.id, screen: target.dataset.screen, text: target.textContent.slice(0, 70), trusted: event.isTrusted });
  }, true);
});
const cdp = await page.context().newCDPSession(page);
const { windowId } = await cdp.send('Browser.getWindowForTarget');
await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal', width: 1620, height: 1000 } });
const errors = [], answers = [], findings = {};
let preparationStarted = false;
page.on('request', request => {
  if (request.url().endsWith('/api/prepare') && !request.postDataJSON()?.cached_only) preparationStarted = true;
});
page.on('pageerror', error => errors.push(error.message));
const questions = [
  '我剛接手這個專案，這個系統在做什麼？建議先從哪個功能開始看？',
  '使用者按下確認上傳後，實際由哪個方法處理？檔案真的會送到伺服器嗎？',
  '如果要在上傳時限制檔案不能超過 10 MB，超過就顯示提示，需要改哪些地方？應該測哪些情況？',
  '那請只給我三個最重要的修改步驟。',
  '目前主管審核通過後，系統會自動把檔案傳給外部系統嗎？',
];
try {
  await page.goto(process.env.PUA_WEB_URL || 'http://127.0.0.1:8768');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('#questionInput')).toBeEnabled({ timeout: 240000 });
  if (process.env.PUA_CANCEL_PREPARATION === '1') {
    await expect.poll(() => preparationStarted).toBe(true);
    const cancelledAt = performance.now();
    await page.locator('#leaveButton').click();
    await expect(page.locator('#emptyPage')).toBeVisible();
    findings.cancel_seconds = (performance.now() - cancelledAt) / 1000;
    await page.locator('#folderButton').click();
    await expect(page.locator('#questionInput')).toBeEnabled({ timeout: 240000 });
  }
  const initial = (await (await page.request.get(new URL('/api/project', page.url()).href)).json()).project;
  await page.locator('[data-screen="question"]').click();
  if (await page.locator('.user-question').count()) await page.locator('#newConversation').click();
  await page.locator('[data-screen="map"]').click();
  findings.commit = initial.commit;
  findings.started_with_status = await page.locator('#cacheState').textContent();
  const feature = initial.nodes.find(n => n.type === 'Feature' && /工作台|監控|待審/.test(n.name)) || initial.nodes.find(n => n.type === 'Feature');
  const nodeSelector = '.graph-node[data-node=' + JSON.stringify(feature.id) + ']';
  await page.locator(nodeSelector + ' .node-select').click();
  await page.locator(nodeSelector + ' .node-explain').click();
  await expect(page.locator('#detailTitle')).toHaveText(feature.name);
  await page.screenshot({ path: path.join(output, 'feature.png') });
  const sourceButton = page.locator('#flowList .evidence-button').first();
  const sourceStart = performance.now();
  await sourceButton.click();
  await expect(page.locator('#sourceCommit')).toHaveAttribute('title', initial.commit, { timeout: 30000 });
  findings.source_seconds = (performance.now() - sourceStart) / 1000;
  await page.screenshot({ path: path.join(output, 'source.png') });
  await page.locator('#closeReader').click();
  await expect(page.locator('#detailTitle')).toHaveText(feature.name);
  await page.locator('#askNode').click();
  await expect(page.locator('#questionContext')).toContainText(feature.name);
  await page.locator('#questionContext').click();
  await expect(page.locator('#questionContext')).toBeHidden();
  for (const [index, question] of questions.entries()) {
    await expect(page.locator('#questionInput')).toBeEnabled({ timeout: 240000 });
    await page.locator('#questionInput').fill(question);
    const started = performance.now();
    const response = page.waitForResponse(r => r.url().endsWith('/api/ask'), { timeout: 300000 });
    await page.locator('#questionInput').press('Enter');
    if (index === 0) {
      findings.pending_text = await page.locator('.pending-answer').textContent();
      await page.locator('[data-screen="map"]').click();
      await expect(page.locator('#mapPage')).toBeVisible();
    }
    const result = await (await response).json();
    if (result.error) throw new Error(result.error);
    const seconds = (performance.now() - started) / 1000;
    answers.push({ question, seconds, ...result, project: undefined });
    await writeFile(path.join(output, 'answers.json'), JSON.stringify(answers, null, 2));
    if (index === 0) {
      await expect(page.locator('#answerNotification')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('#assistantStatus')).toHaveText('未讀');
      await page.screenshot({ path: path.join(output, 'notification.png') });
      await page.locator('#answerNotification button').click();
    }
    await expect(page.locator('.pending-answer')).toHaveCount(0);
    await writeFile(path.join(output, `rendered-${index + 1}.txt`), await page.locator('.agent-answer').last().innerText());
    await page.screenshot({ path: path.join(output, `answer-${index + 1}.png`) });
    console.log(JSON.stringify({ question: index + 1, seconds, waiting: result.waiting_seconds }));
  }
  await expect(page.locator('#cacheState')).toContainText('已完成', { timeout: 600000 });
  findings.final_preparation = await page.locator('#cacheState').textContent();
  for (const [width, height] of [[1366, 768], [1600, 900], [1780, 900], [1100, 760], [390, 844]]) {
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: width + 20, height: height + 100 } });
    await page.setViewportSize({ width, height });
    await page.locator('[data-screen="map"]').click();
    if (await page.locator('#breadcrumbs button').count()) await page.locator('#breadcrumbs button').first().click();
    await page.screenshot({ path: path.join(output, `map-${width}.png`) });
    await page.locator('[data-screen="question"]').click();
    await page.screenshot({ path: path.join(output, `chat-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    (findings.windows ||= []).push(await page.evaluate(() => ({ innerWidth, innerHeight, outerWidth, outerHeight, availableWidth: screen.availWidth, availableHeight: screen.availHeight })));
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  const reopenStart = performance.now();
  await page.locator('#leaveButton').click();
  await expect(page.locator('#emptyPage')).toBeVisible();
  const selectedAt = performance.now();
  findings.reopen_started_at = new Date().toISOString();
  await page.locator('#folderButton').click();
  await expect(page.locator('#cacheState')).toContainText('已完成', { timeout: 20000 });
  findings.reopen_seconds = (performance.now() - selectedAt) / 1000;
  findings.reopen_finished_at = new Date().toISOString();
  expect(findings.reopen_seconds).toBeLessThanOrEqual(10);
  findings.leave_and_reopen_seconds = (performance.now() - reopenStart) / 1000;
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('.user-question')).toHaveCount(5);
  await page.reload();
  await expect(page.locator('#cacheState')).toContainText('已完成', { timeout: 20000 });
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('.user-question')).toHaveCount(5);
  await page.locator('#newConversation').click();
  await expect(page.locator('.question-welcome')).toBeVisible();
  findings.new_conversation_kept_index = (await (await page.request.get(new URL('/api/project', page.url()).href)).json()).project.commit === initial.commit;
  findings.errors = errors;
  expect(errors).toEqual([]);
} catch (error) {
  findings.failure = String(error);
  await page.screenshot({ path: path.join(output, 'failure.png') });
  throw error;
} finally {
  findings.clicks = await page.evaluate(() => window.acceptanceClicks);
  await writeFile(path.join(output, 'findings.json'), JSON.stringify(findings, null, 2));
  await page.context().tracing.stop({ path: path.join(output, 'trace.zip') });
  await browser.close();
}
