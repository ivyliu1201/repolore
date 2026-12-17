// Real committed repository, HTTP, Docker and model. Only the OS picker is fixed by the server.
import { chromium, expect } from './runtime.mjs';
import { generateIfMissing, openEvidenceParents } from './helpers.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const output = path.resolve(process.env.PUA_OUTPUT || 'artifacts/productization/live');
const baseline = process.env.PUA_BASELINE === '1';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.setDefaultTimeout(25000);
await page.context().tracing.start({ screenshots: true, snapshots: true });
const cdp = await page.context().newCDPSession(page);
const { windowId } = await cdp.send('Browser.getWindowForTarget');
const errors = [], events = [], answers = [], explanations = new Map(), pendingReads = [];
const findings = { picker: 'controlled; native OS dialog not tested', questions: [], windows: [] };
let started = performance.now();
const seconds = () => (performance.now() - started) / 1000;
const save = (name, value) => writeFile(path.join(output, name), JSON.stringify(value, null, 2));
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (!/\/api\/(explanations|explain|ask)$/.test(request.url())) return;
  const body = request.postDataJSON();
  events.push({ phase: 'request', action: request.url().split('/').at(-1), seconds: seconds(), node: body.node });
});
page.on('response', response => {
  if (!/\/api\/(index|explanations|explain|ask)$/.test(response.url())) return;
  pendingReads.push(response.json().then(async result => {
    const action = response.url().split('/').at(-1);
    for (const item of result.answers || []) explanations.set(item.node, item);
    const completed = (result.answers || []).map(item => item.node);
    if (action === 'explain' && result.answer) {
      const { node } = response.request().postDataJSON();
      explanations.set(node, { node, ...result });
      completed.push(node);
    }
    events.push({ phase: 'response', action, seconds: seconds(), completed, pending: result.pending, error: result.error });
    if (completed.length) await save('explanations.json', [...explanations.values()]);
    await save('events.json', events);
  }).catch(error => errors.push(String(error))));
});
const batch = process.env.PUA_SCENARIO === 'batch';
const questionSet = batch ? [
  '我剛接手這個專案，這個系統在做什麼？建議先從哪個功能開始看？',
  '使用者按下確認上傳後，實際由哪個方法處理？檔案真的會送到伺服器嗎？請完整說明從上傳到保存及完成回饋，包含 batches.js 到 persistence.js。',
  '如果要在上傳時限制檔案不能超過 10 MB，超過就顯示提示，需要改哪些地方？應該測哪些情況？',
  '那請只給我三個最重要的修改步驟。',
  '目前主管審核通過後，系統會自動把檔案傳給外部系統嗎？',
  '要新增匯出目前列表可見資料為 CSV，需要改哪些地方？不要新增後端或推測資料格式，請區分現有來源與建議新增。',
  '要移除上傳檔名含 fail 就假失敗的邏輯，但保留真正的失敗處理與重試，應改哪些地方？',
  '要刪除下載功能，但保留查看、取消、重試及既有資料，需要修改與驗證哪些地方？',
  '針對剛才刪除下載功能，只給我三個最重要的修改步驟。',
] : [
  '我第一次接觸這個專案，它服務誰、能完成什麼、應該從哪裡開始了解？',
  '使用者輸入「昨天午餐120元」後，系統會直接記帳嗎？請說明從輸入到存檔。',
  '這個系統已支援銀行帳戶自動同步，所以不用手動記帳，對嗎？',
  '上面存檔的步驟由哪些方法負責？請給我來源。',
  '如果要調整 AI 記帳的確認流程，需要先檢查哪些部分？',
  '那請只給我三個最重要的步驟。',
];
const questionIndexes = process.env.PUA_QUESTION_INDEXES
  ? process.env.PUA_QUESTION_INDEXES.split(',').map(Number) : questionSet.map((_, index) => index);
