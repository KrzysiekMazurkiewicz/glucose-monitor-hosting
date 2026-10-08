import { createECDH, createDecipheriv, createHmac, createPublicKey, createVerify, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseKeyValues } from '../../src/config.js';
import { HttpTwilioSms, parseForm, twilioSignature, twilioSignatureValid } from '../../src/infra/twilio.js';
import { encryptPayload, generateVapidKeys, isP256Point, vapidJwt, WebPushSender } from '../../src/infra/web-push.js';
import { actionToken, maskAddress, normalizePhone, parseActionToken, regionOfPhone, smsRepliesWork, smsSenderFor, smsSenderTakesReplies } from '../../src/services/alert-channels.js';
import { smsText, telegramUpdateErrorKind } from '../../src/services/alerts.js';

/* Kanały alarmów (P15): czyste funkcje – numery, nadawcy per region, tokeny akcji, podpis Twilio, szyfrowanie Web Push, treść SMS-a bez glikemii. */

describe('numery i nadawcy SMS', () => {
  it('normalizuje do E.164 (spacje, nawiasy, 00 → +), odrzuca krajowe bez prefiksu i śmieci', () => {
    expect(normalizePhone('+48 500 100 200')).toBe('+48500100200');
    expect(normalizePhone('0048 (500) 100-200')).toBe('+48500100200');
    expect(normalizePhone('+1 (415) 555-0100')).toBe('+14155550100');
    for (const bad of ['500100200', '+0123', 'abc', '+48 12', '+4850010020012345678']) expect(normalizePhone(bad), bad).toBeNull();
  });
  it('region z prefiksu (+1 → us-east) i nadawca per region z domyślnym', () => {
    expect(regionOfPhone('+14155550100')).toBe('us-east');
    expect(regionOfPhone('+48500100200')).toBe('eu-central');
    const config = { sms: { accountSid: 'AC', authToken: 't', senders: { default: '+48500', 'us-east': '+1415' }, monthlyLimits: {} } };
    expect(smsSenderFor(config, '+14155550100')).toBe('+1415');
    expect(smsSenderFor(config, '+48500100200')).toBe('+48500');
    expect(smsSenderFor({ sms: { ...config.sms, senders: {} } }, '+48500100200')).toBeNull();
    expect(parseKeyValues('eu-central=+48500100200, us-east=+14155550100,,bad', { default: '+1' })).toEqual({ default: '+1', 'eu-central': '+48500100200', 'us-east': '+14155550100' });
  });
  it('maskuje adresy w odpowiedzi API: SMS i e-mail częściowo, Telegram i push wcale', () => {
    expect(maskAddress('sms', '+48500100200')).toBe('+48•••200');
    expect(maskAddress('email', 'babcia.ela@example.test')).toBe('ba•••@example.test');
    expect(maskAddress('telegram', '12345')).toBeNull();
    expect(maskAddress('push', 'https://push.example/abc')).toBeNull();
  });
});

describe('token akcji (push, e-mail)', () => {
  const now = new Date('2026-01-15T10:00:00Z');
  const ch = '11111111-2222-4333-8444-555555555555';
  it('niesie tylko id alarmu i kanału, ważny 48 h, podpis z sekretu', () => {
    const t = actionToken('secret-a', 42, ch, now);
    expect(t).toMatch(/^v1\.42\.11111111-2222-4333-8444-555555555555\.\d+\.[A-Za-z0-9_-]{32}$/);
    expect(parseActionToken('secret-a', t, now)).toEqual({ alertId: '42', channelId: ch });
    expect(parseActionToken('secret-a', t, new Date(now.getTime() + 47 * 3_600_000))).not.toBeNull();
    expect(parseActionToken('secret-a', t, new Date(now.getTime() + 49 * 3_600_000))).toBeNull();
    expect(parseActionToken('secret-b', t, now)).toBeNull();
    expect(parseActionToken('secret-a', t.replace(/\.42\./, '.43.'), now)).toBeNull();
    expect(parseActionToken('secret-a', 'garbage', now)).toBeNull();
  });
  it('podpisany kluczem wyprowadzonym z sekretu (etykieta przeznaczenia), nie samym sekretem', () => {
    const t = actionToken('secret-a', 42, ch, now);
    const body = t.slice(0, t.lastIndexOf('.'));
    const raw = createHmac('sha256', 'secret-a').update(body).digest('base64url').slice(0, 32);
    expect(t.endsWith(`.${raw}`)).toBe(false);
    const derived = createHmac('sha256', createHmac('sha256', 'secret-a').update('glucarehub:alert-action:v1').digest()).update(body).digest('base64url').slice(0, 32);
    expect(t.endsWith(`.${derived}`)).toBe(true);
  });
});

