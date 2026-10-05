import { describe, expect, it } from 'vitest';
import { deviceLabel, pushSupport, vapidKeyBytes } from './push';
import { normalizeHashRoute } from './hashRoute';

/* Web Push helper (P3 + P15, one module): support detection, the VAPID key as bytes, the device label, the e-mail link's hash route. */

describe('push helper', () => {
  it('jsdom has no PushManager: unsupported, nothing throws', () => {
    expect(pushSupport()).toEqual({ ok: false, reason: 'unsupported' });
  });

  it('turns the server VAPID key (base64url, 65 bytes of a P-256 point) into the bytes PushManager wants', () => {
    const key = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';
    const bytes = vapidKeyBytes(key);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4); // uncompressed point
  });

  it('a device label is short (browser · system) and never the full User-Agent', () => {
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('iPhone');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36')).toBe('Chrome · Android');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('Android');
    expect(deviceLabel('something else')).toBe('browser');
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
