import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

const EMAILS = [
  'support@glucarehub.com',
  'hello@glucarehub.com',
  'billing@glucarehub.com',
  'privacy@glucarehub.com',
  'security@glucarehub.com',
] as const;

test.describe('contact addresses (PL)', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [390, 1280]) {
      test(`${theme} ${width}px: five mailto links, axe, no sideways scroll, addresses are not hyphenated`, async ({ page }) => {
        await page.addInitScript((th) => {
          window.localStorage.setItem('gh-lang', 'pl');
          window.localStorage.setItem('gh-theme', th);
          document.documentElement.dataset.theme = th;
        }, theme);
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/');
        await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await page.locator('footer').getByRole('link', { name: 'Kontakt', exact: true }).click();
        await expect(page).toHaveURL(/\/contact$/);
        await expect(page.getByRole('heading', { level: 1, name: 'Kontakt' })).toBeVisible();

        for (const root of [page.locator('main'), page.locator('footer')]) {
          for (const email of EMAILS) {
            const link = root.locator(`a[href="mailto:${email}"]`);
            await expect(link).toBeVisible();
            await expect(link).toContainText(email);
            const broken = await link.evaluate((el) => {
              const text = el instanceof HTMLElement ? el.innerText : '';
              const parts = [...el.querySelectorAll('span.whitespace-nowrap')].map((s) => {
                const cs = getComputedStyle(s);
                return { whiteSpace: cs.whiteSpace, overflowWrap: cs.overflowWrap, hyphens: cs.hyphens };
              });
              return {
                text,
                parts,
                hyphenated: text.includes('\u00AD') || /gluca-\s*rehub|priva-\s*cy|sup-\s*port/.test(text),
              };
            });
            expect(broken.hyphenated).toBe(false);
            expect(broken.parts).toHaveLength(2);
            for (const part of broken.parts) {
              expect(part.whiteSpace).toBe('nowrap');
              expect(part.hyphens).toBe('none');
              expect(part.overflowWrap).toBe('normal');
            }
          }
          await expect(root).not.toContainText('noreply@');
          await expect(root).not.toContainText('help@');
          await expect(root).not.toContainText('example.com');
          await expect(root).not.toContainText('@glucohost');
        }

        const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
        await noHorizontalOverflow(page);
      });
    }
  }
});