describe('SMS: treść bez wartości glikemii', () => {
  it('osoba, rodzaj alarmu i jak odpowiedzieć; test i koniec alarmu; nic z mg/dL ani mmol', () => {
    const o = { person: 'Zosia', value: 52, locale: 'pl', brand: 'GlucareHub', link: 'https://app.example/dashboard/today' };
    const low = smsText('urgent_low', o);
    expect(low).toBe('GlucareHub: Zosia – bardzo niski cukier. Odpowiedz 1 = zajmuję się, 2 = drzemka. https://app.example/dashboard/today');
    expect(low).not.toMatch(/52|mg\/dL|mmol/);
    expect(smsText('no_data', { ...o, value: 25, locale: 'en', link: null })).toBe('GlucareHub: Zosia – no readings for 25 min. Reply 1 = on it, 2 = snooze.');
    // AUD-030: ostatnie pobranie z Nightscouta padło – przyczyna w treści, bez wartości glikemii
    expect(smsText('no_data', { ...o, value: 25, locale: 'en', link: null, fetchFailed: true })).toBe("GlucareHub: Zosia – no readings for 25 min – we can't fetch data from Nightscout. Reply 1 = on it, 2 = snooze.");
    expect(smsText('no_data', { ...o, value: 25, link: null, fetchFailed: true })).toBe('GlucareHub: Zosia – brak odczytów od 25 min – nie możemy pobrać danych z Nightscouta. Odpowiedz 1 = zajmuję się, 2 = drzemka.');
    expect(smsText('low', { ...o, onCall: true, link: null })).toContain('Masz dyżur.');
    expect(smsText('low', { ...o, escalated: true, link: null })).toContain('Bez reakcji dyżuru');
    expect(smsText('test', o)).toMatch(/^GlucareHub TEST: Zosia – niski cukier \(przykład\)\. Odpowiedz 1/);
    expect(smsText('resolved', { ...o, ofRule: 'urgent_low' })).toBe('GlucareHub: Zosia – koniec alarmu: bardzo niski cukier.');
  });

  it('nadawca alfanumeryczny (np. „GlucareHub”) nie odbiera odpowiedzi: bez „Odpowiedz 1 / 2”, link zostaje; numer E.164 – instrukcja jest', () => {
    expect(smsSenderTakesReplies('+48500100200')).toBe(true);
    expect(smsSenderTakesReplies('+14155550100')).toBe(true);
    for (const name of ['GlucareHub', 'Gluca 2', 'G1']) expect(smsSenderTakesReplies(name), name).toBe(false);
    // panel: odpowiedź obiecana tylko, gdy KAŻDY nadawca (domyślny i regionów) to numer; bez nadawcy – nie
    const cfg = (senders: Record<string, string>) => ({ sms: { accountSid: 'AC', authToken: 't', senders, monthlyLimits: {} } });
    expect(smsRepliesWork(cfg({ default: '+48500100200', 'us-east': '+14155550100' }))).toBe(true);
    expect(smsRepliesWork(cfg({ default: 'GlucareHub' }))).toBe(false);
    expect(smsRepliesWork(cfg({ default: '+48500100200', 'us-east': 'GlucareHub' }))).toBe(false);
    expect(smsRepliesWork(cfg({}))).toBe(false);
    const o = { person: 'Zosia', value: 52, locale: 'pl', brand: 'GlucareHub', link: 'https://app.example/dashboard/today', replies: false };
    expect(smsText('urgent_low', o)).toBe('GlucareHub: Zosia – bardzo niski cukier. https://app.example/dashboard/today');
    expect(smsText('no_data', { ...o, value: 25, locale: 'en', link: null })).toBe('GlucareHub: Zosia – no readings for 25 min.');
    expect(smsText('low', { ...o, onCall: true })).toBe('GlucareHub: Zosia – niski cukier. Masz dyżur. https://app.example/dashboard/today');
    expect(smsText('test', o)).toBe('GlucareHub TEST: Zosia – niski cukier (przykład).');
    expect(smsText('test', { ...o, locale: 'en' })).toBe('GlucareHub TEST: Zosia – low glucose (example).');
    expect(smsText('urgent_low', { ...o, replies: true })).toContain('Odpowiedz 1 = zajmuję się, 2 = drzemka.');
  });
});

