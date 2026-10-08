import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateAlerts, flushAlerts } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-001: konto z niepotwierdzonym adresem nie dostaje sesji hasłem, nie przechodzi do płatności i nie dostaje e-maili z danymi; pierwsze potwierdzenie
 * (link z maila po rejestracji albo magic link) unieważnia hasło i sesje sprzed niego – literówka w adresie ani rejestracja na cudzy adres nie dają
 * obcej osobie dostępu do konta ani danych.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const PASSWORD = 'correct horse battery';
const body = (email: string) => ({ email, password: PASSWORD, locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } });
/** rejestracja jak w kreatorze (bez potwierdzenia, które robi h.signup) */
async function register(email = `ev${randomUUID().slice(0, 8)}@example.test`) {
  const r = await h.api('POST', '/v1/signup', { body: body(email) });
  expect(r.status).toBe(201);
  return { email, accountId: r.json.accountId as string, token: r.json.session.token as string, signup: r.json };
}
const verificationMails = async (email: string) => (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE to_email=$1 AND template='email_verification' ORDER BY id`, [email])).rows.map((r) => r.payload as Record<string, unknown>);
const tokenOf = (payload: Record<string, unknown>) => new URL(String(payload.link).replace('/#/', '/')).searchParams.get('token')!;
const order = (token: string) => h.api('POST', '/v1/checkout', {
  token, headers: { 'idempotency-key': randomUUID() },
  body: { planId: 'standard-month-eur', subdomain: `ev${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' } },
});
const login = (email: string, password = PASSWORD) => h.api('POST', '/v1/auth/login', { body: { email, password } });

