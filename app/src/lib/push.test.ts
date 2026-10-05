import { describe, expect, it } from 'vitest';
import { deviceLabel, pushSupport, toInput } from './push';
import { normalizeHashRoute } from './hashRoute';

/* Web Push helper (P15): support detection, the subscription as the backend wants it, the e-mail link's hash route. */

describe('push helper', () => {
  it('jsdom has no PushManager: unsupported, nothing throws', () => {
    expect(pushSupport()).toEqual({ ok: false, reason: 'unsupported' });
  });

  it('turns a browser PushSubscription into the POST /v1/me/alerts/push body (base64url keys, device label)', () => {
    const key = (n: number) => new Uint8Array(Array.from({ length: n }, (_, i) => (i * 7 + 3) % 256)).buffer;
    const sub = { endpoint: 'https://push.example/send/abc', getKey: (name: string) => (name === 'p256dh' ? key(65) : key(16)) } as unknown as PushSubscription;
    const out = toInput(sub, 'iPhone');
    expect(out.endpoint).toBe('https://push.example/send/abc');
    expect(out.keys.p256dh).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(out.keys.auth).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(out.label).toBe('iPhone');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('iPhone');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('Android');
    expect(deviceLabel('something else')).toBe('Browser');
  });

  it('the alarm e-mail link /#/alerts/act?token=…&action=ack is rewritten to the path route like the magic link', () => {
    const calls: string[] = [];
    const w = { location: { hash: '#/alerts/act?token=v1.42.abc.9.sig&action=snooze', search: '' }, history: { replaceState: (_s: unknown, _t: string, url: string) => calls.push(url) } } as unknown as Window;
    expect(normalizeHashRoute(w)).toBe(true);
    expect(calls).toEqual(['/alerts/act?token=v1.42.abc.9.sig&action=snooze']);
    const other = { location: { hash: '#faq', search: '' }, history: { replaceState: () => undefined } } as unknown as Window;
    expect(normalizeHashRoute(other)).toBe(false);
  });
});
