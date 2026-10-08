import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, payRecurring, placeOrder, subRow, instRow, StripeFixtures, stripeEvent, type Harness } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { purgeExpiredIdempotencyKeys, withIdempotency } from '../../src/services/idempotency.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);
const PROBLEM = 'application/problem+json';

describe('tenant isolation: customer A can never read or touch B', () => {
  it('every /v1/me* endpoint returns only the caller’s data; no id in URL/body can redirect it', async () => {
    const a = await placeOrder(h, { subdomain: 'tenant-a', email: 'a@example.test' });
    const b = await placeOrder(h, { subdomain: 'tenant-b', email: 'b@example.test' });
    await payRecurring(h, a); await payRecurring(h, b);
    await h.queue.drain();
    for (const [o, other] of [[a, b], [b, a]] as const) {
      const me = await h.api('GET', '/v1/me', { token: o.token });
      expect(me.json.id).toBe(o.accountId);
      expect(me.json.email).toBe(o.email);
      expect(me.json.instance.id).toBe(o.instanceId);
      expect(me.json.instance.subdomain).toBe(o.subdomain);
      const blob = JSON.stringify([me.json, (await h.api('GET', '/v1/me/subscription', { token: o.token })).json, (await h.api('GET', '/v1/me/backups', { token: o.token })).json]);
      expect(blob).not.toContain(other.accountId);
      expect(blob).not.toContain(other.subdomain);
      expect(blob).not.toContain(other.subscriptionId);
      expect(blob).not.toContain(other.instanceId);
      expect(blob).not.toContain(other.email);
    }
  });
  it('backups of B are invisible to A even though rows share tables', async () => {
    const a = await placeOrder(h, { subdomain: 'iso-a' }); const b = await placeOrder(h, { subdomain: 'iso-b' });
    await payRecurring(h, a); await payRecurring(h, b); await h.queue.drain();
    await h.ctx.db.query(`INSERT INTO backups(instance_id, account_id, object_key, size_bytes, sha256, created_at) VALUES ($1,$2,'backups/b/1',111,'h',$3),($4,$5,'backups/a/1',222,'h',$3)`, [b.instanceId, b.accountId, h.clock.now(), a.instanceId, a.accountId]);
    const ra = (await h.api('GET', '/v1/me/backups', { token: a.token })).json;
    expect(ra.items).toHaveLength(1);
    expect(ra.items[0].sizeBytes).toBe(222);
    expect(JSON.stringify(ra)).not.toContain('backups/'); // klucze obiektów nie wyciekają
  });
  it('A’s restart / cancel / delete only ever affect A', async () => {
    const a = await placeOrder(h, { subdomain: 'act-a' }); const b = await placeOrder(h, { subdomain: 'act-b' });
    await payRecurring(h, a, { providerSubId: 'sub_a' }); await payRecurring(h, b, { providerSubId: 'sub_b' }); await h.queue.drain();
    const restartsBefore = h.queue.processed;
    expect((await h.api('POST', '/v1/me/instance/restart', { token: a.token, body: undefined })).status).toBe(202);
    await h.api('POST', '/v1/me/cancel', { token: a.token });
    expect((await subRow(h, a.subscriptionId)).cancel_at_period_end).toBe(true);
    expect((await subRow(h, b.subscriptionId)).cancel_at_period_end).toBe(false);
    expect(h.payments.cancelled.map((c) => c.providerSubId)).toEqual(['sub_a']);
    await h.api('DELETE', '/v1/me', { token: a.token, body: { confirm: 'DELETE' } });
    expect((await subRow(h, a.subscriptionId)).status).toBe('scheduled_deletion');
    expect((await subRow(h, b.subscriptionId)).status).toBe('active');
    expect((await instRow(h, b.instanceId)).status).toBe('running');
    void restartsBefore;
  });
  it('IDs in the query/body are ignored: /v1/me?accountId=B and body accountId are rejected or ignored', async () => {
    const a = await placeOrder(h, { subdomain: 'ign-a' }); const b = await placeOrder(h, { subdomain: 'ign-b' });
    const r = await h.api('GET', `/v1/me?accountId=${b.accountId}`, { token: a.token });
    expect(r.json.id).toBe(a.accountId);
    const c = await h.api('POST', '/v1/checkout', { token: (await h.signup()).token, headers: { 'idempotency-key': 'iso-1234-abcd' }, body: { planId: 'standard-month-eur', subdomain: 'sneaky', apiSecret: 'sneaky-secret-1234', accountId: b.accountId } });
    expect(c.status).toBe(422); // .strict(): obcych pól nie ma jak przemycić
  });
  it('the customer API never exposes secrets (API_SECRET, mongo password, hashes, object keys)', async () => {
    const a = await placeOrder(h, { subdomain: 'nosecret' });
    await payRecurring(h, a); await h.queue.drain();
    const all = JSON.stringify([(await h.api('GET', '/v1/me', { token: a.token })).json, (await h.api('GET', '/v1/me/subscription', { token: a.token })).json]);
    for (const needle of ['my-very-secret-api-123', 'api_secret', 'mongo_password', 'password_hash', 'v1:', 'provider_sub_id', 'sub_fake']) expect(all).not.toContain(needle);
  });
  it('customer token cannot reach admin API; customer without auth gets 401 problem+json', async () => {
    const u = await h.signup();
    const r = await h.api('GET', '/v1/admin/accounts', { token: u.token });
    expect(r.status).toBe(403);
    expect(r.headers['content-type']).toContain(PROBLEM);
    const r2 = await h.api('GET', '/v1/me');
    expect(r2.status).toBe(401);
    expect(r2.json).toMatchObject({ status: 401, code: 'unauthorized' });
    expect((await h.api('GET', '/v1/me', { token: 'garbage.token.value' })).status).toBe(401);
  });
  it('DB-level: encrypted secrets are bound to their row (copying ciphertext to another instance does not decrypt)', async () => {
    const a = await placeOrder(h, { subdomain: 'aad-a' }); const b = await placeOrder(h, { subdomain: 'aad-b' });
    const ra = (await h.ctx.db.query('SELECT api_secret_enc FROM instances WHERE id=$1', [a.instanceId])).rows[0];
    expect(() => h.ctx.secretBox.decrypt(ra.api_secret_enc, `instances.api_secret:${b.instanceId}`)).toThrow();
    expect(h.ctx.secretBox.decrypt(ra.api_secret_enc, `instances.api_secret:${a.instanceId}`)).toBe('my-very-secret-api-123');
  });
});

