import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceLabel, pushSupport, releasePushOnSignOut, subscribePush, unsubscribePush, vapidKeyBytes } from './push';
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

  it('the alarm e-mail link /#/alerts/act?token=…&action=ack is rewritten to the path route like the magic link, with the token in the fragment', () => {
    const calls: string[] = [];
    const w = { location: { hash: '#/alerts/act?token=v1.42.abc.9.sig&action=snooze', search: '' }, history: { replaceState: (_s: unknown, _t: string, url: string) => calls.push(url) } } as unknown as Window;
    expect(normalizeHashRoute(w)).toBe(true);
    // CONTRACT CHANGE (QA Q11): the token moves into the URL fragment (`#token=…`) instead of staying in the query, so it is not in the Referer of later requests nor in an access log
    expect(calls).toEqual(['/alerts/act?action=snooze#token=v1.42.abc.9.sig']);
    const other = { location: { hash: '#faq', search: '' }, history: { replaceState: () => undefined } } as unknown as Window;
    expect(normalizeHashRoute(other)).toBe(false);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

const KEY = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';

/** a browser with the Push API; `permission` is what the owner answers, `subscribed` = it already holds a subscription */
function fakeBrowser(o: { permission?: NotificationPermission; subscribed?: boolean } = {}) {
  const calls: string[] = [];
  let current: { endpoint: string; toJSON: () => unknown; unsubscribe: () => Promise<boolean> } | null = null;
  const made = {
    endpoint: ENDPOINT,
    toJSON: () => ({ endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: KEY, auth: 'k8JV6sjdbhAi1OTFoZ1qXg' } }),
    unsubscribe: vi.fn(async () => { calls.push('unsubscribe'); current = null; return true; }),
  };
  if (o.subscribed) current = made;
  const registration = { pushManager: { getSubscription: vi.fn(async () => current), subscribe: vi.fn(async () => (current = made)) } };
  Object.defineProperty(navigator, 'serviceWorker', { value: { register: vi.fn(async () => registration), ready: Promise.resolve(registration), getRegistration: vi.fn(async () => registration) }, configurable: true });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: o.permission ?? 'granted', requestPermission: vi.fn(async () => o.permission ?? 'granted') });
  return { calls, made, registration };
}

describe('subscribePush outcomes', () => {
  it('granted: subscribes, saves the subscription on the account and says ok', async () => {
    const b = fakeBrowser({ permission: 'granted' });
    const save = vi.fn(async () => ({ devices: 1 }));
    expect(await subscribePush({ savePushSubscription: save }, KEY)).toBe('ok');
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ endpoint: ENDPOINT, keys: { p256dh: KEY, auth: 'k8JV6sjdbhAi1OTFoZ1qXg' } }));
    expect(b.registration.pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it('denied (blocked in the browser) and dismissed (the prompt was closed, "default") are different outcomes: nothing is subscribed or saved in either (QA F6)', async () => {
    for (const [permission, outcome] of [['denied', 'denied'], ['default', 'dismissed']] as const) {
      const b = fakeBrowser({ permission });
      const save = vi.fn(async () => ({ devices: 1 }));
      expect(await subscribePush({ savePushSubscription: save }, KEY), permission).toBe(outcome);
      expect(save).not.toHaveBeenCalled();
      expect(b.registration.pushManager.subscribe).not.toHaveBeenCalled();
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });

  it('unsupported without the Push API, failed when the account side refuses the subscription', async () => {
    expect(await subscribePush({ savePushSubscription: vi.fn() }, KEY)).toBe('unsupported');
    fakeBrowser({ permission: 'granted' });
    expect(await subscribePush({ savePushSubscription: vi.fn(async () => { throw new Error('409'); }) }, KEY)).toBe('failed');
  });
});

describe('subscribePush and the server VAPID key (AUD-150)', () => {
  const OLD_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-old';
  /** a browser that already holds a subscription made with `existingKey` (raw bytes); `subscribe` makes a new one with the key it is given */
  function browserWith(existingKey: ArrayBuffer | null) {
    const calls: string[] = [];
    const sub = (endpoint: string, key: ArrayBuffer | null) => ({
      endpoint,
      options: { applicationServerKey: key, userVisibleOnly: true },
      toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: KEY, auth: 'k8JV6sjdbhAi1OTFoZ1qXg' } }),
      unsubscribe: vi.fn(async () => { calls.push(`unsubscribe ${endpoint}`); current = null; return true; }),
    });
    const old = sub(OLD_ENDPOINT, existingKey);
    let current: ReturnType<typeof sub> | null = old;
    const subscribe = vi.fn(async (o: { applicationServerKey: Uint8Array }) => {
      calls.push('subscribe');
      current = sub(ENDPOINT, o.applicationServerKey.slice().buffer);
      return current;
    });
    const registration = { pushManager: { getSubscription: vi.fn(async () => current), subscribe } };
    Object.defineProperty(navigator, 'serviceWorker', { value: { register: vi.fn(async () => registration), ready: Promise.resolve(registration), getRegistration: vi.fn(async () => registration) }, configurable: true });
    vi.stubGlobal('PushManager', class {});
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn(async () => 'granted') });
    return { calls, subscribe, old };
  }

  it('inny applicationServerKey (the server keys changed, e.g. a move to a VPS): the old subscription is dropped, a new one is made with the current key and THAT endpoint goes to the account', async () => {
    const b = browserWith(new Uint8Array(65).fill(7).buffer);
    const save = vi.fn(async () => ({ devices: 1 }));
    expect(await subscribePush({ savePushSubscription: save }, KEY)).toBe('ok');
    expect(b.calls).toEqual([`unsubscribe ${OLD_ENDPOINT}`, 'subscribe']);
    expect(b.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(KEY) });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ endpoint: ENDPOINT }));
  });

  it('a subscription without a server key (null) is replaced too; one made with the current key is reused as it is', async () => {
    const none = browserWith(null);
    expect(await subscribePush({ savePushSubscription: vi.fn(async () => ({ devices: 1 })) }, KEY)).toBe('ok');
    expect(none.calls).toEqual([`unsubscribe ${OLD_ENDPOINT}`, 'subscribe']);
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;

    const same = browserWith(vapidKeyBytes(KEY).buffer);
    const save = vi.fn(async () => ({ devices: 1 }));
    expect(await subscribePush({ savePushSubscription: save }, KEY)).toBe('ok');
    expect(same.calls).toEqual([]);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ endpoint: OLD_ENDPOINT }));
  });
});

