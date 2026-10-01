import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

const TOKEN = 'e2e-one-time-token-0123';

test.describe('magic link verification (/#/auth/verify?token=)', () => {
  test('success via the e-mail hash link: session stored, token gone from URL and history, redirect to the dashboard', async ({ page }) => {
    const logs: string[] = [];
    page.on('console', (m) => logs.push(m.text()));
    await page.goto(`/#/auth/verify?token=${TOKEN}`);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('instance-badge')).toBeVisible();
    expect(page.url()).not.toContain(TOKEN);
    expect(page.url()).not.toContain('#');
    // bearer/cookie-independent: the mock session survives a reload
    await page.reload();
    await expect(page.getByTestId('instance-badge')).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify({ ...window.sessionStorage, ...window.localStorage }))).not.toContain(TOKEN);
    expect(logs.join('\n')).not.toContain(TOKEN);
    // the token is nowhere in the history: walking back never lands on a URL that contains it
    const origin = new URL(page.url()).origin;
    const urls: string[] = [page.url()];
    for (let i = 0; i < 4 && page.url().startsWith(origin); i += 1) {
      await page.goBack().catch(() => undefined);
      urls.push(page.url());
    }
    expect(urls.join(' ')).not.toContain(TOKEN);
  });

  test('success via the path form /auth/verify?token=', async ({ page }) => {
    await page.goto(`/auth/verify?token=${TOKEN}-2`);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('instance-badge')).toBeVisible();
  });

  test('loading state is a polite status region while the request runs', async ({ page }) => {
    await page.goto(`/auth/verify?token=${TOKEN}-3&mock=slow`);
    const card = page.getByTestId('verify-loading');
    await expect(card).toBeVisible();
    await expect(card.getByRole('status')).toContainText('Checking your sign-in link');
    await expect(page).not.toHaveURL(/token=/);
  });

  test('expired link: its own alert, focus on it, "Send a new link" leads to the login screen', async ({ page }) => {
    await page.goto('/#/auth/verify?token=expired');
    const box = page.getByTestId('verify-error');
    await expect(box).toHaveAttribute('data-failure', 'expired');
    await expect(box.getByRole('alert')).toContainText('This link has expired');
    await expect(box).toBeFocused();
    await expect(page).toHaveURL(/\/auth\/verify$/);
    await box.getByRole('link', { name: 'Send a new link' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  });

  test('already used link: its own alert (and a real token cannot be redeemed twice)', async ({ page }) => {
    await page.goto('/#/auth/verify?token=used');
    await expect(page.getByTestId('verify-error')).toHaveAttribute('data-failure', 'used');
    await expect(page.getByRole('alert')).toContainText('This link was already used');
    await expect(page.getByTestId('verify-new-link')).toBeVisible();

    await page.goto(`/auth/verify?token=${TOKEN}-4`);
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto(`/auth/verify?token=${TOKEN}-4`); // full reload keeps the mock db in sessionStorage
    await expect(page.getByTestId('verify-error')).toHaveAttribute('data-failure', 'used');
  });

  test('invalid, missing token and network error have separate messages', async ({ page }) => {
    await page.goto('/auth/verify?token=invalid');
    await expect(page.getByRole('alert')).toContainText('This link is not valid');
    await page.goto('/#/auth/verify');
    await expect(page.getByTestId('verify-error')).toHaveAttribute('data-failure', 'missing');
    await expect(page.getByRole('alert')).toContainText('This link is incomplete');
    await page.goto(`/auth/verify?token=${TOKEN}-5&mock=offline`);
    await expect(page.getByTestId('verify-error')).toHaveAttribute('data-failure', 'network');
    await expect(page.getByRole('alert')).toContainText("We can't reach the server");
    await expect(page.getByTestId('verify-retry')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Send a new link' })).toBeVisible();
  });

  test('a short token ("abc") is 401 invalid_token → the "not valid" alert (not a validation error)', async ({ page }) => {
    await page.goto('/auth/verify?token=abc');
    await expect(page.getByTestId('verify-error')).toHaveAttribute('data-failure', 'invalid');
    await expect(page.getByRole('alert')).toContainText('This link is not valid');
  });

  test('German UI: translated error and button', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('gh-lang', 'de'));
    await page.goto('/#/auth/verify?token=expired');
    await expect(page.getByRole('alert')).toContainText('Dieser Link ist abgelaufen');
    await expect(page.getByRole('link', { name: 'Neuen Link senden' })).toBeVisible();
  });

  for (const theme of ['light', 'dark'] as const) {
    for (const token of ['expired', 'used', 'invalid']) {
      test(`a11y (axe, WCAG 2 A/AA) + no overflow: ${token}, ${theme} theme, mobile`, async ({ page }) => {
        await page.setViewportSize({ width: 360, height: 740 });
        await page.addInitScript((t) => window.localStorage.setItem('gh-theme', t), theme);
        await page.goto(`/#/auth/verify?token=${token}`);
        await expect(page.getByTestId('verify-error')).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await noHorizontalOverflow(page);
        const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        expect(res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
      });
    }
  }
});
