import { createCipheriv, createECDH, createHmac, createPrivateKey, createSign, randomBytes, generateKeyPairSync } from 'node:crypto';
import { pushEndpointProblem } from '../domain/push-endpoint.js';
import type { PushSender, PushSendResult, PushSubscription } from '../ports.js';

/*
 * Web Push bez zależności: VAPID (RFC 8292, JWT ES256) + szyfrowanie treści aes128gcm (RFC 8291 / RFC 8188).
 * Wysyłka = POST na endpoint subskrypcji z nagłówkami Authorization: vapid …, Content-Encoding: aes128gcm, TTL, Urgency.
 * 404 / 410 albo klucze subskrypcji, które nie są punktem P-256 / sekretem 16 bajtów = subskrypcja nie zadziała nigdy (`gone`) – urządzenie znika; reszta błędów (także wyjątek szyfrowania
 * przy poprawnych kluczach) = `failed` (ponowienie).
 * Wołamy wyłącznie adresy usług push przeglądarek (domain/push-endpoint.ts): inny adres to `gone` bez żadnego żądania, a przekierowań nie
 * wykonujemy (`redirect: 'manual'`, 3xx = `failed`), więc ani wiersz sprzed sprawdzenia przy zapisie, ani odpowiedź usługi nie skierują serwera
 * na adres wewnętrzny (SSRF).
 * Klucz prywatny VAPID nie trafia do logów ani błędów.
 */
type Fetch = typeof fetch;
const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const fromB64u = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

/** HKDF-SHA256 (RFC 5869) */
function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, len: number): Buffer {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  const okm = createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest();
  return okm.subarray(0, len);
}

/**
 * Czy `p256dh` (base64url) to nieskompresowany punkt krzywej P-256 (65 bajtów, 0x04): tylko taki klucz da się użyć do ECDH z kluczem serwera. Sama długość i znaki
 * nie wystarczą: 65 przypadkowych bajtów zapisywało się jako urządzenie, a każda wysyłka rzucała (QA Q18). Node odrzuca punkt spoza krzywej przy computeSecret.
 */
export function isP256Point(p256dh: string): boolean {
  try {
    const point = fromB64u(p256dh);
    if (point.length !== 65 || point[0] !== 4) return false;
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    ecdh.computeSecret(point);
    return true;
  } catch {
    return false;
  }
}

/** klucze subskrypcji nadają się do szyfrowania: `p256dh` to punkt P-256, `auth` ma 16 bajtów (RFC 8291) */
export function validSubscriptionKeys(sub: Pick<PushSubscription, 'p256dh' | 'auth'>): boolean {
  try {
    return isP256Point(sub.p256dh) && fromB64u(sub.auth).length === 16;
  } catch {
    return false;
  }
}

/** Szyfrowanie treści dla jednej subskrypcji (RFC 8291): ECDH P-256 z kluczem subskrypcji, IKM z auth, rekord aes128gcm z nagłówkiem. */
export function encryptPayload(sub: Pick<PushSubscription, 'p256dh' | 'auth'>, payload: Buffer, opts: { salt?: Buffer; localKey?: ReturnType<typeof createECDH> } = {}): Buffer {
  const ua = fromB64u(sub.p256dh);
  const auth = fromB64u(sub.auth);
  if (ua.length !== 65 || auth.length !== 16) throw new Error('invalid subscription keys');
  const local = opts.localKey ?? createECDH('prime256v1');
  if (!opts.localKey) local.generateKeys();
  const as = local.getPublicKey();
  const shared = local.computeSecret(ua);
  const salt = opts.salt ?? randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]);
  const ikm = hkdf(auth, shared, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, body]);
}

/** JWT ES256 dla VAPID: aud = origin endpointu, exp ≤ 24 h, sub = kontakt operatora. */
export function vapidJwt(privateKeyB64u: string, publicKeyB64u: string, audience: string, subject: string, nowSec: number): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: audience, exp: nowSec + 12 * 3600, sub: subject })));
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: privateKeyB64u, x: b64u(fromB64u(publicKeyB64u).subarray(1, 33)), y: b64u(fromB64u(publicKeyB64u).subarray(33, 65)) }, format: 'jwk' });
  const sig = createSign('SHA256').update(`${header}.${claims}`).sign({ key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${b64u(sig)}`;
}

/** Para kluczy VAPID (jak `web-push generate-vapid-keys`): publiczny = 65 bajtów punktu P-256 (87 znaków base64url), prywatny = 32 bajty d. */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' }) as { d: string; x: string; y: string };
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)])), privateKey: jwk.d };
}

export class WebPushSender implements PushSender {
  #privateKey: string;
  constructor(private readonly o: { publicKey: string; privateKey: string; subject: string }, private readonly f: Fetch = fetch, private readonly now: () => number = Date.now, private readonly timeoutMs = 10_000) {
    if (!o.publicKey || !o.privateKey) throw new Error('WebPushSender requires the VAPID keys');
    this.#privateKey = o.privateKey;
  }
  toJSON() { return { type: 'WebPushSender', publicKey: this.o.publicKey }; }

  async send(sub: PushSubscription, payload: string, opts: { ttlSec?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' } = {}): Promise<PushSendResult> {
    if (pushEndpointProblem(sub.endpoint)) return { ok: false, error: 'gone' };
    const url = new URL(sub.endpoint);
    let body: Buffer;
    try {
      body = encryptPayload(sub, Buffer.from(payload, 'utf8'));
    } catch {
      // `gone` (urządzenie znika) tylko gdy to KLUCZE subskrypcji są nie do użycia (zły rozmiar, punkt spoza krzywej): nigdy nie zadziałają, więc nie ma sensu ponawiać. Wyjątek przy poprawnych
      // kluczach to awaria po naszej stronie (np. kryptografia po aktualizacji Node albo OpenSSL): `failed`, żeby awaria systemu nie skasowała wszystkich subskrypcji. To samo, gdy sprawdzenie
      // „czy to punkt P-256” zawodzi także na kluczu, o którym wiemy, że jest dobry (klucz publiczny VAPID tego serwera): wtedy zepsute jest sprawdzenie, nie subskrypcja.
      return { ok: false, error: !validSubscriptionKeys(sub) && isP256Point(this.o.publicKey) ? 'gone' : 'failed' };
    }
    try {
      const jwt = vapidJwt(this.#privateKey, this.o.publicKey, url.origin, this.o.subject, Math.floor(this.now() / 1000));
      const res = await this.f(sub.endpoint, {
        method: 'POST',
        headers: {
          authorization: `vapid t=${jwt}, k=${this.o.publicKey}`,
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(opts.ttlSec ?? 3600),
          urgency: opts.urgency ?? 'high',
        },
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'manual',
      });
      if (res.status >= 200 && res.status < 300) return { ok: true };
      return { ok: false, error: res.status === 404 || res.status === 410 ? 'gone' : 'failed' };
    } catch {
      return { ok: false, error: 'failed' };
    }
  }
}

/** skrót endpointu do logów i etykiet (bez tokenu subskrypcji) */
export const endpointHint = (endpoint: string): string => {
  try { return new URL(endpoint).host; } catch { return 'push'; }
};
