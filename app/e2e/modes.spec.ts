import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

/*
 * Opieka › Tryby on the production build with the in-memory mock API (state lives in sessionStorage; `?mock=active` resets it, later
 * navigations without the parameter keep it). One flow per theme and width: preset → switch on → banner on Today → switch off → delete,
 * with an axe pass on the page and in every open dialog and no sideways scroll. `E2E_SHOTS=<dir>` also saves screenshots.
 */

const SHOTS = process.env['E2E_SHOTS'];
/** the screen without the menu and the footer (readable at 390 px), the Today screen, or an open dialog */
const shot = async (page: Page, name: string, target: 'screen' | 'today' | 'dialog' = 'screen') => {
  if (!SHOTS) return;
  const where = target === 'dialog' ? page.getByRole('dialog') : page.getByTestId(target === 'today' ? 'today' : 'modes');
  await where.screenshot({ path: `${SHOTS}/${name}.png` });
};

async function prepare(page: Page, lang: 'pl' | 'en' | 'de', theme: 'light' | 'dark', width: number) {
  await page.addInitScript(({ lang, theme }) => {
    window.localStorage.setItem('gh-lang', lang);
    window.localStorage.setItem('gh-theme', theme);
    document.documentElement.dataset['theme'] = theme;
  }, { lang, theme });
  await page.setViewportSize({ width, height: 900 });
}

async function noSeriousViolations(page: Page, within?: string) {
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  const res = await (within ? builder.include(within) : builder).analyze();
  const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
}

test.describe('Tryby (Opieka › Tryby)', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [390, 1280] as const) {
      test(`flow, axe and no sideways scroll (${theme}, ${width} px)`, async ({ page }) => {
        const tag = `${theme}-${width}`;
        await prepare(page, 'pl', theme, width);
        await page.goto('/dashboard/modes?mock=active');
        await expect(page.getByTestId('modes')).toBeVisible();
        await expect(page.getByTestId('modes-safety')).toBeVisible();
        await expect(page.getByTestId('mode-preset-sport')).toBeVisible();
        await noSeriousViolations(page);
        await noHorizontalOverflow(page);
        await shot(page, `modes-empty-${tag}`);

        // a preset opens the form filled in
        await page.getByTestId('mode-preset-sport').click();
        const form = page.getByTestId('mode-form');
        await expect(form).toBeVisible();
        await expect(page.getByTestId('mode-name')).toHaveValue('Sport');
        await noSeriousViolations(page, '[role="dialog"]');
        await shot(page, `modes-form-${tag}`, 'dialog');
        await page.getByTestId('mode-form-save').click();
        await expect(page.getByTestId('mode-row-Sport')).toBeVisible();
        await expect(form).toBeHidden();

        // switching on: the effect and the end are shown first
        await page.getByTestId('mode-row-Sport').getByTestId('mode-activate').click();
        const dialog = page.getByTestId('mode-activate-dialog');
        await expect(dialog).toBeVisible();
        await expect(page.getByTestId('mode-activate-effect')).toContainText('Niski cukier: od 90 mg/dL (zwykle 70 mg/dL)');
        await noSeriousViolations(page, '[role="dialog"]');
        await shot(page, `modes-activate-${tag}`, 'dialog');
        await page.getByTestId('mode-duration').selectOption('60');
        await page.getByTestId('mode-activate-go').click();
        await expect(page.getByTestId('mode-active')).toBeVisible();
        await expect(page.getByTestId('mode-active')).toContainText('Sport');
        await noSeriousViolations(page);
        await noHorizontalOverflow(page);
        await shot(page, `modes-active-${tag}`);

        // the banner on Today follows the mode in force
        await page.goto('/dashboard/today');
        const banner = page.getByTestId('mode-banner');
        await expect(banner).toBeVisible();
        await expect(banner).toContainText('Tryb: Sport do');
        await noSeriousViolations(page);
        await noHorizontalOverflow(page);
        await shot(page, `today-banner-${tag}`, 'today');
        await banner.getByRole('link', { name: 'Zarządzaj' }).click();
        await expect(page.getByTestId('mode-active')).toBeVisible();

        // switching off, then deleting with a confirmation
        await page.getByTestId('mode-deactivate').click();
        await expect(page.getByTestId('mode-active')).toBeHidden();
        await expect(page.getByTestId('mode-history-item')).toContainText('wyłączony ręcznie');
        await page.getByTestId('mode-row-Sport').getByTestId('mode-delete').click();
        await expect(page.getByTestId('mode-delete-dialog')).toBeVisible();
        await noSeriousViolations(page, '[role="dialog"]');
        await page.getByTestId('mode-delete-go').click();
        await expect(page.getByTestId('modes-list-empty')).toBeVisible();
        await noHorizontalOverflow(page);
        await shot(page, `modes-history-${tag}`);
      });
    }
  }

  for (const [lang, title, safety] of [['en', 'Modes', 'never touches'], ['de', 'Modi', 'nie']] as const) {
    test(`${lang}: the screen is translated and has no serious accessibility violations at 390 px`, async ({ page }) => {
      await prepare(page, lang, 'light', 390);
      await page.goto('/dashboard/modes?mock=active');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      await expect(page.getByTestId('modes-safety')).toContainText(safety);
      await expect(page.getByTestId('mode-preset-illness')).toBeVisible();
      await noSeriousViolations(page);
      await noHorizontalOverflow(page);
      await shot(page, `modes-${lang}`);
    });
  }

  test('a person without the screen feature gets the upgrade prompt, not the screen', async ({ page }) => {
    await prepare(page, 'pl', 'light', 1280);
    await page.goto('/dashboard/modes?mock=active');
    await expect(page.getByTestId('modes')).toBeVisible();
    // before the app boots on the next load, take the screen feature off the subscription (the same gate that greys out menu items guards the route)
    await page.addInitScript(() => {
      const key = 'gh-mock-db-v3';
      const raw = window.sessionStorage.getItem(key);
      if (!raw) return;
      const db = JSON.parse(raw);
      db.subscription.entitlements = db.subscription.entitlements.filter((e: { key: string }) => e.key !== 'screen_modes');
      window.sessionStorage.setItem(key, JSON.stringify(db));
    });
    await page.goto('/dashboard/modes');
    await expect(page.getByTestId('plan-upgrade-prompt')).toBeVisible();
    await expect(page.getByTestId('modes')).toBeHidden();
    await noSeriousViolations(page);
  });
});
