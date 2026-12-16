// Actual UI and Docker SDK; the server provides native or explicitly controlled selection.
// No HTTP route overrides or synthetic input events.
import { chromium, expect } from './runtime.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const output = path.resolve('artifacts/frontend', process.env.PUA_UI_RUN || 'clean-native');
await mkdir(output, { recursive: true });
const fixture = JSON.parse(await readFile(path.join(output, 'fixture.json'), 'utf8'));
const reading = process.argv.includes('--reading');
const usage = process.argv.includes('--usage');
const restore = process.argv.includes('--restore-conversation'), ime = process.argv.includes('--ime'), layout = process.argv.includes('--layout');
const browser = await chromium.launch({ headless: false, slowMo: 650, args: ['--start-maximized'] });
// Manual input follows the real window; fixed emulation can extend beyond its visible content area.
const page = await browser.newPage({ baseURL: process.env.PUA_WEB_URL || 'http://127.0.0.1:8766', viewport: null });
const errors = []; page.on('pageerror', error => errors.push(error.message));
const prepared = [], responses = [];
if (usage) page.on('response', response => {
  if (!response.url().endsWith('/api/prepare')) return;
  responses.push(response.json().then(result => {
    const request = response.request().postDataJSON();
    for (const item of result.answers || []) {
      // Rule-based and derived answers have no model. The cache returns an explicit null.
      prepared.push({ request: { ...request, node: item.node }, model: null, ...item });
    }
    console.log('EXPLANATION_READY: ' + prepared.length);
  }));
});
const idle = () => expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: usage ? 900000 : 330000 });
const conversation = async () => (await (await page.request.get('/api/conversation')).json()).conversation;
const send = async question => {
  const response = page.waitForResponse(r => r.url().endsWith('/api/ask'), { timeout: 330000 });
  await page.locator('#questionInput').fill(question); await page.locator('#questionInput').press('Enter');
  const result = await (await response).json();
  expect(result.error).toBeUndefined(); expect(result.ok).not.toBe(false); await idle();
  return result;
};
async function chooseModel(id) {
  const { models } = await (await page.request.get('/api/models')).json();
  await page.locator('#modelSelect').click();
  await page.getByRole('menuitem', { name: models.find(m => m.id === id).name, exact: true }).click();
  await page.getByRole('menuitemradio', { name: '預設', exact: true }).click();
}
async function expectModel(id) {
  const { models } = await (await page.request.get('/api/models')).json();
  await expect(page.locator('#modelSelect')).toContainText((models.find(m => m.id === id)?.name || id) + ' · ');
}
try {
  await page.goto('/'); await idle();
  const initial = await (await page.request.get('/api/project')).json();
  if (reading) await writeFile(path.join(output, 'original-project.json'), JSON.stringify({ path: initial.project?.path, commit: initial.project?.commit }, null, 2));
  if (initial.project?.path !== fixture.repository) {
    const selection = page.waitForResponse(r => r.url().endsWith('/api/select-folder'), { timeout: 600000 });
    await page.locator('#folderButton').click();
    console.log('NATIVE_PICKER: select owned fixture ' + fixture.repository);
    const selected = await (await selection).json();
    expect(selected.cancelled).not.toBe(true); expect(selected.project.path).toBe(fixture.repository); await idle();
  }
  await expect(page.locator('#statusLine')).not.toHaveClass(/error/);
  const { project } = await (await page.request.get('/api/project')).json();
  expect(project.path).toBe(fixture.repository); expect(project.commit).toBe(fixture.commit);
  if (usage) {
    await expect(page.locator('#cacheState')).toContainText('快取齊全', { timeout: 900000 });
    await Promise.all(responses);
    expect(prepared.map(item => item.request.node).sort()).toEqual(project.nodes.map(node => node.id).sort());
    for (const item of prepared) { expect(item.error).toBeUndefined(); expect(item.answer.commit).toBe(project.commit); }
    const original = structuredClone(prepared), count = prepared.length;
    const method = project.nodes.find(n => n.type === 'Symbol' && n.name === 'batch_status');
    const feature = project.nodes.find(n => n.type === 'Feature' && project.edges.some(e => e.type === 'IMPLEMENTS' && e.source === method.id && e.target === n.id));
    expect(feature).toBeTruthy();
    await page.getByRole('button', { name: feature.name, exact: true }).click();
    for (const name of await page.locator('.relation-group').evaluateAll(ns => ns.map(n => n.getAttribute('aria-label')))) await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click();
    await expect(page.locator('#nodeExplanation')).toContainText('處理流程');
    expect(prepared.length).toBe(count);
    await page.screenshot({ path: path.join(output, 'method.png') });
    await page.locator('#technicalDetails > summary').click(); await page.locator('#viewSource').click();
    await expect(page.locator('#sourceCommit')).toContainText(project.commit.slice(0, 12));
    await expect(page.locator('.code-line.highlight')).toHaveAttribute('data-line', String(method.line));
    await page.locator('#closeReader').click(); await page.locator('#askNode').click();
    const answer = await send('新增 failure_reason 可選欄位，請依現有程式提出修改位置、實作順序及驗證，包含測試與 README，引用來源。');
    await expect(page.locator('.answer-section').filter({ has: page.getByRole('heading', { name: '實作順序', exact: true }) }).locator('ol')).toHaveCount(1);
    await page.screenshot({ path: path.join(output, 'plan.png'), fullPage: true });
    await writeFile(path.join(output, 'usage-evidence.json'), JSON.stringify({ project, original, answer, errors }, null, 2));
    await page.getByRole('button', { name: '功能地圖', exact: true }).click();
    await page.locator('#leaveButton').click();
    const selection = page.waitForResponse(r => r.url().endsWith('/api/select-folder'), { timeout: 600000 });
    await page.locator('#folderButton').click();
    console.log('REOPEN_PICKER: select owned fixture ' + fixture.repository);
    expect((await (await selection).json()).project.path).toBe(fixture.repository); await idle();
    await expect(page.locator('#cacheState')).toContainText('快取齊全', { timeout: 900000 });
    await Promise.all(responses);
    const restored = prepared.slice(count);
    expect(restored.length).toBe(count);
    for (const item of restored) {
      const saved = original.find(value => value.request.node === item.request.node);
      expect(item.answer).toEqual(saved.answer); expect(item.model).toBe(saved.model);
    }
    await page.screenshot({ path: path.join(output, 'restored.png') });
    await writeFile(path.join(output, 'usage-evidence.json'), JSON.stringify({ project, original, restored, answer, errors }, null, 2));
    console.log('PASS: all explanations prepared automatically, source and question journey, and identical cache after worker restart.');
  } else if (ime) {
    await page.getByRole('button', { name: '問答', exact: true }).click();
    const requests = [];
    page.on('request', r => { if (r.url().endsWith('/api/ask')) requests.push(r.postDataJSON()); });
    await page.evaluate(() => {
      window.imeEvents = [];
      for (const type of ['compositionstart', 'compositionupdate', 'compositionend', 'keydown'])
        document.querySelector('#questionInput').addEventListener(type, e => window.imeEvents.push({
          type: e.type, key: e.key, code: e.code, data: e.data, composing: e.isComposing, keyCode: e.keyCode, trusted: e.isTrusted,
          submitted: document.querySelectorAll('.user-question').length, time: performance.now(),
        }), { capture: true });
    });
    await page.locator('#questionInput').click();
    console.log('IME_READY: real Windows composition, Enter to commit, then Enter once to send.');
    await page.waitForFunction(() => {
      const events = window.imeEvents || [];
      return events.some(e => e.type === 'compositionstart' && e.trusted)
        && events.some(e => e.type === 'keydown' && (e.key === 'Enter' || e.code === 'Enter') && e.trusted && (e.composing || e.keyCode === 229))
        && events.some(e => e.type === 'keydown' && e.key === 'Enter' && e.trusted && !e.composing && e.keyCode !== 229);
    }, null, { timeout: 600000 });
    await idle();
    const events = await page.evaluate(() => window.imeEvents);
    await writeFile(path.join(output, 'ime.json'), JSON.stringify({ events, requests, errors }, null, 2));
    await page.screenshot({ path: path.join(output, 'ime.png') });
    expect(requests).toHaveLength(1);
    const committed = events.find(e => e.type === 'keydown' && (e.key === 'Enter' || e.code === 'Enter') && (e.composing || e.keyCode === 229));
    const submitted = events.find(e => e.type === 'keydown' && e.key === 'Enter' && !e.composing && e.keyCode !== 229 && e.time > committed.time);
    expect(submitted.submitted).toBe(committed.submitted);
    await expect(page.locator('.user-question')).toHaveCount(committed.submitted + 1);
    console.log('PASS: trusted Windows IME commits without sending; next Enter sends exactly once.');
  } else if (layout) {
    await page.getByRole('button', { name: '問答', exact: true }).click();
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    const sizes = [];
    for (const bounds of [{ width: 1280, height: 720 }, { width: 940, height: 540 }]) {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds });
      await expect.poll(() => page.evaluate(() => innerWidth <= outerWidth && innerHeight < outerHeight)).toBe(true);
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      const nav = await page.locator('#mainNavigation').boundingBox();
      const chat = await page.locator('#questionPage').boundingBox();
      const form = await page.locator('#questionForm').boundingBox();
      expect(chat.x - nav.x - nav.width).toBeLessThanOrEqual(16);
      expect(chat.x + chat.width).toBeLessThanOrEqual(viewport.width);
      expect(form.y + form.height).toBeLessThanOrEqual(viewport.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await page.screenshot({ path: path.join(output, 'actual-window-' + bounds.width + '.png') });
      sizes.push({ bounds, viewport, nav, chat, form });
    }
    await writeFile(path.join(output, 'layout.json'), JSON.stringify({ sizes, errors }, null, 2));
    console.log('PASS: actual desktop window resize keeps chat beside navigation and composer visible.');
  } else if (restore) {
    const previous = JSON.parse(await readFile(path.join(output, 'evidence.json'), 'utf8'));
    await page.getByRole('button', { name: '問答', exact: true }).click();
    const restored = await conversation(); expect(restored.id).toBe(previous.conversation.id);
    expect(restored.messages.map(m => m.id)).toEqual(previous.conversation.messages.map(m => m.id));
    await expectModel(previous.conversation.model);
    const reply = await send('上一段對話指定的驗收代號是什麼？在 summary 回答，並查證目前版本的專案來源。');
    expect(reply.answer.summary).toContain('violet-crane-73'); expect(reply.answer.commit).toBe(project.commit);
    await page.screenshot({ path: path.join(output, 'restored.png') });
    const before = await conversation();
    await page.getByRole('button', { name: '開始新對話', exact: true }).click(); await idle();
    await expect(page.locator('.user-question')).toHaveCount(0);
    const fresh = await conversation(); expect(fresh.id).not.toBe(before.id); expect(fresh.messages).toEqual([]);
    await page.reload(); await idle(); await page.getByRole('button', { name: '問答', exact: true }).click();
    await expect(page.locator('.user-question')).toHaveCount(0);
    await writeFile(path.join(output, 'restored-evidence.json'), JSON.stringify({ restored, reply, newConversation: fresh.id, errors }, null, 2));
    console.log('PASS: host/worker restart restores SDK memory and model; new conversation retains project.');
  } else if (reading) {
    const explanations = [], sourceReads = [], answers = [];
    page.on('response', async response => {
      if (response.url().endsWith('/api/explain')) explanations.push(await response.json());
      if (response.url().includes('/api/source?')) sourceReads.push(await response.json());
    });
    const features = project.nodes.filter(n => n.type === 'Feature');
    const method = project.nodes.find(n => n.type === 'Symbol' && n.name === 'batch_status' && n.path === 'service.py');
    const feature = features.find(f => project.edges.some(e => e.type === 'IMPLEMENTS' && e.source === method.id && e.target === f.id));
    expect(feature).toBeTruthy();
    await page.getByRole('button', { name: feature.name, exact: true }).click();
    await expect(page.locator('.graph-node.feature')).toHaveCount(features.length);
    await expect(page.locator('#detailPanel')).toBeHidden();
    await page.screenshot({ path: path.join(output, 'map.png'), fullPage: true });
    await page.getByRole('button', { name: '查看 ' + feature.name + ' 說明', exact: true }).click(); await idle();
    await writeFile(path.join(output, 'explanations.json'), JSON.stringify(explanations, null, 2));
    await expect(page.locator('#nodeExplanation')).toContainText('流程');
    await page.screenshot({ path: path.join(output, 'feature.png') });
    await page.keyboard.press('Escape');
    const groups = await page.locator('.relation-group').evaluateAll(ns => ns.map(n => n.getAttribute('aria-label')));
    for (const name of groups) await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('button', { name: '查看 batch_status 說明', exact: true }).click(); await idle();
    await writeFile(path.join(output, 'explanations.json'), JSON.stringify(explanations, null, 2));
    for (const heading of ['這個方法是什麼', '資料輸入', '資料輸出', '處理流程']) await expect(page.locator('#nodeExplanation')).toContainText(heading);
    await expect(page.locator('.method-contract')).not.toHaveAttribute('open', '');
    await page.locator('.method-contract > summary').click();
    await expect(page.locator('.method-contract').getByRole('heading', {name:'資料輸出'})).toBeVisible();
    await page.screenshot({ path: path.join(output, 'method.png') });
    await page.locator('#flowList .evidence-button').first().click();
    await expect(page.locator('#sourceCommit')).toContainText(project.commit.slice(0, 12));
    await page.screenshot({ path: path.join(output, 'source.png') });
    await page.locator('#closeReader').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.locator('#askNode').click();
    await expect(page.locator('#questionContext')).toContainText('batch_status');
    const { models } = await (await page.request.get('/api/models')).json();
    const firstModel = (models.find(m => m.default) || models[0]).id;
    const alternate = models.find(m => m.id !== firstModel).id;
    const questions = [
      '新增 failure_reason 可選欄位，回傳結果與 API 需要一起支援。請提出直接實作、影響、步驟、風險與驗證，納入測試與 README，列出固定版本來源。',
      '修改 batch_status 的 job_id 為可選，未提供時回傳 id 為 fixture。列出直接實作、API 呼叫端、測試與文件如何配合，及驗證步驟。',
      '移除 batch_status 與 get_batch 入口，完整指出要移除或調整的實作、呼叫端、測試與 README，及刪除後的驗證。'
    ];
    for (const [index, question] of questions.entries()) {
      await chooseModel(index === 1 ? alternate : firstModel);
      const response = page.waitForResponse(r => r.url().endsWith('/api/ask'), { timeout: 330000 });
      await page.locator('#questionInput').fill(question); await page.locator('#questionInput').press('Enter');
      await expect(page.locator('.pending-answer')).toBeVisible();
      await page.getByRole('button', { name: '功能地圖', exact: true }).click();
      const result = await (await response).json(); answers.push(result);
      // Save each result before content assertions, so model limitations remain reviewable.
      await writeFile(path.join(output, 'reading-evidence.json'), JSON.stringify({ project, feature, method, explanations, sourceReads, answers, errors }, null, 2));
      expect(result.error).toBeUndefined(); expect(result.answer.commit).toBe(project.commit); await idle();
      await expect(page.locator('#answerNotification')).toBeVisible();
      await expect(page.locator('#questionStatus')).toHaveText('未讀');
      await page.getByRole('button', { name: '問答', exact: true }).click();
      await expect(page.locator('.agent-answer').last()).toContainText('驗證');
      await page.screenshot({ path: path.join(output, 'plan-' + index + '.png') });
    }
    const saved = await conversation(); await page.reload(); await idle();
    await page.getByRole('button', { name: '問答', exact: true }).click();
    await expect(page.locator('.user-question')).toHaveCount(saved.messages.length);
    await expectModel(firstModel);
    for (const size of [{ width: 1600, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      const form = await page.locator('#questionForm').boundingBox(); expect(form.y + form.height).toBeLessThanOrEqual(size.height);
      await page.screenshot({ path: path.join(output, 'chat-' + size.width + '.png') });
    }
    await writeFile(path.join(output, 'reading-evidence.json'), JSON.stringify({ project, feature, method, explanations, sourceReads, answers, conversation: saved, errors }, null, 2));
    console.log('PASS: reading journey, three real change analyses, notifications, model controls and persisted chat.');
    if (initial.project?.path && initial.project.path !== fixture.repository) {
      const restored = page.waitForResponse(r => r.url().endsWith('/api/select-folder'), { timeout: 600000 });
      await page.locator('#folderButton').click();
      console.log('RESTORE_PICKER: select original project ' + initial.project.path);
      expect((await (await restored).json()).project.path).toBe(initial.project.path); await idle();
    }
  } else {
    const features = project.nodes.filter(n => n.type === 'Feature'); expect(features.length).toBeGreaterThan(0);
    await expect(page.locator('.graph-node.feature')).toHaveCount(features.length);
    const method = project.nodes.find(n => n.type === 'Symbol' && n.name === 'batch_status' && n.path === 'service.py'
      && project.edges.some(e => e.type === 'IMPLEMENTS' && e.source === n.id)); expect(method).toBeTruthy();
    const feature = features.find(f => project.edges.some(e => e.type === 'IMPLEMENTS' && e.source === method.id && e.target === f.id));
    await page.getByRole('button', { name: feature.name, exact: true }).click();
    const groups = await page.locator('.relation-group').evaluateAll(ns => ns.map(n => n.getAttribute('aria-label')));
    for (const name of groups) await page.getByRole('button', { name, exact: true }).click();
    const node = page.locator('.graph-node').filter({ has: page.locator('.node-label', { hasText: method.name }) }).filter({ hasText: method.path }).first();
    await node.locator('.node-explain').click(); await idle();
    for (const heading of ['這個方法是什麼', '資料輸入', '資料輸出', '處理流程']) await expect(page.locator('#nodeExplanation')).toContainText(heading);
    await page.screenshot({ path: path.join(output, 'method.png') });
    await page.locator('#technicalDetails summary').click(); await page.locator('#viewSource').click();
    await expect(page.locator('#sourceCommit')).toContainText(project.commit.slice(0, 12));
    expect(await page.locator('.code-line.highlight').evaluateAll(ns => ns.map(n => Number(n.dataset.line)))).toContain(method.line);
    await page.locator('#closeReader').click(); await page.locator('#askNode').click();
    const { models } = await (await page.request.get('/api/models')).json(); expect(models.length).toBeGreaterThan(1);
    const firstModel = (models.find(m => m.default) || models[0]).id;
    await chooseModel(firstModel);
    const first = await send('記住本段對話的驗收代號為 violet-crane-73。請簡短說明目前選取方法，並引用來源。');
    expect(first.model).toBe(firstModel); expect(first.answer.commit).toBe(project.commit);
    const alternate = models.find(m => m.id !== firstModel).id; await chooseModel(alternate);
    const second = await send('上一題的驗收代號是什麼？請在 summary 回答，並重新查證來源。');
    expect(second.model).toBe(alternate); expect(second.answer.summary).toContain('violet-crane-73');
    await expect(page.locator('.answer-model').last()).toHaveText('模型：' + alternate + ' · 推理：預設');
    const saved = await conversation(); await page.reload(); await idle();
    await page.getByRole('button', { name: '問答', exact: true }).click();
    await expect(page.locator('.user-question')).toHaveCount(saved.messages.length);
    await expectModel(alternate);
    for (const size of [{ width: 1366, height: 768 }, { width: 1780, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: path.join(output, 'question-' + size.width + '.png') });
    }
    await writeFile(path.join(output, 'evidence.json'), JSON.stringify({ project: project.name, commit: project.commit,
      method, features: features.map(f => f.name), first, second, conversation: saved, errors }, null, 2));
    console.log('PASS: native selection, real source, two models, thread continuity and page reload.');
  }
  expect(errors).toEqual([]);
} finally { await browser.close(); }
