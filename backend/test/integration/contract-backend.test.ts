import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { DAY_MS } from '../../src/domain/time.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { buildContainerSpec } from '../../src/services/instance-spec.js';
import { nightscoutEnvFor } from '../../src/services/ns-settings.js';

let h: Harness;
afterEach(async () => { const x = h; (h as unknown) = undefined; await x?.close(); });
const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const PROBLEM = 'application/problem+json';

async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  return { id, email, secret, res, token: res.json.session?.token as string };
}
const checkoutBody = (extra: Record<string, unknown> = {}) => ({ planId: 'standard-month-eur', subdomain: `ns${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'my-very-secret-api-123', method: 'card', ...extra });
const doCheckout = async (u: { token: string }, body: unknown) => h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': randomUUID() }, body });

describe('1) GET /v1/billing/capabilities', () => {
  it('public, no auth, short cache; methods card+blik, blikMode manual_renewal, reminderDays [7,3,1]; currencies per method from active plans (BLIK only PLN)', async () => {
    h = await createHarness();
    const r = await h.api('GET', '/v1/billing/capabilities');
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toMatch(/max-age=\d+/);
    expect(r.json).toEqual({ methods: ['card', 'blik', 'p24', 'sepa_debit'], currencies: { card: ['EUR', 'PLN'], blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] }, blikMode: 'manual_renewal', reminderDays: [7, 3, 1] });
  });
  it('BLIK_RECURRING_ENABLED=true => blikMode recurring; REMINDER_DAYS respected', async () => {
    h = await createHarness({ env: { BLIK_RECURRING_ENABLED: 'true', REMINDER_DAYS: '10,2' } });
    expect((await h.api('GET', '/v1/billing/capabilities')).json).toEqual({ methods: ['card', 'blik', 'p24', 'sepa_debit'], currencies: { card: ['EUR', 'PLN'], blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] }, blikMode: 'recurring', reminderDays: [10, 2] });
  });
  it('PAYPAL_ENABLED=true adds paypal; default off => checkout/renew with paypal = 422 method_not_available (problem+json), nothing created', async () => {
    h = await createHarness();
    const u = await h.signup();
    const r = await doCheckout(u, checkoutBody({ method: 'paypal' }));
    expect(r.status).toBe(422);
    expect(r.headers['content-type']).toContain(PROBLEM);
    expect(r.json.code).toBe('method_not_available');
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM subscriptions')).rows[0].n).toBe(0);
    expect((await h.api('POST', '/v1/me/renew', { token: u.token, headers: { 'idempotency-key': 'renew-pp-00001' }, body: { method: 'paypal' } })).json.code).toBe('method_not_available');
    expect((await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': randomUUID() }, body: checkoutBody({ method: 'bitcoin' }) })).status).toBe(422);
    await h.close();
    h = await createHarness({ env: { PAYPAL_ENABLED: 'true' } });
    expect((await h.api('GET', '/v1/billing/capabilities')).json.methods).toEqual(['card', 'blik', 'paypal', 'p24', 'sepa_debit']);
    const u2 = await h.signup();
    const ok = await doCheckout(u2, checkoutBody({ method: 'paypal' }));
    expect(ok.status).toBe(201);
    expect(ok.json.payment).toMatchObject({ method: 'paypal', billingMode: 'recurring', blikMode: null }); // paypal = recurring (do weryfikacji na Stripe test)
  });
  it('OpenAPI documents the route and schema; real response matches keys', async () => {
    h = await createHarness();
    const op = spec.paths['/v1/billing/capabilities'].get;
    expect(op.security ?? []).toEqual([]);
    const props = spec.components.schemas.BillingCapabilities.properties;
    expect(Object.keys((await h.api('GET', '/v1/billing/capabilities')).json).sort()).toEqual(Object.keys(props).sort());
    expect(spec.components.schemas.CheckoutRequest.properties.method.enum).toContain('paypal');
    expect(spec.components.schemas.Problem.properties.code.description).toContain('method_not_available');
  });
});

describe('2) GET /v1/me role + admin login', () => {
  it('customer: role=customer always present; admin (2FA): role=admin; admin without 2FA session: 403; openapi Me.role', async () => {
    h = await createHarness();
    const u = await h.signup();
    expect((await h.api('GET', '/v1/me', { token: u.token })).json.role).toBe('customer');
    const a = await makeAdmin();
    expect(a.res.status).toBe(200);
    const me = await h.api('GET', '/v1/me', { token: a.token });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ id: a.id, role: 'admin', subscription: null, instance: null, status: null });
    const { issueToken } = await import('../../src/services/auth.js');
    const row = (await h.ctx.db.query('SELECT id, role, token_version FROM accounts WHERE id=$1', [a.id])).rows[0];
    const weak = await h.api('GET', '/v1/me', { token: issueToken(h.ctx, row, false).token });
    expect(weak.status).toBe(403);
    expect(weak.json.code).toBe('admin_2fa_required');
    expect((await h.api('GET', '/v1/me')).status).toBe(401);
    // admin nadal nie ma dostępu do reszty tras klienta
    expect((await h.api('GET', '/v1/me/subscription', { token: a.token })).status).toBe(403);
    expect(Object.keys(me.json).sort()).toEqual(Object.keys(spec.components.schemas.Me.properties).sort());
    expect(spec.components.schemas.Me.properties.role.enum).toEqual(['customer', 'admin']);
  });
  it('admin login: single step (password+TOTP); wrong/missing/replayed TOTP => 401 totp_required; bad password => invalid_credentials; customer via /admin/login => invalid_credentials; admin via /auth/login => invalid_credentials', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    const body = (o: object) => ({ email: a.email, password: 'admin-password-123', ...o });
    h.clock.advance(31_000); // nowy krok TOTP
    const code = totpCode(a.secret, h.clock.now());
    const bad = await h.api('POST', '/v1/admin/login', { body: body({ totp: code === '000000' ? '111111' : '000000' }) });
    expect(bad.status).toBe(401); expect(bad.json.code).toBe('totp_required');
    expect((await h.api('POST', '/v1/admin/login', { body: body({}) })).status).toBe(422); // totp wymagany w schemacie
    const ok = await h.api('POST', '/v1/admin/login', { body: body({ totp: code }) });
    expect(ok.status).toBe(200);
    const replay = await h.api('POST', '/v1/admin/login', { body: body({ totp: code }) });
    expect(replay.status).toBe(401); expect(replay.json.code).toBe('totp_required');
    expect((await h.api('POST', '/v1/admin/login', { body: { email: a.email, password: 'wrong-password-123', totp: code } })).json.code).toBe('invalid_credentials');
    const u = await h.signup('cust@example.test');
    expect((await h.api('POST', '/v1/admin/login', { body: { email: u.email, password: 'correct horse battery', totp: '123456' } })).json.code).toBe('invalid_credentials');
    expect((await h.api('POST', '/v1/auth/login', { body: { email: a.email, password: 'admin-password-123' } })).json.code).toBe('invalid_credentials');
    const d = spec.paths['/v1/admin/login'].post.description;
    for (const k of ['totp_required', 'invalid_credentials', 'admin_2fa_required', 'otp=true']) expect(d).toContain(k);
  });
});

describe('3) AdminAccount.subscription.unrefundedPayments', () => {
  const PROVIDER_SUB = (o: OrderResult) => `sub_${o.subdomain}`;
  const held = async (o: OrderResult, admin: { token: string }, invoiceId: string, amount: number, offsetMs: number) => {
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    const at = new Date(h.clock.now().getTime() + offsetMs);
    await h.postWebhook(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId, subscriptionId: o.subscriptionId, providerSubId: PROVIDER_SUB(o), amount, currency: 'eur', periodStart: new Date(at.getTime() - DAY_MS), periodEnd: end }), { created: at, id: `evt_${invoiceId}` }));
    await h.queue.drain();
    void admin;
  };
  it('array of {id, amountMinor, currency, receivedAt}, flag = non-empty, shrinks after mark-refunded; empty array for other accounts; one query (no N+1)', async () => {
    h = await createHarness();
    const o = await placeOrder(h);
    await payRecurring(h, o, { providerSubId: PROVIDER_SUB(o) }); await h.queue.drain();
    const other = await placeOrder(h); await payRecurring(h, other, { providerSubId: PROVIDER_SUB(other) }); await h.queue.drain();
    const adm = await makeAdmin();
    await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: adm.token, body: { reason: 'Powód testowy' } });
    await h.queue.drain();
    const item = async (acc: string) => (await h.api('GET', '/v1/admin/accounts', { token: adm.token })).json.items.find((x: any) => x.id === acc).subscription;
    expect(await item(o.accountId)).toMatchObject({ paidWhileAdminSuspended: false, unrefundedPayments: [] });
    await held(o, adm, 'in_ur_1', 349, 1000);
    await held(o, adm, 'in_ur_2', 349, 2000);
    const s = await item(o.accountId);
    expect(s.paidWhileAdminSuspended).toBe(true);
    expect(s.unrefundedPayments).toHaveLength(2);
    const row = (await h.ctx.db.query(`SELECT id FROM payments WHERE provider_payment_id='in_ur_1'`)).rows[0];
    expect(s.unrefundedPayments[0]).toEqual({ id: row.id, amountMinor: 349, currency: 'EUR', receivedAt: h.clock.now().toISOString() });
    expect(Object.keys(s.unrefundedPayments[0]).sort()).toEqual(['amountMinor', 'currency', 'id', 'receivedAt']);
    expect(await item(other.accountId)).toMatchObject({ paidWhileAdminSuspended: false, unrefundedPayments: [] });
    expect((await h.api('POST', `/v1/admin/payments/${row.id}/mark-refunded`, { token: adm.token })).status).toBe(200);
    const s2 = await item(o.accountId);
    expect(s2.unrefundedPayments).toHaveLength(1);
    expect(s2.paidWhileAdminSuspended).toBe(true);
    const pid2 = (await h.ctx.db.query(`SELECT id FROM payments WHERE provider_payment_id='in_ur_2'`)).rows[0].id;
    await h.api('POST', `/v1/admin/payments/${pid2}/mark-refunded`, { token: adm.token });
    expect(await item(o.accountId)).toMatchObject({ paidWhileAdminSuspended: false, unrefundedPayments: [] });
    // stała liczba zapytań na listę, niezależna od liczby wierszy: liczymy zapytania do audit_log/payments podczas GET
    // (PR-20: trzy zamiast jednego, bo sumy i regiony liczy baza osobno od strony: sumy, regiony, strona; płatności i audyt dalej idą podzapytaniem, bez N+1)
    const seen: string[] = [];
    const orig = h.ctx.db.query.bind(h.ctx.db);
    (h.ctx.db as any).query = (q: any, ...rest: any[]) => { seen.push(typeof q === 'string' ? q : q.text); return (orig as any)(q, ...rest); };
    await h.api('GET', '/v1/admin/accounts', { token: adm.token });
    (h.ctx.db as any).query = orig;
    expect(seen.filter((q) => /FROM accounts a/.test(q))).toHaveLength(3);
    expect(seen.filter((q) => /FROM payments|FROM audit_log/.test(q) && !/FROM accounts a/.test(q))).toHaveLength(0);
  });
  it('migration 004: partial index on audit_log ((meta->>paymentId)) for the action; documented in schema.sql; OpenAPI schema matches response', async () => {
    h = await createHarness();
    const idx = (await h.ctx.db.query(`SELECT indexdef FROM pg_indexes WHERE tablename='audit_log' AND indexname='audit_log_admin_suspended_payment_idx'`)).rows[0];
    expect(idx.indexdef).toMatch(/meta ->> 'paymentId'/);
    expect(idx.indexdef).toMatch(/WHERE \(action = 'payment.received_on_admin_suspended'/);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain('audit_log_admin_suspended_payment_idx');
    const props = spec.components.schemas.AdminAccount.properties.subscription.properties;
    expect(props.unrefundedPayments.type).toBe('array');
    expect(Object.keys(props.unrefundedPayments.items.properties).sort()).toEqual(['amountMinor', 'currency', 'id', 'receivedAt']);
    const o = await placeOrder(h); await payRecurring(h, o); await h.queue.drain();
    const adm = await makeAdmin();
    const sub = (await h.api('GET', '/v1/admin/accounts', { token: adm.token })).json.items.find((x: any) => x.id === o.accountId).subscription;
    expect(Object.keys(sub).sort()).toEqual(Object.keys(props).sort());
    const plan = (await h.ctx.db.query(`EXPLAIN SELECT 1 FROM audit_log WHERE action='payment.received_on_admin_suspended' AND meta->>'paymentId'='x'`)).rows;
    expect(plan.length).toBeGreaterThan(0);
  });
});

describe('4) magic link: URL template, TTL, single-use, distinct error codes', () => {
  const link = async () => (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='magic_link' ORDER BY id DESC LIMIT 1`)).rows[0].payload.link as string;
  const tokenOf = async () => new URL((await link()).replace('/#', '')).searchParams.get('token')!;
  const verify = (token: string) => h.api('POST', '/v1/auth/magic-link/verify', { body: { token } });

  it('default template = ${APP_URL}/#/auth/verify?token={token}; custom template honoured; config validation', async () => {
    h = await createHarness({ env: { APP_URL: 'https://app.example.com/' } });
    await h.signup('ml1@example.test');
    await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ml1@example.test' } });
    expect(await link()).toMatch(/^https:\/\/app\.example\.com\/#\/auth\/verify\?token=[A-Za-z0-9_-]{40,}$/);
    await h.close();
    h = await createHarness({ env: { MAGIC_LINK_URL_TEMPLATE: 'https://front.example.org/login?token={token}&src=mail' } });
    await h.signup('ml2@example.test');
    await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ml2@example.test' } });
    expect(await link()).toMatch(/^https:\/\/front\.example\.org\/login\?token=[A-Za-z0-9_-]+&src=mail$/);
    const base = { DATABASE_URL: 'x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() };
    expect(() => loadConfig({ ...base, MAGIC_LINK_URL_TEMPLATE: 'https://x.example/no-token' })).toThrow();
    expect(() => loadConfig({ ...base, MAGIC_LINK_URL_TEMPLATE: 'javascript:alert({token})' })).toThrow();
  });

  it('unknown / malformed => 401 invalid_token; used => token_used; expired => token_expired; all problem+json; identical shape whether or not an account exists', async () => {
    h = await createHarness();
    await h.signup('ml3@example.test');
    await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ml3@example.test' } });
    const t1 = await tokenOf();
    for (const bad of ['x', 'A'.repeat(43), 'not a token!!']) {
      const r = await verify(bad);
      expect(r.status).toBe(401);
      expect(r.headers['content-type']).toContain(PROBLEM);
      expect(r.json.code).toBe('invalid_token');
    }
    const ok = await verify(t1);
    expect(ok.status).toBe(200);
    const again = await verify(t1);
    expect(again.status).toBe(401); expect(again.json.code).toBe('token_used');
    await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ml3@example.test' } });
    const t2 = await tokenOf();
    h.clock.advance(16 * 60_000);
    const exp = await verify(t2);
    expect(exp.status).toBe(401); expect(exp.json.code).toBe('token_expired');
    expect(exp.headers['content-type']).toContain(PROBLEM);
    expect(JSON.stringify([again.json, exp.json])).not.toContain('ml3@example.test'); // bez e-maila/konta w odpowiedzi
    // ghost: żaden token nie powstaje, próba z losowym tokenem = invalid_token (nie da się odróżnić od nieznanego)
    await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ghost@example.test' } });
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM magic_links`)).rows[0].n).toBe(2);
  });

  it('PARALLEL verify of one token: exactly one 200, the rest 401 token_used, no 500', async () => {
    h = await createHarness();
    const u = await h.signup('ml4@example.test');
    await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ml4@example.test' } });
    const t = await tokenOf();
    const rs = await Promise.all(Array.from({ length: 12 }, () => verify(t)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 401 && r.json.code === 'token_used')).toHaveLength(11);
    expect(rs.some((r) => r.status >= 500)).toBe(false);
    const ok = rs.find((r) => r.status === 200)!;
    expect((await h.api('GET', '/v1/me', { token: ok.json.session.token })).json.id).toBe(u.accountId);
  });

  it('OpenAPI: verify documents TTL, single-use, 401 codes and Problem.code lists them', async () => {
    h = await createHarness();
    const op = spec.paths['/v1/auth/magic-link/verify'].post;
    for (const k of ['token_expired', 'token_used', 'invalid_token', 'MAGIC_LINK_TTL_MINUTES', 'MAGIC_LINK_URL_TEMPLATE', 'jednorazowy']) expect(op.description).toContain(k);
    expect(op.responses['401']).toBeDefined();
    for (const k of ['token_expired', 'token_used', 'invalid_token']) expect(spec.components.schemas.Problem.properties.code.description).toContain(k);
  });
});

describe('5) Stripe return URLs from config', () => {
  it('defaults: order => /payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID} (placeholder kept for Stripe), renewal => ctx=renewal; cancel analogous', async () => {
    h = await createHarness({ env: { APP_URL: 'https://app.example.com' } });
    const u = await h.signup();
    const r = await doCheckout(u, checkoutBody());
    expect(r.status).toBe(201);
    const c = h.payments.checkouts.at(-1)!;
    expect(c.successUrl).toBe('https://app.example.com/payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID}');
    expect(c.cancelUrl).toBe('https://app.example.com/payment/return?ctx=order&canceled=1');
  });
  it('renewal (POST /v1/me/renew) uses ctx=renewal; custom templates honoured', async () => {
    h = await createHarness({ env: { APP_URL: 'https://app.example.com', CHECKOUT_SUCCESS_URL_TEMPLATE: 'https://pay.example.org/ok/{ctx}?s={CHECKOUT_SESSION_ID}', CHECKOUT_CANCEL_URL_TEMPLATE: 'https://pay.example.org/no/{ctx}' } });
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    expect(h.payments.checkouts.at(-1)!.successUrl).toBe('https://pay.example.org/ok/order?s={CHECKOUT_SESSION_ID}');
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_u1', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    const r = await h.api('POST', '/v1/me/renew', { token: o.token, headers: { 'idempotency-key': 'renew-url-00001' }, body: { method: 'blik' } });
    expect(r.status).toBe(201);
    const c = h.payments.checkouts.at(-1)!;
    expect(c.successUrl).toBe('https://pay.example.org/ok/renewal?s={CHECKOUT_SESSION_ID}');
    expect(c.cancelUrl).toBe('https://pay.example.org/no/renewal');
  });
  it('config validation: templates must be http(s) URLs', () => {
    const base = { DATABASE_URL: 'x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() };
    expect(() => loadConfig({ ...base, CHECKOUT_SUCCESS_URL_TEMPLATE: 'ftp://x/{ctx}' })).toThrow();
    expect(() => loadConfig({ ...base, CHECKOUT_CANCEL_URL_TEMPLATE: '/relative' })).toThrow();
  });
});

describe('6) CheckoutRequest.instanceSettings (whitelist -> Nightscout ENV)', () => {
  const cfg = () => loadConfig({ DATABASE_URL: 'x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() });
  const specFor = (settings: Record<string, unknown>) => buildContainerSpec(cfg(), { id: 'i', subdomain: 'anna-cgm', memLimitMb: 192, mongoDb: 'd', mongoUser: 'u', mongoPassword: 'p', apiSecret: 's3cretvalue123', settings });

  it('no instanceSettings => ENV identical to before (no BG_*/ALARM_*/LANGUAGE)', () => {
    const env = specFor({ units: 'mmol' }).env;
    expect(env.DISPLAY_UNITS).toBe('mmol');
    for (const k of Object.keys(env)) expect(k).not.toMatch(/^(BG_|ALARM_|LANGUAGE)/);
    expect(specFor({}).env.DISPLAY_UNITS).toBe('mg/dl');
  });
  it('mapping: mmol thresholds are converted to integer mg/dL; flags on/off; timeago minutes; language; dataSource has no ENV', () => {
    const env = nightscoutEnvFor({ units: 'mmol', bgLow: 3.3, bgTargetBottom: 4, bgTargetTop: 10, bgHigh: 13.9, alarmHigh: true, alarmLow: false, alarmUrgentHigh: true, alarmUrgentLow: true, alarmTimeagoWarn: 20, alarmTimeagoUrgent: false, language: 'pl', dataSource: 'xdrip' });
    expect(env).toEqual({
      DISPLAY_UNITS: 'mmol', BG_LOW: '59', BG_TARGET_BOTTOM: '72', BG_TARGET_TOP: '180', BG_HIGH: '250',
      ALARM_HIGH: 'on', ALARM_LOW: 'off', ALARM_URGENT_HIGH: 'on', ALARM_URGENT_LOW: 'on',
      ALARM_TIMEAGO_WARN: 'on', ALARM_TIMEAGO_WARN_MINS: '20', ALARM_TIMEAGO_URGENT: 'off', LANGUAGE: 'pl',
    });
    expect(nightscoutEnvFor({ bgHigh: 250, bgLow: 60 }, 'mg/dl')).toEqual({ BG_HIGH: '250', BG_LOW: '60' });
    expect(nightscoutEnvFor({ bgHigh: 13.9 }, 'mmol')).toEqual({ BG_HIGH: '250' }); // jednostki z settings.units
    const merged = specFor({ units: 'mg/dl', instanceSettings: { language: 'de', bgHigh: 240 } }).env;
    expect(merged).toMatchObject({ LANGUAGE: 'de', BG_HIGH: '240', API_SECRET: 's3cretvalue123' });
  });
  it('end-to-end: checkout with instanceSettings => stored, provisioned container gets the ENV; response/me never echo secrets; no leak to logs', async () => {
    h = await createHarness();
    const logs: string[] = [];
    (h.ctx as any).log = { info: (...a: unknown[]) => logs.push(JSON.stringify(a)), warn: (...a: unknown[]) => logs.push(JSON.stringify(a)), error: (...a: unknown[]) => logs.push(JSON.stringify(a)) };
    const u = await h.signup();
    const body = checkoutBody({ subdomain: 'is-e2e', settings: { units: 'mg/dl' }, instanceSettings: { units: 'mmol', bgLow: 3.5, bgTargetBottom: 4.5, bgTargetTop: 9.5, bgHigh: 13, language: 'pl', alarmTimeagoWarn: 25, dataSource: 'libre_link_up' } });
    const r = await doCheckout(u, body);
    expect(r.status).toBe(201);
    await h.postWebhook(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_is1', subscriptionId: r.json.subscriptionId, providerSubId: 'sub_is1', amount: 349, currency: 'eur', periodStart: h.clock.now(), periodEnd: new Date(h.clock.now().getTime() + 31 * DAY_MS) }), { created: h.clock.now() }));
    await h.queue.drain();
    const env = h.runtime.containers.get('ns-is-e2e')!.spec.env;
    expect(env).toMatchObject({ DISPLAY_UNITS: 'mmol', BG_LOW: '63', BG_TARGET_BOTTOM: '81', BG_TARGET_TOP: '171', BG_HIGH: '234', LANGUAGE: 'pl', ALARM_TIMEAGO_WARN: 'on', ALARM_TIMEAGO_WARN_MINS: '25', API_SECRET: 'my-very-secret-api-123' });
    expect(env.ALARM_HIGH).toBeUndefined();
    expect(JSON.stringify(env)).not.toContain('libre_link_up');
    expect(logs.join('\n')).not.toContain('my-very-secret-api-123');
    expect(JSON.stringify((await h.api('GET', '/v1/me', { token: u.token })).json)).not.toContain('my-very-secret-api-123');
  });
  it('schema-level rejects (unknown keys incl. credentials, bad enums/types, timeago out of 5..720) => 422 validation_error naming the field; nothing created', async () => {
    h = await createHarness();
    const u = await h.signup();
    const bad = async (is: unknown) => { const r = await doCheckout(u, checkoutBody({ instanceSettings: is })); expect(r.status).toBe(422); expect(r.json.code).toBe('validation_error'); return r.json.errors.map((e: any) => e.field).join(','); };
    expect(await bad({ enable: 'cors' })).toContain('instanceSettings');
    expect(await bad({ dexcomPassword: 'secret' })).toContain('instanceSettings');
    expect(await bad({ language: 'xx' })).toContain('instanceSettings.language');
    expect(await bad({ dataSource: 'nightscout_password' })).toContain('instanceSettings.dataSource');
    expect(await bad({ alarmTimeagoWarn: 1 })).toContain('instanceSettings.alarmTimeagoWarn');
    expect(await bad({ alarmHigh: 'yes' })).toContain('instanceSettings.alarmHigh');
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM subscriptions')).rows[0].n).toBe(0);
  });
  it('semantic rejects => 422 problem+json invalid_instance_settings with readable detail and errors[] (range, order)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const bad = async (is: unknown, extra: Record<string, unknown> = {}) => {
      const r = await doCheckout(u, checkoutBody({ instanceSettings: is, ...extra }));
      expect(r.status).toBe(422);
      expect(r.headers['content-type']).toContain(PROBLEM);
      expect(r.json.code).toBe('invalid_instance_settings');
      expect(r.json.detail).toEqual(expect.any(String));
      return r.json;
    };
    const r1 = await bad({ bgHigh: 5000 });
    expect(r1.errors[0]).toMatchObject({ field: 'instanceSettings.bgHigh', code: 'out_of_range' });
    expect(r1.detail).toContain('bgHigh');
    expect((await bad({ bgTargetBottom: 140, bgTargetTop: 120 })).errors[0].code).toBe('threshold_order');
    expect((await bad({ units: 'mmol', bgHigh: 40 })).errors[0]).toMatchObject({ field: 'instanceSettings.bgHigh', code: 'out_of_range' }); // >=50 to wrong_units, 40 to po prostu poza zakresem
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM subscriptions')).rows[0].n).toBe(0);
  });
  it('units are ALWAYS the requested ones: mmol with mg/dL-looking value (>=50) => 422 wrong_units; mg/dl with mmol-looking value (<20) => 422 wrong_units; no silent conversion; both directions; settings.units used when instanceSettings.units absent', async () => {
    h = await createHarness();
    const u = await h.signup();
    const code = async (is: unknown, settings?: unknown) => {
      const r = await doCheckout(u, checkoutBody({ instanceSettings: is, ...(settings ? { settings } : {}) }));
      return { status: r.status, code: r.json.code, err: r.json.errors?.[0], detail: r.json.detail as string | undefined };
    };
    for (const v of [50, 180, 250]) {
      const r = await code({ units: 'mmol', bgHigh: v });
      expect(r).toMatchObject({ status: 422, code: 'invalid_instance_settings', err: { field: 'instanceSettings.bgHigh', code: 'wrong_units' } });
      expect(r.detail).toMatch(/mg\/dL.*units=mmol|units=mmol/);
    }
    for (const v of [5, 10, 13.9, 19.9]) {
      const r = await code({ units: 'mg/dl', bgTargetTop: v });
      expect(r).toMatchObject({ status: 422, code: 'invalid_instance_settings', err: { field: 'instanceSettings.bgTargetTop', code: 'wrong_units' } });
    }
    expect((await code({ bgHigh: 13.9 })).err.code).toBe('wrong_units'); // brak units => mg/dl
    expect((await code({ bgHigh: 13.9 }, { units: 'mg/dl' })).err.code).toBe('wrong_units');
    expect((await code({ bgHigh: 250 }, { units: 'mmol' })).err.code).toBe('wrong_units'); // units z settings
    // granice per jednostka spójne: poprawne wartości przechodzą
    for (const is of [{ units: 'mmol', bgLow: 3.3, bgTargetBottom: 4, bgTargetTop: 10, bgHigh: 13.9 }, { units: 'mg/dl', bgLow: 60, bgTargetBottom: 80, bgTargetTop: 180, bgHigh: 250 }]) {
      expect((await code(is)).status).toBe(201);
      await h.ctx.db.query('DELETE FROM idempotency_keys');
      await h.ctx.db.query(`UPDATE subscriptions SET status='pending_payment'`);
    }
  });
  it('timeago order: missing/true values are completed with Nightscout defaults (warn 15, urgent 30); warn must be < urgent; false = off = no comparison; detail names the fields', async () => {
    const { validateInstanceSettings, NS_DEFAULT_TIMEAGO_MINS } = await import('../../src/services/ns-settings.js');
    expect(NS_DEFAULT_TIMEAGO_MINS).toEqual({ warn: 15, urgent: 30 });
    const bad = (s: any) => validateInstanceSettings(s, 'mg/dl').filter((i) => i.code === 'timeago_order');
    // Co_Warunki_Oczekiwany
    expect(bad({ alarmTimeagoWarn: 60, alarmTimeagoUrgent: true })).toHaveLength(1); // urgent true = domyślne 30 < 60
    expect(bad({ alarmTimeagoWarn: 60 })).toHaveLength(1); // urgent pominięty = domyślne 30
    expect(bad({ alarmTimeagoWarn: 30 })).toHaveLength(1); // równe 30 >= 30
    expect(bad({ alarmTimeagoWarn: 29 })).toHaveLength(0);
    expect(bad({ alarmTimeagoWarn: 20, alarmTimeagoUrgent: 20 })).toHaveLength(1); // obie liczby, równe
    expect(bad({ alarmTimeagoWarn: 40, alarmTimeagoUrgent: 30 })).toHaveLength(1); // obie liczby, odwrócone
    expect(bad({ alarmTimeagoWarn: 10, alarmTimeagoUrgent: 11 })).toHaveLength(0);
    expect(bad({ alarmTimeagoWarn: true, alarmTimeagoUrgent: 10 })).toHaveLength(1); // warn true = 15 >= 10
    expect(bad({ alarmTimeagoUrgent: 10 })).toHaveLength(1); // warn pominięty = 15 >= 10
    expect(bad({ alarmTimeagoUrgent: 16 })).toHaveLength(0);
    expect(bad({ alarmTimeagoWarn: true, alarmTimeagoUrgent: true })).toHaveLength(0); // 15 < 30
    expect(bad({})).toHaveLength(0);
    expect(bad({ alarmTimeagoWarn: false, alarmTimeagoUrgent: 5 })).toHaveLength(0); // wyłączony warn => bez porównania
    expect(bad({ alarmTimeagoWarn: 600, alarmTimeagoUrgent: false })).toHaveLength(0); // wyłączony urgent
    expect(bad({ alarmTimeagoWarn: false, alarmTimeagoUrgent: false })).toHaveLength(0);
    expect(bad({ alarmTimeagoWarn: 60, alarmTimeagoUrgent: 90 })).toHaveLength(0);
    // przez HTTP: 422 problem+json z czytelnym detail wskazującym pola
    h = await createHarness();
    const u = await h.signup();
    const r = await doCheckout(u, checkoutBody({ instanceSettings: { alarmTimeagoWarn: 60, alarmTimeagoUrgent: true } }));
    expect(r.status).toBe(422);
    expect(r.headers['content-type']).toContain(PROBLEM);
    expect(r.json.code).toBe('invalid_instance_settings');
    expect(r.json.detail).toContain('alarmTimeagoWarn');
    expect(r.json.detail).toContain('alarmTimeagoUrgent');
    expect(r.json.detail).toContain('60');
    expect(r.json.detail).toContain('30');
    expect(r.json.errors[0]).toMatchObject({ field: 'instanceSettings.alarmTimeagoWarn', code: 'timeago_order' });
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM subscriptions')).rows[0].n).toBe(0);
    // poprawna kombinacja przechodzi i mapuje się na ENV
    const ok = await doCheckout(u, checkoutBody({ subdomain: 'ta-ok', instanceSettings: { alarmTimeagoWarn: 20, alarmTimeagoUrgent: 45 } }));
    expect(ok.status).toBe(201);
  });
  it('disabling alarms is NOT blocked; disabling LOW / URGENT LOW writes exactly one audit instance_settings.alarms_disabled with only the key names (no thresholds/values/health data); other alarms off or none => no entry', async () => {
    h = await createHarness();
    const logs: string[] = [];
    (h.ctx as any).log = { info: (...a: unknown[]) => logs.push(JSON.stringify(a)), warn: (...a: unknown[]) => logs.push(JSON.stringify(a)), error: (...a: unknown[]) => logs.push(JSON.stringify(a)) };
    const audits = async (instId?: string) => (await h.ctx.db.query(`SELECT * FROM audit_log WHERE action='instance_settings.alarms_disabled' ${instId ? 'AND entity_id=$1' : ''} ORDER BY id`, instId ? [instId] : [])).rows;
    const u1 = await h.signup();
    const r1 = await doCheckout(u1, checkoutBody({ subdomain: 'al-low', instanceSettings: { alarmLow: false, alarmUrgentLow: false, alarmHigh: false, bgLow: 61, bgTargetBottom: 83, bgHigh: 247 } }));
    expect(r1.status).toBe(201); // nie blokujemy
    const a1 = await audits(r1.json.instanceId);
    expect(a1).toHaveLength(1);
    expect(a1[0]).toMatchObject({ actor_type: 'customer', actor_id: u1.accountId, entity_type: 'instance', entity_id: r1.json.instanceId });
    expect(a1[0].meta).toEqual({ keys: ['alarmHigh', 'alarmLow', 'alarmUrgentLow'] });
    const dump = JSON.stringify(a1[0].meta) + logs.join('\n'); // meta + logi (id/uuid w wierszu mogą zawierać cyfry, więc sprawdzamy samo meta)
    for (const needle of ['61', '83', '247', 'bgLow', 'bgHigh', 'glucose', 'mmol', 'my-very-secret-api-123']) expect(dump).not.toContain(needle);
    expect(Object.keys(a1[0].meta)).toEqual(['keys']);
    // powtórka (ten sam Idempotency-Key) nie dubluje; ponowny zapis pending tego samego konta z tymi samymi kluczami też nie
    const key = randomUUID();
    const body = checkoutBody({ subdomain: 'al-low2', instanceSettings: { alarmUrgentLow: false } });
    const u2 = await h.signup();
    const a = await h.api('POST', '/v1/checkout', { token: u2.token, headers: { 'idempotency-key': key }, body });
    const b = await h.api('POST', '/v1/checkout', { token: u2.token, headers: { 'idempotency-key': key }, body });
    expect(a.status).toBe(201); expect(b.headers['idempotent-replayed']).toBe('true');
    expect(await audits(a.json.instanceId)).toHaveLength(1);
    const c = await h.api('POST', '/v1/checkout', { token: u2.token, headers: { 'idempotency-key': randomUUID() }, body });
    expect(c.status).toBe(201);
    expect(await audits(a.json.instanceId)).toHaveLength(1);
    // tylko wysoki alarm wyłączony / żadnych wyłączeń / brak instanceSettings => brak wpisu
    const before = (await audits()).length;
    for (const [i, is] of [{ alarmHigh: false }, { alarmLow: true, alarmUrgentLow: true }, undefined].entries()) {
      const u = await h.signup();
      const r = await doCheckout(u, checkoutBody({ subdomain: `al-none${i}`, ...(is ? { instanceSettings: is } : {}) }));
      expect(r.status).toBe(201);
    }
    expect((await audits()).length).toBe(before);
  });
  it('without instanceSettings checkout behaves as before (settings stored without the key)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const r = await doCheckout(u, checkoutBody({ settings: { units: 'mmol', language: 'pl' } }));
    expect(r.status).toBe(201);
    const st = (await h.ctx.db.query('SELECT settings FROM instances WHERE id=$1', [r.json.instanceId])).rows[0].settings;
    expect(st).toEqual({ units: 'mmol', language: 'pl', timezone: 'UTC' }); // timezone=UTC to dotychczasowy default zod
    expect(st).not.toHaveProperty('instanceSettings');
  });
  it('OpenAPI InstanceSettings: additionalProperties=false, keys equal the zod whitelist', async () => {
    const s = spec.components.schemas.InstanceSettings;
    expect(s.additionalProperties).toBe(false);
    expect(Object.keys(s.properties).sort()).toEqual(['alarmHigh', 'alarmLow', 'alarmTimeagoUrgent', 'alarmTimeagoWarn', 'alarmUrgentHigh', 'alarmUrgentLow', 'bgHigh', 'bgLow', 'bgTargetBottom', 'bgTargetTop', 'dataSource', 'language', 'units']);
    const { instanceSettingsSchema, NS_LANGUAGES, DATA_SOURCES } = await import('../../src/services/ns-settings.js');
    expect(Object.keys(instanceSettingsSchema.shape).sort()).toEqual(Object.keys(s.properties).sort());
    expect(s.properties.language.enum).toEqual([...NS_LANGUAGES]);
    expect(s.properties.dataSource.enum).toEqual([...DATA_SOURCES]);
    expect(spec.components.schemas.CheckoutRequest.properties.instanceSettings.$ref).toBe('#/components/schemas/InstanceSettings');
    expect(spec.components.schemas.Problem.properties.code.description).toContain('invalid_instance_settings');
    const d = s.description as string;
    for (const k of ['invalid_instance_settings', 'instance_settings.alarms_disabled', 'potwierdzenia', 'units=mmol', 'domyślne Nightscout']) expect(d).toContain(k);
    expect(spec.paths['/v1/checkout'].post.description).toContain('invalid_instance_settings');
    expect(spec.paths['/v1/checkout'].post.responses['422']).toBeDefined();
  });
});
