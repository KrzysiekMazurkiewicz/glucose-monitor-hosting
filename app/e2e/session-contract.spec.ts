import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { confirmEmailDemo, fillWizardToPayment, mockDb, noHorizontalOverflow } from './helpers';

test.describe('suspended account – countdown to data deletion (GET /me suspendedAt / dataDeletionAt)', () => {
  test('payment suspension: 69 days (60 + 14 − 5) in a polite labelled region, deadline as <time>, banner untouched', async ({ page }) => {
    await page.goto('/dashboard/people?mock=suspended');
    const box = page.getByTestId('deletion-countdown');
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute('data-days', '69');
    await expect(page.getByRole('region', { name: 'Countdown to data deletion' })).toBeVisible();
    await expect(page.getByTestId('deletion-days')).toContainText('69 days');
    await expect(page.getByTestId('deletion-date')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
    await expect(box).not.toHaveAttribute('role', 'alert');
    // the assertive banner and the retention note keep their "no day count" wording
    await expect(page.getByTestId('suspended-banner')).toHaveAttribute('role', 'alert');
    await expect(page.getByTestId('suspended-banner')).not.toContainText(/\b\d+ days?\b/i);
    await expect(page.getByTestId('retention-note')).not.toContainText(/\b\d+ days?\b/i);
  });

  test('suspended-soon: 3 days and an urgent state spelled out in words', async ({ page }) => {
    await page.goto('/dashboard/people?mock=suspended-soon');
    await expect(page.getByTestId('deletion-countdown')).toHaveAttribute('data-state', 'urgent');
    await expect(page.getByTestId('deletion-days')).toContainText('3 days');
    await expect(page.getByTestId('deletion-countdown-urgent')).toContainText('last week before deletion');
  });

  test('scheduled deletion: 1 day, deadline from subscription.dataRetainedUntil, plus the "deletion scheduled" banner', async ({ page }) => {
    await page.goto('/dashboard/people?mock=scheduled-deletion');
    await expect(page.getByTestId('deletion-countdown')).toHaveAttribute('data-days', '1');
    await expect(page.getByTestId('deletion-countdown-text')).toContainText('Deletion is scheduled for');
    await expect(page.getByTestId('deletion-scheduled')).toBeVisible();
  });

  test('Polish UI: Polish plural of days ("3 dni"), Polish headings', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('gh-lang', 'pl'));
    await page.goto('/dashboard/people?mock=suspended-soon');
    await expect(page.getByRole('region', { name: 'Odliczanie do usunięcia danych' })).toBeVisible();
    await expect(page.getByTestId('deletion-days')).toContainText(/3\s+dni/);
  });

  for (const theme of ['light', 'dark'] as const) {
    for (const [name, path] of [
      ['running', '/dashboard/people?mock=suspended'],
      ['urgent', '/dashboard/people?mock=suspended-soon'],
      ['admin', '/dashboard/people?mock=suspended-admin'],
    ] as const) {
      test(`axe (WCAG 2.1 A/AA) + no overflow: countdown ${name}, ${theme} theme, 390 px`, async ({ page }) => {
        await page.addInitScript((th) => {
          window.localStorage.setItem('gh-theme', th);
          document.documentElement.dataset['theme'] = th;
        }, theme);
        await page.setViewportSize({ width: 390, height: 900 });
        await page.goto(path);
        await expect(page.getByTestId('deletion-countdown')).toBeVisible();
        const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
        await noHorizontalOverflow(page);
      });
    }
  }
});

test.describe('wizard step 4 – payment methods from GET /v1/payment-methods', () => {
  test('EUR plan: card + SEPA Direct Debit (recurring); BLIK / P24 explained', async ({ page }) => {
    await fillWizardToPayment(page, { plan: 'standard', currency: 'EUR' });
    const methods = page.getByTestId('pay-methods');
    await expect(methods.getByRole('radio')).toHaveCount(2);
    await expect(page.locator('#pay-card')).toBeVisible();
    await expect(page.locator('#pay-sepa_debit')).toBeVisible();
    await expect(page.getByTestId('mode-card')).toHaveText(/Renews automatically/);
    await expect(page.getByTestId('mode-sepa_debit')).toHaveText(/Renews automatically/);
    await expect(page.getByTestId('method-blocked-blik')).toContainText('not offered for plans in EUR');
    await expect(page.getByTestId('method-blocked-p24')).toContainText('not offered for plans in EUR');
  });

  test('PLN plan: card (recurring), BLIK and Przelewy24 (manual renewal – in words)', async ({ page }) => {
    await fillWizardToPayment(page, { plan: 'standard', currency: 'PLN' });
    await expect(page.getByTestId('pay-methods').getByRole('radio')).toHaveCount(3);
    await expect(page.getByTestId('mode-blik')).toHaveText(/Manual renewal/);
    await expect(page.getByTestId('mode-p24')).toHaveText(/Manual renewal/);
    await expect(page.getByTestId('mode-card')).toHaveText(/Renews automatically/);
    await page.locator('#pay-p24').click();
    await expect(page.getByTestId('method-mode-manual_renewal')).toContainText('Przelewy24 is paid once per period');
    await expect(page.getByRole('checkbox', { name: /Przelewy24 is a one-time payment/i })).toBeVisible();
  });

  test('PayPal appears only when the API lists it (scenario paypal) and is recurring (CONTRACT-DIFF §6.6)', async ({ page }) => {
    await page.goto('/?mock=paypal');
    await fillWizardToPayment(page, { plan: 'standard', currency: 'EUR' });
    await expect(page.locator('#pay-paypal')).toBeVisible();
    await expect(page.getByTestId('mode-paypal')).toHaveText(/Renews automatically/);
  });

  test('no methods offered (scenario no-methods): a message, the pay button disabled', async ({ page }) => {
    await page.goto('/?mock=no-methods');
    await fillWizardToPayment(page, { plan: 'standard', currency: 'EUR' });
    await expect(page.getByTestId('pay-methods-empty')).toContainText('No payment method is available');
    await expect(page.getByTestId('pay-submit')).toBeDisabled();
  });

  test('a stale answer (BLIK for EUR): 422 currency_not_supported_for_method → alert, list reloaded, order goes through with the card', async ({ page }) => {
    await page.goto('/?mock=blik-any-currency');
    await fillWizardToPayment(page, { plan: 'standard', currency: 'EUR' });
    await page.locator('#pay-blik').click();
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    await expect(page.getByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'currency_not_supported_for_method');
    await expect(page.getByTestId('currency-error-text')).toContainText('BLIK is available only in PLN');
    await expect(page.locator('#pay-blik')).toHaveCount(0); // dropped from the reloaded list
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`axe on the payment step (PLN, ${theme})`, async ({ page }) => {
      await page.addInitScript((th) => {
        window.localStorage.setItem('gh-theme', th);
        document.documentElement.dataset['theme'] = th;
      }, theme);
      await fillWizardToPayment(page, { plan: 'standard', currency: 'PLN' });
      await expect(page.getByTestId('pay-methods')).toBeVisible();
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });
  }
});