describe('suspended does not delete / delete not before delete_after (API level)', () => {
  it('there is no customer or admin action that reaches `deleted` directly', async () => {
    const o = await placeOrder(h);
    await payRecurring(h, o); await h.queue.drain();
    const admin = await makeAdmin();
    await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    const tok = await h.tokenFor(o.accountId);
    await h.api('POST', '/v1/me/cancel', { token: tok });
    await h.api('POST', '/v1/me/instance/restart', { token: tok });
    await h.api('POST', '/v1/me/resume', { token: tok });
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    const view = (await h.api('GET', '/v1/me/subscription', { token: tok })).json;
    expect(view.status).toBe('suspended');
    expect(view.dataRetainedUntil).toBeTruthy();
    expect(h.mongo.dropped).toHaveLength(0);
    const client = (await h.api('DELETE', '/v1/me', { token: tok, body: { confirm: 'DELETE' } })).json;
    expect(client.deleteAfter).toBeTruthy(); // nawet RODO = okno, nie natychmiast
    expect(h.mongo.dropped).toHaveLength(0);
  });
});

async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const r = await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')]);
  const id = r.rows[0].id;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const login = async (code?: string) => h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: code ?? totpCode(secret, h.clock.now()) } });
  const res = await login();
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, email, secret, token: res.json.session.token as string, login };
}