describe('Twilio: podpis webhooka, formularz, wysyłka', () => {
  it('podpis = base64(HMAC-SHA1(token, url + posortowane klucz+wartość)); porównanie stałoczasowe; brak tokenu = nieważny', () => {
    const url = 'https://api.example.test/v1/webhooks/twilio/sms';
    const params = { From: '+48500100200', Body: '1', MessageSid: 'SM1' };
    const sig = twilioSignature('tok', url, params);
    expect(sig).toBe(createHmac('sha1', 'tok').update(`${url}Body1From+48500100200MessageSidSM1`).digest('base64'));
    expect(twilioSignatureValid('tok', url, params, sig)).toBe(true);
    expect(twilioSignatureValid('tok', url, { ...params, Body: '2' }, sig)).toBe(false);
    expect(twilioSignatureValid('other', url, params, sig)).toBe(false);
    expect(twilioSignatureValid('', url, params, sig)).toBe(false);
    expect(twilioSignatureValid('tok', url, params, undefined)).toBe(false);
    expect(parseForm('From=%2B48500100200&Body=1&Body=2')).toEqual({ From: '+48500100200', Body: '2' });
  });
  it('wysyłka: Basic Auth, formularz, StatusCallback; 21211 = invalid_number; sieć = failed; token nie wycieka', async () => {
    const calls: { url: string; init: any }[] = [];
    const f = (async (url: string, init: any) => {
      calls.push({ url, init });
      const body = new URLSearchParams(init.body);
      if (body.get('To') === '+48000') return new Response(JSON.stringify({ code: 21211, message: 'invalid' }), { status: 400 });
      if (body.get('To') === '+48500') return new Response(JSON.stringify({ code: 20429 }), { status: 429 });
      return new Response(JSON.stringify({ sid: 'SM123' }), { status: 201 });
    }) as unknown as typeof fetch;
    const sms = new HttpTwilioSms('AC0123456789abcdef0123456789abcdef', 'the-secret-token', f, 50);
    expect(await sms.send('+48500100200', 'hi', { from: '+48111', statusCallbackUrl: 'https://api.example.test/v1/webhooks/twilio/status' })).toEqual({ ok: true, providerRef: 'SM123' });
    expect(calls[0]!.url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC0123456789abcdef0123456789abcdef/Messages.json');
    expect(calls[0]!.init.headers.authorization).toBe(`Basic ${Buffer.from('AC0123456789abcdef0123456789abcdef:the-secret-token').toString('base64')}`);
    expect(new URLSearchParams(calls[0]!.init.body).get('StatusCallback')).toBe('https://api.example.test/v1/webhooks/twilio/status');
    expect(await sms.send('+48000', 'hi', { from: '+48111' })).toEqual({ ok: false, error: 'invalid_number' });
    expect(await sms.send('+48500', 'hi', { from: '+48111' })).toEqual({ ok: false, error: 'failed' });
    const boom = (async () => { throw new Error('ECONNREFUSED the-secret-token'); }) as unknown as typeof fetch;
    const r = await new HttpTwilioSms('AC0123456789abcdef0123456789abcdef', 'the-secret-token', boom, 50).send('+48500100200', 'hi', { from: '+48111' });
    expect(JSON.stringify(r)).not.toContain('the-secret-token');
    expect(JSON.stringify(sms)).not.toContain('the-secret-token');
  });
});

describe('Web Push: VAPID i aes128gcm bez zależności', () => {
  const b64u = (b: Buffer) => b.toString('base64url');
  const fromB64u = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, len: number) {
    const prk = createHmac('sha256', salt).update(ikm).digest();
    return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
  }

  it('klucze VAPID: publiczny 87 znaków (punkt P-256), prywatny 43; JWT ES256 weryfikuje się kluczem publicznym i ma aud/exp/sub', () => {
    const k = generateVapidKeys();
    expect(k.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(k.privateKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const jwt = vapidJwt(k.privateKey, k.publicKey, 'https://push.example', 'mailto:ops@example.test', 1_700_000_000);
    const [h, c, sig] = jwt.split('.');
    expect(JSON.parse(fromB64u(h!).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(fromB64u(c!).toString())).toEqual({ aud: 'https://push.example', exp: 1_700_000_000 + 12 * 3600, sub: 'mailto:ops@example.test' });
    const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(fromB64u(k.publicKey).subarray(1, 33)), y: b64u(fromB64u(k.publicKey).subarray(33, 65)) }, format: 'jwk' });
    expect(createVerify('SHA256').update(`${h}.${c}`).verify({ key: pub, dsaEncoding: 'ieee-p1363' }, fromB64u(sig!))).toBe(true);
  });

  it('szyfrogram da się odszyfrować po stronie „przeglądarki” (RFC 8291: ECDH, HKDF, AES-128-GCM, padding 0x02)', () => {
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    const auth = randomBytes(16);
    const sub = { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) };
    const payload = Buffer.from(JSON.stringify({ title: 'Zosia: 52 mg/dL' }));
    const out = encryptPayload(sub, payload);
    const salt = out.subarray(0, 16);
    const rs = out.readUInt32BE(16);
    const idlen = out[20]!;
    const as = out.subarray(21, 21 + idlen);
    const body = out.subarray(21 + idlen);
    expect(rs).toBe(4096);
    expect(as.length).toBe(65);
    const shared = ua.computeSecret(as);
    const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), as]), 32);
    const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
    const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
    const d = createDecipheriv('aes-128-gcm', cek, nonce);
    d.setAuthTag(body.subarray(body.length - 16));
    const plain = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
    expect(plain.subarray(plain.length - 1)[0]).toBe(2);
    expect(plain.subarray(0, plain.length - 1).toString()).toBe(payload.toString());
    expect(() => encryptPayload({ p256dh: 'short', auth: sub.auth }, payload)).toThrow();
  });

  it('isP256Point: prawdziwy klucz tak; 87 × „B”, punkt spoza krzywej, zły prefiks i zła długość nie (QA Q18)', () => {
    const real = createECDH('prime256v1');
    real.generateKeys();
    const point = real.getPublicKey();
    expect(isP256Point(b64u(point))).toBe(true);
    expect(isP256Point(generateVapidKeys().publicKey)).toBe(true);
    const bent = Buffer.from(point);
    bent[64] = bent[64]! ^ 0x01;
    expect(isP256Point(b64u(bent))).toBe(false);
    expect(isP256Point('B'.repeat(87))).toBe(false);
    expect(isP256Point(b64u(Buffer.concat([Buffer.from([2]), point.subarray(1)])))).toBe(false); // prefiks inny niż 0x04
    expect(isP256Point(b64u(real.getPublicKey(undefined, 'compressed')))).toBe(false); // 33 bajty
    expect(isP256Point('')).toBe(false);
  });

  it('wysyłka z kluczami, z którymi nie da się szyfrować (zły rozmiar, punkt spoza krzywej): „gone” bez żądania, nie „failed” (QA Q18)', async () => {
    const k = generateVapidKeys();
    const calls: string[] = [];
    const f = (async (url: string) => { calls.push(url); return new Response(null, { status: 201 }); }) as unknown as typeof fetch;
    const push = new WebPushSender({ publicKey: k.publicKey, privateKey: k.privateKey, subject: 'mailto:ops@example.test' }, f, () => 1_700_000_000_000, 50);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
    const auth = b64u(randomBytes(16));
    for (const p256dh of ['B'.repeat(87), 'short', '']) expect(await push.send({ endpoint, p256dh, auth }, '{}'), p256dh.slice(0, 10)).toEqual({ ok: false, error: 'gone' });
    expect(calls).toEqual([]);
  });

  it('wysyłka: POST z Authorization vapid, Content-Encoding aes128gcm, TTL, Urgency; 410 = gone, 500 = failed; adres spoza usług push = gone bez żądania; 3xx = failed (przekierowań nie wykonujemy)', async () => {
    const k = generateVapidKeys();
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: b64u(ua.getPublicKey()), auth: b64u(randomBytes(16)) };
    const calls: { url: string; init: any }[] = [];
    let status = 201;
    const f = (async (url: string, init: any) => { calls.push({ url, init }); return new Response(null, { status }); }) as unknown as typeof fetch;
    const push = new WebPushSender({ publicKey: k.publicKey, privateKey: k.privateKey, subject: 'mailto:ops@example.test' }, f, () => 1_700_000_000_000, 50);
    expect(await push.send(sub, '{"a":1}', { ttlSec: 60, urgency: 'high' })).toEqual({ ok: true });
    expect(calls[0]!.url).toBe(sub.endpoint);
    expect(calls[0]!.init.headers).toMatchObject({ 'content-encoding': 'aes128gcm', ttl: '60', urgency: 'high' });
    expect(calls[0]!.init.headers.authorization).toMatch(new RegExp(`^vapid t=[A-Za-z0-9_.-]+, k=${k.publicKey}$`));
    expect(calls[0]!.init.redirect).toBe('manual'); // odpowiedź usługi push nie skieruje serwera na inny adres
    status = 410;
    expect(await push.send(sub, '{}')).toEqual({ ok: false, error: 'gone' });
    status = 500;
    expect(await push.send(sub, '{}')).toEqual({ ok: false, error: 'failed' });
    for (status of [301, 307, 308]) expect(await push.send(sub, '{}')).toEqual({ ok: false, error: 'failed' });
    // SSRF: wiersz sprzed sprawdzenia przy zapisie (albo zmieniona lista) nie wywoła żadnego żądania; urządzenie jest „gone”, więc znika z konta
    const before = calls.length;
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1:8443/x', 'https://192.168.68.140:8080/x', 'https://localhost/x', 'https://user:pass@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'not a url']) {
      expect(await push.send({ ...sub, endpoint }, '{}'), endpoint).toEqual({ ok: false, error: 'gone' });
    }
    expect(calls).toHaveLength(before);
    expect(JSON.stringify(push)).not.toContain(k.privateKey);
  });
});

