import { expect, test } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

/** "Backups" card, row Retention ("14 dni (ustawia serwis)" in PL): no hyphenation ("ser-wis") and no horizontal scroll on narrow phones. */
const WORD = { pl: 'serwis', en: 'service', de: 'Service' } as const;

for (const lang of ['pl', 'en', 'de'] as const) {
  for (const width of [320, 360, 390]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`[${lang}/${theme}] ${width}px: backup retention value is not hyphenated`, async ({ page }) => {
        await page.addInitScript(([l, th]) => {
          window.localStorage.setItem('gh-lang', l!);
          window.localStorage.setItem('gh-theme', th!);
        }, [lang, theme]);
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/dashboard?mock=active');
        const facts = page.getByTestId('backup-facts');
        await expect(facts).toBeVisible();
        expect(await facts.evaluate((el) => getComputedStyle(el).hyphens)).toBe('none');
        const dd = facts.locator('dd').last();
        expect(await dd.evaluate((el) => getComputedStyle(el).hyphens)).toBe('none');
        // every word of the value sits on ONE line box (a hyphenated / broken word would span two rects)
        const split = await dd.evaluate((el) => {
          const out: string[] = [];
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const text = n.textContent ?? '';
            for (const m of text.matchAll(/\S+/g)) {
              const r = document.createRange();
              r.setStart(n, m.index ?? 0);
              r.setEnd(n, (m.index ?? 0) + m[0].length);
              if (r.getClientRects().length > 1) out.push(m[0]);
            }
          }
          return out;
        });
        expect(split).toEqual([]);
        if (lang === 'pl') await expect(dd).toContainText(WORD.pl);
        await expect(page.getByTestId('one-instance-note')).toBeVisible();
        await noHorizontalOverflow(page);
      });
    }
  }
}
