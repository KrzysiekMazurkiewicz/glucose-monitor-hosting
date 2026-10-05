import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

/*
 * Start › Pierwsze kroki in a real browser: the list, the Telegram invite panel and the "add to home screen" dialog, on a phone and on a
 * desktop, in both themes (axe, no sideways scroll); hiding the list and bringing it back; the standalone mode reported from the installed
 * app; and the manifest the browser actually parses.
 */

const VIEWS = [{ name: 'phone 390 px', width: 390, height: 900 }, { name: 'desktop 1280 px', width: 1280, height: 900 }] as const;
const THEMES = ['light', 'dark'] as const;

async function seriousViolations(page: Page): Promise<string[]> {
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((th) => {
    window.localStorage.setItem('gh-theme', th);
    document.documentElement.dataset['theme'] = th;
  }, theme);
}

for (const view of VIEWS) {
  for (const theme of THEMES) {
    test(`First steps, ${view.name}, ${theme}: the list, the invite panel and the install dialog have no serious/critical axe violations and no sideways scroll`, async ({ page }) => {
      await setTheme(page, theme);
      await page.setViewportSize({ width: view.width, height: view.height });
      await page.goto('/dashboard/steps?mock=active');
      await expect(page.getByTestId('first-steps-done')).toHaveText('3 of 5 done');
      expect(await seriousViolations(page)).toEqual([]);
      await noHorizontalOverflow(page);

      // the Telegram invite opens under its step, with a QR code
      await page.getByTestId('first-step-invite').click();
      await expect(page.getByTestId('first-steps-invite-qr')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await noHorizontalOverflow(page);
      await page.getByTestId('first-steps-invite-close').click();
      await expect(page.getByTestId('first-steps-invite')).toHaveCount(0);

      // "add to home screen": instructions and a QR code in a dialog
      await page.getByTestId('first-step-install').click();
      const dialog = page.getByTestId('first-steps-install');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('first-steps-install-qr')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await noHorizontalOverflow(page);
      await dialog.getByTestId('first-steps-install-tab-ios').click();
      await expect(dialog.getByTestId('first-steps-install-ios')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    });
  }
}

test('hiding the list works with the keyboard, survives a reload, and the menu link brings it back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/dashboard/steps?mock=active');
  const menu = page.getByTestId('account-nav'); // the side menu of a wide screen (the phone menu is a folded copy)
  await expect(menu.getByTestId('first-steps-card')).toBeVisible();
  await page.getByTestId('first-steps-hide').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('first-steps-hidden')).toBeVisible();
  await expect(menu.getByTestId('first-steps-card')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('first-steps-hidden')).toBeVisible(); // kept on the account, not just in the page
  await expect(menu.getByTestId('first-steps-card')).toHaveCount(0);
  await menu.getByTestId('first-steps-show-nav').click();
  await expect(menu.getByTestId('first-steps-card')).toBeVisible();
  await expect(page.getByTestId('first-steps-hidden')).toHaveCount(0);
});

test('the installed app (standalone display mode) is reported once and, on a server without push keys, the step ticks itself on every screen', async ({ page }) => {
  // DevTools cannot emulate display-mode, so the page is told it runs from the home screen the way the browser would: matchMedia answers yes
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query.includes('display-mode: standalone')
        ? ({ matches: true, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false } as MediaQueryList)
        : original(query);
  });
  await page.goto('/dashboard?mock=active,push-off');
  await expect(page.getByTestId('start')).toBeVisible();
  await page.goto('/dashboard/steps');
  await expect(page.getByTestId('first-step-app')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('first-steps-done')).toHaveText('4 of 5 done');
});

test('the test account after steps 1–4 (family: Plus plan, two caregivers) shows 4 of 6, every step has a button to its place and nothing is "soon"', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/dashboard/steps?mock=family');
  await expect(page.getByTestId('first-steps-done')).toHaveText('4 of 6 done');
  for (const key of ['person', 'source', 'no_data_alarm', 'second_caregiver']) await expect(page.getByTestId(`first-step-${key}`)).toHaveAttribute('data-state', 'done');
  for (const key of ['app', 'shifts']) await expect(page.getByTestId(`first-step-${key}`)).toHaveAttribute('data-state', 'todo');
  await expect(page.getByTestId('first-steps-list')).not.toContainText(/soon/i);
  await expect(page.getByTestId('first-step-shifts-cta')).toHaveAttribute('href', '/dashboard/shifts');
  await expect(page.getByTestId('first-step-push')).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});

test('turning push notifications on registers the push-only service worker and finishes the app step', async ({ page, context }) => {
  await context.grantPermissions(['notifications']);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/dashboard/steps?mock=active');
  await expect(page.getByTestId('first-step-app')).toHaveAttribute('data-state', 'todo');
  // headless Chromium has no push service: the subscription itself is faked, the service worker registration is real
  await page.evaluate(() => {
    const fake = { endpoint: 'https://push.example/e2e', expirationTime: null, keys: { p256dh: 'BPZ3k7mY1ZbQ6kYt0Gm5l4eIhQ6Hvx6yY1c0lH1nQ2gQ8bQ1', auth: 'k8JV6sjdbhAi1OTFoZ1qXg' } };
    const proto = (window as unknown as { PushManager: { prototype: { subscribe: unknown; getSubscription: unknown } } }).PushManager.prototype;
    proto.getSubscription = async () => null;
    proto.subscribe = async () => ({ toJSON: () => fake });
  });
  await page.getByTestId('first-step-push').click();
  await expect(page.getByTestId('first-step-app')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('first-steps-done')).toHaveText('4 of 5 done');
  const sw = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/'))?.active?.scriptURL ?? (await navigator.serviceWorker.getRegistration('/'))?.installing?.scriptURL ?? null);
  expect(sw).toMatch(/\/sw\.js$/);
});

test('the browser parses the manifest without errors and the icons it lists are served as images', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  const res = await request.get('/manifest.webmanifest');
  expect(res.status()).toBe(200);
  const manifest = (await res.json()) as { name: string; display: string; icons: { src: string; type: string }[] };
  expect(manifest).toMatchObject({ name: 'GlucareHub', display: 'standalone' });
  for (const icon of [...manifest.icons.map((i) => i.src), '/apple-touch-icon.png']) {
    const r = await request.get(icon);
    expect(r.status(), icon).toBe(200);
    expect(r.headers()['content-type'], icon).toMatch(/^image\/png/);
  }
  // what Chrome itself makes of it (DevTools protocol): no parse errors and nothing that makes the app uninstallable
  const cdp = await page.context().newCDPSession(page);
  const parsed = (await cdp.send('Page.getAppManifest')) as { errors: { message: string }[]; url: string };
  expect(parsed.errors.map((e) => e.message)).toEqual([]);
  expect(parsed.url).toMatch(/\/manifest\.webmanifest$/);
  const install = (await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] };
  // older Chrome versions also asked for a service worker (the push-only worker is registered lazily, so at this point there is none; nothing is cached offline); newer ones do not
  expect(install.installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'no-matching-service-worker')).toEqual([]);
});
