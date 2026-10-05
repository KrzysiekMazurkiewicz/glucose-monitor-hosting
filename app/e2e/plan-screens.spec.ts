import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

const OUT = '/opt/cursor/artifacts';

async function ready(page: Page, lang: string, theme: 'light' | 'dark', width: number) {
  await page.addInitScript(({ lang, theme }) => {
    window.localStorage.setItem('gh-lang', lang);
    window.localStorage.setItem('gh-theme', theme);
    window.localStorage.setItem('gh-admin-plans-view', 'table');
  }, { lang, theme });
  await page.setViewportSize({ width, height: 900 });
}

async function noSideScroll(page: Page, width: number) {
  const box = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  expect(box.sw).toBeLessThanOrEqual(Math.max(box.cw, width));
  if (width === 360) expect(box.sw).toBeLessThanOrEqual(360);
}

test.describe('plan menu matrix and the customer gate', () => {
  test.beforeAll(async () => {
    await mkdir(OUT, { recursive: true });
  });

  for (const width of [360, 1280] as const) {
    for (const lang of ['pl', 'de'] as const) {
      for (const theme of ['light', 'dark'] as const) {
        test(`admin matrix ${lang} ${theme} ${width}px does not scroll sideways`, async ({ page }) => {
          await ready(page, lang, theme, width);
          await page.goto('/admin/pricing?mock=admin');
          const matrix = page.getByTestId('admin-plan-matrix');
          await expect(matrix).toBeVisible();
          await expect(page.getByTestId('admin-plan-snapshot')).toBeVisible();
          await expect(page.getByTestId('admin-matrix-row-start')).toBeVisible();
          await expect(page.getByTestId('admin-matrix-row-reports')).toBeVisible();
          await expect(page.getByTestId('admin-matrix-locked-standard-billing')).toBeDisabled();
          if (width === 360) await expect(page.getByTestId('admin-plan-matrix-cards')).toBeVisible();
          else await expect(page.getByTestId('admin-plan-matrix-table')).toBeVisible();
          await noSideScroll(page, width);
          await matrix.screenshot({ path: `${OUT}/admin-matrix-${lang}-${theme}-${width}.png` });
        });
      }
    }
  }

  test('standard menu greys the missing item and the click opens the upgrade prompt', async ({ page }) => {
    await ready(page, 'pl', 'light', 1280);
    await page.goto('/dashboard?mock=active');
    const reports = page.getByTestId('account-nav').getByTestId('nav-reports');
    await expect(reports).toHaveAttribute('data-locked', 'true');
    await expect(reports).toContainText('Plus');
    const described = await reports.getAttribute('aria-describedby');
    await expect(page.locator(`#${described}`)).toHaveText('Dostępne w planie Plus');
    await page.getByTestId('account-nav').screenshot({ path: `${OUT}/menu-standard-grey-plus-pl-light-1280.png` });
    await reports.click();
    const prompt = page.getByTestId('plan-upgrade-prompt');
    await expect(prompt).toBeVisible();
    await expect(prompt.getByTestId('plan-upgrade-go')).toHaveText('Przejdź na Plus');
    await prompt.screenshot({ path: `${OUT}/upgrade-prompt-pl-light-1280.png` });
    await noSideScroll(page, 1280);

    await page.setViewportSize({ width: 360, height: 900 });
    await page.goto('/dashboard?mock=active');
    await page.getByTestId('account-nav-mobile').locator('summary').click();
    const mobile = page.getByTestId('account-nav-mobile').getByTestId('nav-reports');
    await expect(mobile).toHaveAttribute('data-locked', 'true');
    await noSideScroll(page, 360);
    await page.getByTestId('account-nav-mobile').screenshot({ path: `${OUT}/menu-standard-grey-plus-pl-light-360.png` });
  });

  test('the upgrade prompt is translated in English and German', async ({ page }) => {
    for (const [lang, button] of [['en', 'Move to Plus'], ['de', 'Zu Plus wechseln']] as const) {
      await ready(page, lang, 'dark', 1280);
      await page.goto('/dashboard/reports?mock=active');
      await expect(page.getByTestId('plan-upgrade-prompt').getByTestId('plan-upgrade-go')).toHaveText(button);
    }
    await page.getByTestId('plan-upgrade-prompt').screenshot({ path: `${OUT}/upgrade-prompt-de-dark-1280.png` });
  });
});