for (const index of questionIndexes) {
  if (!Number.isInteger(index) || !questionSet[index]) throw new Error('Invalid question index: ' + index);
}
const questions = questionIndexes.map(index => questionSet[index]);
findings.question_indexes = questionIndexes;
try {
  await page.goto(process.env.PUA_WEB_URL || 'http://127.0.0.1:8771');
  started = performance.now();
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('.send-button')).toBeEnabled({ timeout: 300000 });
  findings.overview_ready_seconds = seconds();
  const initial = (await (await page.request.get(new URL('/api/project', page.url()).href)).json()).project;
  await save('project.json', initial);
  findings.commit = initial.commit; findings.nodes = initial.nodes.length; findings.files = initial.files.length;
  findings.model = await page.locator('#modelSelect').textContent();
  if (!baseline) await expect(page.locator('#techStack')).toBeHidden();
  await expect(page.locator('#coverageNotice')).not.toBeEmpty();
  expect(events.filter(e => e.phase === 'request' && e.action === 'explain')).toHaveLength(0);
  await page.screenshot({ path: path.join(output, 'initial.png') });
  const feature = initial.nodes.find(n => n.type === 'Feature' && (batch ? /上傳|upload/i : /AI|自然語言|智慧/).test(n.name)) || initial.nodes.find(n => n.type === 'Feature');
  findings.feature = feature.id; findings.selected_seconds = seconds();
  if (!baseline) {
    const readable = initial.nodes.find(n => n.type === 'Symbol' && initial.nodes.filter(other => other.name === n.name).length === 1);
    expect(readable).toBeTruthy();
    await page.locator('#quickLocate').fill(readable.name);
    await page.locator('#quickLocate').press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.locator('.graph-node.selected .node-explain').click();
    await generateIfMissing(page, '#detailPanel');
    await page.keyboard.press('Escape');
    await page.locator('#breadcrumbs button').first().click();
  }
  console.log('Selecting feature', feature.name);
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  await generateIfMissing(page, '#featureFlow');
  findings.selected_status = await page.locator('#featureFlow').textContent();
  await page.locator('#featureFlow .flow-ask').click();
  await expect(page.locator('#questionContext')).toContainText(feature.name);
  await page.locator('#questionContext').click();
  await expect(page.locator('#questionContext')).toBeHidden();
  if (process.env.PUA_FRESH_CONVERSATION === '1') {
    await page.locator('#newConversation').click();
    await expect(page.locator('.user-question')).toHaveCount(0);
    await expect(page.locator('.send-button')).toBeEnabled();
  }
  await page.locator('.suggested-question').first().click();
  await expect(page.locator('.user-question')).toHaveCount(0);
  for (const [index, question] of questions.entries()) {
    await expect(page.locator('.send-button')).toBeEnabled({ timeout: 300000 });
    await page.locator('#questionInput').fill(question);
    const sent = seconds();
    const response = index === 1 && !baseline ? null : page.waitForResponse(r => r.url().endsWith('/api/ask'), { timeout: 400000 });
    response?.catch(() => {}); // A separate UI failure still closes the page cleanly.
    await page.locator('#questionInput').press('Enter');
    if (index === 0) {
      findings.waiting_text = await page.locator('.pending-answer').textContent({ timeout:1000 }).catch(() => '未觀察到等待狀態；以 HTTP 結果核對');
      await page.locator('[data-screen="map"]').click();
      if (!baseline) {
        const readable = initial.nodes.find(n => n.type === 'Symbol' && explanations.has(n.id)
          && initial.nodes.filter(other => other.name === n.name).length === 1);
        expect(readable).toBeTruthy();
        await page.locator('#quickLocate').fill(readable.name);
        await page.locator('#quickLocate').press('ArrowDown');
        await page.keyboard.press('Enter');
        await page.locator('.graph-node.selected .node-explain').click();
        await expect(page.locator('#nodeExplanation')).not.toBeEmpty();
        await page.locator('#technicalDetails > summary').click();
        await page.locator('#viewSource').click();
        await expect(page.locator('#sourceCommit')).toHaveAttribute('title', initial.commit);
        await expect(page.locator('.pending-answer')).toHaveCount(1);
        await page.screenshot({path:path.join(output, 'source-while-waiting.png')});
        await page.locator('#closeReader').click();
        await page.keyboard.press('Escape');
        findings.read_while_waiting = {node:readable.id, commit:initial.commit};
      }
    }
    let result;
    if (index === 1 && !baseline) {
      await expect(page.locator('.pending-answer')).toBeVisible();
      await page.locator('#questionInput').fill('下一題草稿');
      await page.reload();
      await expect(page.locator('.user-question')).toHaveCount(index + 1);
      await expect(page.locator('#questionInput')).toHaveValue('下一題草稿');
      await expect(page.locator('.pending-answer')).toHaveCount(0, {timeout:400000});
      await expect(page.locator('.agent-answer .answer-summary')).toHaveCount(index + 1);
      await expect(page.locator('#questionInput')).toHaveValue('下一題草稿');
      const saved = (await (await page.request.get(new URL('/api/conversation',page.url()).href)).json()).conversation;
      const message = saved.messages.find(m => m.question === question);
      expect(message.status).toBe('complete');
      result = message;
      findings.busy_reload = {messages:saved.messages.length, draft_preserved:true, completed_once:true};
    } else result = await (await response).json();
    if (result.error) throw new Error(result.error);
    expect(result.answer.commit).toBe(initial.commit);
    answers.push({ question, sent_seconds: sent, completed_seconds: seconds(), ...result, project: undefined });
    await save('answers.json', answers);
    if (index === 0) {
      await expect(page.locator('#answerNotification')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('#questionStatus')).toHaveText('未讀');
      await page.screenshot({ path: path.join(output, 'notification.png') });
      await page.locator('#answerNotification button').click();
    }
    await expect(page.locator('.pending-answer')).toHaveCount(0);
    if (/只給我三個/.test(question)) {
      expect(result.answer.recommendations).toHaveLength(3);
      await expect(page.locator('.agent-answer').last().locator('.answer-section').filter({hasText:'三個步驟'}).locator(':scope > ol > li')).toHaveCount(3);
    }
    if (batch && questionIndexes[index] === 1) {
      const paths = result.answer.claims.flatMap(claim => claim.evidence.map(item => item.path));
      expect(paths).toContain('src/services/batches.js');
      expect(paths).toContain('src/services/persistence.js');
      await expect(page.locator('.agent-answer').last().locator('.answer-point').filter({hasText:/存檔|保存|儲存|寫入|IndexedDB/}).first()).toBeVisible();
    }
    await writeFile(path.join(output, `rendered-${index + 1}.txt`), await page.locator('.agent-answer').last().innerText());
    await page.screenshot({ path: path.join(output, `answer-${index + 1}.png`) });
    findings.questions.push({ index: index + 1, sent, finished: seconds(), waiting: result.waiting_seconds });
    console.log(JSON.stringify(findings.questions.at(-1)));
    if (batch && [5,6,7].includes(questionIndexes[index])) {
      await page.locator('.agent-answer').last().locator('.impact-button').click();
      await expect(page.locator('#impactScope')).toContainText(question);
      await page.screenshot({path:path.join(output, `impact-${index+1}.png`)});
      await writeFile(path.join(output, `impact-${index+1}.txt`), await page.locator('#impactScope').innerText());
      await page.locator('#impactScope').getByRole('button',{name:'返回原回答'}).click();
      await expect(page.locator('.agent-answer').last()).toBeInViewport();
    }
  }
  await Promise.allSettled(pendingReads);
  expect(explanations.get(feature.id).answer.commit).toBe(initial.commit);
  for (const item of explanations.values()) expect(item.answer.commit).toBe(initial.commit);
  findings.explanations = explanations.size;
  findings.first_feature_seconds = events.find(e => e.completed?.some(id => initial.nodes.some(n => n.type === 'Feature' && n.id === id)))?.seconds;
  findings.selected_readable_seconds = events.find(e => e.completed?.includes(feature.id))?.seconds;
  await page.locator('[data-screen="map"]').click();
  if (!baseline) {
    const method = batch ? 'confirmUpload' : 'parseQuickAddRequest', calls = [];
    const record = request => { if (/\/api\/(ask|explain|explanations|index)$/.test(request.url())) calls.push(request.url()); };
    page.on('request', record);
    await page.locator('#quickLocate').fill(method);
    await expect(page.locator('#locateResults')).toContainText(method);
    await page.locator('#quickLocate').press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('.graph-node.selected')).toContainText(method);
    await page.screenshot({path:path.join(output, 'local-lookup.png')});
    expect(calls).toEqual([]);
    page.off('request', record);
    findings.local_lookup = {method, model_requests:0};
    await page.locator('#quickLocate').fill('');
    await page.locator('#breadcrumbs button').first().click();
  }
  await page.getByRole('button', { name: feature.name, exact: true }).click();
  if (!baseline) await expect(page.locator('#featureFlow')).toContainText('不代表函式呼叫');
  await page.getByRole('button', { name: '查看 ' + feature.name + ' 說明', exact: true }).click();
  if (!baseline) {
  const citation = page.locator('#featureFlow .claim-evidence').first();
  await openEvidenceParents(citation);
  await citation.locator('summary').click();
  await expect(citation.locator('.evidence-excerpt')).toBeVisible({ timeout: 30000 });
  await page.screenshot({ path: path.join(output, 'citation.png') });
  const full = citation.getByRole('button', { name: '開啟完整來源', exact: true });
  await full.click();
  await expect(page.locator('#sourceCommit')).toHaveAttribute('title', initial.commit);
  await page.screenshot({ path: path.join(output, 'source.png') });
  await page.locator('#closeReader').click();
  await expect(full).toBeFocused();
  }
  await page.keyboard.press('Escape');
  for (const [width, height] of [[1366,768],[1600,900],[1780,900],[1100,760],[390,844]]) {
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState:'normal', width:width+20, height:height+100 } });
    await page.setViewportSize({ width, height });
    await page.locator('[data-screen="map"]').click();
    await page.locator('#breadcrumbs button').first().click();
    await page.screenshot({ path:path.join(output, `map-${width}.png`) });
    await page.getByRole('button', { name:feature.name, exact:true }).click();
    await page.screenshot({ path:path.join(output, `flow-${width}.png`) });
    await page.locator('#quickLocate').fill(batch ? 'confirmUpload' : 'parseQuickAddRequest');
    await page.locator('#quickLocate').press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.locator('.graph-node.selected .node-explain').click();
    await page.screenshot({ path:path.join(output, `details-${width}.png`) });
    const box = await page.locator('#detailPanel').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x+box.width).toBeLessThanOrEqual(width+1);
    await page.keyboard.press('Escape');
    await page.locator('[data-screen="question"]').click();
    await page.screenshot({ path:path.join(output, `chat-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1)).toBe(true);
    findings.windows.push({ width, height });
  }
  await page.setViewportSize({ width:1600, height:900 });
  if (await page.locator('#projectSwitchButton').isVisible()) await page.locator('#projectSwitchButton').click(); await page.locator('#leaveButton').click();
  await expect(page.locator('#emptyPage')).toBeVisible();
  findings.reopen_started_at = new Date().toISOString();
  const explained = events.filter(e => e.action === 'explain' && e.phase === 'request').length;
  const warm = performance.now();
  await page.locator('#folderButton').click();
  await expect(page.locator('.send-button')).toBeEnabled({ timeout:20000 });
  findings.reopen_seconds = (performance.now()-warm)/1000;
  findings.reopen_finished_at = new Date().toISOString();
  expect(findings.reopen_seconds).toBeLessThanOrEqual(10);
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('.user-question')).toHaveCount(questions.length);
  await page.reload();
  await expect(page.locator('.send-button')).toBeEnabled({ timeout:20000 });
  await page.locator('[data-screen="question"]').click();
  await expect(page.locator('.user-question')).toHaveCount(questions.length);
  expect(events.filter(e => e.action === 'explain' && e.phase === 'request')).toHaveLength(explained);
  if (process.env.PUA_NEW_CONVERSATION === '1') {
    await page.locator('#newConversation').click();
    await expect(page.locator('.question-welcome')).toBeVisible();
    expect((await (await page.request.get(new URL('/api/project', page.url()).href)).json()).project.commit).toBe(initial.commit);
  }
  expect(errors).toEqual([]);
  findings.passed = true;
} catch (error) {
  findings.failure = String(error); await page.screenshot({ path:path.join(output,'failure.png') }); throw error;
} finally {
  await Promise.allSettled(pendingReads);
  await save('findings.json', { ...findings, errors });
  await save('events.json', events);
  await page.context().tracing.stop({ path:path.join(output,'trace.zip') });
  await browser.close();
}
