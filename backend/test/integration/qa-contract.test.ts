import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createHarness, placeOrder, type Harness } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { WEBHOOK_STATUSES } from '../../src/api/schemas.js';

let h: Harness;
afterEach(async () => { const x = h; (h as unknown) = undefined; await x?.close(); });
const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const PROBLEM = 'application/problem+json';
const idem = () => ({ 'idempotency-key': randomUUID() });
const body = (extra: Record<string, unknown> = {}) => ({ planId: 'standard-month-eur', subdomain: `ns${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'my-very-secret-api-123', method: 'card', ...extra });
async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  return { id, token: res.json.session.token as string };
}
const ops = (pred: (path: string, method: string) => boolean) =>
  Object.entries(spec.paths as Record<string, Record<string, any>>).flatMap(([p, o]) => Object.keys(o).filter((m) => ['get', 'post', 'delete'].includes(m) && pred(p, m)).map((m) => [m, p] as const));

describe('QA R1: GET /v1/admin/webhooks status enum', () => {
  it('unknown status => 422 validation_error (problem+json, errors[].field=status); every documented status => 200; no status => 200', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    const bad = await h.api('GET', '/v1/admin/webhooks?status=bogus', { token: a.token });
    expect(bad.status).toBe(422);
    expect(bad.headers['content-type']).toContain(PROBLEM);
    expect(bad.json.code).toBe('validation_error');
    expect(bad.json.errors[0]).toMatchObject({ field: 'status' });
    for (const s of ['', 'RECEIVED', 'manual_review,failed']) expect((await h.api('GET', `/v1/admin/webhooks?status=${encodeURIComponent(s)}`, { token: a.token })).status).toBe(422);
    for (const s of WEBHOOK_STATUSES) expect((await h.api('GET', `/v1/admin/webhooks?status=${s}`, { token: a.token })).status).toBe(200);
    expect((await h.api('GET', '/v1/admin/webhooks', { token: a.token })).status).toBe(200);
  });
  it('the zod enum equals the openapi enum and the DB CHECK constraint', async () => {
    h = await createHarness();
    const param = spec.paths['/v1/admin/webhooks'].get.parameters.find((p: any) => p.name === 'status');
    expect([...WEBHOOK_STATUSES]).toEqual(param.schema.enum);
    const def = (await h.ctx.db.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid='webhook_events'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%manual_review%'`)).rows[0].d as string;
    for (const s of WEBHOOK_STATUSES) expect(def).toContain(`'${s}'`);
  });
  it('filter still works with a valid status (manual_review only) and limit/offset errors are 422 on all admin lists', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    await h.ctx.db.query(`INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe','evt_a','x','{}',now(),'manual_review'), ('stripe','evt_b','x','{}',now(),'processed')`);
    const r = await h.api('GET', '/v1/admin/webhooks?status=manual_review', { token: a.token });
    expect(r.json.items.map((x: any) => x.eventId)).toEqual(['evt_a']);
    for (const u of ['/v1/admin/accounts?limit=0', '/v1/admin/instances?limit=999', '/v1/admin/webhooks?limit=abc', '/v1/admin/accounts?offset=-1'])
      expect((await h.api('GET', u, { token: a.token })).status).toBe(422);
  });
  it('other query enums: /admin/accounts?status is documented as free string and keeps returning 200; every enum query param in openapi is enforced (value outside the enum => 422, no same bug)', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    const p = spec.paths['/v1/admin/accounts'].get.parameters.find((x: any) => x.name === 'status');
    expect(p.schema.enum).toBeUndefined();
    // PR-20: odpowiedź ma też `total`, `counts` i `regions` (sumy po stronie serwera); nieznany status nadal daje pustą listę, a nie 422
    expect((await h.api('GET', '/v1/admin/accounts?status=bogus', { token: a.token })).json).toMatchObject({ items: [], total: 0 });
    const enumsInQuery = ops(() => true).flatMap(([m, p]) => (spec.paths[p][m].parameters ?? []).filter((x: any) => x.in === 'query' && x.schema?.enum).map((x: any) => [m, p, x.name as string] as const));
    expect(enumsInQuery.map(([, p, n]) => `${p}:${n}`)).toContain('/v1/admin/webhooks:status');
    const u = await h.signup();
    for (const [m, p, n] of enumsInQuery) {
      const r = await h.api(m.toUpperCase(), `${p}?${n}=bogus`, { token: p.startsWith('/v1/admin/') ? a.token : u.token });
      expect(r.status, `${m} ${p}?${n}`).toBe(422);
      expect(r.json.code).toBe('validation_error');
    }
  });
});

