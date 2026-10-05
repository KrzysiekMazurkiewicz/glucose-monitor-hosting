import { vi } from 'vitest';

/*
 * A browser with the Push API for component tests: service worker registration, PushManager, Notification. It remembers its subscription like a
 * real one (getSubscription returns what subscribe made until unsubscribe), so "this browser is on" and "turn off on this device" can be tested.
 * Tests that use it restore the globals in afterEach with `removePushBrowser()`.
 */

export const PUSH_TEST_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';
export const PUSH_TEST_KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'k8JV6sjdbhAi1OTFoZ1qXg' };

export function installPushBrowser(o: { permission?: NotificationPermission; subscribed?: boolean } = {}) {
  let current: PushSub | null = null;
  const calls: string[] = [];
  const subscription: PushSub = {
    endpoint: PUSH_TEST_ENDPOINT,
    toJSON: () => ({ endpoint: PUSH_TEST_ENDPOINT, expirationTime: null, keys: PUSH_TEST_KEYS }),
    unsubscribe: vi.fn(async () => { calls.push('unsubscribe'); current = null; return true; }),
  };
  if (o.subscribed) current = subscription;
  const registration = { pushManager: { getSubscription: vi.fn(async () => current), subscribe: vi.fn(async () => (current = subscription)) } };
  const requestPermission = vi.fn(async () => o.permission ?? 'granted');
  Object.defineProperty(navigator, 'serviceWorker', {
    value: { register: vi.fn(async () => registration), ready: Promise.resolve(registration), getRegistration: vi.fn(async () => registration) },
    configurable: true,
  });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: o.permission ?? 'granted', requestPermission });
  return { subscription, registration, requestPermission, calls };
}

export function removePushBrowser() {
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
}

interface PushSub { endpoint: string; toJSON: () => unknown; unsubscribe: () => Promise<boolean> }
