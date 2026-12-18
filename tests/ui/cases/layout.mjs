import { test, expect } from '../runtime.mjs';
import { projectAction } from '../helpers.mjs';
test.describe('R04 R19 actual window layout', () => {
  test.use({ viewport: null });
  test('chat stays beside navigation and wheel scrolling works after window resize', async ({ page }, info) => {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal', width: 1280, height: 720 } });
    await page.goto('/');
    if (await page.locator('#emptyPage').isVisible()) await projectAction(page, '#folderButton');
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 90000 });
    await page.getByRole('button', { name: '問答', exact: true }).click();
    const nav = await page.locator('#mainNavigation').boundingBox();
    const chat = await page.locator('#questionPage').boundingBox();
    expect(chat.x - nav.x - nav.width).toBeLessThanOrEqual(16);
    const welcome = await page.locator('.question-welcome').boundingBox();
    // §17.10 uses a centered reading column inside the adjacent chat workspace.
    expect(welcome.width).toBeLessThanOrEqual(880);
    expect(welcome.x).toBeGreaterThanOrEqual(chat.x);
    expect(welcome.x + welcome.width).toBeLessThanOrEqual(chat.x + chat.width);
    expect(Math.abs((welcome.x - chat.x) - (chat.x + chat.width - welcome.x - welcome.width))).toBeLessThanOrEqual(20);
    await page.locator('#questionInput').fill('請說明批次狀態的輸入、輸出與流程。\n'.repeat(30));
    await page.locator('#questionInput').press('Enter');
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/);
    for (const size of [{ width: 1280, height: 720 }, { width: 940, height: 540 }]) {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: size });
      await expect.poll(() => page.evaluate(() => innerWidth <= outerWidth && innerHeight < outerHeight)).toBe(true);
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      const form = await page.locator('#questionForm').boundingBox();
      expect(form.x + form.width).toBeLessThanOrEqual(viewport.width);
      expect(form.y + form.height).toBeLessThanOrEqual(viewport.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      const conversation = page.locator('#conversation');
      await conversation.hover();
      await page.mouse.wheel(0, -10000);
      await expect.poll(() => conversation.evaluate(n => n.scrollTop)).toBe(0);
      await page.mouse.wheel(0, 450);
      await expect.poll(() => conversation.evaluate(n => n.scrollTop)).toBeGreaterThan(100);
      await page.screenshot({ path: info.outputPath('actual-window-' + size.width + '.png') });
    }
  });
});