describe('Rejestracja: potwierdzenie adresu przed płatnością (AUD-001)', () => {
  it('signup: konto niepotwierdzone, mail z jednorazowym linkiem bez danych osoby; checkout → 409 email_not_verified', async () => {
    const u = await register();
    expect(u.signup.emailVerified).toBe(false);
    expect((await h.api('GET', '/v1/me', { token: u.token })).json).toMatchObject({ emailVerified: false });
    const mails = await verificationMails(u.email);
    expect(mails).toHaveLength(1);
    // AUD-001 (dokończenie): obok linku 6-cyfrowy kod do wpisania w kreatorze (ważny 15 min)
    expect(Object.keys(mails[0]!).sort()).toEqual(['code', 'codeExpiresInMinutes', 'expiresInHours', 'link', 'locale']);
    expect(String(mails[0]!.link)).toMatch(/\/#\/auth\/verify-email\?token=[A-Za-z0-9_-]{20,}$/);
    const r = await order(u.token);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('email_not_verified');
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1`, [u.accountId])).rows[0].n).toBe(0);
  });

  it('logowanie hasłem przed potwierdzeniem → 403 email_not_verified (złe hasło dalej 401 invalid_credentials)', async () => {
    const u = await register();
    const r = await login(u.email);
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('email_not_verified');
    expect((await login(u.email, 'wrong wrong wrong')).json.code).toBe('invalid_credentials');
  });

  it('verify-email: nowa sesja, stara 401, hasło sprzed potwierdzenia skasowane, checkout 201; link jednorazowy', async () => {
    const u = await register();
    const token = tokenOf((await verificationMails(u.email))[0]!);
    const v = await h.api('POST', '/v1/auth/verify-email', { body: { token } });
    expect(v.status).toBe(200);
    const session = v.json.session.token as string;
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(401);
    expect((await h.api('GET', '/v1/me', { token: session })).json).toMatchObject({ emailVerified: true });
    expect((await login(u.email)).json.code).toBe('invalid_credentials');
    expect((await order(session)).status).toBe(201);
    const again = await h.api('POST', '/v1/auth/verify-email', { body: { token } });
    expect(again.status).toBe(401);
    expect(again.json.code).toBe('token_used');
    expect((await h.api('POST', '/v1/auth/verify-email', { body: { token: 'x'.repeat(43) } })).json.code).toBe('invalid_token');
  });

  it('link wygasa po 48 h', async () => {
    const u = await register();
    const token = tokenOf((await verificationMails(u.email))[0]!);
    h.clock.advance(48 * 3_600_000 + 1000);
    const r = await h.api('POST', '/v1/auth/verify-email', { body: { token } });
    expect(r.status).toBe(401);
    expect(r.json.code).toBe('token_expired');
  });

  it('magic link na niepotwierdzonym koncie: potwierdza adres, kasuje hasło sprzed potwierdzenia i unieważnia stare sesje', async () => {
    const attacker = await register('victim-address@example.test'); // ktoś zarejestrował cudzy adres z własnym hasłem
    expect((await h.api('POST', '/v1/auth/magic-link', { body: { email: attacker.email } })).status).toBe(202);
    const link = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE to_email=$1 AND template='magic_link' ORDER BY id DESC LIMIT 1`, [attacker.email])).rows[0].payload.link as string;
    const v = await h.api('POST', '/v1/auth/magic-link/verify', { body: { token: new URL(link.replace('/#/', '/')).searchParams.get('token') } });
    expect(v.status).toBe(200);
    expect((await h.api('GET', '/v1/me', { token: attacker.token })).status).toBe(401);
    expect((await login(attacker.email)).json.code).toBe('invalid_credentials');
    const acc = (await h.ctx.db.query(`SELECT email_verified_at, password_hash FROM accounts WHERE id=$1`, [attacker.accountId])).rows[0];
    expect(acc.email_verified_at).not.toBeNull();
    expect(acc.password_hash).toBeNull();
  });

  it('ponowne wysłanie: tylko z sesją konta, najwyżej co 60 s i 5 na godzinę; po potwierdzeniu nic nie wysyła', async () => {
    const u = await register();
    expect((await h.api('POST', '/v1/auth/verify-email/resend', {})).status).toBe(401);
    const tooSoon = await h.api('POST', '/v1/auth/verify-email/resend', { token: u.token });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.json.code).toBe('verification_resend_throttled');
    for (let i = 0; i < 4; i++) {
      h.clock.advance(61_000);
      expect((await h.api('POST', '/v1/auth/verify-email/resend', { token: u.token })).status).toBe(202);
    }
    h.clock.advance(61_000);
    expect((await h.api('POST', '/v1/auth/verify-email/resend', { token: u.token })).status).toBe(429);
    expect(await verificationMails(u.email)).toHaveLength(5);
    // każdy wysłany link działa (ostatni potwierdza); potem ponowne wysłanie nic nie wysyła
    const last = tokenOf((await verificationMails(u.email)).at(-1)!);
    const session = (await h.api('POST', '/v1/auth/verify-email', { body: { token: last } })).json.session.token as string;
    h.clock.advance(3_600_000);
    expect((await h.api('POST', '/v1/auth/verify-email/resend', { token: session })).status).toBe(202);
    expect(await verificationMails(u.email)).toHaveLength(5);
  });
});

describe('Niepotwierdzony adres nie dostaje e-maili z danymi (AUD-001)', () => {
  /** konto z próbną instancją, któremu adres „odpotwierdzono” (np. konto sprzed zmiany adresu) – droga obronna, jeśli taki stan powstanie */
  async function unverifiedWithInstance() {
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'trial-14d', subdomain: `nv${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
    });
    expect(r.status).toBe(202);
    await h.queue.drain();
    await pollGlucose(h.ctx);
    await h.ctx.db.query('UPDATE accounts SET email_verified_at=NULL WHERE id=$1', [u.accountId]);
    return { ...u, instanceId: r.json.instanceId as string };
  }

  it('alarm „brak danych” nie idzie e-mailem na adres konta; Start nie liczy go jako kanału alarmu', async () => {
    const u = await unverifiedWithInstance();
    await h.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [u.instanceId, JSON.stringify([[h.clock.now().getTime() - 40 * 60_000, 120, 'Flat']])]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect((await h.ctx.db.query(`SELECT 1 FROM alert_log WHERE instance_id=$1 AND rule='no_data'`, [u.instanceId])).rowCount).toBe(1);
    expect((await h.ctx.db.query(`SELECT 1 FROM email_outbox WHERE to_email=$1 AND template='glucose_alert'`, [u.email])).rowCount).toBe(0);
    const ob = await h.api('GET', '/v1/me/onboarding', { token: u.token });
    expect(ob.json.steps.find((s: { key: string }) => s.key === 'no_data_alarm')).toMatchObject({ state: 'todo', channels: { email: false } });
  });
});
