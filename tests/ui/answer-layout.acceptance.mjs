// Focused real-answer responsive verification after the full journey.
import { chromium, expect } from './runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const output = path.resolve(process.env.PUA_OUTPUT || 'artifacts/explanations/layout-final');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
try {
  await page.goto(process.env.PUA_WEB_URL || 'http://127.0.0.1:8772');
  if (await page.locator('#emptyPage').isVisible()) await page.locator('#folderButton').click();
  await expect(page.locator('.send-button')).toBeEnabled({ timeout: 30000 });
  await page.locator('[data-screen="question"]').click();
  if (!process.env.PUA_LAYOUT_REUSE) {
  await page.locator('#questionInput').fill('如果要在上傳時限制檔案不能超過 10 MB，超過就顯示提示，需要改哪些地方？應該測哪些情況？');
  const response = page.waitForResponse(r => r.url().endsWith('/api/ask'), { timeout: 240000 });
  await page.locator('#questionInput').press('Enter');
  const result = await (await response).json();
  expect(result.error).toBeUndefined();
  await expect(page.locator('.pending-answer')).toHaveCount(0);
  await writeFile(path.join(output, 'answer.json'), JSON.stringify(result.answer, null, 2));
  }
  const observations = [];
  for (const [width, height] of [[1366, 768], [1600, 900], [1780, 900], [1100, 760], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const table = page.locator('.candidate-table').last();
    await table.scrollIntoViewIfNeeded();
    const cells = table.locator('tr').nth(1).locator('td');
    const boxes = await cells.evaluateAll(items => items.map(item => { const r = item.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width }; }));
    if (width === 390) {
      expect(boxes.every(box => box.width > 190 && Math.abs(box.x - boxes[0].x) < 1)).toBe(true);
      await cells.first().scrollIntoViewIfNeeded();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    observations.push({ width, height, cells: boxes });
    await page.screenshot({ path: path.join(output, `plan-${width}.png`) });
    await page.locator('[data-screen="map"]').click();
    await page.screenshot({ path: path.join(output, `map-${width}.png`) });
    if (width === 390) {
      if (!await page.locator('#graphViewport').isVisible()) await page.locator('#toggleCatalogGraph').click();
      const area = await page.locator('#graphViewport').boundingBox();
      for (const distance of [260, 140]) {
        const x = area.x + area.width - 20, y = Math.min(height - 120, area.y + 250);
        await page.mouse.move(x, y); await page.mouse.down();
        await page.mouse.move(x - distance, y, { steps: 10 }); await page.mouse.up();
      }
      await expect(page.locator('.graph-node.feature').first()).toBeInViewport();
      await page.screenshot({ path: path.join(output, 'map-390-explored.png') });
    }
    await page.locator('[data-screen="question"]').click();
  }
  await writeFile(path.join(output, 'layout.json'), JSON.stringify(observations, null, 2));
} finally { await browser.close(); }
