import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FcmSender, parseServiceAccount } from '../../src/infra/fcm.js';

/* Firebase Cloud Messaging HTTP v1 bez sieci: token OAuth z podpisanego JWT, pamięć tokenu, format wiadomości, mapowanie błędów (plan-mobile.md, A9). */

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const SA = { type: 'service_account', project_id: 'glucarehub-test', client_email: 'fcm@glucarehub-test.iam.gserviceaccount.com', private_key: PEM, token_uri: 'https://oauth2.googleapis.com/token' };

interface Call { url: string; init: RequestInit }
function fakeFetch(responses: ((c: Call) => Response)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL, init?: RequestInit) => {
    const c = { url: String(url), init: init ?? {} };
    calls.push(c);
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    return next(c);
  }) as unknown as typeof fetch;
  return { impl, calls };
}
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const tokenOk = json(200, { access_token: 'ya29.test', expires_in: 3599 });
const opts = { ttlSec: 300, collapseKey: 'live', priority: 'high' as const };

describe('parseServiceAccount', () => {
  it('przyjmuje klucz konta usługi; błąd nie cytuje treści pliku', () => {
    expect(parseServiceAccount(JSON.stringify(SA))).toMatchObject({ project_id: 'glucarehub-test', client_email: SA.client_email });
    expect(() => parseServiceAccount('{"private_key":"-----BEGIN PRIVATE KEY-----sekret"}')).toThrow(/service_account/);
    try {
      parseServiceAccount('{"private_key":"-----BEGIN PRIVATE KEY-----sekret"}');
    } catch (e) {
      expect((e as Error).message).not.toContain('sekret');
    }
    expect(() => parseServiceAccount('nie json')).toThrow('FCM service account: not JSON');
  });
});

describe('FcmSender', () => {
  it('token OAuth z JWT RS256 (iss, scope, aud), wiadomość HTTP v1 z danymi i priorytetem; token dostępu w pamięci', async () => {
    let now = Date.UTC(2026, 9, 10, 20, 0);
    const f = fakeFetch([tokenOk, json(200, { name: 'projects/glucarehub-test/messages/1' }), json(200, { name: 'm2' })]);
    const s = new FcmSender(parseServiceAccount(JSON.stringify(SA)), f.impl, () => now);
    expect(await s.send('phone-token', { t: 'live' }, opts)).toEqual({ ok: true });

    const [tokenCall, sendCall] = f.calls;
    expect(tokenCall!.url).toBe('https://oauth2.googleapis.com/token');
    const form = new URLSearchParams(String(tokenCall!.init.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [h, b, sig] = form.get('assertion')!.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(JSON.parse(Buffer.from(b!, 'base64url').toString())).toEqual({
      iss: SA.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: SA.token_uri, iat: now / 1000, exp: now / 1000 + 3600,
    });
    expect(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(sig!, 'base64url'))).toBe(true);

    expect(sendCall!.url).toBe('https://fcm.googleapis.com/v1/projects/glucarehub-test/messages:send');
    expect((sendCall!.init.headers as Record<string, string>).authorization).toBe('Bearer ya29.test');
    expect(JSON.parse(String(sendCall!.init.body))).toEqual({
      message: { token: 'phone-token', data: { t: 'live' }, android: { priority: 'HIGH', ttl: '300s', collapse_key: 'live' } },
    });

    now += 30 * 60_000; // token dostępu nadal ważny: bez nowego OAuth
    expect(await s.send('phone-token', { t: 'live' }, opts)).toEqual({ ok: true });
    expect(f.calls.map((c) => c.url.split('/')[2])).toEqual(['oauth2.googleapis.com', 'fcm.googleapis.com', 'fcm.googleapis.com']);
  });

  it('401 = nowy token dostępu i jedno ponowienie; UNREGISTERED, SENDER_ID_MISMATCH i 404 = gone; reszta = failed', async () => {
    const f = fakeFetch([tokenOk, json(401, {}), tokenOk, json(200, {})]);
    expect(await new FcmSender(parseServiceAccount(JSON.stringify(SA)), f.impl).send('t', { t: 'live' }, opts)).toEqual({ ok: true });
    expect(f.calls).toHaveLength(4);

    const unregistered = json(400, { error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } });
    for (const [res, want] of [
      [unregistered, 'gone'],
      [json(403, { error: { details: [{ errorCode: 'SENDER_ID_MISMATCH' }] } }), 'gone'],
      [json(404, { error: { status: 'NOT_FOUND' } }), 'gone'],
      [json(500, {}), 'failed'],
      [json(429, { error: { details: [{ errorCode: 'QUOTA_EXCEEDED' }] } }), 'failed'],
    ] as const) {
      const g = fakeFetch([tokenOk, res]);
      expect(await new FcmSender(parseServiceAccount(JSON.stringify(SA)), g.impl).send('t', { t: 'live' }, opts)).toEqual({ ok: false, error: want });
    }
    const down = fakeFetch([tokenOk, () => { throw new Error('ECONNRESET'); }]);
    expect(await new FcmSender(parseServiceAccount(JSON.stringify(SA)), down.impl).send('t', { t: 'live' }, opts)).toEqual({ ok: false, error: 'failed' });
  });
});
