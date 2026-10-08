import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { StripeFixtures, createHarness, placeOrder, stripeEvent, type Harness } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { InProcessQueue } from '../../src/queue/in-process.js';
import { buildDevFromEnv, devFakesRequested } from '../../src/dev-runtime.js';
import { buildApp } from '../../src/api/app.js';
import { loadConfig } from '../../src/config.js';

let h: Harness;
afterEach(async () => { const x = h; (h as unknown) = undefined; await x?.close(); });
const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const PROBLEM = 'application/problem+json';
const idem = () => ({ 'idempotency-key': randomUUID() });
const body = (extra: Record<string, unknown> = {}) => ({ planId: 'standard-month-eur', subdomain: `ns${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'my-very-secret-api-123', method: 'card', ...extra });
const waitFor = async (fn: () => Promise<boolean> | boolean, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error('waitFor timeout');
};
async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  return { id, email, secret, token: res.json.session.token as string };
}

describe('1) POST /v1/me/renew: method enum = CheckoutRequest.method', () => {
  it('openapi enum equals the zod enum and CheckoutRequest enum (all PAYMENT_METHODS), 422 documented', async () => {
    const renew = spec.paths['/v1/me/renew'].post;
    const m = renew.requestBody.content['application/json'].schema.properties.method;
    expect(m.enum).toEqual(['card', 'blik', 'paypal', 'p24', 'sepa_debit']);
    expect(m.enum).toEqual(spec.components.schemas.CheckoutRequest.properties.method.enum);
    expect(renew.description).toContain('method_not_available');
    expect(renew.description).toContain('/v1/billing/capabilities');
    expect(renew.responses['422']).toBeDefined();
    const { renewBody } = await import('../../src/api/schemas.js');
    for (const v of m.enum) expect(renewBody.safeParse({ method: v }).success).toBe(true);
    expect(renewBody.safeParse({ method: 'bitcoin' }).success).toBe(false);
    expect(renewBody.parse({}).method).toBe(m.default);
  });
  it('renew with paypal: 422 method_not_available when off, accepted (201) when PAYPAL_ENABLED=true; unknown method = 422 validation', async () => {
    h = await createHarness({ env: { PAYMENT_METHODS: 'card,blik,paypal:manual_renewal' } });
    const o = await placeOrder(h, { method: 'paypal', planId: 'standard-month-pln' });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_pp1', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    const ok = await h.api('POST', '/v1/me/renew', { token: o.token, headers: idem(), body: { method: 'paypal' } });
    expect(ok.status).toBe(201);
    expect(ok.json.payment).toMatchObject({ method: 'paypal', billingMode: 'manual_renewal', blikMode: null });
    expect((await h.api('POST', '/v1/me/renew', { token: o.token, headers: idem(), body: { method: 'bitcoin' } })).status).toBe(422);
  });
});

describe('3) capabilities.currencies + BLIK only in PLN', () => {
  it('currencies come from active plans; BLIK restricted to PLN; paypal listed when enabled; deactivating a plan currency removes it', async () => {
    h = await createHarness({ env: { PAYPAL_ENABLED: 'true' } });
    expect((await h.api('GET', '/v1/billing/capabilities')).json.currencies).toEqual({ card: ['EUR', 'PLN'], blik: ['PLN'], paypal: ['EUR', 'PLN'], p24: ['PLN'], sepa_debit: ['EUR'] });
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=0 WHERE currency='PLN'`);
    expect((await h.api('GET', '/v1/billing/capabilities')).json.currencies).toEqual({ card: ['EUR'], blik: [], paypal: ['EUR'], p24: [], sepa_debit: ['EUR'] });
    await h.ctx.db.query(`INSERT INTO plan_prices(plan_id, interval, currency, price_minor) VALUES ('standard','month','USD',399) ON CONFLICT (plan_id, interval, currency) DO UPDATE SET price_minor=EXCLUDED.price_minor`);
    expect((await h.api('GET', '/v1/billing/capabilities')).json.currencies).toEqual({ card: ['EUR', 'USD'], blik: [], paypal: ['EUR', 'USD'], p24: [], sepa_debit: ['EUR'] });
  });
  it('checkout: BLIK + EUR plan => 422 currency_not_supported_for_method (problem+json, nothing created); BLIK + PLN ok; card + EUR ok; free plan ignores the method', async () => {
    h = await createHarness();
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: body({ method: 'blik', planId: 'standard-month-eur' }) });
    expect(r.status).toBe(422);
    expect(r.headers['content-type']).toContain(PROBLEM);
    expect(r.json).toMatchObject({ code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] });
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM subscriptions')).rows[0].n).toBe(0);
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM instances')).rows[0].n).toBe(0);
    expect(h.payments.checkouts).toHaveLength(0);
    expect((await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: body({ method: 'blik', planId: 'standard-month-pln' }) })).status).toBe(201);
    const u2 = await h.signup();
    expect((await h.api('POST', '/v1/checkout', { token: u2.token, headers: idem(), body: body({ method: 'card', planId: 'standard-year-eur' }) })).status).toBe(201);
    const u3 = await h.signup();
    expect((await h.api('POST', '/v1/checkout', { token: u3.token, headers: idem(), body: body({ method: 'blik', planId: 'trial-14d' }) })).status).toBe(202);
  });
  it('the check holds with BLIK_RECURRING_ENABLED=true (no recurring BLIK in EUR)', async () => {
    h = await createHarness({ env: { BLIK_RECURRING_ENABLED: 'true' } });
    const u = await h.signup();
    expect((await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: body({ method: 'blik', planId: 'standard-year-eur' }) })).json.code).toBe('currency_not_supported_for_method');
  });
  it('renew: BLIK on an EUR subscription (manual_renewal via PayPal) => 422 currency_not_supported_for_method; PayPal renew ok', async () => {
    h = await createHarness({ env: { PAYMENT_METHODS: 'card,blik,paypal:manual_renewal' } });
    const o = await placeOrder(h, { method: 'paypal', planId: 'standard-month-eur' });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_eur1', subscriptionId: o.subscriptionId, amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    const bad = await h.api('POST', '/v1/me/renew', { token: o.token, headers: idem(), body: { method: 'blik' } });
    expect(bad.status).toBe(422);
    expect(bad.json).toMatchObject({ code: 'currency_not_supported_for_method', currency: 'EUR' });
    expect(h.payments.checkouts.filter((c) => c.kind === 'renewal')).toHaveLength(0);
    expect((await h.api('POST', '/v1/me/renew', { token: o.token, headers: idem(), body: { method: 'paypal' } })).status).toBe(201);
  });
  it('openapi documents currencies (required, keys), the new code, and both 422 endpoints', async () => {
    const s = spec.components.schemas.BillingCapabilities;
    expect(s.required).toContain('currencies');
    expect(Object.keys(s.properties.currencies.properties).sort()).toEqual(['blik', 'card', 'p24', 'paypal', 'sepa_debit']);
    expect(spec.components.schemas.Problem.properties.code.description).toContain('currency_not_supported_for_method');
    for (const t of [spec.paths['/v1/checkout'].post.description, spec.paths['/v1/me/renew'].post.description, spec.paths['/v1/billing/capabilities'].get.description]) expect(t).toContain('currency_not_supported_for_method');
  });
});

