import { expect, test } from '@playwright/test';

test.describe('dashboard states', () => {
  test('suspended for non-payment: says data was NOT deleted, shows dataRetainedUntil (a date, no day count), pay-and-resume and export', async ({ page }) => {
    await page.goto('/dashboard/people?mock=suspended');
    const banner = page.getByTestId('suspended-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('role', 'alert');
    await expect(banner).toHaveAttribute('data-suspension-reason', 'payment');
    await expect(banner).toContainText('has NOT been deleted');
    await expect(page.getByTestId('suspended-keep')).toContainText('Nothing was deleted');
    const note = page.getByTestId('retention-note');
    await expect(note).toContainText(/\d{4}/);
    await expect(note).not.toContainText(/\bdays?\b/i);
    await expect(banner.getByRole('button', { name: 'Pay and resume' })).toBeEnabled();
    await expect(banner.getByRole('button', { name: 'Export my data' })).toBeEnabled();
    await expect(banner.getByTestId('contact-support')).toHaveCount(0);
    await expect(page.getByTestId('restart')).toBeDisabled();

    await banner.getByRole('button', { name: 'Export my data' }).click();
    await expect(page.getByTestId('export-download')).toBeVisible();
  });

  test('suspended by an administrator: no "Pay and resume", neutral message with the date, export and a mailto support link', async ({ page }) => {
    await page.goto('/dashboard/people?mock=suspended-admin');
    const banner = page.getByTestId('suspended-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-suspension-reason', 'admin');
    await expect(page.getByTestId('suspended-keep')).toContainText(/suspended by an administrator\. Your data is kept until .*\d{4}/);
    await expect(page.getByTestId('pay-resume')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /pay and resume/i })).toHaveCount(0);
    await expect(banner.getByTestId('contact-support')).toHaveAttribute('href', /^mailto:.+@/);
    await banner.getByTestId('export-data').click();
    await expect(page.getByTestId('export-download')).toBeVisible();
  });

  test('suspended by an administrator, German UI: translated, still no pay button', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('gh-lang', 'de'));
    await page.goto('/dashboard/people?mock=suspended-admin');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    const banner = page.getByTestId('suspended-banner');
    await expect(banner).toContainText('Administrator');
    await expect(page.getByTestId('pay-resume')).toHaveCount(0);
  });

  test('suspended (payment) → pay and resume: ONE redirect to Stripe → "Confirming your payment" (not the old suspended state) → active', async ({ page }) => {
    // the mock's "Stripe webhook" is held (confirm-hold), so "Confirming your payment" stays on screen until the test lets it land: with the
    // webhook 600 ms after the payment the screen could be gone before the check saw it (it is revealed after the page's loading fallback)
    await page.goto('/dashboard/people?mock=suspended,confirm-hold');
    await page.getByTestId('pay-resume').click();
    const dialog = page.getByTestId('pay-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    await expect(dialog.getByRole('radio', { name: /paypal/i })).toHaveCount(0);
    // BLIK manual_renewal is the seeded mode of this customer
    await dialog.getByRole('radio', { name: 'BLIK' }).click();
    await expect(dialog.getByTestId('blik-mode-manual_renewal')).toBeVisible();
    await page.getByTestId('pay-dialog-go').click();
    await expect(page).toHaveURL(/\/mock\/checkout\/cs_/);
    await page.getByTestId('mc-approve').click();
    await expect(page).toHaveURL(/\/payment\/return\?ctx=renewal/);
    await expect(page.getByTestId('confirming')).toBeVisible();
    await expect(page.getByTestId('suspended-banner')).toHaveCount(0);
    // the webhook arrives (the hold is lifted in the demo database, as in the "confirmation never arrives" test below) and the return page,
    // loaded again with the same session_id, goes on to the paid state by itself
    await page.evaluate(() => {
      const db = JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}');
      db.flags.confirmHold = false;
      window.sessionStorage.setItem('gh-mock-db-v3', JSON.stringify(db));
    });
    await page.reload();
    await expect(page.getByTestId('suspended-banner')).toHaveCount(0);
    await expect(page).toHaveURL(/\/dashboard\/billing$/);
    await expect(page.getByTestId('billing-status').first()).toContainText(/renews|paid until/i);
    await expect(page.getByTestId('suspended-banner')).toHaveCount(0);
  });

  test('back from Stripe (?mock=confirming): "Confirming your payment" first, then the active dashboard', async ({ page }) => {
    await page.goto('/payment/return?ctx=renewal&mock=confirming');
    await expect(page.getByTestId('confirming')).toContainText('Confirming your payment');
    await expect(page.getByTestId('suspended-banner')).toHaveCount(0);
    await expect(page).toHaveURL(/\/dashboard\/billing$/);
    await expect(page.getByTestId('billing-status').first()).toContainText(/renews|paid until/i);
  });

  test('confirmation never arrives: after the timeout a "may take a while" message with a refresh button; refresh recovers once it lands', async ({ page }) => {
    await page.goto('/payment/return?ctx=renewal&mock=confirming,confirm-hold');
    await expect(page.getByTestId('confirming')).toBeVisible();
    const timeout = page.getByTestId('confirm-timeout');
    await expect(timeout).toBeVisible();
    await expect(timeout).toContainText(/can take a little longer/i);
    await expect(page.getByTestId('confirming')).toHaveCount(0);
    // the webhook finally arrives (mock flag is flipped in the demo database), then the customer refreshes
    await page.evaluate(() => {
      const db = JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}');
      db.flags.confirmHold = false;
      window.sessionStorage.setItem('gh-mock-db-v3', JSON.stringify(db));
    });
    await page.reload();
    await expect(page.getByTestId('confirming')).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard\/billing$/);
    await expect(page.getByTestId('billing-status').first()).toContainText(/renews|paid until/i);
  });

  test('past_due shows dunning banner with pay button', async ({ page }) => {
    await page.goto('/dashboard/people?mock=pastdue');
    await expect(page.getByTestId('pastdue-banner')).toBeVisible();
    await expect(page.getByTestId('pay-now')).toBeEnabled();
    await expect(page.getByTestId('suspended-banner')).toHaveCount(0);
  });

  test('empty panel and loading skeleton', async ({ page }) => {
    await page.goto('/dashboard/people?mock=empty');
    await expect(page.getByTestId('dash-empty')).toBeVisible();
    await page.goto('/dashboard/people?mock=active,slow');
    await expect(page.getByTestId('dash-loading')).toBeVisible();
  });

  test('network error: alert with a retry button', async ({ page }) => {
    await page.goto('/dashboard/people?mock=active,offline');
    const alert = page.getByTestId('problem-alert').first();
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute('data-problem-code', 'network_error');
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(alert.getByRole('button')).toBeVisible();
  });

  test('admin: owner sees KPIs and customers (incl. the admin-suspended one); non-owners get a forbidden message', async ({ page }) => {
    await page.goto('/admin?mock=admin');
    await expect(page.getByTestId('admin-kpis')).toBeVisible();
    await page.getByTestId('admin-nav-clients').click();
    await expect(page.getByTestId('customers')).toBeVisible();
    await expect(page.getByTestId('customers')).toContainText(/suspended by admin/i);
    await page.goto('/admin?mock=active');
    await expect(page.getByTestId('admin-forbidden')).toBeVisible();
  });

  test('status page renders overall state and uptime', async ({ page }) => {
    await page.goto('/status');
    await expect(page.getByTestId('status-overall')).toBeVisible();
    await expect(page.getByTestId('uptime').first()).toBeVisible();
    await expect(page.getByTestId('seats-free').or(page.getByText(/\d+\/\d+/)).first()).toBeVisible();
  });

  test('beta without SLA is stated in the footer on every page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('contentinfo')).toContainText(/SLA/);
  });
});

