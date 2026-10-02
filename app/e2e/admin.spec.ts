import { expect, test, type Page } from '@playwright/test';

const EMAIL = 'admin@glucohost.example';
let n = 0;
/** TOTP codes are single-use in the mock (anti-replay) – every call needs a fresh one */
const code = () => String(100000 + ++n * 7 + Math.floor(Math.random() * 5000)).slice(0, 6);

async function signIn(page: Page, o: { password?: string; totp?: string; email?: string } = {}) {
  await page.getByLabel('E-mail').fill(o.email ?? EMAIL);
  await page.getByLabel('Password').fill(o.password ?? 'correct-horse');
  await page.getByLabel(/Authenticator code/i).fill(o.totp ?? code());
  await page.getByRole('button', { name: /sign in as administrator/i }).click();
}

test.describe('administrator: sign-in and roles', () => {
  test('e-mail + password + TOTP → /admin; the customer never sees the admin link', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('admin-login-link').click();
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/administrator sign-in/i);
    const totp = page.getByLabel(/Authenticator code/i);
    await expect(totp).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(totp).toHaveAttribute('inputmode', 'numeric');
    await signIn(page);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByTestId('admin-console')).toBeVisible();
    await expect(page.getByTestId('admin-sidebar')).toBeVisible();
  });

  test('errors: wrong password (generic), spent code (asks for a NEW one, field cleared + focused), malformed code (caught before the request)', async ({ page }) => {
    await page.goto('/admin/login');
    await signIn(page, { password: 'wrong' });
    const alert = page.getByTestId('problem-alert');
    await expect(alert).toHaveAttribute('data-problem-code', 'invalid_credentials');
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(page.getByLabel('Password')).toBeFocused();

    await page.getByLabel('Password').fill('correct-horse');
    await page.getByLabel(/Authenticator code/i).fill('000000');
    await page.getByRole('button', { name: /sign in as administrator/i }).click();
    await expect(alert).toHaveAttribute('data-problem-code', 'totp_required');
    await expect(alert).toContainText(/NEW code/);
    await expect(page.getByLabel(/Authenticator code/i)).toBeFocused();
    await expect(page.getByLabel(/Authenticator code/i)).toHaveValue('');

    await page.getByLabel(/Authenticator code/i).fill('12');
    await page.getByRole('button', { name: /sign in as administrator/i }).click();
    await expect(page.getByLabel(/Authenticator code/i)).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel(/Authenticator code/i)).toBeFocused();
    await expect(page).toHaveURL(/\/admin\/login$/);
  });

  test('a replayed TOTP code is refused the second time', async ({ page }) => {
    await page.goto('/admin/login');
    const used = code();
    await signIn(page, { totp: used });
    await expect(page).toHaveURL(/\/admin$/);
    // the session lives in the mock database (sessionStorage): clear only the session, keep the spent-code list
    await page.evaluate(() => {
      const db = JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}');
      db.session = null;
      window.sessionStorage.setItem('gh-mock-db-v3', JSON.stringify(db));
    });
    await page.goto('/admin/login');
    await signIn(page, { totp: used });
    await expect(page.getByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'totp_required');
  });

  test('the customer form never opens the admin panel (admin address → 401); a customer gets "forbidden" on /admin', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(EMAIL);
    await page.getByLabel('Password').fill('secret-pass');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'invalid_credentials');
    await expect(page).toHaveURL(/\/login$/);

    await page.goto('/admin?mock=active');
    await expect(page.getByTestId('admin-forbidden')).toBeVisible();
    await expect(page.getByTestId('admin-console')).toHaveCount(0);
    await expect(page.getByRole('navigation').getByRole('link', { name: /^admin$/i })).toHaveCount(0);
  });

  test('an admin opening /dashboard is redirected to /admin', async ({ page }) => {
    await page.goto('/dashboard?mock=admin');
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByTestId('admin-console')).toBeVisible();
  });

  test('an admin session without 2FA is told to sign in again through /admin/login', async ({ page }) => {
    await page.goto('/admin?mock=admin-no-2fa');
    await expect(page.getByTestId('admin-forbidden').or(page.getByTestId('admin-2fa-required'))).toBeVisible();
    await expect(page.getByRole('link', { name: /sign in as administrator/i })).toHaveAttribute('href', '/admin/login');
  });

  test('PL and DE: the sign-in page is translated', async ({ page }) => {
    await page.goto('/admin/login?lang=pl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Logowanie administratora');
    await expect(page.getByLabel('Kod z aplikacji uwierzytelniającej')).toBeVisible();
    await page.goto('/admin/login?lang=de');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Administrator-Anmeldung');
    await expect(page.getByLabel('Authenticator-Code')).toBeVisible();
  });
});