describe('admin: 2FA required', () => {
  it('wrong / missing TOTP is refused; right TOTP works; same code cannot be replayed; password-only customer login for admin is refused', async () => {
    const secret = generateTotpSecret();
    const email = 'root@example.test';
    const r = await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')]);
    await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [r.rows[0].id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${r.rows[0].id}`)]);
    const body = (totp: string) => ({ email, password: 'admin-password-123', totp });
    expect((await h.api('POST', '/v1/admin/login', { body: body('000000') })).status).toBe(401);
    expect((await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123' } })).status).toBe(422);
    expect((await h.api('POST', '/v1/admin/login', { body: { email, password: 'bad-password-xx', totp: totpCode(secret, h.clock.now()) } })).status).toBe(401);
    const code = totpCode(secret, h.clock.now());
    const ok = await h.api('POST', '/v1/admin/login', { body: body(code) });
    expect(ok.status).toBe(200);
    expect((await h.api('POST', '/v1/admin/login', { body: body(code) })).status).toBe(401); // replay
    expect((await h.api('POST', '/v1/auth/login', { body: { email, password: 'admin-password-123' } })).status).toBe(401); // bez 2FA nie wejdzie zwykłym loginem
    expect((await h.api('GET', '/v1/admin/accounts', { token: ok.json.session.token })).status).toBe(200);
  });
  it('an admin JWT minted without the otp claim (password-only session) is rejected by admin routes', async () => {
    const a = await makeAdmin();
    const { issueToken } = await import('../../src/services/auth.js');
    const row = (await h.ctx.db.query('SELECT id, role, token_version FROM accounts WHERE id=$1', [a.id])).rows[0];
    const weak = issueToken(h.ctx, row, false).token;
    const r = await h.api('GET', '/v1/admin/accounts', { token: weak });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('admin_2fa_required');
  });
  it('admin lists accounts/instances/webhooks without any secrets; suspend/resume/retry work and are audited', async () => {
    const o = await placeOrder(h, { subdomain: 'admin-view' });
    await payRecurring(h, o); await h.queue.drain();
    const a = await makeAdmin();
    const accs = await h.api('GET', '/v1/admin/accounts', { token: a.token });
    expect(accs.json.items.find((x: any) => x.id === o.accountId).subscription.clientStatus).toBe('active');
    const insts = await h.api('GET', '/v1/admin/instances', { token: a.token });
    expect(insts.json.capacity.total).toBe(5);
    const blob = JSON.stringify([accs.json, insts.json, (await h.api('GET', '/v1/admin/webhooks', { token: a.token })).json]);
    for (const needle of ['my-very-secret-api-123', 'api_secret', 'password_hash', 'mongo_password']) expect(blob).not.toContain(needle);
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: a.token, body: { reason: 'Powód testowy' } })).json.status).toBe('suspended');
    await h.queue.drain();
    expect((await instRow(h, o.instanceId)).status).toBe('stopped');
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/resume`, { token: a.token, body: { reason: 'Powód testowy' } })).json.status).toBe('active');
    await h.queue.drain();
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/retry-provisioning`, { token: a.token })).status).toBe(409);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE actor_type='admin' AND action LIKE 'subscription.%'`)).toBe(2);
  });
});

