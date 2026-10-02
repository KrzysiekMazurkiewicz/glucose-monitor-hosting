import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HttpCgmCloud } from '../../src/infra/cgm-cloud.js';

type Call = { url: string; init: RequestInit };
const json = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function cloud(routes: (url: string, init: RequestInit) => Response) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return routes(String(url), init);
  }) as typeof fetch;
  return { c: new HttpCgmCloud(f, 1000), calls };
}
const creds = { region: 'EU', username: 'dziadek@example.com', password: 'secret-pass' };

describe('LibreLinkUp probe (same API as nightscout-connect)', () => {
  it('login + connections: host from the region, product/version headers, account-id = sha256(user.id)', async () => {
    const { c, calls } = cloud((url) => url.endsWith('/llu/auth/login')
      ? json(200, { status: 0, data: { user: { id: 'u-123' }, authTicket: { token: 'tok' } } })
      : json(200, { status: 0, data: [{ patientId: 'p1' }] }));
    expect(await c.probe('linkup', creds)).toEqual({ ok: true, patients: 1 });
    expect(calls[0]!.url).toBe('https://api-eu.libreview.io/llu/auth/login');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ email: creds.username, password: creds.password });
    expect((calls[0]!.init.headers as Record<string, string>).product).toBe('llu.android');
    const h = calls[1]!.init.headers as Record<string, string>;
    expect(calls[1]!.url).toBe('https://api-eu.libreview.io/llu/connections');
    expect(h.authorization).toBe('Bearer tok');
    expect(h['account-id']).toBe(createHash('sha256').update('u-123').digest('hex'));
  });

  it('maps the answers: redirect → wrong_region + region, step tou/pp/verifyEmail, status ≠ 0 → bad_credentials, no patients → no_connection', async () => {
    const cases: [unknown, unknown][] = [
      [{ status: 0, data: { redirect: true, region: 'de' } }, { ok: false, error: 'wrong_region', region: 'DE' }],
      [{ status: 4, data: { step: { type: 'tou' } } }, { ok: false, error: 'terms' }],
      [{ status: 4, data: { step: { type: 'pp' } } }, { ok: false, error: 'privacy_policy' }],
      [{ status: 4, data: { step: { type: 'verifyEmail' } } }, { ok: false, error: 'verify_email' }],
      [{ status: 2, error: { message: 'notAuthenticated' } }, { ok: false, error: 'bad_credentials' }],
    ];
    for (const [body, want] of cases) {
      const { c } = cloud(() => json(200, body));
      expect(await c.probe('linkup', creds)).toEqual(want);
    }
    const empty = cloud((url) => url.endsWith('/login') ? json(200, { status: 0, data: { user: { id: 'u' }, authTicket: { token: 't' } } }) : json(200, { status: 0, data: [] }));
    expect(await empty.c.probe('linkup', creds)).toEqual({ ok: false, error: 'no_connection' });
    expect(await cloud(() => json(429, {})).c.probe('linkup', creds)).toEqual({ ok: false, error: 'locked' });
    expect(await cloud(() => json(503, 'down')).c.probe('linkup', creds)).toEqual({ ok: false, error: 'unreachable' });
    expect(await cloud(() => { throw new Error('ECONNRESET'); }).c.probe('linkup', creds)).toEqual({ ok: false, error: 'unreachable' });
    expect(await cloud(() => json(200, {})).c.probe('linkup', { ...creds, region: 'XX' })).toEqual({ ok: false, error: 'wrong_region' });
  });
});

describe('Dexcom Share probe', () => {
  it('ous host, application id, a session string = ok; AccountPasswordInvalid / MaxAttempts mapped', async () => {
    const { c, calls } = cloud(() => json(200, '"8c3e2d0a-1111-2222-3333-444455556666"'));
    expect(await c.probe('dexcomshare', { region: 'ous', username: 'mama', password: 'x' })).toEqual({ ok: true, patients: 1 });
    expect(calls[0]!.url).toBe('https://shareous1.dexcom.com/ShareWebServices/Services/General/AuthenticatePublisherAccount');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ accountName: 'mama', password: 'x', applicationId: 'd89443d2-327c-4a6f-89e5-496bbb0317db' });
    expect(await cloud(() => json(500, { Code: 'AccountPasswordInvalid' })).c.probe('dexcomshare', { region: 'us', username: 'a', password: 'b' })).toEqual({ ok: false, error: 'bad_credentials' });
    expect(await cloud(() => json(500, { Code: 'SSO_AuthenticateMaxAttemptsExceeded' })).c.probe('dexcomshare', { region: 'us', username: 'a', password: 'b' })).toEqual({ ok: false, error: 'locked' });
  });
});
