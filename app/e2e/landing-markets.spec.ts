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

  test('the German page shows the English alarm sample (the product has no German alarm) with a German note; the Polish page shows the Polish one', async ({ page }) => {
    await page.goto('/de');
    await expect(page.getByTestId('alarm-example')).toHaveAttribute('data-alarm-lang', 'en');
    await expect(page.getByTestId('alarm-message')).toContainText('low glucose');
    await expect(page.getByTestId('alarm-lang-note')).toHaveText('Alarmtexte derzeit auf Englisch.');
    await page.goto('/pl');
    await expect(page.getByTestId('alarm-example')).toHaveAttribute('data-alarm-lang', 'pl');
    await expect(page.getByTestId('alarm-message')).toContainText('niski cukier');
    await expect(page.getByTestId('alarm-lang-note')).toHaveCount(0);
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
    await expect(page.getByTestId('disclaimer')).toHaveCount(1); // the footer's, once: the page body does not repeat it
    await noHorizontalOverflow(page);
  });

  test('the API\'s country hint (the mock visitor is in Poland) is the market of /en, kept five minutes in sessionStorage; a one-region language address and an explicit choice beat it', async ({ page }) => {
    await page.goto('/en');
    await expect(page.locator('section[data-market]').first()).toHaveAttribute('data-market', 'PL');
    await expect(page.getByTestId('pricing-country')).toHaveValue('PL');
    expect(JSON.parse(await page.evaluate(() => window.sessionStorage.getItem('gh-country-hint') ?? 'null'))).toMatchObject({ country: 'PL' });
    await page.goto('/de');
    await expect(page.locator('section[data-market]').first()).toHaveAttribute('data-market', 'DE');
    await page.goto('/en?country=GB');
    await expect(page.locator('section[data-market]').first()).toHaveAttribute('data-market', 'GB');
  });

  // an EU reader with an en-US, en-CA or en-GB browser is an EU reader: a language tag never picks the market (no hint at all here – the API is unreachable)
  for (const locale of ['en-US', 'en-CA', 'en-GB']) {
    test.describe(`${locale} browser`, () => {
      test.use({ locale });
      test('does not pick the market: with no country hint the page is the generic EU market from the first paint to the last (mg/dL, EU disclaimer, no US or UK variant)', async ({ page }) => {
        await page.addInitScript(() => {
          const w = window as unknown as { __markets: string[]; __kinds: string[] };
          w.__markets = [];
          w.__kinds = [];
          const note = () => {
            for (const el of document.querySelectorAll('[data-market]')) {
              const v = el.getAttribute('data-market');
              if (v && !w.__markets.includes(v)) w.__markets.push(v);
            }
            for (const el of document.querySelectorAll('[data-disclaimer]')) {
              const v = el.getAttribute('data-disclaimer');
              if (v && !w.__kinds.includes(v)) w.__kinds.push(v);
            }
          };
          new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true });
        });
        await page.goto('/en?mock=offline');
        await expect(page.locator('section[data-market]').first()).toHaveAttribute('data-market', 'EU');
        await expect(page.getByTestId('hero-value')).toHaveText('142');
        await expect(page.getByTestId('disclaimer').first()).toHaveAttribute('data-disclaimer', 'eu');
        await expect(page.getByTestId('pricing-stale')).toBeVisible(); // the API really is down
        const seen = await page.evaluate(() => {
          const w = window as unknown as { __markets: string[]; __kinds: string[] };
          return { markets: w.__markets, kinds: w.__kinds };
        });
        expect(seen).toEqual({ markets: ['EU'], kinds: ['eu'] });
      });
    });
  }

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

  test('sitemap.xml and robots.txt are served from the build; a build without VITE_SITE_INDEXABLE (the e2e build) blocks the whole site', async ({ request }) => {
    const sitemap = await request.get('/sitemap.xml');
    expect(sitemap.ok()).toBe(true);
    const xml = await sitemap.text();
    expect(xml).toContain('<loc>http://localhost:4173/pl/migrate</loc>');
    expect(xml).toContain('hreflang="x-default" href="http://localhost:4173/en"');
    expect(xml).not.toContain('<lastmod>');
    const robots = await request.get('/robots.txt');
    expect(robots.ok()).toBe(true);
    expect((await robots.text()).trim()).toBe('User-agent: *\nDisallow: /');
  });

  test('a language page loads in its own language straight away (no English heading under /de, <html lang> ends right), and a stored choice is not overwritten', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __h1: string[]; __lang: string[] };
      w.__h1 = [];
      w.__lang = [];
      const note = () => {
        const h = document.querySelector('h1')?.textContent?.trim();
        if (h && w.__h1.at(-1) !== h) w.__h1.push(h);
        const l = document.documentElement?.lang;
        if (l && w.__lang.at(-1) !== l) w.__lang.push(l);
      };
      new MutationObserver(note).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    await page.goto('/de');
    await expect(page.locator('h1')).toContainText('Der Zucker Ihrer Liebsten');
    const seen = await page.evaluate(() => {
      const w = window as unknown as { __h1: string[]; __lang: string[] };
      return { h1: w.__h1, lang: w.__lang };
    });
    expect(seen.h1.length).toBeGreaterThan(0);
    for (const h of seen.h1) expect(h).toContain('Der Zucker Ihrer Liebsten'); // the first heading ever rendered is already German
    expect(seen.lang.at(-1)).toBe('de');
    expect(await page.evaluate(() => window.localStorage.getItem('gh-lang'))).toBe('de'); // nothing was stored: the address fills it
    await page.goto('/pl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
    expect(await page.evaluate(() => window.localStorage.getItem('gh-lang'))).toBe('de'); // a link in another language leaves the choice alone
  });
});
