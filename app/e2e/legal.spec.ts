import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

const PRIVACY = 'privacy@glucarehub.com';
const BILLING = 'billing@glucarehub.com';
const SUPPORT = 'support@glucarehub.com';

const COPY = {
  pl: { privacy: 'Polityka prywatności', terms: 'Regulamin', contact: '6. Kontakt' },
  en: { privacy: 'Privacy policy', terms: 'Terms of service', contact: '6. Contact' },
  de: { privacy: 'Datenschutzerklärung', terms: 'Nutzungsbedingungen', contact: '6. Kontakt' },
} as const;

async function openLegal(page: Page, lang: keyof typeof COPY, theme: 'light' | 'dark', width: number, path: '/privacy' | '/terms') {
  await page.addInitScript(([l, th]) => {
    window.localStorage.setItem('gh-lang', l);
    window.localStorage.setItem('gh-theme', th);
    document.documentElement.dataset.theme = th;
  }, [lang, theme] as const);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const title = path === '/privacy' ? COPY[lang].privacy : COPY[lang].terms;
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

async function expectMailbox(page: Page, email: string) {
  const link = page.getByTestId('legal-contact').locator(`a[href="mailto:${email}"]`);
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
      hyphenated: text.includes('\u00AD') || /gluca-\s*rehub|priva-\s*cy|sup-\s*port|bill-\s*ing/.test(text),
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

async function expectAxe(page: Page) {
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
  await noHorizontalOverflow(page);
}

test.describe('legal contact addresses', () => {
  for (const lang of ['pl', 'en', 'de'] as const) {
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [390, 1280]) {
        test(`${lang} ${theme} ${width}px: privacy@ and billing@ are mailto links, axe, no sideways scroll`, async ({ page }) => {
          await openLegal(page, lang, theme, width, '/privacy');
          await expect(page.getByTestId('legal-contact').getByRole('heading', { level: 2 })).toHaveText(COPY[lang].contact);
          await expectMailbox(page, PRIVACY);
          await expect(page.getByTestId('legal-contact')).not.toContainText(BILLING);
          await expect(page.locator('main')).not.toContainText('help@');
          await expect(page.locator('main')).not.toContainText('noreply@');
          await expectAxe(page);

          await openLegal(page, lang, theme, width, '/terms');
          await expect(page.getByTestId('legal-contact').getByRole('heading', { level: 2 })).toHaveText(COPY[lang].contact);
          await expectMailbox(page, BILLING);
          await expectMailbox(page, SUPPORT);
          await expect(page.getByTestId('legal-contact')).not.toContainText(PRIVACY);
          await expect(page.locator('main')).not.toContainText('help@');
          await expect(page.locator('main')).not.toContainText('noreply@');
          await expectAxe(page);
        });
      }
    }
  }
});