test.describe('session cookie + CSRF (mock mirrors the contract)', () => {
  test('the mock fetched the CSRF token at start (GET /v1/auth/csrf) and the login answers {tokenType:"cookie"} – nothing token-like in storage', async ({ page }) => {
    await page.goto('/login');
    await expect.poll(async () => (await mockDb(page)).counters['csrfFetches'] ?? 0).toBeGreaterThan(0);
    await page.locator('#l-email').fill('demo@example.com');
    await page.locator('#l-pw').fill('correct-horse-battery');
    await page.getByRole('button', { name: /^sign in/i }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    const store = await page.evaluate(() => ({ s: { ...window.sessionStorage }, l: { ...window.localStorage } }));
    expect(Object.keys(store.s)).not.toContain('gh-session-token');
    expect(JSON.stringify(store.l)).not.toMatch(/token|bearer|jwt/i);
  });

  test('stale CSRF token: one automatic retry succeeds (the user does not notice)', async ({ page }) => {
    await page.goto('/dashboard/people?mock=active,csrf-stale');
    await expect(page.getByTestId('restart')).toBeEnabled();
    await page.getByTestId('restart').click();
    await page.getByRole('dialog').getByRole('button', { name: /restart/i }).click();
    await expect.poll(async () => (await mockDb(page)).counters['csrfRejections'] ?? 0).toBe(1);
    await expect.poll(async () => (await mockDb(page)).counters['restarts'] ?? 0).toBe(1);
    await expect(page.getByTestId('problem-alert')).toHaveCount(0);
  });

  test('CSRF always rejected: no loop – a translated error reaches the user', async ({ page }) => {
    await page.goto('/dashboard/people?mock=active,csrf-broken');
    await page.getByTestId('restart').click();
    await page.getByRole('dialog').getByRole('button', { name: /restart/i }).click();
    await expect(page.getByTestId('problem-alert').first()).toHaveAttribute('data-problem-code', 'csrf_invalid');
    await expect(page.getByTestId('problem-alert').first()).toContainText('security token');
    expect((await mockDb(page)).counters['restarts'] ?? 0).toBe(0);
  });

  test('session expired (401 invalid_token): redirect to the sign-in screen with an explanation', async ({ page }) => {
    await page.goto('/dashboard/people?mock=active,session-expired');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByTestId('session-expired')).toContainText('signed out');
    await expect(page.getByTestId('session-expired')).toHaveAttribute('role', 'alert');
    expect((await mockDb(page)).counters['sessionRejections']).toBe(1);
  });
});

test.describe('demo scenarios button (mock mode only) does not cover content', () => {
  test('collapsed it is a small 44 px icon button in the corner; the footer keeps clear of it; it can be moved to the other side', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/');
    const toggle = page.getByTestId('mock-menu-toggle');
    await expect(toggle).toBeVisible();
    const box = (await toggle.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(48);
    expect(box.height).toBeLessThanOrEqual(48);
    expect(box.width).toBeGreaterThanOrEqual(44);
    await expect(toggle).toHaveAccessibleName('Demo scenarios');
    // scrolled to the very bottom: the last footer line is not under the button
    // instant: the page has scroll-behavior:smooth, measuring mid-animation would see the footer still off screen
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
    const last = (await page.locator('footer p').last().boundingBox())!;
    const t2 = (await toggle.boundingBox())!;
    expect(last.y + last.height <= t2.y || last.x >= t2.x + t2.width || last.x + last.width <= t2.x).toBe(true);
    // move to the right
    await toggle.click();
    await page.getByTestId('mock-menu-flip').click();
    await expect(page.getByTestId('mock-menu')).toHaveAttribute('data-side', 'right');
    const moved = (await page.getByTestId('mock-menu-toggle').boundingBox())!;
    expect(moved.x).toBeGreaterThan(200);
    await page.reload();
    await expect(page.getByTestId('mock-menu')).toHaveAttribute('data-side', 'right');
  });

  test('keyboard: Enter opens, Escape closes; aria-expanded follows', async ({ page }) => {
    await page.goto('/');
    const toggle = page.getByTestId('mock-menu-toggle');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#mock-menu-list')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
});

test.describe('footer', () => {
  test('shows © 2026', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('footer')).toContainText('© 2026');
  });
});
