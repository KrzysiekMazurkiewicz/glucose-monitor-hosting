/**
 * Key-screen screenshots → screens/*.png and the montage screens/przeglad-app.png (copied to ./przeglad-app.png).
 * Runs against `vite preview --mode e2e` (mock API). Usage: node scripts/shots.mjs [--port 4181]
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PORT = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4181;
const BASE = `http://localhost:${PORT}`;
const OUT = resolve('screens');
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.png') && !f.startsWith('verify-')) rmSync(resolve(OUT, f));

const server = await new Promise((res, rej) => {
  const p = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--mode', 'e2e', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t = setTimeout(() => rej(new Error('preview did not start')), 30000);
  p.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) { clearTimeout(t); res(p); } });
  p.on('exit', (c) => rej(new Error(`preview exited ${c}`)));
});
for (const sig of ['exit', 'SIGINT', 'SIGTERM']) process.on(sig, () => server.kill());
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME_PATH || undefined });

const shots = []; // {file, title}
async function session({ lang = 'en', theme = 'light', width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport: { width, height }, locale: lang, deviceScaleFactor: 1 });
  await ctx.addInitScript(([l, t]) => {
    window.localStorage.setItem('gh-lang', l);
    window.localStorage.setItem('gh-theme', t);
    document.documentElement.dataset['theme'] = t;
  }, [lang, theme]);
  return { ctx, page: await ctx.newPage() };
}
async function snap(page, file, title, { full = true } = {}) {
  await page.evaluate(() => document.fonts.ready);
  // lazy page chunk loaded (no skeleton) and no data still loading
  await page.waitForFunction(() => !document.querySelector('[data-testid="page-loading"]') && !document.querySelector('[aria-busy="true"]:not(form)'), null, { timeout: 8000 }).catch(() => undefined);
  await page.screenshot({ path: resolve(OUT, `${file}.png`), fullPage: full });
  shots.push({ file, title });
  console.log('shot', file);
}
async function fillToStep(page, stop, { plan, currency } = {}) {
  await page.goto('/order/1');
  await page.locator('[data-testid=step-heading]').waitFor();
  if (currency) await page.getByRole('group', { name: /currency|waluta|währung/i }).getByRole('button', { name: currency, exact: true }).click();
  if (plan) await page.locator(`#plan-${plan}`).click();
  if (stop === 1) return;
  await page.locator('[data-testid=step-heading]').waitFor();
  await page.getByRole('button', { name: /^(continue|dalej|weiter)/i }).click();
  await page.waitForURL('**/order/2');
  if (stop === 2) return;
  await page.locator('#f-email').fill('kasia.demo@example.com');
  await page.locator('#f-pw').fill('correct-horse-battery');
  for (const id of ['#c-terms', '#c-health', '#c-adult']) await page.locator(id).click();
  await page.getByRole('button', { name: /^(continue|dalej|weiter)/i }).click();
  await page.waitForURL('**/order/3');
  if (stop === 3) return;
  await page.locator('#f-sub').fill('kasia-demo');
  await page.locator('[data-testid=sub-status]').getByText(/kasia-demo\./).waitFor();
  await page.locator('#f-sec').fill('correct-horse-battery');
  await page.getByRole('button', { name: /^(continue|dalej|weiter)/i }).click();
  await page.waitForURL('**/order/4');
}

