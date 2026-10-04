import { expect, test, type Page } from '@playwright/test';

const SHOTS = '/opt/cursor/artifacts';

async function expectNoPageScroll(page: Page, width: number) {
  const report = await page.evaluate((max) => {
    const doc = document.documentElement;
    const offenders: string[] = [];
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      const r = el.getBoundingClientRect();
      if (r.right > max + 1 || r.left < -1 && r.width > max) {
        const id = el.getAttribute('data-testid') || el.id || '';
        offenders.push(`${el.tagName}${id ? `#${id}` : ''} right=${Math.round(r.right)} w=${Math.round(r.width)} ${String(el.className).slice(0, 90)}`);
      }
    }
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, offenders: offenders.slice(0, 20) };
  }, width);
  expect(report.scrollWidth, JSON.stringify(report, null, 2)).toBeLessThanOrEqual(width);
}

async function openPricing(page: Page, lang: 'pl' | 'de', theme: 'light' | 'dark', width: number) {
  await page.addInitScript(([l, t]) => {
    window.localStorage.setItem('gh-lang', l!);
    window.localStorage.setItem('gh-theme', t!);
    document.documentElement.dataset.theme = t!;
  }, [lang, theme]);
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/admin/pricing?mock=admin');
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.getByTestId('admin-promos')).toBeVisible();
  await expect(page.getByTestId('admin-promo-FB-T1D-20')).toBeVisible();
  await expect(page.getByTestId('admin-promo-LATO5')).toBeVisible();
  await expect(page.getByTestId('admin-plans')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

test.describe('admin pricing layout and copy', () => {
  test('at 360px the page does not scroll sideways when plans and promo codes are loaded', async ({ page }) => {
    await openPricing(page, 'pl', 'light', 360);
    await expect(page.getByTestId('admin-promo-cards')).toBeVisible();
    await expect(page.getByTestId('admin-price-cards')).toBeVisible();
    await expect(page.getByTestId('admin-price-standard-month-EUR')).toBeVisible();
    await expectNoPageScroll(page, 360);
  });

  test('German copy replaces the English promo labels', async ({ page }) => {
    await openPricing(page, 'de', 'light', 1280);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Preise und Aktionen');
    await expect(page.getByText(/Tarifpreise und Rabattcodes/)).toBeVisible();
    const promos = page.getByTestId('admin-promos');
    await expect(promos).toContainText('Aktionscode');
    await expect(promos).toContainText('Rabatt');
    await expect(promos).toContainText('Eingelöst');
    await expect(promos).toContainText('Gültig bis');
    await expect(promos).toContainText('alle Tarife');
    await expect(promos).toContainText('ohne Ende');
    await expect(promos).toContainText('deaktiviert');
    await expect(promos.getByRole('button', { name: /Deaktivieren/ })).toBeVisible();
    await expect(promos.getByRole('button', { name: /Aktivieren/ })).toBeVisible();
    await expect(page.getByText('Plan prices and discount codes')).toHaveCount(0);
    await expect(promos.getByRole('button', { name: /^Disable/ })).toHaveCount(0);
    await expectNoPageScroll(page, 1280);
  });

  for (const width of [360, 1280] as const) {
    for (const lang of ['pl', 'de'] as const) {
      for (const theme of ['light', 'dark'] as const) {
        test(`screenshot ${width}px ${lang} ${theme}`, async ({ page }) => {
          await openPricing(page, lang, theme, width);
          await expectNoPageScroll(page, width);
          await page.screenshot({
            path: `${SHOTS}/admin-pricing-${width}-${lang}-${theme}.png`,
            fullPage: true,
          });
        });
      }
    }
  }
});
