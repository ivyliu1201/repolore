import { test, expect } from '../runtime.mjs';
import { indexedProject } from '../helpers.mjs';
import { impactItems } from '../../../web/modules/graph-data.js';

test('Impact projection distinguishes ambiguous symbols and historical or unsupported positions without DOM', () => {
  const project = { commit: 'current', files: [{ path: 'service.py', line_count: 20 }] };
  const nodes = new Map([
    ['file', { id: 'file', type: 'File', path: 'service.py' }],
    ...['one', 'two'].map(id => [id, { id, type: 'Symbol', name: 'run', path: 'service.py', line: 1, end_line: 3 }]),
  ]);
  const candidate = { path: 'service.py', symbol: 'run', evidence: [{ path: 'service.py', start: 1, end: 3 }] };
  expect(impactItems({ commit: 'current', candidates: [candidate] }, project, nodes)[0])
    .toMatchObject({ node: 'file', location: '符號未唯一定位 · 改以檔案定位' });
  expect(impactItems({ commit: 'old', candidates: [candidate] }, project, nodes)[0])
    .toMatchObject({ node: undefined, location: '歷史版本 · 不套用目前圖譜' });
  expect(impactItems({ commit: 'current', candidates: [{ ...candidate, evidence: [] }] }, project, nodes)[0])
    .toMatchObject({ node: undefined, location: '未定位 · 缺少可靠位置證據' });
});

test('A12 A13 impact belongs to the chosen answer and historical candidates stay off current graph', async ({ page }) => {
  const project=await indexedProject(page);
  await page.route('**/api/ask', route => {
    const request=route.request().postDataJSON(), old=request.question.includes('歷史');
    return route.fulfill({json:{project,message_id:request.message_id,status:'complete',answer:{commit:old?'a'.repeat(40):project.commit,
      summary:'調整查詢',claims:[],risks:[],candidates:[
        {path:'service.py',symbol:'batch_status',classification:'必須修改',reason:'對齊查詢輸出',evidence:[{path:'service.py',start:1,end:2}]},
        {path:'new-export.js',symbol:'',classification:'需要確認',reason:'建議新增匯出入口',evidence:[]}
      ],impact:['保留既有歷史資料'],recommendations:['先檢查來源']}}});
  });
  await page.goto('/');
  await expect(page.locator('#statusLine')).not.toHaveClass(/busy/,{timeout:90000});
  await page.locator('[data-screen="question"]').click();
  for (const question of ['新增 CSV','歷史版本的修改']) {
    await page.locator('#questionInput').fill(question);
    await page.locator('#questionInput').press('Enter');
    await expect(page.locator('.pending-answer')).toHaveCount(0);
  }
  await page.locator('.impact-button').first().click();
  await expect(page.locator('#detailPanel .sym')).toHaveText('batch_status');
  await page.keyboard.press('Escape');
  await page.locator('.impact-button').last().click();
  await expect(page.locator('#detailPanel')).toContainText('歷史版本');
  await expect(page.locator('#detailPanel .sym')).toHaveCount(0);
});

test('A07 A08 feature focus and exact local lookup reveal methods without model requests', async ({ page }) => {
  await indexedProject(page);
  const calls = [];
  page.on('request', request => {
    if (/\/api\/(ask|explain|map|consent)$/.test(request.url())) calls.push(request.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Batch status', exact: true }).click();
  await expect(page.locator('.graph [aria-label=batch_status]')).toBeVisible();
  await page.locator('#quickLocate').fill('batch_status');
  await page.locator('.locate-result').first().click();
  await expect(page.locator('#detailTitle')).toHaveText('batch_status');
  await expect(page.locator('.src pre')).toContainText('ready');
  expect(calls).toEqual([]);
});
