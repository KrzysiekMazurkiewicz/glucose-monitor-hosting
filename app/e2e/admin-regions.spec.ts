import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

/**
 * Regions in the admin console (read-only) at a phone width (400 and 360 px) and on a desktop: the Region column and the region chips of the
 * clients, the node ids and the server registry of the resources, the Regions card of the overview. Nothing makes the page scroll sideways (the
 * tables scroll inside their own region, by design), and the new parts have no serious or critical axe violations.
 * The demo has everybody in eu-central, so a client is moved to us-east in the mock database to have two regions on the screen.
 */

async function open(page: Page, path: string, lang: 'pl' | 'en', width: number, twoRegions = true) {
  await page.addInitScript((code) => window.localStorage.setItem('gh-lang', code), lang);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}mock=admin`);
  await expect(page.getByTestId('admin-console')).toBeVisible();
  if (twoRegions) {
    // the mock database lives in sessionStorage: move one client to us-east and look again (the `mock` parameter is gone from the address by now)
    await page.evaluate(() => {
      const db = JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}');
      const anna = (db.adminCustomers ?? []).find((c: { subdomain: string }) => c.subdomain === 'anna');
      if (anna) anna.region = 'us-east';
      window.sessionStorage.setItem('gh-mock-db-v3', JSON.stringify(db));
    });
    await page.reload();
    await expect(page.getByTestId('admin-console')).toBeVisible();
  }
  await page.evaluate(() => document.fonts.ready);
}

/** everything that is not inside a table's own scroll region sits inside the viewport */
async function expectFitsTheViewport(page: Page, screen: string, width: number) {
  await noHorizontalOverflow(page);
  const outside = await page.getByTestId(`admin-screen-${screen}`).evaluate((root, w) => {
    const bad: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      if (el.closest('.overflow-x-auto') || el.closest('.sr-only')) continue;
      const b = el.getBoundingClientRect();
      if (b.width > 0 && (b.right > w + 0.5 || b.left < -0.5)) bad.push(`${el.tagName.toLowerCase()} ${(el.textContent ?? '').slice(0, 30)}`);
    }
    return bad;
  }, width);
  expect(outside).toEqual([]);
}

async function axe(page: Page, selector: string) {
  const res = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
}

const WIDTHS = [400, 360] as const;

test.describe('regions in the admin console at a phone width', () => {
  for (const lang of ['pl', 'en'] as const) {
    for (const width of WIDTHS) {
      test(`[${lang}] ${width}px clients: the region chips wrap inside the viewport, the Region column is in the table, the filter works`, async ({ page }) => {
        await open(page, '/admin/clients', lang, width);
        const group = page.getByTestId('client-region-filter');
        await expect(group).toBeVisible();
        await expect(page.getByTestId('client-region-chip-eu-central')).toBeVisible();
        await expect(page.getByTestId('client-region-chip-us-east')).toBeVisible();
        await expect(page.getByTestId('client-region-anna')).toHaveText('us-east');
        await expectFitsTheViewport(page, 'clients', width);
        await page.getByTestId('client-region-chip-us-east').click();
        await expect(page).toHaveURL(/\?region=us-east/);
        await expect(page.locator('tr[data-customer]')).toHaveCount(1);
        await expectFitsTheViewport(page, 'clients', width);
        await page.getByTestId('client-region-chip-all').click();
        await expect(page).not.toHaveURL(/region=/);
        await expect(page.locator('tr[data-customer]')).toHaveCount(10);
      });

      test(`[${lang}] ${width}px resources: node ids and regions, the registry (read-only) and the instance Region column fit`, async ({ page }) => {
        await open(page, '/admin/resources', lang, width);
        await expect(page.getByTestId('node-id-ns-1')).toBeVisible();
        await expect(page.getByTestId('node-region-ns-1')).toHaveText('eu-central');
        const registry = page.getByTestId('admin-registry');
        await expect(registry).toBeVisible();
        await expect(registry.getByTestId('registry-ns-1')).toContainText('eu-central');
        await expect(registry.getByRole('button')).toHaveCount(0);
        await expect(registry.getByRole('textbox')).toHaveCount(0);
        await expect(page.getByTestId('instance-region-anna')).toHaveText('us-east');
        await expectFitsTheViewport(page, 'resources', width);
      });

      test(`[${lang}] ${width}px overview: the Regions card shows both regions and its link opens the clients of the region`, async ({ page }) => {
        await open(page, '/admin', lang, width);
        const card = page.getByTestId('admin-regions');
        await expect(card).toBeVisible();
        await expect(card.getByTestId('admin-region-eu-central')).toBeVisible();
        await expect(card.getByTestId('admin-region-us-east')).toBeVisible();
        await expectFitsTheViewport(page, 'overview', width);
        await card.getByTestId('admin-region-link-us-east').click();
        await expect(page).toHaveURL(/\/admin\/clients\?region=us-east/);
        await expect(page.getByTestId('client-region-chip-us-east')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('tr[data-customer]')).toHaveCount(1);
      });
    }
  }

  test('the filter in the address survives a reload and the drawer (400 px)', async ({ page }) => {
    await open(page, '/admin/clients', 'en', 400);
    await page.getByTestId('client-region-chip-us-east').click();
    await page.reload();
    await expect(page.getByTestId('client-region-chip-us-east')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('client-anna').click();
    await expect(page.getByTestId('admin-client')).toBeVisible();
    await expect(page).toHaveURL(/region=us-east/);
    await expect(page.getByTestId('admin-client')).toContainText('Germany (DE)');
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\?region=us-east/);
  });
});

test.describe('axe – the regions parts of the admin console', () => {
  for (const [name, path, selector] of [
    ['clients: region filter and column', '/admin/clients', '[data-testid="admin-screen-clients"]'],
    ['resources: node ids and the registry', '/admin/resources', '[data-testid="admin-screen-resources"]'],
    ['overview: the Regions card', '/admin', '[data-testid="admin-regions"]'],
  ] as const) {
    for (const [theme, width] of [['light', 1280], ['dark', 400]] as const) {
      test(`${name} (${theme}, ${width}px) has no serious/critical violations`, async ({ page }) => {
        await page.addInitScript((th) => {
          window.localStorage.setItem('gh-theme', th);
          document.documentElement.dataset['theme'] = th;
        }, theme);
        await open(page, path, 'en', width);
        await expect(page.locator(selector)).toBeVisible();
        expect(await axe(page, selector)).toEqual([]);
      });
    }
  }
});