describe('RFC 7807 errors', () => {
  it.each([
    ['validation', () => h.api('POST', '/v1/signup', { body: { email: 'nope' } }), 422, 'validation_error'],
    ['not found route', () => h.api('GET', '/v1/nope'), 404, 'not_found'],
    ['bad json', () => h.app.inject({ method: 'POST', url: '/v1/signup', headers: { 'content-type': 'application/json' }, payload: '{bad' }).then((r) => ({ status: r.statusCode, json: JSON.parse(r.body), headers: r.headers })), 400, 'bad_request'],
    ['unauthorized', () => h.api('GET', '/v1/me/backups'), 401, 'unauthorized'],
  ])('%s -> problem+json', async (_n, call, status, code) => {
    const r: any = await call();
    expect(r.status).toBe(status);
    expect(r.headers['content-type']).toContain(PROBLEM);
    expect(r.json).toMatchObject({ status, code });
    expect(r.json.type).toMatch(/^https:\/\//);
    expect(r.json.title).toBeTruthy();
    expect(r.json.instance).toBeTruthy();
  });
  it('validation problem lists field errors; no stack traces or SQL in any error body', async () => {
    const r = await h.api('POST', '/v1/signup', { body: { email: 'nope', consents: { terms: false } } });
    expect(r.json.errors.some((e: any) => e.field === 'email')).toBe(true);
    expect(JSON.stringify(r.json)).not.toMatch(/at .*\.ts|SELECT |pg_/);
  });
  it('signup requires all consents (terms, privacy, health data) and rejects duplicates with 409', async () => {
    const good = { email: 'dup@example.test', password: 'correct horse battery', consents: { terms: true, privacy: true, healthData: true } };
    expect((await h.api('POST', '/v1/signup', { body: { ...good, consents: { terms: true, privacy: true } } })).status).toBe(422);
    expect((await h.api('POST', '/v1/signup', { body: good })).status).toBe(201);
    // 409 dla adresu POTWIERDZONEGO; niepotwierdzony przejmuje nowa rejestracja (AUD-001, email-verification-password.test.ts)
    await h.confirmEmail('dup@example.test');
    const dup = await h.api('POST', '/v1/signup', { body: { ...good, email: 'DUP@example.test' } });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('email_in_use');
    const acc = (await h.ctx.db.query(`SELECT consents FROM accounts WHERE email='dup@example.test'`)).rows[0];
    expect(acc.consents).toMatchObject({ terms: true, healthData: true, termsVersion: 'beta-1' });
    expect(acc.consents.acceptedAt).toBe(h.clock.now().toISOString());
  });
});

describe('Idempotency-Key on payment operations and provisioning', () => {
  const body = (sub: string) => ({ planId: 'standard-month-eur', subdomain: sub, apiSecret: 'idem-secret-123456', method: 'card' });
  it('POST /v1/checkout requires the header (400 problem)', async () => {
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, body: body('needkey') });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('idempotency_key_required');
  });
  it('replay with the same key returns the SAME result and does not create a second subscription/instance/session', async () => {
    const u = await h.signup();
    const key = 'idem-key-0001-aaaa';
    const r1 = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body: body('idem-one') });
    const r2 = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body: body('idem-one') });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r2.json).toEqual(r1.json);
    expect(r2.headers['idempotent-replayed']).toBe('true');
    expect(h.payments.checkouts).toHaveLength(1);
    expect(await n('SELECT count(*)::int AS n FROM subscriptions')).toBe(1);
    expect(await n('SELECT count(*)::int AS n FROM instances')).toBe(1);
  });
  it('same key + different body -> 422; parallel duplicates -> one executes (the rest 409 in_progress or replay)', async () => {
    const u = await h.signup();
    const key = 'idem-key-0002-bbbb';
    const rs = await Promise.all(Array.from({ length: 6 }, () => h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body: body('idem-par') })));
    expect(rs.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
    expect(rs.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(rs.filter((r) => r.status === 409).every((r) => r.json.code === 'idempotency_in_progress')).toBe(true);
    expect(await n('SELECT count(*)::int AS n FROM subscriptions')).toBe(1);
    expect(h.payments.checkouts).toHaveLength(1);
    const diff = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body: body('idem-other') });
    expect(diff.status).toBe(422);
    expect(diff.json.code).toBe('idempotency_key_reuse');
  });
  it('keys are scoped per account: another customer using the same key string is independent', async () => {
    const a = await h.signup(); const b = await h.signup();
    const key = 'shared-key-string-1';
    const ra = await h.api('POST', '/v1/checkout', { token: a.token, headers: { 'idempotency-key': key }, body: body('scope-a') });
    const rb = await h.api('POST', '/v1/checkout', { token: b.token, headers: { 'idempotency-key': key }, body: body('scope-b') });
    expect(ra.status).toBe(201); expect(rb.status).toBe(201);
    expect(rb.json.subscriptionId).not.toBe(ra.json.subscriptionId);
  });
  it('failed operation releases the key so the client can retry with it', async () => {
    const u = await h.signup();
    const key = 'idem-key-0003-cccc';
    const bad = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body: { ...body('admin'), subdomain: 'admin' } });
    expect(bad.status).toBe(422);
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body: body('idem-retry') });
    expect(r.status).toBe(201);
  });
  it('malformed key is rejected', async () => {
    const u = await h.signup();
    expect((await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'short' }, body: body('badkey') })).status).toBe(400);
  });
  it('re-checkout while still pending_payment updates the order instead of duplicating; once paid, the next checkout is a separate subscription (limit: multi-instance.test)', async () => {
    const o = await placeOrder(h, { subdomain: 'first-try' });
    const again = await h.api('POST', '/v1/checkout', { token: o.token, headers: { 'idempotency-key': randomUUID() }, body: { ...body('second-try'), method: 'blik', planId: 'standard-month-pln' } });
    expect(again.status).toBe(201);
    expect(again.json.subscriptionId).toBe(o.subscriptionId);
    expect(await n('SELECT count(*)::int AS n FROM instances')).toBe(1);
    expect((await instRow(h, o.instanceId)).subdomain).toBe('second-try');
    // zamówienie BLIK jednorazowo płaci payment_intent.succeeded (faktura cykliczna na subskrypcji płaconej ręcznie to manual_review, AUD-057)
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_second_try', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    const third = await h.api('POST', '/v1/checkout', { token: o.token, headers: { 'idempotency-key': randomUUID() }, body: body('third-try') });
    expect(third.status).toBe(201);
    expect(third.json.subscriptionId).not.toBe(o.subscriptionId);
    expect(await n('SELECT count(*)::int AS n FROM instances')).toBe(2);
    expect((await instRow(h, o.instanceId)).subdomain).toBe('second-try');
  });
  it('POST /v1/me/renew is idempotent too and only for manual_renewal', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_r0', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    const key = 'renew-key-000001';
    const r1 = await h.api('POST', '/v1/me/renew', { token: o.token, headers: { 'idempotency-key': key }, body: { method: 'blik' } });
    const r2 = await h.api('POST', '/v1/me/renew', { token: o.token, headers: { 'idempotency-key': key }, body: { method: 'blik' } });
    expect(r1.status).toBe(201);
    expect(r2.json).toEqual(r1.json);
    expect(r1.json.payment).toMatchObject({ method: 'blik', billingMode: 'manual_renewal', blikMode: 'manual_renewal', amountMinor: 1499, currency: 'PLN' });
    expect(h.payments.checkouts.filter((c) => c.kind === 'renewal')).toHaveLength(1);
    const rec = await placeOrder(h, { method: 'card' });
    const bad = await h.api('POST', '/v1/me/renew', { token: rec.token, headers: { 'idempotency-key': 'renew-key-000002' }, body: { method: 'card' } });
    expect(bad.status).toBe(409);
  });
  it('instance restart accepts an Idempotency-Key and replays', async () => {
    const o = await placeOrder(h); await payRecurring(h, o); await h.queue.drain();
    const k = 'restart-key-000001';
    const a = await h.api('POST', '/v1/me/instance/restart', { token: o.token, headers: { 'idempotency-key': k } });
    const b = await h.api('POST', '/v1/me/instance/restart', { token: o.token, headers: { 'idempotency-key': k } });
    expect(a.status).toBe(202); expect(b.json).toEqual(a.json);
    expect(b.headers['idempotent-replayed']).toBe('true');
  });
});