describe('telegramUpdateErrorKind: co z aktualizacją bota, której obsługa rzuciła (QA R2 / Q5)', () => {
  const pg = (code: string) => Object.assign(new Error(`pg ${code}`), { code });
  it('przejściowe: połączenie, wycofanie transakcji (serializacja, deadlock), zasoby, przerwanie, błąd systemu, sieć i limit czasu', () => {
    for (const code of ['08000', '08006', '40001', '40P01', '53300', '57014', '57P01', '58030']) expect(telegramUpdateErrorKind(pg(code)), code).toBe('transient');
    for (const code of ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_SOCKET']) expect(telegramUpdateErrorKind(pg(code)), code).toBe('transient');
    expect(telegramUpdateErrorKind(new Error('Connection terminated unexpectedly'))).toBe('transient');
    expect(telegramUpdateErrorKind(new Error('Client has encountered a connection error and is not queryable'))).toBe('transient');
    expect(telegramUpdateErrorKind(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))).toBe('transient');
    expect(telegramUpdateErrorKind(new TypeError('fetch failed'))).toBe('transient'); // undici: TypeError, ale to sieć
  });
  it('trwałe: zła dana (22), naruszenie ograniczenia (23), błąd zapytania (42), błąd logiki', () => {
    for (const code of ['22P02', '22001', '23505', '23503', '23514', '42601', '42P01', '42703']) expect(telegramUpdateErrorKind(pg(code)), code).toBe('permanent');
    for (const e of [new TypeError('x is not a function'), new RangeError('bad'), new ReferenceError('y'), new SyntaxError('z')]) expect(telegramUpdateErrorKind(e), e.name).toBe('permanent');
  });
  it('nieznane: zwykły wyjątek, inne SQLSTATE, wartość niebędąca błędem', () => {
    expect(telegramUpdateErrorKind(new Error('something unexpected'))).toBe('unknown');
    expect(telegramUpdateErrorKind(pg('25P02'))).toBe('unknown');
    expect(telegramUpdateErrorKind('boom')).toBe('unknown');
    expect(telegramUpdateErrorKind(undefined)).toBe('unknown');
  });
});