try {
  // landing / pricing
  for (const [theme, width, lang, file, title] of [
    ['light', 1440, 'en', 'landing-en-light-1440', 'Landing + pricing (EN, light)'],
    ['dark', 1440, 'en', 'landing-en-dark-1440', 'Landing (EN, dark)'],
    ['light', 390, 'pl', 'landing-pl-light-390', 'Landing (PL, mobile 390)'],
    ['light', 390, 'de', 'landing-de-light-390', 'Landing (DE, mobile 390)'],
  ]) {
    const { ctx, page } = await session({ theme, width, lang });
    await page.goto('/');
    await page.locator('[data-testid=seats-free]').waitFor();
    await snap(page, file, title);
    await ctx.close();
  }

  // wizard steps (EN) – desktop + one mobile
  {
    const { ctx, page } = await session();
    await fillToStep(page, 1, { plan: 'standard' });
    await snap(page, 'wizard-1-plan', 'Wizard 1/4 – plan');
    await page.getByRole('button', { name: /^continue/i }).click();
    await page.waitForURL('**/order/2');
    await page.getByRole('button', { name: /^continue/i }).click();
    await page.locator('[data-testid=error-summary]').waitFor();
    await snap(page, 'wizard-2-account-errors', 'Wizard 2/4 – validation errors (alert + focus)');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await fillToStep(page, 3, { plan: 'standard' });
    await page.locator('#f-sub').fill('kasia-cgm');
    await page.locator('[data-testid=sub-status]').getByText(/taken/).waitFor();
    await snap(page, 'wizard-3-nightscout-subdomain-taken', 'Wizard 3/4 – Nightscout data, subdomain taken');
    await ctx.close();
  }
  {
    // step 4 = order summary + method choice; BLIK manual_renewal (API default), no code input
    const { ctx, page } = await session({ lang: 'pl' });
    await fillToStep(page, 4, { plan: 'standard', currency: 'PLN' });
    await page.locator('#pay-blik').click();
    await page.locator('[data-testid=blik-mode-manual_renewal]').waitFor();
    await page.locator('#c-renew').click();
    await snap(page, 'wizard-4-order-summary-blik-manual-renewal-pl', 'Wizard 4/4 – order summary, BLIK manual_renewal (PL)');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/order/1?mock=paypal');
    await fillToStep(page, 4, { plan: 'standard' });
    await page.locator('#pay-paypal').waitFor();
    await snap(page, 'wizard-4-paypal-from-capabilities', 'Wizard 4/4 – PayPal shown only because the API capabilities list it');
    await ctx.close();
  }
  {
    // the single redirect: mock Stripe Checkout page, then "Confirming your payment"
    const { ctx, page } = await session();
    await fillToStep(page, 4, { plan: 'standard' });
    await page.locator('#c-renew').click();
    await page.locator('[data-testid=pay-submit]').click();
    await page.waitForURL('**/mock/checkout/**');
    await snap(page, 'stripe-checkout-mock', 'Redirect: Stripe Checkout (mock page)');
    await page.locator('[data-testid=mc-approve]').click();
    await page.locator('[data-testid=confirming]').waitFor();
    await snap(page, 'payment-confirming', 'Back from Stripe: "Confirming your payment"');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await fillToStep(page, 4); // trial = price 0
    await snap(page, 'wizard-4-free-price-0', 'Price 0 – no payment method needed');
    await ctx.close();
  }
  {
    const { ctx, page } = await session({ width: 390, height: 844 });
    await fillToStep(page, 4, { plan: 'standard' });
    await snap(page, 'wizard-4-payment-mobile-390', 'Wizard 4/4 – payment (mobile 390)');
    await ctx.close();
  }
  // provisioning
  {
    const { ctx, page } = await session();
    await page.goto('/order/1?mock=provision-hold');
    await fillToStep(page, 4);
    await page.locator('#c-renew').click();
    await page.locator('[data-testid=pay-submit]').click();
    await page.waitForURL('**/provision/**');
    await page.locator('[data-testid=prov-steps] li[data-status="running"]').waitFor();
    await snap(page, 'provisioning-in-progress', 'Instance setup – progress');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/order/1?mock=provision-fail');
    await fillToStep(page, 4);
    await page.locator('#c-renew').click();
    await page.locator('[data-testid=pay-submit]').click();
    await page.locator('[data-testid=prov-failed]').waitFor();
    await snap(page, 'provisioning-failed', 'Instance setup – failure (contact support; no retry endpoint in the backend)');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await fillToStep(page, 4);
    await page.locator('#c-renew').click();
    await page.locator('[data-testid=pay-submit]').click();
    await page.locator('[data-testid=prov-ready]').waitFor();
    await snap(page, 'provisioning-ready', 'Instance ready on the customer domain');
    await ctx.close();
  }
  // dashboard states
  for (const [q, file, title, extra] of [
    ['active', 'dashboard-active', 'Dashboard – active', {}],
    ['pastdue', 'dashboard-past-due', 'Dashboard – past_due (dunning)', {}],
    ['suspended', 'dashboard-suspended', 'Dashboard – suspended for non-payment: data NOT deleted', {}],
    ['suspended-admin', 'dashboard-suspended-admin', 'Dashboard – suspended by administrator (no pay button)', {}],
    ['suspended-admin', 'dashboard-suspended-admin-de-mobile-390', 'Suspended by admin (DE, mobile 390)', { lang: 'de', width: 390, height: 844 }],
    ['suspended-admin', 'dashboard-suspended-admin-pl-dark', 'Suspended by admin (PL, dark)', { lang: 'pl', theme: 'dark' }],
    ['empty', 'dashboard-empty', 'Dashboard – empty', {}],
    ['trial', 'dashboard-trial', 'Dashboard – trial', {}],
    ['canceled', 'dashboard-canceled', 'Dashboard – cancel at period end', {}],
    ['suspended', 'dashboard-suspended-de-mobile-390', 'Suspended (DE, mobile 390)', { lang: 'de', width: 390, height: 844 }],
    ['suspended', 'dashboard-suspended-dark', 'Suspended (PL, dark)', { lang: 'pl', theme: 'dark' }],
  ]) {
    const { ctx, page } = await session(extra);
    await page.goto(`/dashboard?mock=${q}`);
    if (q === 'empty') await page.locator('[data-testid=dash-empty]').waitFor();
    else await page.locator('[data-testid=instance-badge]').waitFor();
    await snap(page, file, title);
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/payment/return?ctx=renewal&mock=confirming,confirm-hold');
    await page.locator('[data-testid=confirm-timeout]').waitFor({ timeout: 10000 });
    await snap(page, 'payment-confirm-timeout', 'Confirmation timeout: "may take a while" + refresh');
    await ctx.close();
  }
  {
    const { ctx, page } = await session({ lang: 'pl', width: 390, height: 844 });
    await page.goto('/payment/return?ctx=renewal&mock=confirming,confirm-hold');
    await page.locator('[data-testid=confirming]').waitFor();
    await snap(page, 'payment-confirming-pl-mobile-390', 'Potwierdzamy płatność (PL, mobile 390)');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/dashboard?mock=active,slow');
    await page.locator('[data-testid=dash-loading]').waitFor();
    await snap(page, 'dashboard-loading', 'Dashboard – loading skeleton');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/dashboard?mock=active,offline');
    await page.locator('[data-testid=problem-alert]').first().waitFor();
    await snap(page, 'dashboard-network-error', 'Dashboard – network error with retry');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/dashboard?mock=suspended');
    await page.locator('[data-testid=pay-resume]').click();
    await page.locator('[data-testid=pay-dialog]').waitFor();
    await snap(page, 'dashboard-suspended-pay-dialog', 'Suspended – pay and resume dialog (one redirect to Stripe)', { full: false });
    await ctx.close();
  }
  // new in this round: instance settings, low-alarm warning, field errors (PL/EN/DE), admin sign-in, refunds, cancelled payment
  {
    const { ctx, page } = await session();
    await fillToStep(page, 3, { plan: 'standard' });
    await page.locator('#f-customize').click();
    await page.locator('#units-mmol').click();
    await page.locator('#is-panel').waitFor();
    await snap(page, 'wizard-3-instance-settings-mmol', 'Wizard 3/4 – instance settings, thresholds converted to mmol/L');
    await page.locator('#f-al-low').click();
    await page.locator('[data-testid=low-alarm-warning]').waitFor();
    await page.locator('[data-testid=low-alarm-warning]').scrollIntoViewIfNeeded();
    await snap(page, 'wizard-3-low-alarm-warning', 'Wizard 3/4 – low-glucose alarm off: warning + explicit confirmation');
    await ctx.close();
  }
  for (const lang of ['en', 'pl', 'de']) {
    // the four error codes at the right fields: out_of_range, wrong_units, threshold_order (first threshold), timeago_order
    const { ctx, page } = await session({ lang });
    await fillToStep(page, 3, { plan: 'standard' });
    await page.locator('#f-customize').click();
    await page.locator('#units-mmol').click();
    await page.locator('#f-th-bgHigh').fill('40');
    await page.locator('#f-th-bgTargetTop').fill('180');
    await page.locator('#f-th-bgLow').fill('5');
    await page.locator('#f-ta-warn-mins').fill('60');
    await page.locator('form button[type=submit]').click();
    await page.locator('[data-testid=error-summary]').waitFor();
    await snap(page, `wizard-3-settings-errors-${lang}`, `Wizard 3/4 – instance-settings errors at their fields (${lang.toUpperCase()})`);
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/admin/login');
    await page.locator('#al-email').waitFor();
    await snap(page, 'admin-login', 'Administrator sign-in (e-mail + password + TOTP)');
    await page.locator('#al-email').fill('admin@glucohost.example');
    await page.locator('#al-pw').fill('pw');
    await page.locator('#al-totp').fill('000000');
    await page.locator('form button[type=submit]').click();
    await page.locator('[data-testid=problem-alert]').waitFor();
    await snap(page, 'admin-login-totp-error', 'Administrator sign-in – spent / wrong code asks for a NEW one');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/admin?mock=admin');
    await page.locator('[data-testid=refunds] [data-testid=refund-amount]').first().waitFor();
    await snap(page, 'admin-refunds', 'Admin panel – payments to refund (amount, currency, date) + "To refund" badge');
    await page.locator('[data-testid=refunds] button').first().click();
    await page.locator('[data-testid=refund-dialog]').waitFor();
    await snap(page, 'admin-refund-confirm', 'Admin panel – "Mark as refunded" confirmation', { full: false });
    await ctx.close();
  }
  {
    const { ctx, page } = await session({ lang: 'pl', width: 390, height: 844 });
    await page.goto('/admin?mock=admin');
    await page.locator('[data-testid=refund-badge]').first().waitFor();
    await snap(page, 'admin-refunds-pl-mobile-390', 'Panel admina – Do zwrotu (PL, mobile 390)');
    await ctx.close();
  }
  {
    const { ctx, page } = await session();
    await page.goto('/payment/return?ctx=order&canceled=1');
    await page.locator('[data-testid=payment-canceled]').waitFor();
    await snap(page, 'payment-canceled-order', 'Stripe cancel_url – payment cancelled, back to the payment step (no polling)');
    await ctx.close();
  }
  {
    const { ctx, page } = await session({ lang: 'de', width: 390, height: 844 });
    await page.goto('/payment/return?ctx=renewal&canceled=1');
    await page.locator('[data-testid=payment-canceled]').waitFor();
    await snap(page, 'payment-canceled-renewal-de-mobile-390', 'Zahlung abgebrochen – Verlängerung (DE, mobile 390)');
    await ctx.close();
  }
  // admin, status, waitlist, legal, emails, login
  {
    const { ctx, page } = await session();
    await page.goto('/admin?mock=admin');
    await page.locator('[data-testid=customers]').waitFor();
    await snap(page, 'admin', 'Admin panel');
    await ctx.close();
  }
  for (const [path, file, title, extra] of [
    ['/status', 'status', 'Status page', {}],
    ['/?mock=full', 'waitlist-seats-full-landing', 'Seats full – landing', {}],
    ['/waitlist', 'waitlist', 'Waiting list', {}],
    ['/terms', 'terms-draft', 'Terms (draft)', {}],
    ['/privacy', 'privacy-draft', 'Privacy (draft)', {}],
    ['/emails', 'emails', 'E-mail previews', {}],
    ['/login', 'login', 'Sign in', {}],
    ['/nope', 'not-found', '404', {}],
  ]) {
    const { ctx, page } = await session(extra);
    await page.goto(path);
    await page.locator('main h1, main h2').first().waitFor();
    if (path === '/waitlist') await page.locator('input[type=email]').waitFor();
    await snap(page, file, title);
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill();
}

/* ---------------- montage: contact sheet rendered by Chromium ---------------- */
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const cells = shots
  .map((s) => `<figure><div class="im"><img src="${s.file}.png"></div><figcaption>${esc(s.title)}<small>${s.file}.png</small></figcaption></figure>`)
  .join('');
writeFileSync(resolve(OUT, '_montage.html'), `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#1b2a2e;font:14px/1.3 system-ui,sans-serif;color:#fff;padding:24px;width:2400px;box-sizing:border-box}
h1{font-size:26px;margin:0 0 4px}p{margin:0 0 18px;color:#b8cbd0}
main{display:grid;grid-template-columns:repeat(6,1fr);gap:16px;align-items:start}
figure{margin:0;background:#22363b;border-radius:10px;padding:8px}
.im{height:300px;overflow:hidden;border-radius:6px;background:#fff}.im img{width:100%;display:block;object-position:top}
figcaption{padding:8px 4px 2px;font-weight:600}small{display:block;color:#9fb6bc;font-weight:400;margin-top:2px;font-size:11px}
</style><h1>GlucareHub – app screens (mock data)</h1><p>${shots.length} screens · top of each page shown · generated by scripts/shots.mjs</p><main>${cells}</main>`);
const b2 = await chromium.launch({ executablePath: process.env.PW_CHROME_PATH || undefined });
const pg = await b2.newPage({ viewport: { width: 2400, height: 1000 } });
await pg.goto('file://' + resolve(OUT, '_montage.html'));
await pg.evaluate(() => Promise.all([...document.images].map((i) => (i.complete ? 1 : new Promise((r) => { i.onload = i.onerror = r; })))));
await pg.screenshot({ path: resolve(OUT, 'przeglad-app.png'), fullPage: true });
await b2.close();
rmSync(resolve(OUT, '_montage.html'));
copyFileSync(resolve(OUT, 'przeglad-app.png'), resolve('przeglad-app.png'));
console.log(`montage: ${shots.length} screens → screens/przeglad-app.png`);