describe('payment response: BLIK mode (recurring | manual_renewal)', () => {
  const co = (token: string, o: object) => h.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': randomUUID() }, body: { apiSecret: 'blik-secret-123456', ...o } });
  it('BLIK with recurring disabled -> manual_renewal (one-off payment + reminders); card -> recurring with blikMode null', async () => {
    const u = await h.signup();
    const r = await co(u.token, { planId: 'standard-month-pln', subdomain: 'blik-manual', method: 'blik' });
    expect(r.status).toBe(201);
    expect(r.json.payment).toMatchObject({ method: 'blik', billingMode: 'manual_renewal', blikMode: 'manual_renewal', currency: 'PLN', amountMinor: 1499, provider: 'stripe' });
    expect(r.json.payment.checkoutUrl).toMatch(/^https:\/\//);
    expect(h.payments.checkouts[0]).toMatchObject({ billingMode: 'manual_renewal', method: 'blik' });
    const u2 = await h.signup();
    const r2 = await co(u2.token, { planId: 'standard-month-eur', subdomain: 'card-rec', method: 'card' });
    expect(r2.json.payment).toMatchObject({ method: 'card', billingMode: 'recurring', blikMode: null });
    const sub = (await h.api('GET', '/v1/me/subscription', { token: u.token })).json;
    expect(sub).toMatchObject({ billingMode: 'manual_renewal', blikMode: 'manual_renewal', renewalRequired: false });
  });
  it('BLIK with BLIK_RECURRING_ENABLED and PLN -> recurring; BLIK in EUR is refused with 422 currency_not_supported_for_method even when recurring is enabled', async () => {
    const h2 = await createHarness({ env: { BLIK_RECURRING_ENABLED: 'true' } });
    try {
      const u = await h2.signup();
      const r = await h2.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': randomUUID() }, body: { planId: 'standard-month-pln', subdomain: 'blik-rec', apiSecret: 'blik-secret-123456', method: 'blik' } });
      expect(r.json.payment).toMatchObject({ method: 'blik', billingMode: 'recurring', blikMode: 'recurring' });
      const u2 = await h2.signup();
      const r2 = await h2.api('POST', '/v1/checkout', { token: u2.token, headers: { 'idempotency-key': randomUUID() }, body: { planId: 'standard-month-eur', subdomain: 'blik-eur', apiSecret: 'blik-secret-123456', method: 'blik' } });
      expect(r2.status).toBe(422);
      expect(r2.json).toMatchObject({ code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] });
    } finally { await h2.close(); }
  });
  it('subscription view for manual_renewal shows renewalRequired and null nextBillingAt', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_v', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    const v = (await h.api('GET', '/v1/me/subscription', { token: o.token })).json;
    expect(v).toMatchObject({ status: 'active', billingMode: 'manual_renewal', renewalRequired: true, nextBillingAt: null });
    expect(v.currentPeriodEnd).toBeTruthy();
  });
});