test.describe('administrator: payments to refund', () => {
  test('list (amount, currency, date), "To refund" badge + filter, confirmation dialog, mark once, idempotent repeat', async ({ page }) => {
    await page.goto('/admin/clients?mock=admin');
    await expect(page.getByTestId('refund-badge')).toHaveCount(2);
    await page.getByRole('button', { name: 'To refund', exact: true }).click();
    await expect(page.getByTestId('customers').locator('tbody tr')).toHaveCount(2);
    await page.getByRole('button', { name: 'All', exact: true }).click();

    await page.getByTestId('admin-nav-payments').click();
    const box = page.getByTestId('refunds');
    await expect(box).toBeVisible();
    await expect(box.getByTestId('refund-amount')).toHaveCount(3);
    await expect(box).toContainText('EUR');
    await expect(box).toContainText('PLN');
    await expect(box).toContainText(/received/i);

    const first = box.getByRole('button', { name: /mark as refunded/i }).first();
    await first.click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText(/does not send any money/i);
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(first).toBeFocused();
    await expect(box.getByTestId('refund-amount')).toHaveCount(3); // Escape changed nothing

    await first.click();
    await page.getByTestId('dlg-confirm').click();
    await expect(dlg).toHaveCount(0);
    await expect(box.getByTestId('refund-amount')).toHaveCount(2);
    await expect(page.getByTestId('live-region')).toContainText(/Marked as refunded/);
    const db = await page.evaluate(() => JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}'));
    expect(db.counters.refundAudits).toBe(1);

    for (const _ of [0, 1]) {
      await box.getByRole('button', { name: /mark as refunded/i }).first().click();
      await page.getByTestId('dlg-confirm').click();
    }
    await expect(page.getByTestId('refunds-none')).toBeVisible();
    await page.getByTestId('admin-nav-clients').click();
    await expect(page.getByTestId('customers').locator('tbody tr').first()).toBeVisible();
    await expect(page.getByTestId('refund-badge')).toHaveCount(0);
  });
});

test.describe('administrator: sign-out calls POST /v1/auth/logout and clears the session', () => {
  test('button in the panel → logout once → /admin/login; the panel is no longer reachable', async ({ page }) => {
    await page.goto('/admin/login');
    await signIn(page);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByTestId('admin-kpis')).toBeVisible();
    await page.screenshot({ path: 'screens/e2e-admin-signout-button.png' });
    await expect(page.getByTestId('admin-signout')).toHaveAttribute('title', 'Signs you out on all devices, not just this one.');
    await page.getByTestId('admin-signout').click();
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.getByTestId('toast')).toHaveText(/Signed out on all devices\./);
    const db = await page.evaluate(() => JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}'));
    expect(db.counters.logouts).toBe(1);
    expect(db.session).toBeNull();
    await page.goto('/admin');
    await expect(page.getByTestId('admin-forbidden')).toBeVisible();
    await expect(page.getByTestId('admin-console')).toHaveCount(0);
    await expect(page.getByRole('navigation').getByRole('link', { name: /^admin$/i })).toHaveCount(0);
  });
});

test.describe('administrator: console (Panel admina)', () => {
  test('sidebar navigation, client drawer, grant access; the customer panel keeps its own header', async ({ page }) => {
    await page.goto('/admin?mock=admin');
    await expect(page.getByTestId('site-header')).toHaveCount(0);
    await page.getByTestId('admin-nav-clients').click();
    await expect(page).toHaveURL(/\/admin\/clients$/);
    await page.getByTestId('client-anna').click();
    const drawer = page.getByTestId('admin-client');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('People & instances');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await page.getByTestId('admin-grant-open').click();
    const dlg = page.getByTestId('admin-grant-dialog');
    await dlg.getByRole('radio', { name: 'Hosting' }).click();
    await dlg.getByTestId('admin-grant-submit').click();
    await expect(dlg).toHaveCount(0);
    await page.getByTestId('admin-nav-grants').click();
    await expect(page.getByTestId('admin-grant-row')).toHaveCount(3);
    await page.screenshot({ path: 'screens/e2e-admin-console.png', fullPage: true });
  });

  test('mobile: the sidebar opens from the menu button and closes after choosing a screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin?mock=admin');
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByTestId('admin-nav-settings').click();
    await expect(page).toHaveURL(/\/admin\/settings$/);
    await expect(page.getByTestId('admin-settings-seats')).toBeVisible();
    await expect(page.getByTestId('admin-sidebar')).not.toBeInViewport();
  });
});
