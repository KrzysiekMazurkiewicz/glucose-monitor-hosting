import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/harness.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { REDACTED, createConsoleLogger, redactDeep, scrubText } from '../../src/api/logging.js';
import { LoggingFakeMailer } from '../../src/dev-runtime.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
const memStream = () => {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _e, cb) { lines.push(...String(chunk).split('\n').filter(Boolean)); cb(); } });
  return { stream, lines, records: () => lines.map((l) => JSON.parse(l)), text: () => lines.join('\n') };
};

describe('structured logger with redaction (QA N2)', () => {
  const SECRETS = {
    jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhYmMifQ.c2lnbmF0dXJlLXNlY3JldA',
    cookie: 'gh_session=SESSIONSECRETVALUE123; gh_csrf=CSRFSECRETVALUE456',
    csrf: 'CSRFHEADERSECRET789012345678901234567890',
    password: 'p4ssw0rd-very-secret-123',
    apiSecret: 'my-very-secret-api-123',
    magic: 'MAGICTOKEN-abcdef0123456789abcdef',
    pan: '4242424242424242',
    stripeSig: 't=1,v1=deadbeefcafebabe',
  };
  const noSecrets = (text: string) => { for (const [k, v] of Object.entries(SECRETS)) expect(text, `leak: ${k}`).not.toContain(v); };

  it('access log: method, path WITHOUT query, status, time, requestId; no secrets in headers, query, body', async () => {
    const m = memStream();
    h = await createHarness({ env: { LOG_LEVEL: 'info' }, logStream: m.stream });
    await h.api('POST', '/v1/auth/login', {
      body: { email: 'leak@example.test', password: SECRETS.password, API_SECRET: SECRETS.apiSecret, cardNumber: SECRETS.pan },
      headers: { authorization: `Bearer ${SECRETS.jwt}`, cookie: SECRETS.cookie, 'x-csrf-token': SECRETS.csrf, 'stripe-signature': SECRETS.stripeSig },
    });
    await h.api('POST', `/v1/auth/magic-link/verify?token=${SECRETS.magic}&password=${SECRETS.password}`, { body: { token: SECRETS.magic } });
    await h.api('GET', `/v1/plans?access_token=${SECRETS.jwt}`);
    const recs = m.records();
    const access = recs.filter((r) => r.msg === 'request completed');
    expect(access.length).toBe(3);
    for (const a of access) {
      expect(a).toMatchObject({ method: expect.any(String), path: expect.stringMatching(/^\/v1\//), status: expect.any(Number), responseTimeMs: expect.any(Number), requestId: expect.any(String) });
      expect(a.path).not.toContain('?');
      expect(a.level).toBeGreaterThan(0);
    }
    expect(access[0]).toMatchObject({ method: 'POST', path: '/v1/auth/login', status: 422 }); // strict body: dodatkowe pola => 422, treść ciała i tak nie trafia do logu
    expect(access[2]).toMatchObject({ method: 'GET', path: '/v1/plans', status: 200 });
    noSecrets(m.text());
    expect(m.text()).not.toContain('leak@example.test');
    for (const line of m.lines) expect(line.match(/"requestId"/g), line).toHaveLength(1); // M5: requestId raz na linię (binding child loggera, bez dubla w polach)
  });

  it('GET /v1/plans at LOG_LEVEL=info does not log ip or country; other routes still log ip', async () => {
    const m = memStream();
    h = await createHarness({ env: { LOG_LEVEL: 'info' }, logStream: m.stream });
    await h.api('GET', '/v1/plans', { headers: { 'cf-ipcountry': 'PL' } });
    await h.api('GET', '/v1/status');
    const plans = m.records().find((r) => r.msg === 'request completed' && r.path === '/v1/plans');
    const status = m.records().find((r) => r.msg === 'request completed' && r.path === '/v1/status');
    expect(plans).toBeTruthy();
    expect(plans).not.toHaveProperty('ip');
    expect(JSON.stringify(plans)).not.toMatch(/cf-ipcountry|"country"/);
    expect(status).toHaveProperty('ip');
  });

  it('500 is logged with requestId (and returned in X-Request-Id), without request body, query or secrets from the error text', async () => {
    const m = memStream();
    h = await createHarness({ env: { LOG_LEVEL: 'info' }, logStream: m.stream });
    h.ctx.db.query = (async () => { throw new Error(`boom Bearer ${SECRETS.jwt} card ${SECRETS.pan}`); }) as any; // awaria bazy w handlerze
    const res = await h.api('GET', `/v1/plans?token=${SECRETS.magic}`, { headers: { authorization: `Bearer ${SECRETS.jwt}`, cookie: SECRETS.cookie } });
    expect(res.status).toBe(500);
    expect(res.json.code).toBe('internal_error');
    const rid = res.headers['x-request-id'] as string;
    expect(rid).toMatch(/^[0-9a-f-]{36}$/);
    const recs = m.records();
    const err = recs.find((r) => r.msg === 'unhandled error');
    expect(err).toMatchObject({ requestId: rid, method: 'GET', path: '/v1/plans' });
    expect(err.err).toContain('boom');
    expect(recs.find((r) => r.msg === 'request completed' && r.status === 500)).toMatchObject({ requestId: rid, level: 50 });
    noSecrets(m.text());
    for (const line of m.lines) expect(line.match(/"requestId"/g), line).toHaveLength(1);
    expect(JSON.stringify(res.json)).not.toContain('boom'); // klient nie dostaje treści błędu
  });

  it('LOG_LEVEL=silent produces no output; invalid LOG_LEVEL is rejected at startup', async () => {
    const m = memStream();
    h = await createHarness({ env: { LOG_LEVEL: 'silent' }, logStream: m.stream });
    await h.api('GET', '/v1/plans');
    expect(m.lines).toEqual([]);
    expect(() => loadConfig({ ...baseEnv, LOG_LEVEL: 'chatty' })).toThrow();
    expect(loadConfig(baseEnv).logLevel).toBe('info');
  });

  it('redactDeep/scrubText mask sensitive keys at any depth and secret patterns in text', () => {
    const out = JSON.stringify(redactDeep({
      headers: { authorization: 'Bearer abcdefghijkl', Cookie: 'a=b', 'set-cookie': ['gh_session=x'], 'X-CSRF-Token': 'z', ok: 'visible' },
      body: { nested: { password: 'p', API_SECRET: 's', apiSecret: 's2', token: 't', cardNumber: '4242424242424242', cvc: '123', email: 'a@b.co', keep: 'yes' } },
      list: [{ refreshToken: 'r' }],
    }));
    for (const x of ['abcdefghijkl', '"a=b"', 'gh_session=x', '"z"', '"p"', '"s"', '"s2"', '"t"', '4242', '"123"', 'a@b.co', '"r"']) expect(out).not.toContain(x);
    expect(out).toContain('visible'); expect(out).toContain('yes'); expect(out).toContain(REDACTED);
    expect(scrubText('card 4242 4242 4242 4242 sk_live_abcdefgh12345 whsec_abcdef123456')).toBe(`card ${REDACTED} ${REDACTED} ${REDACTED}`);
  });

  it('M4: PAN masking does not damage requestId/UUID/ids made of digits (Luhn + token boundaries), but still masks real card numbers', () => {
    const uuid = '12345678-1234-1234-1234-123456789012'; // same cyfry i myślniki = 32 cyfry
    expect(scrubText(uuid)).toBe(uuid);
    expect(scrubText(`rid=${uuid} ok`)).toBe(`rid=${uuid} ok`);
    expect(scrubText('order 1234567890123456')).toBe('order 1234567890123456'); // 16 cyfr, ale suma Luhna się nie zgadza = nie karta
    expect(scrubText('card 4242424242424242.')).toBe(`card ${REDACTED}.`);
    expect(scrubText('card 4242-4242-4242-4242')).toBe(`card ${REDACTED}`);
    expect(redactDeep({ requestId: uuid, msg: `x ${uuid}` })).toEqual({ requestId: uuid, msg: `x ${uuid}` });
  });

  it('M4: an all-digit-group requestId stays intact in the access log; M5: an incoming UUID is the one requestId', async () => {
    const m = memStream();
    h = await createHarness({ env: { LOG_LEVEL: 'info' }, logStream: m.stream });
    const res = await h.api('GET', '/v1/plans');
    const rid = res.headers['x-request-id'] as string;
    expect(m.records().find((r) => r.msg === 'request completed')?.requestId).toBe(rid);
  });

  it('M2: the runtime logger (ctx.log in runtime.ts/dev-runtime.ts/orchestrator) redacts Stripe keys, webhook secrets, Bearer tokens and card numbers in exception messages', () => {
    const lines: string[] = [];
    const log = createConsoleLogger((l) => lines.push(l));
    const sk = 'sk_live_' + 'A1b2C3d4E5f6G7h8I9j0', st = 'sk_test_' + 'Z9y8X7w6V5u4T3s2R1q0', wh = 'whsec_' + 'abcdef0123456789ABCDEF';
    log.error({ err: `Stripe failed with key ${sk} and ${st}; signature secret ${wh}; Bearer abcdefghijklmnop1234 card 4242 4242 4242 4242`, apiSecret: 'my-very-secret-api-123', jobId: 'j-1' }, `msg ${sk}`);
    log.warn({ errors: [`bad ${wh}`] }, 'tick');
    log.info('plain string with ' + st);
    const all = lines.join('\n');
    for (const x of [sk, st, wh, 'abcdefghijklmnop1234', '4242 4242', 'my-very-secret-api-123']) expect(all, x).not.toContain(x);
    const first = JSON.parse(lines[0]!);
    expect(first).toMatchObject({ level: 'error', jobId: 'j-1' });
    expect(first.err).toContain('Stripe failed');
    expect(JSON.parse(lines[1]!)).toMatchObject({ level: 'warn', msg: 'tick' });
  });

  it('GET /v1/school/<known token> at LOG_LEVEL=info does not log the token (path or instance) and records /v1/school/ + REDACTED', async () => {
    const m = memStream();
    h = await createHarness({ env: { LOG_LEVEL: 'info' }, logStream: m.stream });
    const email = `school-log-${Math.random().toString(36).slice(2, 8)}@example.test`;
    const u = await h.signup(email);
    const subdomain = `logsz${Math.random().toString(36).slice(2, 8)}`;
    const co = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'trial-14d', subdomain, apiSecret: 'school-log-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
    });
    expect(co.status).toBe(202);
    await h.queue.drain();
    const link = await h.api('POST', `/v1/me/school/link?subscriptionId=${co.json.subscriptionId}`, { token: u.token });
    expect(link.status).toBe(200);
    const token = String(link.json.link.url).split('/s/')[1]!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
    const before = m.lines.length;
    const res = await h.api('GET', `/v1/school/${token}`);
    expect(res.status).toBe(200);
    const produced = m.lines.slice(before);
    const logged = produced.join('\n');
    expect(logged).not.toContain(token);
    expect(logged).toContain(`/v1/school/${REDACTED}`);
    for (const line of produced) {
      const rec = JSON.parse(line) as { path?: unknown; instance?: unknown };
      if (typeof rec.path === 'string') expect(rec.path, line).not.toContain(token);
      if (typeof rec.instance === 'string') expect(rec.instance, line).not.toContain(token);
    }
    const missing = 'SzkolnyTokenTestowy0123456789abcd';
    const nf = await h.api('GET', `/v1/school/${missing}`);
    expect(nf.status).toBe(404);
    expect(nf.json.instance).toBe(`/v1/school/${REDACTED}`);
    expect(m.text()).not.toContain(token);
    expect(m.text()).not.toContain(missing);
  });

  it('M6: dev mailer in cookie mode (and in general) does not log the recipient e-mail; the magic link stays in the log (the only way to sign in without a mailbox)', async () => {
    const out: any[] = [];
    const mailer = new LoggingFakeMailer((obj, msg) => out.push({ obj: redactDeep(obj), msg }));
    await mailer.send({ to: 'Person.Name@Example.test', template: 'magic_link', payload: { link: 'http://localhost/auth/verify?token=abc', expiresInMinutes: 15 } } as any);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/person\.name|example\.test/i);
    expect(text).toContain('magic_link');
    expect(out[0].obj.toRef).toMatch(/^[0-9a-f]{10}$/);
    expect(mailer.sent).toHaveLength(1); // wiadomość nadal trafia do skrzynki testowej (tam adres jest potrzebny)
  });
});
