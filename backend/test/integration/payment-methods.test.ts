import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { DAY_MS } from '../../src/domain/time.js';
import { PAYMENT_METHODS } from '../../src/ports.js';
import { loadConfig, parsePaymentMethods } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { SUB_EVENTS, TRANSITIONS } from '../../src/domain/state-machine.js';
import { checkoutBody as zCheckout, renewBody } from '../../src/api/schemas.js';

let h: Harness;
afterEach(async () => { const x = h; (h as unknown) = undefined; await x?.close(); });
const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const idem = () => ({ 'idempotency-key': randomUUID() });

async function makeAdmin() {
  const secret = generateTotpSecret();
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [`a-${randomUUID().slice(0, 6)}@example.test`, await hashPassword('admin-password-123')])).rows[0].id;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const email = (await h.ctx.db.query('SELECT email FROM accounts WHERE id=$1', [id])).rows[0].email;
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  return { id, token: res.json.session.token as string };
}
async function activeOrder(): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}` });
  await h.queue.drain();
  return o;
}
const suspend = async (o: OrderResult) => {
  const a = await makeAdmin();
  expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: a.token })).status).toBe(200);
  await h.queue.drain();
};
const me = async (o: OrderResult) => (await h.api('GET', '/v1/me', { token: await h.tokenFor(o.accountId) })).json;

const pm = async (q = '') => h.api('GET', `/v1/payment-methods${q}`);
const names = (r: any) => r.json.items.map((m: any) => m.method);
const cbody = (o: Record<string, unknown> = {}) => ({ planId: 'standard-month-pln', subdomain: `pm${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'my-very-secret-api-123', method: 'card', ...o });

