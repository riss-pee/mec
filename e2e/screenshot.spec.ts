import { test } from '@playwright/test';

test('capture MEC layout retro screenshots', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.waitForTimeout(600);

  // Full page screenshot of the entire MEC layout
  await page.screenshot({ path: testInfo.outputPath('mec_layout_full.png'), fullPage: true });

  // Above the fold hero screenshot
  await page.screenshot({ path: testInfo.outputPath('mec_layout_hero.png'), fullPage: false });
});