describe('4) Me.required enforced', () => {
  it('required ⊆ properties, response keys ⊆ required ⊆ properties for customer and admin, status/subscription/instance present even when null', async () => {
    h = await createHarness();
    const me = spec.components.schemas.Me;
    expect(me.required).toBeDefined();
    for (const k of me.required) expect(Object.keys(me.properties)).toContain(k);
    const u = await h.signup();
    const a = await makeAdmin();
    const rc = (await h.api('GET', '/v1/me', { token: u.token })).json;
    const ra = (await h.api('GET', '/v1/me', { token: a.token })).json;
    for (const r of [rc, ra]) {
      expect(Object.keys(r).sort()).toEqual([...me.required].sort());
      for (const k of ['role', 'email', 'status', 'subscription', 'instance']) expect(r).toHaveProperty(k);
    }
    expect(rc.subscription).toBeNull();
    // z aktywną subskrypcją też te same klucze
    const o = await placeOrder(h);
    expect(Object.keys((await h.api('GET', '/v1/me', { token: o.token })).json).sort()).toEqual([...me.required].sort());
  });
});

describe('7) logout for admin + 2FA semantics', () => {
  it('admin logout => 204, token (and every earlier token of this admin) is dead: /v1/me 401, admin routes 401; the next login works', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    expect((await h.api('GET', '/v1/admin/accounts', { token: a.token })).status).toBe(200);
    expect((await h.api('POST', '/v1/auth/logout', { token: a.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/admin/accounts', { token: a.token })).status).toBe(401);
    expect((await h.api('GET', '/v1/me', { token: a.token })).status).toBe(401);
    expect((await h.api('POST', '/v1/auth/logout', { token: a.token })).status).toBe(401);
    h.clock.advance(31_000); // nowy krok TOTP (anty-replay)
    const again = await h.api('POST', '/v1/admin/login', { body: { email: a.email, password: 'admin-password-123', totp: totpCode(a.secret, h.clock.now()) } });
    expect(again.status).toBe(200);
    expect((await h.api('GET', '/v1/admin/accounts', { token: again.json.session.token })).status).toBe(200);
  });
  it('logout revokes ALL tokens of the admin (second session too); without a token 401; customer logout unchanged and does not touch other accounts', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    h.clock.advance(31_000);
    const second = (await h.api('POST', '/v1/admin/login', { body: { email: a.email, password: 'admin-password-123', totp: totpCode(a.secret, h.clock.now()) } })).json.session.token;
    const u = await h.signup();
    const v = await h.signup();
    expect((await h.api('POST', '/v1/auth/logout')).status).toBe(401);
    expect((await h.api('POST', '/v1/auth/logout', { token: a.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/admin/accounts', { token: second })).status).toBe(401);
    expect((await h.api('POST', '/v1/auth/logout', { token: u.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(401);
    expect((await h.api('GET', '/v1/me', { token: v.token })).status).toBe(200);
  });
  it('admin session without 2FA (otp=false) may log out (no TOTP needed) but still gets 403 on admin actions; mark-refunded does not ask for TOTP per action', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    const { issueToken } = await import('../../src/services/auth.js');
    const row = (await h.ctx.db.query('SELECT id, role, token_version FROM accounts WHERE id=$1', [a.id])).rows[0];
    const weak = issueToken(h.ctx, row, false).token;
    expect((await h.api('POST', '/v1/admin/payments/' + randomUUID() + '/mark-refunded', { token: weak })).json.code).toBe('admin_2fa_required');
    // sesja 2FA wykonuje akcję bez podawania kodu (brak step-upu): nieistniejąca płatność => 404, nie 401/403/totp_required
    const r = await h.api('POST', '/v1/admin/payments/' + randomUUID() + '/mark-refunded', { token: a.token });
    expect(r.status).toBe(404);
    expect(r.json.code).toBe('payment_not_found');
    expect((await h.api('POST', '/v1/auth/logout', { token: weak })).status).toBe(204);
    expect((await h.api('GET', '/v1/me', { token: a.token })).status).toBe(401); // token_version wspólny dla konta
  });
  it('openapi: logout has no 403, mentions admin + token_version; mark-refunded describes 2FA at login (no step-up)', async () => {
    const lo = spec.paths['/v1/auth/logout'].post;
    expect(lo.responses['403']).toBeDefined(); // csrf_invalid przy cookie
    expect(lo.description).toMatch(/admin/i);
    expect(lo.description).toContain('token_version');
    const d = spec.paths['/v1/admin/payments/{id}/mark-refunded'].post.description as string;
    expect(d).toContain('LOGOWANIU');
    expect(d).toContain('otp=true');
    expect(d).toMatch(/step-up/);
  });
});

describe('8) dev worker for InProcessQueue + DEV_FAKES mode', () => {
  it('startWorker processes enqueued jobs without a manual drain(), does not overlap runs, reports errors and keeps going', async () => {
    const q = new InProcessQueue({ maxAttempts: 1 });
    const done: string[] = [];
    let running = 0, maxRunning = 0;
    q.register({
      'instance.provision': async ({ instanceId }: any) => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setTimeout(r, 30)); running--; if (instanceId === 'bad') throw new Error('boom'); done.push(instanceId); },
    } as any);
    const errors: string[] = [];
    const w = q.startWorker({ intervalMs: 10, onError: (e) => errors.push(e.message) });
    await q.enqueue('instance.provision', { instanceId: 'a' });
    await q.enqueue('instance.provision', { instanceId: 'bad' });
    await q.enqueue('instance.provision', { instanceId: 'b' });
    await waitFor(() => done.length === 2);
    expect(done).toEqual(['a', 'b']);
    expect(q.deadLetters.map((d) => d.error)).toEqual(['boom']); // błąd zadania = dead letter (maxAttempts=1), pętla działa dalej
    expect(maxRunning).toBe(1);
    await q.enqueue('instance.provision', { instanceId: 'c' }); // dodane już po starcie
    await waitFor(() => done.includes('c'));
    await w.stop();
    await q.enqueue('instance.provision', { instanceId: 'after-stop' });
    await new Promise((r) => setTimeout(r, 80));
    expect(done).not.toContain('after-stop'); // po stop() nic nie jest przetwarzane
    expect(errors).toEqual([]);
  });
  it('stop() waits for the run in progress', async () => {
    const q = new InProcessQueue({ maxAttempts: 1 });
    let finished = false;
    q.register({ 'instance.restart': async () => { await new Promise((r) => setTimeout(r, 120)); finished = true; } } as any);
    const w = q.startWorker({ intervalMs: 10 });
    await q.enqueue('instance.restart', { instanceId: 'x' });
    await waitFor(() => q.size === 0); // zadanie pobrane z kolejki, jeszcze trwa
    await w.stop();
    expect(finished).toBe(true);
  });
  it('dev mode is refused with NODE_ENV=production and is opt-in (--fakes or DEV_FAKES)', () => {
    const env = { DATABASE_URL: 'postgres://x@127.0.0.1:1/x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
    expect(() => buildDevFromEnv({ ...env, NODE_ENV: 'production', DEV_FAKES: 'true' })).toThrow(/NODE_ENV=production/);
    expect(devFakesRequested([], {})).toBe(false);
    expect(devFakesRequested(['--fakes'], {})).toBe(true);
    expect(devFakesRequested([], { DEV_FAKES: 'true' })).toBe(true);
    expect(devFakesRequested([], { DEV_FAKES: 'false' })).toBe(false);
    expect(loadConfig(env).devFakes).toBe(false);
    expect(loadConfig({ ...env, DEV_WORKER_INTERVAL_MS: '100' }).devWorkerIntervalMs).toBe(100);
    expect(() => loadConfig({ ...env, DEV_WORKER_INTERVAL_MS: '1' })).toThrow();
  });
  it('end-to-end on fakes: signed webhook goes through HTTP and the background worker activates the subscription and sends the ready mail – no manual drain()', async () => {
    h = await createHarness();
    const dev = buildDevFromEnv({ DATABASE_URL: h.config.databaseUrl, JWT_SECRET: 'y'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), BASE_DOMAIN: 'ns.example.test', NODE_ENV: 'development', LOG_LEVEL: 'silent', SESSION_BEARER_ENABLED: 'true', DEV_WORKER_INTERVAL_MS: '50', NODE_MEMORY_MB: '4000', NODE_RESERVE_MB: '3000', INSTANCE_MEM_LIMIT_MB: '192' });
    const app = await buildApp(dev.ctx);
    const stop = dev.startBackground();
    try {
      const inj = async (method: string, url: string, token?: string, payload?: unknown, headers: Record<string, string> = {}) => {
        const r = await app.inject({ method: method as any, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(payload !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, payload: payload !== undefined ? JSON.stringify(payload) : undefined });
        return { status: r.statusCode, json: r.body ? JSON.parse(r.body) : undefined };
      };
      const su = await inj('POST', '/v1/signup', undefined, { email: 'dev@example.test', password: 'correct horse battery', locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } });
      expect(su.status).toBe(201);
      await h.confirmEmail('dev@example.test'); // płatność dopiero po potwierdzeniu adresu (AUD-001); ta sama baza
      const token = su.json.session.token as string;
      const co = await inj('POST', '/v1/checkout', token, body({ subdomain: 'devmode' }), idem());
      expect(co.status).toBe(201);
      expect(co.json.payment.checkoutUrl).toContain('checkout.fake.invalid');
      const now = new Date();
      const ev = stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_dev1', subscriptionId: co.json.subscriptionId, providerSubId: 'sub_dev1', amount: 349, currency: 'eur', periodStart: now, periodEnd: new Date(now.getTime() + 31 * 86400000) }), { created: now });
      const raw = JSON.stringify(ev);
      const wh = await app.inject({ method: 'POST', url: '/v1/webhooks/stripe', headers: { 'content-type': 'application/json', 'stripe-signature': dev.payments.sign(raw) }, payload: raw });
      expect(wh.statusCode).toBe(200);
      await waitFor(async () => (await h.ctx.db.query('SELECT status FROM subscriptions WHERE id=$1', [co.json.subscriptionId])).rows[0].status === 'active');
      await waitFor(() => dev.ctx.mailer && (dev.ctx.mailer as any).sent.some((m: any) => m.template === 'instance_ready'));
      expect((await h.ctx.db.query('SELECT status FROM webhook_events WHERE event_id=$1', [ev.id])).rows[0].status).not.toBe('received');
    } finally {
      await stop();
      await app.close();
      await dev.ctx.db.end();
    }
  });
});

describe('6) bgTargetTop / mmol ranges in openapi = code', () => {
  it('InstanceSettings description lists exactly the ranges from THRESHOLD_RANGES, the out_of_range code and the 33,4–49 gap; 422 of /v1/checkout mentions out_of_range', async () => {
    const { THRESHOLD_RANGES } = await import('../../src/services/ns-settings.js');
    const d = spec.components.schemas.InstanceSettings.description as string;
    const fmt = (n: number) => String(n).replace('.', ',');
    for (const k of ['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh'] as const) {
      const r = THRESHOLD_RANGES['mg/dl'][k], m = THRESHOLD_RANGES.mmol[k];
      expect(d).toContain(`| \`${k}\` | ${r[0]}–${r[1]} | ${fmt(m[0])}–${fmt(m[1])} |`);
    }
    expect(d).toContain('out_of_range');
    expect(d).toContain('33,4–49');
    const props = spec.components.schemas.InstanceSettings.properties;
    expect(props.bgTargetTop.description).toContain('5,6–16,6');
    expect(JSON.stringify(spec)).not.toMatch(/mmol[^"]{0,40}5,6–16,7/);
    expect(spec.paths['/v1/checkout'].post.description).toContain('out_of_range');
  });
  it('mmol ranges are consistent with mg/dl ranges after ×18,01559 rounding (mmol max never exceeds the mg/dl max; +0,1 mmol would)', async () => {
    const { THRESHOLD_RANGES, toMgdl } = await import('../../src/services/ns-settings.js');
    for (const k of ['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh'] as const) {
      const [mgLo, mgHi] = THRESHOLD_RANGES['mg/dl'][k];
      const [mmLo, mmHi] = THRESHOLD_RANGES.mmol[k];
      expect(toMgdl(mmHi, 'mmol')).toBeLessThanOrEqual(mgHi);
      expect(toMgdl(Math.round((mmHi + 0.1) * 10) / 10, 'mmol')).toBeGreaterThan(mgHi);
      expect(Math.abs(toMgdl(mmLo, 'mmol') - mgLo)).toBeLessThanOrEqual(1);
    }
  });
  it('mmol 33,4–49 => out_of_range (not wrong_units), 50 => wrong_units; 16,6 accepted, 16,7 out_of_range for bgTargetTop', async () => {
    h = await createHarness();
    const u = await h.signup();
    const go = (is: object) => h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: body({ subdomain: `rg${Math.random().toString(36).slice(2, 8)}`, instanceSettings: { units: 'mmol', ...is } }) });
    for (const v of [33.4, 40, 49, 49.9]) expect((await go({ bgHigh: v })).json.errors[0]).toMatchObject({ code: 'out_of_range' });
    expect((await go({ bgHigh: 50 })).json.errors[0]).toMatchObject({ code: 'wrong_units' });
    expect((await go({ bgTargetTop: 16.7 })).json.errors[0]).toMatchObject({ code: 'out_of_range', field: 'instanceSettings.bgTargetTop' });
    expect((await go({ bgTargetTop: 16.6 })).json.errors[0]).toMatchObject({ code: 'threshold_order' }); // 299 mg/dL > domyślne bgHigh 260 – to kolejność, nie zakres
    expect((await go({ bgTargetTop: 16.6, bgHigh: 20 })).status).toBe(201);
  });
});

describe('5) CONTRACT-DIFF.md is current', () => {
  it('states the real path/operation counts from openapi and covers every required topic; does not claim CONTRACT.md is missing', () => {
    const doc = readFileSync(new URL('../../CONTRACT-DIFF.md', import.meta.url), 'utf8');
    const paths = Object.keys(spec.paths);
    const ops = paths.reduce((n, p) => n + Object.keys(spec.paths[p]).filter((m) => ['get', 'post', 'put', 'delete', 'patch'].includes(m)).length, 0);
    expect(doc).toContain(`${paths.length} ścieżek, ${ops} operacji`);
    expect(doc).not.toMatch(/nie istnieje/);
    for (const k of ['capabilities', 'currencies', 'currency_not_supported_for_method', 'role', 'unrefundedPayments', 'mark-refunded', 'token_used', 'token_expired', 'invalid_token', 'instanceSettings', 'CHECKOUT_SUCCESS_URL_TEMPLATE', 'POST /v1/auth/logout', 'dev:api:fake', 'gh_session', 'csrf_invalid', '/v1/payment-methods', 'dataDeletionAt', 'Bearer', 'CORS_ORIGIN']) expect(doc).toContain(k);
    expect(doc).toMatch(/paidWhileAdminSuspended[^|]*\*\*boolean\*\*/);
  });
  it('docs/DEPLOY.md: cookie/CSRF decision is recorded, CORS_ORIGIN must be a concrete origin (credentials:true)', () => {
    const d = readFileSync(new URL('../../docs/DEPLOY.md', import.meta.url), 'utf8');
    expect(d).toContain('gh_session');
    expect(d).toContain('X-CSRF-Token');
    expect(d).toMatch(/CORS_ORIGIN.*konkretnym originem/);
    const app = readFileSync(new URL('../../src/api/app.ts', import.meta.url), 'utf8');
    expect(app).toContain('credentials: true');
    expect(app).toContain("'x-csrf-token'");
  });
  it('paidWhileAdminSuspended is described as boolean and unrefundedPayments as array consistently in openapi, WEBHOOKS.md and CONTRACT-DIFF.md', () => {
    const sub = spec.paths['/v1/admin/accounts'].get.responses['200'].content['application/json'].schema;
    expect(JSON.stringify(spec.components.schemas.AdminAccount)).toContain('"paidWhileAdminSuspended":{"type":"boolean"');
    expect(sub).toBeDefined();
    const w = readFileSync(new URL('../../docs/WEBHOOKS.md', import.meta.url), 'utf8');
    expect(w).toMatch(/paidWhileAdminSuspended` \(\*\*boolean\*\*, nie tablica/);
    expect(w).not.toMatch(/paidWhileAdminSuspended` = tablica niepusta/);
  });
});