describe('GET /v1/payment-methods (publiczny)', () => {
  it('domyślna lista: card recurring, blik PLN manual_renewal, p24 PLN manual_renewal, sepa_debit EUR recurring; bez sesji; cache', async () => {
    h = await createHarness();
    const r = await pm();
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toMatch(/max-age=\d+/);
    expect(r.json.items).toEqual([
      { method: 'card', currencies: ['EUR', 'PLN'], recurring: true, manualRenewal: false },
      { method: 'blik', currencies: ['PLN'], recurring: false, manualRenewal: true },
      { method: 'p24', currencies: ['PLN'], recurring: false, manualRenewal: true },
      { method: 'sepa_debit', currencies: ['EUR'], recurring: true, manualRenewal: false },
    ]);
  });
  it('?currency= filtruje: PLN => card, blik, p24 (currencies = pełna lista waluty metody); EUR => card, sepa_debit; nieznana waluta => pusta lista; zły format => 422', async () => {
    h = await createHarness();
    const pln = await pm('?currency=PLN');
    expect(names(pln)).toEqual(['card', 'blik', 'p24']);
    expect(pln.json.items.every((m: any) => m.currencies.includes('PLN'))).toBe(true);
    const eur = await pm('?currency=EUR');
    expect(names(eur)).toEqual(['card', 'sepa_debit']);
    expect((await pm('?currency=USD')).json.items).toEqual([]);
    for (const bad of ['pln', 'PL', 'EURO', '1']) {
      const r = await pm(`?currency=${bad}`);
      expect(r.status, bad).toBe(422);
      expect(r.headers['content-type']).toContain('application/problem+json');
    }
  });
  it('BLIK_RECURRING_ENABLED=true => blik recurring (nadal tylko PLN); PAYPAL_ENABLED=true dodaje paypal (recurring, EUR+PLN)', async () => {
    h = await createHarness({ env: { BLIK_RECURRING_ENABLED: 'true', PAYPAL_ENABLED: 'true' } });
    const r = await pm();
    expect(names(r)).toEqual(['card', 'blik', 'paypal', 'p24', 'sepa_debit']);
    expect(r.json.items.find((m: any) => m.method === 'blik')).toEqual({ method: 'blik', currencies: ['PLN'], recurring: true, manualRenewal: false });
    expect(r.json.items.find((m: any) => m.method === 'paypal')).toEqual({ method: 'paypal', currencies: ['EUR', 'PLN'], recurring: true, manualRenewal: false });
  });
  it('PAYMENT_METHODS ogranicza listę i pozwala nadpisać tryb (paypal:manual_renewal); wyłączona metoda znika z /payment-methods i z capabilities', async () => {
    h = await createHarness({ env: { PAYMENT_METHODS: 'card,p24,paypal:manual_renewal' } });
    const r = await pm();
    expect(names(r)).toEqual(['card', 'paypal', 'p24']);
    expect(r.json.items[1]).toMatchObject({ method: 'paypal', recurring: false, manualRenewal: true });
    expect((await h.api('GET', '/v1/billing/capabilities')).json.methods).toEqual(['card', 'paypal', 'p24']);
  });
  it('plan nieaktywny w danej walucie usuwa ją z currencies; metoda bez żadnej aktywnej waluty znika z listy', async () => {
    h = await createHarness();
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=0 WHERE currency='PLN'`);
    const r = await pm();
    expect(r.json.items).toEqual([
      { method: 'card', currencies: ['EUR'], recurring: true, manualRenewal: false },
      { method: 'sepa_debit', currencies: ['EUR'], recurring: true, manualRenewal: false },
    ]);
  });
  it('parsePaymentMethods / loadConfig: kanoniczna kolejność, odrzuca nieznaną metodę i tryb, blik/p24 nie mają konfigurowalnego trybu', () => {
    expect(parsePaymentMethods('sepa_debit, card ,p24', false).map((x) => x.method)).toEqual(['card', 'p24', 'sepa_debit']);
    expect(() => parsePaymentMethods('card,bitcoin', false)).toThrow();
    expect(() => parsePaymentMethods('card:weekly', false)).toThrow();
    expect(() => parsePaymentMethods('p24:recurring', false)).toThrow();
    const env = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
    expect(() => loadConfig({ ...env, PAYMENT_METHODS: 'card,xyz' })).toThrow();
    expect(loadConfig(env).paymentMethods.map((x) => x.method)).toEqual(['card', 'blik', 'p24', 'sepa_debit']);
  });
});

describe('checkout / renew z nowymi metodami', () => {
  it('p24 + PLN => 201 manual_renewal; p24 + EUR => 422 currency_not_supported_for_method (nic nie powstaje)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const ok = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: cbody({ method: 'p24' }) });
    expect(ok.status).toBe(201);
    expect(ok.json.payment).toMatchObject({ method: 'p24', billingMode: 'manual_renewal', blikMode: null });
    expect(h.payments.checkouts.at(-1)).toMatchObject({ method: 'p24' });
    const before = Number((await h.ctx.db.query('SELECT count(*)::int AS n FROM subscriptions')).rows[0].n);
    const bad = await h.api('POST', '/v1/checkout', { token: (await h.signup()).token, headers: idem(), body: cbody({ method: 'p24', planId: 'standard-month-eur' }) });
    expect(bad.status).toBe(422);
    expect(bad.json).toMatchObject({ code: 'currency_not_supported_for_method', method: 'p24', currency: 'EUR', allowedCurrencies: ['PLN'] });
    expect(Number((await h.ctx.db.query('SELECT count(*)::int AS n FROM subscriptions')).rows[0].n)).toBe(before);
  });
  it('sepa_debit + EUR => 201 recurring; sepa_debit + PLN => 422 (allowed EUR)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const ok = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: cbody({ method: 'sepa_debit', planId: 'standard-month-eur' }) });
    expect(ok.status).toBe(201);
    expect(ok.json.payment).toMatchObject({ method: 'sepa_debit', billingMode: 'recurring', blikMode: null });
    const bad = await h.api('POST', '/v1/checkout', { token: (await h.signup()).token, headers: idem(), body: cbody({ method: 'sepa_debit' }) });
    expect(bad.status).toBe(422);
    expect(bad.json).toMatchObject({ code: 'currency_not_supported_for_method', allowedCurrencies: ['EUR'] });
  });
  it('metoda spoza listy (PAYMENT_METHODS) => 422 method_not_available; nieznana metoda => 422 validation_error; blik nadal manual_renewal dla PLN', async () => {
    h = await createHarness({ env: { PAYMENT_METHODS: 'card,blik' } });
    const u = await h.signup();
    for (const m of ['p24', 'sepa_debit', 'paypal']) {
      const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: cbody({ method: m, planId: m === 'sepa_debit' ? 'standard-month-eur' : 'standard-month-pln' }) });
      expect(r.status, m).toBe(422);
      expect(r.json.code, m).toBe('method_not_available');
    }
    expect((await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: cbody({ method: 'bitcoin' }) })).json.code).toBe('validation_error');
    expect((await h.api('POST', '/v1/me/renew', { token: u.token, headers: idem(), body: { method: 'p24' } })).json.code).toBe('method_not_available');
    const ok = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: cbody({ method: 'blik' }) });
    expect(ok.json.payment).toMatchObject({ method: 'blik', billingMode: 'manual_renewal', blikMode: 'manual_renewal' });
  });
  it('webhook payment_intent.succeeded z metodą p24 (manual_renewal) aktywuje subskrypcję i zapisuje payments.method=p24; renew przez p24 działa i nie jest recurring', async () => {
    h = await createHarness();
    const o = await placeOrder(h, { method: 'p24', planId: 'standard-month-pln' });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_p24_1', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', method: 'p24' }), { created: h.clock.now() }));
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    const pay = (await h.ctx.db.query(`SELECT method, status FROM payments WHERE provider_payment_id='pi_p24_1'`)).rows[0];
    expect(pay).toMatchObject({ method: 'p24' });
    const sub = await subRow(h, o.subscriptionId);
    expect(sub.payment_method).toBe('p24');
    const ren = await h.api('POST', '/v1/me/renew', { token: o.token, headers: idem(), body: { method: 'p24' } });
    expect(ren.status).toBe(201);
    expect(ren.json.payment).toMatchObject({ method: 'p24', billingMode: 'manual_renewal' });
  });
  it('sepa_debit recurring: invoice.paid aktywuje subskrypcję (wzorzec jak card); payments.method=sepa_debit', async () => {
    h = await createHarness();
    const o = await placeOrder(h, { method: 'sepa_debit', planId: 'standard-month-eur' });
    await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}` });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect((await subRow(h, o.subscriptionId)).payment_method).toBe('sepa_debit');
  });
  it('paypal: domyślnie recurring (do weryfikacji na Stripe test); PAYMENT_METHODS=paypal:manual_renewal => manual_renewal', async () => {
    h = await createHarness({ env: { PAYPAL_ENABLED: 'true' } });
    const ok = await h.api('POST', '/v1/checkout', { token: (await h.signup()).token, headers: idem(), body: cbody({ method: 'paypal' }) });
    expect(ok.json.payment).toMatchObject({ method: 'paypal', billingMode: 'recurring' });
    await h.close();
    h = await createHarness({ env: { PAYMENT_METHODS: 'card,paypal:manual_renewal' } });
    const man = await h.api('POST', '/v1/checkout', { token: (await h.signup()).token, headers: idem(), body: cbody({ method: 'paypal' }) });
    expect(man.json.payment).toMatchObject({ method: 'paypal', billingMode: 'manual_renewal' });
  });
});