describe('public endpoints', () => {
  it('GET /v1/subdomain/:name/available: valid/free, taken, reserved, too short/long, bad chars', async () => {
    await placeOrder(h, { subdomain: 'taken-one' });
    const q = async (name: string) => (await h.api('GET', `/v1/subdomain/${encodeURIComponent(name)}/available`)).json;
    expect(await q('free-name')).toMatchObject({ available: true, name: 'free-name' });
    expect(await q('Taken-One')).toMatchObject({ available: false, reason: 'taken' });
    expect(await q('admin')).toMatchObject({ available: false, reason: 'reserved' });
    expect(await q('ab')).toMatchObject({ available: false, reason: 'too_short' });
    expect(await q('x'.repeat(50))).toMatchObject({ available: false, reason: 'too_long' });
    expect(await q('bad_name')).toMatchObject({ available: false, reason: 'invalid_chars' });
    expect(await q('-bad')).toMatchObject({ available: false, reason: 'invalid_edges' });
    expect(await q('zażółć')).toMatchObject({ available: false, reason: 'invalid_chars' });
    expect((await h.api('GET', '/v1/subdomain/a%2F..%2Fb/available')).json.available).toBe(false);
  });
  it('subdomain uniqueness is enforced by the DB even under a race (2 customers, same name)', async () => {
    const a = await h.signup(); const b = await h.signup();
    const go = (t: string) => h.api('POST', '/v1/checkout', { token: t, headers: { 'idempotency-key': randomUUID() }, body: { planId: 'standard-month-eur', subdomain: 'race-name', apiSecret: 'race-secret-123456' } });
    const rs = await Promise.all([go(a.token), go(b.token)]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(rs.find((r) => r.status === 409)!.json.code).toBe('subdomain_taken');
    expect(await n(`SELECT count(*)::int AS n FROM instances WHERE subdomain='race-name'`)).toBe(1);
  });
  it('GET /v1/status: public status and free slots; POST /v1/waitlist: 202, position, idempotent per email', async () => {
    let s = (await h.api('GET', '/v1/status')).json;
    expect(s).toMatchObject({ status: 'operational', beta: true, capacity: { total: 5, taken: 0, free: 5 } });
    const o = await placeOrder(h); await payRecurring(h, o); await h.queue.drain();
    s = (await h.api('GET', '/v1/status')).json;
    expect(s.capacity).toEqual({ total: 5, taken: 1, free: 4 });
    expect(s.instances).toEqual({ online: 1, offline: 0 });
    const w1 = await h.api('POST', '/v1/waitlist', { body: { email: 'wait@example.test', consent: true, locale: 'de' } });
    expect(w1.status).toBe(202);
    expect(w1.json.position).toBe(1);
    const w2 = await h.api('POST', '/v1/waitlist', { body: { email: 'WAIT@example.test', consent: true } });
    expect(w2.json.position).toBe(1);
    expect((await h.api('POST', '/v1/waitlist', { body: { email: 'other@example.test', consent: true } })).json.position).toBe(2);
    expect(await n('SELECT count(*)::int AS n FROM waitlist')).toBe(2);
    expect((await h.api('POST', '/v1/waitlist', { body: { email: 'x@example.test', consent: false } })).status).toBe(422);
    expect(JSON.stringify(s)).not.toContain('example.test'); // status nie ujawnia klientów
  });
  it('GET /v1/plans returns one row per module with nested prices', async () => {
    const body = (await h.api('GET', '/v1/plans')).json;
    expect(body.suggestedCurrency).toBe('EUR');
    const trial = body.items.find((x: any) => x.id === 'trial');
    expect(trial).toMatchObject({ tier: 'trial', trialDays: 14, prices: {}, sortOrder: 0, recommended: false });
    // moduły planu: dokładnie te trzy; ekrany menu (screen_*, migracja 030) są osobną, dodatkową warstwą funkcji
    const trialKeys = trial.features.map((f: any) => f.key as string);
    expect(trialKeys.filter((k: string) => !k.startsWith('screen_')).sort()).toEqual(['backups', 'export', 'support']);
    expect(trialKeys.filter((k: string) => k.startsWith('screen_'))).toHaveLength(15);
    const std = body.items.find((x: any) => x.id === 'standard');
    expect(std.prices.month.EUR.priceMinor).toBe(349);
    expect(std.prices.year.EUR.priceMinor).toBe(3490);
    expect(std.prices.month.PLN.priceMinor).toBe(1499);
    expect(std.intervals).toEqual(expect.arrayContaining(['month', 'year']));
    expect(body.items.map((x: any) => x.id)).not.toContain('plus');
  });
});

describe('auth: password, magic link, logout', () => {
  it('password login ok / wrong; magic link is single-use, expires, and does not reveal whether the account exists', async () => {
    const u = await h.signup('ml@example.test');
    expect((await h.api('POST', '/v1/auth/login', { body: { email: 'ml@example.test', password: 'correct horse battery' } })).status).toBe(200);
    expect((await h.api('POST', '/v1/auth/login', { body: { email: 'ml@example.test', password: 'wrong wrong wrong' } })).status).toBe(401);
    expect((await h.api('POST', '/v1/auth/login', { body: { email: 'nobody@example.test', password: 'wrong wrong wrong' } })).status).toBe(401);
    const known = await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ml@example.test' } });
    const unknown = await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ghost@example.test' } });
    expect(known.status).toBe(202); expect(unknown.status).toBe(202);
    expect(known.json).toEqual(unknown.json);
    const mail = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='magic_link'`)).rows;
    expect(mail).toHaveLength(1);
    const token = new URL(mail[0].payload.link.replace('/#', '')).searchParams.get('token')!;
    const v1 = await h.api('POST', '/v1/auth/magic-link/verify', { body: { token } });
    expect(v1.status).toBe(200);
    expect((await h.api('GET', '/v1/me', { token: v1.json.session.token })).json.id).toBe(u.accountId);
    expect((await h.api('POST', '/v1/auth/magic-link/verify', { body: { token } })).status).toBe(401); // jednorazowy
    await h.api('POST', '/v1/auth/magic-link', { body: { email: 'ml@example.test' } });
    const t2 = new URL((await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='magic_link' ORDER BY id DESC LIMIT 1`)).rows[0].payload.link.replace('/#', '')).searchParams.get('token')!;
    h.clock.advance(16 * 60_000);
    expect((await h.api('POST', '/v1/auth/magic-link/verify', { body: { token: t2 } })).status).toBe(401); // wygasł
    expect(await n('SELECT count(*)::int AS n FROM magic_links WHERE token_hash LIKE $1', [`${token}%`])).toBe(0); // w bazie tylko hash
  });
  it('magic link token is stored hashed (DB leak does not give logins)', async () => {
    await h.signup('hash@example.test');
    await h.api('POST', '/v1/auth/magic-link', { body: { email: 'hash@example.test' } });
    const link = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='magic_link'`)).rows[0].payload.link as string;
    const token = link.split('token=')[1];
    const row = (await h.ctx.db.query('SELECT token_hash FROM magic_links')).rows[0];
    expect(row.token_hash).not.toContain(token);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('logout revokes the token; expired JWT is refused', async () => {
    const u = await h.signup();
    expect((await h.api('POST', '/v1/auth/logout', { token: u.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(401);
    const u2 = await h.signup();
    h.clock.advance(13 * 3600_000);
    expect((await h.api('GET', '/v1/me', { token: u2.token })).status).toBe(401);
  });
  it('passwords are argon2id in DB', async () => {
    await h.signup('pw@example.test');
    const r = (await h.ctx.db.query(`SELECT password_hash FROM accounts WHERE email='pw@example.test'`)).rows[0];
    expect(r.password_hash.startsWith('$argon2id$')).toBe(true);
  });
});

describe('rate limiting', () => {
  it('auth endpoints are throttled per IP (429 problem+json), webhook endpoint is never throttled', async () => {
    const h2 = await createHarness({ env: { RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_MAX: '1000' } });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await h2.api('POST', '/v1/auth/login', { body: { email: 'x@example.test', password: 'whatever12' } })).status);
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes.slice(3).every((c) => c === 429)).toBe(true);
      const limited = await h2.api('POST', '/v1/auth/login', { body: { email: 'x@example.test', password: 'whatever12' } });
      expect(limited.headers['content-type']).toContain(PROBLEM);
      expect(limited.json.code).toBe('rate_limited');
      expect(limited.json.retryAfterSeconds).toBeGreaterThan(0);
      for (let i = 0; i < 10; i++) expect((await h2.postWebhook(stripeEvent('customer.created', {}, { created: h2.clock.now() }))).status).toBe(200);
    } finally { await h2.close(); }
  });
  it('subdomain availability endpoint is throttled to curb enumeration', async () => {
    const h2 = await createHarness({ env: { RATE_LIMIT_MAX: '1000' } });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 35; i++) codes.push((await h2.api('GET', `/v1/subdomain/probe${i}/available`)).status);
      expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
    } finally { await h2.close(); }
  });
});

describe('input validation', () => {
  it('rejects oversize bodies, unknown fields, bad API_SECRET and bad plan', async () => {
    const u = await h.signup();
    const big = await h.app.inject({ method: 'POST', url: '/v1/waitlist', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ email: 'a@b.co', consent: true, pad: 'x'.repeat(70_000) }) });
    expect(big.statusCode).toBe(413);
    const mk = (o: object) => h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': randomUUID() }, body: { planId: 'standard-month-eur', subdomain: 'valid-name', apiSecret: 'valid-secret-1234', ...o } });
    expect((await mk({ apiSecret: 'short' })).status).toBe(422);
    expect((await mk({ apiSecret: 'has space in it 123' })).status).toBe(422);
    expect((await mk({ planId: 'nope' })).status).toBe(404);
    expect((await mk({ extra: 1 })).status).toBe(422);
    expect((await mk({ settings: { units: 'furlongs' } })).status).toBe(422);
    expect((await mk({ method: 'paypal' })).status).toBe(422); // PayPal wypada
  });
});

describe('idempotency keys: abandoned in-progress keys and TTL purge', () => {
  const scope = '11111111-1111-1111-1111-111111111111';
  const opts = (key: string, body: unknown = { a: 1 }) => ({ scope, endpoint: 'test', key, body });
  const ok = (v: string) => async () => ({ status: 200, body: { v } });

  it('a key left in progress by a crashed process is taken over after idempotencyStaleSeconds, not 409 forever', async () => {
    // „padnięty” proces: klucz zapisany, operacja nigdy nie kończy się ani nie zwalnia klucza
    void withIdempotency(h.ctx, opts('crashed-key-1'), () => new Promise<never>(() => {}));
    for (let i = 0; i < 100 && (await n(`SELECT count(*)::int AS n FROM idempotency_keys WHERE key='crashed-key-1'`)) === 0; i++) await new Promise((r) => setTimeout(r, 10));

    await expect(withIdempotency(h.ctx, opts('crashed-key-1'), ok('early'))).rejects.toMatchObject({ status: 409, code: 'idempotency_in_progress' });
    h.clock.advance((h.config.idempotencyStaleSeconds + 1) * 1000);
    expect(await withIdempotency(h.ctx, opts('crashed-key-1'), ok('retried'))).toMatchObject({ status: 200, body: { v: 'retried' }, replayed: false });
    expect(await withIdempotency(h.ctx, opts('crashed-key-1'), ok('again'))).toMatchObject({ body: { v: 'retried' }, replayed: true });
    // inna treść z tym samym kluczem nadal => 422
    await expect(withIdempotency(h.ctx, opts('crashed-key-1', { a: 2 }), ok('x'))).rejects.toMatchObject({ status: 422 });
  });

  it('scheduler purge removes keys older than idempotencyTtlHours; after that the key is a fresh request', async () => {
    await withIdempotency(h.ctx, opts('ttl-key-0001'), ok('first'));
    h.clock.advance(h.config.idempotencyTtlHours * 3_600_000 - 1000);
    expect(await purgeExpiredIdempotencyKeys(h.ctx)).toBe(0);
    h.clock.advance(2000);
    expect(await purgeExpiredIdempotencyKeys(h.ctx)).toBe(1);
    expect(await withIdempotency(h.ctx, opts('ttl-key-0001'), ok('second'))).toMatchObject({ body: { v: 'second' }, replayed: false });
  });
});