describe('unsubscribePush', () => {
  it('removes the device on the account first, then unsubscribes the browser; false when this browser was not subscribed', async () => {
    const b = fakeBrowser({ subscribed: true });
    const del = vi.fn(async () => { b.calls.push('delete'); });
    expect(await unsubscribePush({ deletePushSubscription: del })).toBe(true);
    expect(del).toHaveBeenCalledWith(ENDPOINT);
    expect(b.calls).toEqual(['delete', 'unsubscribe']);
    expect(await unsubscribePush({ deletePushSubscription: del })).toBe(false); // nothing left to remove
    expect(del).toHaveBeenCalledTimes(1);
  });

  it('a failed request does not leave the browser subscribed (the error is rethrown after both were tried); a failed browser unsubscribe does not hide a successful removal', async () => {
    const b = fakeBrowser({ subscribed: true });
    await expect(unsubscribePush({ deletePushSubscription: vi.fn(async () => { throw new Error('offline'); }) })).rejects.toThrow('offline');
    expect(b.made.unsubscribe).toHaveBeenCalledTimes(1);

    const c = fakeBrowser({ subscribed: true });
    c.made.unsubscribe.mockRejectedValueOnce(new Error('already gone'));
    expect(await unsubscribePush({ deletePushSubscription: vi.fn(async () => undefined) })).toBe(true);
  });
});

describe('releasePushOnSignOut', () => {
  it('takes this browser off the account, never throws and never holds the sign-out longer than the limit (QA F4)', async () => {
    const b = fakeBrowser({ subscribed: true });
    const del = vi.fn(async () => { b.calls.push('delete'); });
    await releasePushOnSignOut({ deletePushSubscription: del });
    expect(b.calls).toEqual(['delete', 'unsubscribe']);

    fakeBrowser({ subscribed: true });
    await expect(releasePushOnSignOut({ deletePushSubscription: vi.fn(async () => { throw new Error('offline'); }) })).resolves.toBeUndefined();

    // a server that never answers: the sign-out goes on after the limit
    fakeBrowser({ subscribed: true });
    vi.useFakeTimers();
    let released = false;
    const p = releasePushOnSignOut({ deletePushSubscription: () => new Promise<void>(() => undefined) }, 3000).then(() => { released = true; });
    await vi.advanceTimersByTimeAsync(2999);
    expect(released).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await p;
    expect(released).toBe(true);
  });

  it('a browser without the Push API (or without a subscription) is a no-op', async () => {
    const del = vi.fn();
    await releasePushOnSignOut({ deletePushSubscription: del });
    fakeBrowser({ subscribed: false });
    await releasePushOnSignOut({ deletePushSubscription: del });
    expect(del).not.toHaveBeenCalled();
  });
});
