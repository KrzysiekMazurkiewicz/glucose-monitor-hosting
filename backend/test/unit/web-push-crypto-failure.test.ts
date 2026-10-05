import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * Wysyłka push: `gone` (urządzenie znika z konta) tylko wtedy, gdy KLUCZE subskrypcji są nie do użycia. Awaria kryptografii po naszej stronie (np. po aktualizacji Node albo OpenSSL)
 * przy poprawnych kluczach to `failed`: inaczej jedna awaria systemu skasowałaby wszystkie subskrypcje wszystkich kont (QA R2 / G). `node:crypto` jest tu podmieniony tak, żeby dało się
 * ją zepsuć na żądanie.
 */
const broken = vi.hoisted(() => ({ cipher: false, ecdh: false }));
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return {
    ...actual,
    createCipheriv: ((...args: Parameters<typeof actual.createCipheriv>) => {
      if (broken.cipher) throw new Error('error:0308010C:digital envelope routines::unsupported');
      return actual.createCipheriv(...args);
    }) as typeof actual.createCipheriv,
    createECDH: ((...args: Parameters<typeof actual.createECDH>) => {
      if (broken.ecdh) throw new Error('ECDH is not available');
      return actual.createECDH(...args);
    }) as typeof actual.createECDH,
  };
});

const { generateVapidKeys, WebPushSender } = await import('../../src/infra/web-push.js');

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc';
const vapid = generateVapidKeys();
const auth = () => randomBytes(16).toString('base64url');
function sender() {
  const calls: string[] = [];
  const f = (async (url: string) => { calls.push(url); return new Response(null, { status: 201 }); }) as unknown as typeof fetch;
  return { push: new WebPushSender({ ...vapid, subject: 'mailto:ops@example.test' }, f, () => 1_700_000_000_000, 50), calls };
}
beforeEach(() => { broken.cipher = false; broken.ecdh = false; });

describe('WebPushSender.send: gone tylko dla kluczy subskrypcji nie do użycia (QA R2 / G)', () => {
  it('klucze, które nie są punktem P-256 albo sekretem 16 bajtów: gone bez żądania (urządzenie znika)', async () => {
    const { push, calls } = sender();
    expect(await push.send({ endpoint: ENDPOINT, p256dh: 'B'.repeat(87), auth: auth() }, '{}')).toEqual({ ok: false, error: 'gone' });
    expect(await push.send({ endpoint: ENDPOINT, p256dh: generateVapidKeys().publicKey, auth: 'short' }, '{}')).toEqual({ ok: false, error: 'gone' });
    expect(await push.send({ endpoint: ENDPOINT, p256dh: '', auth: '' }, '{}')).toEqual({ ok: false, error: 'gone' });
    expect(calls).toEqual([]);
  });

  it('poprawne klucze i wyjątek szyfrowania (zepsute AES po stronie systemu): failed, nigdy gone, bez żądania', async () => {
    const { push, calls } = sender();
    broken.cipher = true;
    expect(await push.send({ endpoint: ENDPOINT, p256dh: generateVapidKeys().publicKey, auth: auth() }, '{}')).toEqual({ ok: false, error: 'failed' });
    expect(calls).toEqual([]);
  });

  it('zepsuty ECDH w całym procesie: sprawdzenie „czy to punkt P-256” zawodzi także na dobrym kluczu serwera, więc failed (zepsute jest sprawdzenie, nie subskrypcja)', async () => {
    const { push, calls } = sender();
    broken.ecdh = true;
    expect(await push.send({ endpoint: ENDPOINT, p256dh: generateVapidKeys().publicKey, auth: auth() }, '{}')).toEqual({ ok: false, error: 'failed' });
    expect(await push.send({ endpoint: ENDPOINT, p256dh: 'B'.repeat(87), auth: auth() }, '{}')).toEqual({ ok: false, error: 'failed' }); // przy zepsutej kryptografii nic nie jest „gone”
    expect(calls).toEqual([]);
  });

  it('sprawny system: poprawne klucze wychodzą, a usługa po swojej stronie nadal rozstrzyga (410 gone, 503 failed)', async () => {
    const { push, calls } = sender();
    const sub = { endpoint: ENDPOINT, p256dh: generateVapidKeys().publicKey, auth: auth() };
    expect(await push.send(sub, '{}')).toEqual({ ok: true });
    expect(calls).toEqual([ENDPOINT]);
    const flaky = new WebPushSender({ ...vapid, subject: 'mailto:ops@example.test' }, (async () => new Response(null, { status: 503 })) as unknown as typeof fetch);
    expect(await flaky.send(sub, '{}')).toEqual({ ok: false, error: 'failed' });
    const gone = new WebPushSender({ ...vapid, subject: 'mailto:ops@example.test' }, (async () => new Response(null, { status: 410 })) as unknown as typeof fetch);
    expect(await gone.send(sub, '{}')).toEqual({ ok: false, error: 'gone' });
  });
});
