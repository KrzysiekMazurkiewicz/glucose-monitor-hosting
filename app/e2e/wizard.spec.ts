import { expect, test } from '@playwright/test';
import { confirmEmailDemo, fillWizardToPayment, mockDb, noHorizontalOverflow, SECRET } from './helpers';

test.describe('wizard', () => {
  test('happy path, free trial (price 0): wizard → provisioning progress → instance ready on the custom domain', async ({ page }) => {
    const sub = await fillWizardToPayment(page, { plan: 'trial' });
    await expect(page.getByTestId('step-heading')).toHaveText('No payment – card not needed');
    await expect(page.getByTestId('due-today')).toHaveText(/^\D*0\D*$/);
    await expect(page.getByRole('radio', { name: /BLIK/ })).toHaveCount(0);

    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);

    await expect(page).toHaveURL(/\/provision\/ins_/);
    await expect(page.getByTestId('prov-progress')).toBeVisible();
    await expect(page.getByTestId('prov-ready')).toBeVisible();
    await expect(page.getByTestId('prov-ready')).toBeFocused();
    await expect(page.getByTestId('instance-url')).toHaveText(`https://${sub}.example.test`);
    const steps = page.getByTestId('prov-steps').locator('li');
    await expect(steps).toHaveCount(5);
    for (const li of await steps.all()) await expect(li).toHaveAttribute('data-status', 'done');
    const db = await mockDb(page);
    expect(db.counters['signups']).toBe(1);

    await page.getByRole('link', { name: /go to my account|my account/i }).first().click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('start')).toBeVisible();
  });

  test('the code from the confirmation e-mail typed in the step (mail read on another device): the address is confirmed and the order goes on at once', async ({ page }) => {
    await fillWizardToPayment(page, { plan: 'trial' });
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    const panel = page.getByTestId('email-check');
    await expect(panel).toBeVisible();
    // the demo build has no mailbox: the note under the panel shows the code from the e-mail
    const code = ((await page.getByTestId('email-check-demo-code').textContent()) ?? '').match(/\d{6}/)?.[0] ?? '';
    expect(code).toMatch(/^\d{6}$/);
    const field = panel.locator('#email-check-code-input');
    await field.fill(code === '111111' ? '222222' : '111111');
    await field.press('Enter');
    await expect(panel.getByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'verification_code_invalid');
    await expect(page).toHaveURL(/\/order\/4$/);
    await field.fill(code);
    await panel.getByTestId('email-check-code-submit').click();
    await expect(page).toHaveURL(/\/provision\/ins_/);
    await expect(page.getByTestId('prov-ready')).toBeVisible();
    const db = await mockDb(page);
    expect(db.counters['signups']).toBe(1);
  });

  test('paid path (card): step 4 = summary → ONE redirect to Stripe Checkout → back → "Confirming your payment" → provisioning → ready', async ({ page }) => {
    const sub = await fillWizardToPayment(page, { plan: 'standard' });
    await expect(page.getByTestId('step-heading')).toHaveText('Payment');
    await expect(page.getByTestId('due-today')).not.toHaveText(/^\D*0\D*$/);
    // nothing is typed on this step – the card is entered on the Stripe page
    await expect(page.getByLabel(/BLIK code/i)).toHaveCount(0);
    await expect(page.getByRole('radio', { name: /paypal/i })).toHaveCount(0);
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    await expect(page).toHaveURL(/\/mock\/checkout\/cs_/);
    await page.getByTestId('mc-approve').click();
    // the redirect proves nothing: the screen confirms first (webhook in the mock lands a moment later)
    await expect(page).toHaveURL(/\/payment\/return\?ctx=order/);
    await expect(page.getByTestId('confirming')).toContainText('Confirming your payment');
    await expect(page).toHaveURL(/\/provision\/ins_/);
    await expect(page.getByTestId('prov-ready')).toBeVisible();
    await expect(page.getByTestId('instance-url')).toContainText(`${sub}.example.test`);
    const db = await mockDb(page);
    expect(db.counters['signups']).toBe(1);
    expect(db.counters['checkouts']).toBe(1);
  });

  test('BLIK (PLN) in manual_renewal mode: no code input, reminders explained, single redirect to Stripe', async ({ page }) => {
    await fillWizardToPayment(page, { plan: 'standard', currency: 'PLN' });
    await page.locator('#pay-blik').click();
    const note = page.getByTestId('blik-mode-manual_renewal');
    await expect(note).toBeVisible();
    await expect(note).toContainText(/reminders/i);
    await expect(page.getByTestId('blik-mode-recurring')).toHaveCount(0);
    await expect(page.locator('#f-blik')).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: /BLIK is a one-time payment/i })).toBeVisible();
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    await expect(page).toHaveURL(/\/mock\/checkout\/cs_/);
    await page.getByTestId('mc-approve').click();
    await expect(page).toHaveURL(/\/provision\/ins_/);
    await expect(page.getByTestId('prov-ready')).toBeVisible();
  });

  test('BLIK in recurring mode (scenario blik-recurring) says the mandate is saved', async ({ page }) => {
    await page.goto('/?mock=blik-recurring');
    await fillWizardToPayment(page, { plan: 'standard', currency: 'PLN' });
    await page.locator('#pay-blik').click();
    await expect(page.getByTestId('blik-mode-recurring')).toContainText(/automatic renewals/i);
  });

  test('cancelled on the Stripe page → /payment/return?canceled=1: readable screen, NO polling, back to the payment step; the order can be paid again', async ({ page }) => {
    await fillWizardToPayment(page, { plan: 'standard' });
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    await expect(page).toHaveURL(/\/mock\/checkout\/cs_/);
    const polled: string[] = [];
    await page.getByTestId('mc-cancel').click();
    await expect(page).toHaveURL(/\/payment\/return\?ctx=order&canceled=1$/);
    const box = page.getByTestId('payment-canceled');
    await expect(box).toBeVisible();
    await expect(box).toBeFocused();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payment cancelled');
    await expect(page.getByTestId('confirming')).toHaveCount(0);
    page.on('request', (r) => polled.push(r.url()));
    await page.waitForTimeout(700); // several polling rounds would fit in here (VITE_POLL_MS=100)
    expect(polled.filter((u) => /\/v1\/me/.test(u))).toEqual([]);
    const db = await mockDb(page);
    expect(db.counters['checkouts']).toBe(1);

    await page.getByTestId('canceled-back').click();
    // the API_SECRET lives in memory only and did not survive the full-page trip to Stripe: the wizard guard sends the customer
    // /order/4 → /order/3 to type it again (documented in CONTRACT.md); only the final URL is stable, so wait for it
    await expect(page).toHaveURL(/\/order\/3\?canceled=1$/);
    // a visible hint at API_SECRET: it has to be typed again – with the same secret the customer intends to use
    const hint = page.getByTestId('secret-canceled-hint');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('Enter your API_SECRET again');
    await expect(hint).toContainText(/same secret you intend to use/i);
    await expect(page.locator('#f-sec')).toHaveValue('');
    await expect(page.locator('#f-sec')).toHaveAttribute('aria-describedby', /sec-canceled/);
    await page.screenshot({ path: 'screens/e2e-canceled-secret-hint.png', fullPage: true });
    await page.locator('#f-sec').fill(SECRET);
    await page.getByRole('button', { name: /^continue/i }).click();
    await expect(page).toHaveURL(/\/order\/4$/);
    await page.locator('#c-renew').check(); // the draft (sessionStorage) kept the consent – check() is idempotent
    await page.getByTestId('pay-submit').click();
    await expect(page).toHaveURL(/\/mock\/checkout\/cs_/);
    await page.getByTestId('mc-approve').click();
    await expect(page).toHaveURL(/\/provision\/ins_/);
  });

  test('renewal cancel_url: /payment/return?ctx=renewal&canceled=1 shows the cancelled screen without polling and goes back to the dashboard', async ({ page }) => {
    await page.goto('/payment/return?ctx=renewal&canceled=1&mock=suspended');
    await expect(page.getByTestId('payment-canceled')).toBeVisible();
    await expect(page.getByTestId('confirming')).toHaveCount(0);
    await page.getByTestId('canceled-back').click();
    await expect(page).toHaveURL(/\/dashboard\/billing$/);
    await expect(page.getByTestId('billing-status').first()).toContainText(/suspended/i);
  });

  test('EUR plan: BLIK is filtered out by GET /payment-methods?currency=EUR and a note explains why; PLN plan offers BLIK', async ({ page }) => {
    await fillWizardToPayment(page, { plan: 'standard', currency: 'EUR' });
    await expect(page.getByTestId('pay-methods').getByRole('radio')).toHaveCount(2); // EUR: card + SEPA Direct Debit (GET /payment-methods?currency=EUR)
    await expect(page.getByTestId('method-blocked-blik')).toHaveText('BLIK is not offered for plans in EUR (available in: PLN).');
  });

  test('stale capabilities (scenario blik-any-currency): BLIK + EUR → 422 currency_not_supported_for_method → what to do + "Pay by card" button → the order goes through with the card', async ({ page }) => {
    await page.goto('/?mock=blik-any-currency');
    await fillWizardToPayment(page, { plan: 'standard', currency: 'EUR' });
    await page.locator('#pay-blik').click();
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    const alert = page.getByTestId('problem-alert');
    await expect(alert).toHaveAttribute('data-problem-code', 'currency_not_supported_for_method');
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(page.getByTestId('currency-error-text')).toHaveText('BLIK is available only in PLN, but this plan is billed in EUR. Pay by card or change the plan to a PLN variant.');
    await expect(page.getByTestId('currency-change-plan')).toHaveAttribute('href', '/order/1');
    await page.screenshot({ path: 'screens/e2e-currency-422-wizard.png', fullPage: true });
    const db = await mockDb(page);
    expect(db.counters['checkouts']).toBe(0);
    // the operator fixed the capabilities; the card button switches the method and keeps the order
    await page.evaluate(() => {
      const d = JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}');
      d.flags.blikAnyCurrency = false;
      window.sessionStorage.setItem('gh-mock-db-v3', JSON.stringify(d));
    });
    await page.getByTestId('currency-switch-card').click();
    await expect(alert).toHaveCount(0);
    await expect(page.getByTestId('currency-switched')).toBeVisible();
    await expect(page.locator('#pay-card')).toBeFocused();
    await page.getByTestId('pay-submit').click();
    await expect(page).toHaveURL(/\/mock\/checkout\/cs_/);
    await page.getByTestId('mc-approve').click();
    await expect(page).toHaveURL(/\/provision\/ins_/);
  });

  test('currency 422 is translated (PL and DE) with the card button', async ({ page }) => {
    await page.goto('/?mock=blik-any-currency');
    await fillWizardToPayment(page, { plan: 'standard', currency: 'EUR' });
    await page.locator('#pay-blik').click();
    await page.locator('#c-renew').click();
    await page.getByTestId('pay-submit').click();
    await confirmEmailDemo(page);
    await expect(page.getByTestId('currency-error-text')).toBeVisible();
    await page.getByTestId('lang-switch').click();
    await page.getByTestId('lang-option-pl').click();
    await expect(page.getByTestId('currency-error-text')).toContainText('Metoda BLIK jest dostępna tylko w walucie: PLN, a ten plan jest rozliczany w EUR. Zapłać kartą albo zmień plan na wariant w PLN.');
    await expect(page.getByTestId('currency-switch-card')).toHaveText('Zapłać kartą');
    await page.getByTestId('lang-switch').click();
    await page.getByTestId('lang-option-de').click();
    await expect(page.getByTestId('currency-error-text')).toContainText('BLIK ist nur in PLN verfügbar, dieser Tarif wird aber in EUR abgerechnet. Zahlen Sie per Karte');
    await expect(page.getByTestId('currency-switch-card')).toHaveText('Mit Karte zahlen');
  });

  test('no PayPal when the API capabilities do not report it – neither as a method nor as a separate tab', async ({ page }) => {
    await fillWizardToPayment(page, { plan: 'standard' });
    await expect(page.getByTestId('pay-methods').getByRole('radio')).toHaveCount(2); // EUR: card + SEPA Direct Debit
    await expect(page.getByRole('radio', { name: /paypal/i })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /paypal/i })).toHaveCount(0);
    await expect(page.getByText(/paypal/i)).toHaveCount(0);
  });

  test('PayPal is offered only when the capabilities from the API list it (scenario paypal) – as a method, never a tab', async ({ page }) => {
    await page.goto('/?mock=paypal');
    await fillWizardToPayment(page, { plan: 'standard' });
    await expect(page.getByRole('radio', { name: /paypal/i })).toBeVisible();
    await expect(page.getByRole('tab', { name: /paypal/i })).toHaveCount(0);
  });

  test('validation: errors are announced in an alert, focus goes to the first invalid field', async ({ page }) => {
    await page.goto('/order/2');
    await page.getByRole('button', { name: /^continue/i }).click();
    const summary = page.getByTestId('error-summary');
    await expect(summary).toBeVisible();
    await expect(summary).toHaveAttribute('role', 'alert');
    await expect(page.locator('#f-email')).toBeFocused();
    await expect(page.locator('#f-email')).toHaveAttribute('aria-invalid', 'true');
    await summary.getByRole('link').nth(1).click();
    await expect(page.locator('#f-pw')).toBeFocused();
  });

  test('subdomain availability is checked live and announced (taken / reserved / free)', async ({ page }) => {
    await page.goto('/order/2');
    await page.locator('#f-email').fill('live@example.com');
    await page.locator('#f-pw').fill('correct-horse-battery');
    for (const id of ['#c-terms', '#c-health', '#c-adult']) await page.locator(id).click();
    await page.getByRole('button', { name: /^continue/i }).click();
    await expect(page).toHaveURL(/\/order\/3$/);
    const input = page.locator('#f-sub');
    await input.fill('kasia-cgm');
    await expect(page.getByTestId('sub-status')).toContainText('already taken');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await input.fill('admin');
    await expect(page.getByTestId('sub-status')).toContainText('reserved');
    await input.fill('some-free-name');
    await expect(page.getByTestId('sub-status')).toContainText('Available: some-free-name.example.test');
    await expect(page.getByTestId('sub-live')).toContainText('Available');
  });

  test('capacity full redirects the wizard to the waiting list; signing up confirms', async ({ page }) => {
    await page.goto('/?mock=full');
    await expect(page.getByTestId('seats-free')).toBeVisible();
    await page.goto('/order/1');
    await expect(page).toHaveURL(/\/waitlist$/);
    await page.locator('input[type="email"]').fill('wait@example.com');
    await page.getByRole('checkbox').first().click();
    await page.getByRole('button', { name: /join|waiting list/i }).last().click();
    await expect(page.getByTestId('wl-ok')).toBeVisible();
    await noHorizontalOverflow(page);
  });

  test('network error on the plan step is shown as an alert with a retry', async ({ page }) => {
    await page.goto('/order/1?mock=offline');
    const alert = page.getByTestId('problem-alert').first();
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute('data-problem-code', 'network_error');
    await expect(alert.getByRole('button')).toBeVisible();
  });
});