describe('spójność enumu method: ports = zod = openapi = baza', () => {
  it('PAYMENT_METHODS (ports) == zod checkout/renew == openapi (CheckoutRequest, renew, Problem.method, PaymentInfo, PaymentMethodInfo); brak CHECK w bazie na method', async () => {
    h = await createHarness();
    const all = [...PAYMENT_METHODS];
    expect(all).toEqual(['card', 'blik', 'paypal', 'p24', 'sepa_debit']);
    for (const m of all) {
      expect(zCheckout.safeParse(cbody({ method: m })).success, m).toBe(true);
      expect(renewBody.safeParse({ method: m }).success, m).toBe(true);
    }
    const sc = spec.components.schemas;
    expect(sc.CheckoutRequest.properties.method.enum).toEqual(all);
    expect(spec.paths['/v1/me/renew'].post.requestBody.content['application/json'].schema.properties.method.enum).toEqual(all);
    expect(sc.Problem.properties.method.enum).toEqual(all);
    expect(sc.PaymentInfo.properties.method.enum).toEqual([...all, 'none']);
    expect(sc.PaymentMethodInfo.properties.method.enum).toEqual(all);
    expect(sc.PaymentMethodInfo.required.sort()).toEqual(['currencies', 'manualRenewal', 'method', 'recurring']);
    const checks = (await h.ctx.db.query(`SELECT conname FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE c.contype='c' AND t.relname IN ('subscriptions','payments') AND pg_get_constraintdef(c.oid) ILIKE '%method%'`)).rows;
    expect(checks).toEqual([]);
    const op = spec.paths['/v1/payment-methods'].get;
    expect(op.security ?? []).toEqual([]);
    expect(Object.keys(op.responses)).toEqual(expect.arrayContaining(['200', '422']));
    expect(op.parameters.some((p: any) => p.name === 'currency' && p.in === 'query')).toBe(true);
  });
});