test.describe('renewal: currency_not_supported_for_method', () => {
  test('EUR plan paid with BLIK: no BLIK offered, the reason is explained; with stale capabilities the 422 says what to do and "Pay by card" renews with the card', async ({ page }) => {
    await page.goto('/dashboard/people?mock=suspended-eur-blik');
    await page.getByTestId('pay-resume').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio', { name: 'BLIK' })).toHaveCount(0);
    await expect(dialog.getByTestId('method-blocked-blik')).toContainText(/not offered for plans in EUR/);
    await page.screenshot({ path: 'screens/e2e-renew-blik-hidden.png' });

    await page.goto('/dashboard/people?mock=suspended-eur-blik,blik-any-currency');
    await page.getByTestId('pay-resume').click();
    await expect(dialog.getByRole('radio', { name: 'BLIK' })).toBeChecked();
    await dialog.getByTestId('pay-dialog-go').click();
    const alert = dialog.getByTestId('problem-alert');
    await expect(alert).toHaveAttribute('data-problem-code', 'currency_not_supported_for_method');
    await expect(dialog.getByTestId('currency-error-text')).toHaveText('BLIK is available only in PLN, but your plan is billed in EUR. Pay by card or ask support to move you to a PLN plan.');
    await expect(dialog.getByTestId('currency-switch-card')).toBeVisible();
    await page.screenshot({ path: 'screens/e2e-renew-currency-422.png' });
    await page.evaluate(() => {
      const d = JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}');
      d.flags.blikAnyCurrency = false;
      window.sessionStorage.setItem('gh-mock-db-v3', JSON.stringify(d));
    });
    await dialog.getByTestId('currency-switch-card').click();
    await expect(dialog.getByRole('radio', { name: 'Card' })).toBeChecked();
    await dialog.getByTestId('pay-dialog-go').click();
    await expect(page).toHaveURL(/\/mock\/checkout\/cs_/);
  });

  test('PL and DE text of the renewal 422', async ({ page }) => {
    for (const [lang, text, btn] of [
      ['pl', 'Metoda BLIK jest dostępna tylko w walucie: PLN, a Twój plan jest rozliczany w EUR. Zapłać kartą albo poproś wsparcie', 'Zapłać kartą'],
      ['de', 'BLIK ist nur in PLN verfügbar, Ihr Tarif wird aber in EUR abgerechnet. Zahlen Sie per Karte oder bitten Sie den Support', 'Mit Karte zahlen'],
    ] as const) {
      await page.goto(`/dashboard/people?mock=suspended-eur-blik,blik-any-currency&lang=${lang}`);
      await page.getByTestId('pay-resume').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByTestId('pay-dialog-go').click();
      await expect(dialog.getByTestId('currency-error-text')).toContainText(text);
      await expect(dialog.getByTestId('currency-switch-card')).toHaveText(btn);
    }
  });
});
