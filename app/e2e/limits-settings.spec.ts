import { expect, test } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

/**
 * Settings › limits at a phone width. The sr-only capacity table must not widen the document
 * (PL, EN and DE used to overflow 360px by different amounts).
 */
test.describe('settings limits at 360px', () => {
  for (const lang of ['pl', 'en', 'de'] as const) {
    test(`${lang}: no horizontal overflow and the night window names its zone`, async ({ page }) => {
      await page.addInitScript((code) => {
        window.localStorage.setItem('gh-lang', code);
      }, lang);
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto('/admin/settings?mock=admin');
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      const panel = page.getByTestId('lim-panel');
      await expect(panel.getByTestId('lim-summary')).toBeVisible();
      await expect(panel).toContainText('02:00–05:00 (Europe/Warsaw)');
      const clip = page.getByTestId('lim-figures');
      await expect(clip.locator('caption')).toHaveCount(1);
      const box = await clip.evaluate((el) => {
        const s = getComputedStyle(el);
        return { position: s.position, overflow: s.overflow, width: Number.parseFloat(s.width) };
      });
      expect(box.position).toBe('absolute');
      expect(box.overflow).toBe('hidden');
      expect(box.width).toBeLessThanOrEqual(1);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth).toBeLessThanOrEqual(360);
      await noHorizontalOverflow(page);
    });
  }
});