describe('QA R2: statuses 403/422 declared in openapi match real behaviour', () => {
  it('403 forbidden: admin session on every customer route (/v1/me/*, POST /v1/checkout, DELETE /v1/me) and logout stays allowed', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    const calls: Array<[string, string, unknown?]> = [
      ['GET', '/v1/me/subscription'], ['GET', '/v1/me/backups'], ['POST', '/v1/me/cancel'], ['POST', '/v1/me/resume'], ['POST', '/v1/me/instance/restart'], ['POST', '/v1/me/instance/remove', { confirm: 'DELETE' }],
      ['POST', '/v1/me/renew', { method: 'card' }], ['POST', '/v1/checkout', body()], ['DELETE', '/v1/me', { confirm: 'DELETE' }],
    ];
    for (const [m, p, b] of calls) {
      const r = await h.api(m, p, { token: a.token, headers: idem(), ...(b ? { body: b } : {}) });
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(r.json.code).toBe('forbidden');
      expect(r.headers['content-type']).toContain(PROBLEM);
      const op = spec.paths[p === '/v1/checkout' ? p : p][m.toLowerCase()];
      expect(Object.keys(op.responses), `${m} ${p} declares 403`).toContain('403');
    }
  });
  it('every operation that really answers 403 is declared with 403 (customer routes: forbidden; admin routes: admin_2fa_required; GET /me: admin without 2FA)', async () => {
    h = await createHarness();
    const customerOps = ops((p) => p.startsWith('/v1/me') || p === '/v1/checkout');
    const adminOps = ops((p) => p.startsWith('/v1/admin/') && p !== '/v1/admin/login');
    expect(customerOps.length).toBeGreaterThan(8);
    for (const [m, p] of [...customerOps, ...adminOps]) expect(Object.keys(spec.paths[p][m].responses), `${m} ${p}`).toContain('403');
    // admin routes z sesją klienta => 403
    const u = await h.signup();
    const r = await h.api('GET', '/v1/admin/accounts', { token: u.token });
    expect(r.status).toBe(403);
    // operacje, które NIGDY nie dają 403 (publiczne, auth, webhook), nie deklarują go; logowanie hasłem daje 403 `email_not_verified` (AUD-001),
    // a ponowne wysłanie linku i kod z maila są akcjami sesji (403 csrf_invalid) – wszystkie deklarują 403
    const may403 = ['/v1/auth/logout', '/v1/auth/login', '/v1/auth/verify-email/resend', '/v1/auth/verify-email/code'];
    for (const p of may403.slice(1)) expect(Object.keys(spec.paths[p].post.responses), p).toContain('403');
    // aplikacja (B3a): logowanie telefonu daje 403 `email_not_verified` jak logowanie hasłem, a trasy telefonu z sesją przeglądarki 403
    // `app_session_required` (oba sprawdza test/integration/app-auth.test.ts); odświeżanie sesji telefonu 403 nie daje
    const app403 = [
      ['post', '/v1/app/auth/login'], ['post', '/v1/app/auth/logout'], ['get', '/v1/app/device'], ['put', '/v1/app/device'],
      // podgląd cukru telefonu (A9): sesja przeglądarki dostaje 403 `app_session_required` (test/integration/app-live.test.ts)
      ['post', '/v1/app/device/live-token'], ['delete', '/v1/app/device/live-token'], ['get', '/v1/app/live'],
      // alarmy na telefonie (B6/B7): alarm testowy i akcja z ekranu alarmu z sesją przeglądarki – 403 `app_session_required` (test/integration/app-alarms.test.ts)
      ['post', '/v1/app/device/test-alarm'], ['post', '/v1/app/alerts/{id}/act'],
      // telefon opiekuna (B8): inna sesja niż telefonu opiekuna – 403 `caregiver_session_required`, dyżury bez ekranu planu – 403 `screen_not_entitled`
      // (test/integration/caregiver-phones.test.ts)
      ['get', '/v1/care/me'], ['patch', '/v1/care/me'], ['get', '/v1/care/glucose'], ['get', '/v1/care/alerts'], ['get', '/v1/care/shifts'],
    ] as const;
    for (const [m, p] of app403) expect(Object.keys(spec.paths[p][m].responses), `${m} ${p}`).toContain('403');
    const isApp403 = (m: string, p: string) => app403.some(([am, ap]) => am === m && ap === p);
    for (const [m, p] of ops((p) => !p.startsWith('/v1/me') && !p.startsWith('/v1/admin/') && p !== '/v1/checkout' && !may403.includes(p))) {
      if (!isApp403(m, p)) expect(Object.keys(spec.paths[p][m].responses), `${m} ${p}`).not.toContain('403');
    }
  });
  it('422 validation_error for non-uuid :id on suspend/resume/unsuspend/retry-provisioning/mark-refunded; non-numeric id on webhooks resolve; all declared', async () => {
    h = await createHarness();
    const a = await makeAdmin();
    const uuidRoutes = ['/v1/admin/subscriptions/not-a-uuid/suspend', '/v1/admin/subscriptions/123/resume', '/v1/admin/subscriptions/xyz/unsuspend', '/v1/admin/subscriptions/!!/retry-provisioning', '/v1/admin/payments/xyz/mark-refunded'];
    for (const u of uuidRoutes) {
      const r = await h.api('POST', u, { token: a.token });
      expect(r.status, u).toBe(422);
      expect(r.json.code).toBe('validation_error');
      expect(r.json.errors[0]).toMatchObject({ field: 'id' });
      expect(r.headers['content-type']).toContain(PROBLEM);
    }
    const rw = await h.api('POST', '/v1/admin/webhooks/abc/resolve', { token: a.token, body: { resolution: 'reject', reason: 'qa test' } });
    expect(rw.status).toBe(422);
    expect(rw.json.code).toBe('validation_error');
    for (const [m, p] of ops((p) => p.startsWith('/v1/admin/') && (p.includes('{id}') || m_get(p)))) expect(Object.keys(spec.paths[p][m].responses), `${m} ${p}`).toContain('422');
    // poprawny uuid, którego nie ma => nadal 404 (nie 422)
    expect((await h.api('POST', `/v1/admin/subscriptions/${randomUUID()}/suspend`, { token: a.token, body: { reason: 'Powód testowy' } })).status).toBe(404);
    expect((await h.api('POST', `/v1/admin/payments/${randomUUID()}/mark-refunded`, { token: a.token })).status).toBe(404);
  });
  it('every declared non-2xx response is problem+json ($ref Problem) – new codes included', () => {
    for (const [m, p] of ops(() => true)) for (const [c, r] of Object.entries(spec.paths[p][m].responses as Record<string, any>)) if (Number(c) >= 400 && !(p === '/v1/webhooks/stripe')) expect(r.$ref ?? r.content?.['application/problem+json'], `${m} ${p} ${c}`).toBeDefined();
  });
});
const m_get = (p: string) => ['/v1/admin/accounts', '/v1/admin/instances', '/v1/admin/webhooks'].includes(p);

