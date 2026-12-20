import { test, expect } from '../runtime.mjs';
import { projectAction, mockNodeExplanations, indexedProject } from '../helpers.mjs';

for (const stage of ['index', 'map', 'explanations', 'ask']) {
  for (const action of ['leave', 'select']) {
    test(`R13 ${action} remains available during ${stage} and discards delayed results`, async ({ page }, info) => {
      const project = await indexedProject(page), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      let blocked, release, calls = 0;
      const entered = new Promise(resolve => blocked = resolve);
      const gate = new Promise(resolve => release = resolve);
      if (stage === 'index') await page.route('**/api/project', route => route.fulfill({ json: { project: { ...project, needs_index: true } } }));
      if (stage !== 'explanations') await mockNodeExplanations(page, route => route.fulfill({ json: { answer: { unread: [], summary: '已保存說明', evidence: [], risks: [] } } }));
      await page.route(`**/api/${stage}`, async route => {
        calls++; blocked(); await gate;
        await route.fulfill({ json: { project: { ...project, name: '不得顯示的舊結果' }, answers: [{ node: project.nodes[0].id, answer: { commit: project.commit, unread: [], summary: '過期說明' } }], total: project.nodes.length, pending: [], answer: { unread: [], summary: '過期回答', evidence: [], risks: [] } } }).catch(() => {});
      });
      await page.goto('/');
      if (stage === 'map') {
        await page.locator('#mapButton').click();
      }
      if (stage === 'ask') {
        await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
        await page.getByRole('button', { name: '問答', exact: true }).click();
        await page.locator('#questionInput').fill('等待中的測試問題');
        await page.locator('#questionInput').press('Enter');
      }
      await entered;
      await expect(page.locator('#statusLine')).toHaveClass(/busy/);
      await expect(page.locator('#folderButton')).toBeEnabled();
      await expect(page.locator('#leaveButton')).toBeEnabled();
      // Keep the next project's load pending, so an old finally cannot unlock it.
      let newLoad, finishLoad;
      const nextEntered = new Promise(resolve => newLoad = resolve);
      const nextGate = new Promise(resolve => finishLoad = resolve);
      if (action === 'select') await page.route('**/api/conversation', async route => { newLoad(); await nextGate; await route.continue(); });
      await projectAction(page, action === 'leave' ? '#leaveButton' : '#folderButton');
      if (action === 'leave') await expect(page.locator('#emptyPage')).toBeVisible();
      else await nextEntered;
      release();
      await expect(page.locator('#currentProject')).not.toHaveText('不得顯示的舊結果');
      if (action === 'select') {
        await expect(page.locator('#statusLine')).toHaveClass(/busy/);
        await expect(page.locator('#folderButton')).toBeEnabled();
        await expect(page.locator('#questionInput')).toBeEnabled();
        await page.locator('[data-screen="question"]').click();
        await expect(page.locator('.question-work-hint')).toHaveText('專案開啟中，完成後即可提問。');
        await expect(page.locator('.send-button')).toBeDisabled();
        if (stage === 'map') await page.screenshot({ path: info.outputPath('opening.png') });
        await projectAction(page, '#leaveButton');
        await expect(page.locator('#emptyPage')).toBeVisible();
        finishLoad();
      }
      await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
      await expect(page.locator('#statusMessage')).toHaveText('已返回專案選擇');
      expect(calls).toBe(1);
      expect(errors).toEqual([]);
    });
  }
}

test('A04 A14 reading restoration and single switch entry work at five viewport sizes', async ({ page }, info) => {
  await indexedProject(page);
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await page.locator('#quickLocate').fill('batch_status');
  await page.locator('#locateResults button').first().click();
  await page.locator('#viewSource').click();
  await expect(page.locator('#sourceCode')).toContainText('batch_status');
  await page.reload();
  await expect(page.locator('#readerPage')).toBeVisible();
  await expect(page.locator('#sourceCode')).toContainText('batch_status');
  await page.locator('#closeReader').click();
  await expect(page.locator('#detailPanel')).toBeVisible();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await page.keyboard.press('Escape');
  await projectAction(page,'#leaveButton');
  for (const [width,height] of [[1366,768],[1600,900],[1780,900],[1100,760],[390,844]]) {
    await page.setViewportSize({width,height});
    await expect(page.locator('#emptyPage')).toContainText('唯讀分析已提交內容');
    const button=await page.locator('#folderButton').boundingBox();
    expect(button.y+button.height).toBeLessThanOrEqual(height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:info.outputPath('empty-'+width+'.png')});
  }
  await projectAction(page,'#folderButton');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await expect(page.locator('#projectSwitchButton')).toBeVisible();
  await expect(page.locator('#folderButton')).toBeHidden();
  await expect(page.locator('#leaveButton')).toBeHidden();
});

test('PM18 overview preserves the complete product introduction and groups limitations', async ({ page }) => {
  const project = await indexedProject(page);
  project.overview.summary = '完整介紹。'.repeat(40) + '最後一句。';
  project.overview.risks = ['無法靜態驗證部署。', '未確認外部服務。', '未確認外部服務。'];
  await page.route('**/api/project', route => route.fulfill({ json: { project } }));
  await page.goto('/');
  await expect(page.locator('.project-description')).toHaveText(project.overview.summary);
  await expect(page.locator('.limits summary')).toHaveText('其他限制 2 項');
  await expect(page.locator('.limits ul')).toBeHidden();
  await page.locator('.limits summary').click();
  await expect(page.locator('.limits ul')).toBeVisible();
  await expect(page.locator('.limits li')).toHaveText(project.overview.risks.slice(0, 2));
});
