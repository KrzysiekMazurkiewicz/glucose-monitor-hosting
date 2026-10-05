import { expect, test } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

/** P1: landing page per market, language versions with hreflang, migration page, generated sitemap / robots. */
test.describe('landing page per market', () => {
  test('/en and /de render with canonical + hreflang (en, pl, de, x-default) and the matching <html lang>', async ({ page }) => {
    for (const lang of ['en', 'de'] as const) {
      await page.goto(`/${lang}`);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await expect(page.locator('h1')).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new RegExp(`/${lang}$`));
      const hreflangs = await page.locator('link[rel="alternate"][hreflang]').evaluateAll((els) => els.map((e) => e.getAttribute('hreflang')));
      expect(hreflangs).toEqual(['en', 'pl', 'de', 'x-default']);
      await noHorizontalOverflow(page);
    }
  });

  test('the only "coming soon" tile is Integrations (what the account menu marks soon); ICE card, medication, modes, alarms, sharing, school and reports are feature cards', async ({ page }) => {
    await page.goto('/en');
    const soon = page.getByTestId('coming-soon');
    await expect(soon.locator('h4')).toHaveText(['Integrations']);
    for (const k of ['alerts', 'share', 'school', 'reports', 'shifts', 'today', 'ice', 'meds', 'modes']) await expect(page.getByTestId(`module-${k}`)).toBeVisible();
  });

  test('?country=GB shows mmol/L examples and the IHP school section; ?country=US shows Dexcom first and the wellness disclaimer', async ({ page }) => {
    await page.goto('/en?country=GB');
    await expect(page.getByTestId('hero-value')).toHaveText('7.9');
    await expect(page.getByTestId('school-section')).toHaveAttribute('data-doc', 'uk');
    await page.goto('/en?country=US');
    await expect(page.getByTestId('works-with').locator('li').first()).toContainText('Dexcom G7');
    await expect(page.getByTestId('disclaimer').first()).toHaveAttribute('data-disclaimer', 'us');
    await noHorizontalOverflow(page);
  });

  test('the price block renders prices, never an error, when the API is unreachable (mock "offline" scenario, empty cache)', async ({ page }) => {
    await page.goto('/en');
    await expect(page.getByTestId('plan-card-standard')).toBeVisible();
    await page.evaluate(() => window.localStorage.removeItem('gh-plans-cache'));
    await page.goto('/en?mock=offline');
    await expect(page.getByTestId('pricing-stale')).toBeVisible();
    await expect(page.getByTestId('plan-card-standard')).toBeVisible();
    await expect(page.getByTestId('plan-card-plus')).toBeVisible();
    await expect(page.locator('text=network_error')).toHaveCount(0);
  });

  test('migration page in EN and PL, linked from the landing page and the footer', async ({ page }) => {
    await page.goto('/en');
    await page.getByTestId('migrate-teaser').getByRole('link').click();
    await expect(page).toHaveURL(/\/migrate$/);
    await expect(page.locator('h1')).toContainText('Move your Nightscout from Heroku, Railway, Fly.io, Render or 10BE');
    await expect(page.getByTestId('migrate-steps').locator('li')).toHaveCount(4);
    await page.goto('/pl/migrate');
    await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
    await expect(page.locator('h1')).toContainText('Przenieś swój Nightscout');
    await expect(page.getByTestId('footer-migrate')).toBeVisible();
    await noHorizontalOverflow(page);
  });

  test('sitemap.xml and robots.txt are served from the build', async ({ request }) => {
    const sitemap = await request.get('/sitemap.xml');
    expect(sitemap.ok()).toBe(true);
    const xml = await sitemap.text();
    expect(xml).toContain('<loc>http://localhost:4173/pl/migrate</loc>');
    expect(xml).toContain('hreflang="x-default"');
    const robots = await request.get('/robots.txt');
    expect(robots.ok()).toBe(true);
    expect(await robots.text()).toContain('Sitemap: http://localhost:4173/sitemap.xml');
  });
});