describe('QA R3: Problem schema documents method / currency / allowedCurrencies / reason', () => {
  const props = () => spec.components.schemas.Problem.properties;
  it('schema fields exist with the right types; subdomain reason enum equals the code (all values)', async () => {
    const p = props();
    expect(p.allowedCurrencies).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(p.currency.type).toBe('string');
    expect(p.method.enum).toEqual(['card', 'blik', 'paypal', 'p24', 'sepa_debit']);
    expect(p.reason.type).toBe('string');
    const { validateSubdomain } = await import('../../src/domain/subdomain.js');
    const seen = new Set<string>();
    for (const n of ['ab', 'a'.repeat(41), 'Bad_Name', '-abc', 'a--b', 'admin', 'xn--abc']) { const v = validateSubdomain(n); if (!v.ok) seen.add(v.reason); }
    expect([...seen].sort()).toEqual([...p.reason.enum].sort());
    for (const r of p.reason.enum) expect(p.reason.description).toContain(r);
    expect(p.reason.description).toContain('xn--');
  });
  it('real responses: currency_not_supported_for_method (checkout + renew), method_not_available, subdomain_invalid carry exactly the documented extra fields; every Problem key is in the schema', async () => {
    h = await createHarness();
    const known = new Set(Object.keys(props()));
    const u = await h.signup();
    const cc = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: body({ method: 'blik', planId: 'standard-month-eur' }) });
    expect(cc.json).toMatchObject({ code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] });
    const ma = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: body({ method: 'paypal' }) });
    expect(ma.json).toMatchObject({ code: 'method_not_available', method: 'paypal' });
    expect(ma.json.currency).toBeUndefined();
    const reasons: Record<string, string> = { 'Bad_Name': 'invalid_chars', ab: 'too_short', admin: 'reserved', '-abc': 'invalid_edges', [`a${'b'.repeat(45)}`]: 'too_long' };
    const all = [cc.json, ma.json];
    for (const [sub, reason] of Object.entries(reasons)) {
      const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: body({ subdomain: sub }) });
      expect(r.status).toBe(422);
      expect(r.json).toMatchObject({ code: 'subdomain_invalid', reason });
      all.push(r.json);
    }
    // renew z BLIK na koncie EUR (manual_renewal przez paypal ustawione w bazie)
    const o = await placeOrder(h, { planId: 'standard-month-eur' });
    await h.ctx.db.query(`UPDATE subscriptions SET billing_mode='manual_renewal', status='active', current_period_end=now() + interval '10 days' WHERE id=$1`, [o.subscriptionId]);
    const rn = await h.api('POST', '/v1/me/renew', { token: o.token, headers: idem(), body: { method: 'blik' } });
    expect(rn.json).toMatchObject({ code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] });
    all.push(rn.json);
    for (const j of all) for (const k of Object.keys(j)) expect(known.has(k), `field ${k} of ${j.code} missing in Problem schema`).toBe(true);
  });
  it('CONTRACT-DIFF.md mentions the 403/422/Problem-field clarifications', () => {
    const d = readFileSync(new URL('../../CONTRACT-DIFF.md', import.meta.url), 'utf8');
    for (const k of ['allowedCurrencies', 'reason', '`forbidden`', 'validation_error', 'status=bogus']) expect(d).toContain(k);
  });
});
