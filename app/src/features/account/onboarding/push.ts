import type { GlucoApi } from '@/api/ports';

/*
 * Web Push from the browser: the "install the app" step is done when this account has a push subscription on at least one device.
 * The service worker (/sw.js, push only, no offline cache) is registered here, lazily, the moment the owner turns notifications on;
 * the browser subscribes with the server's VAPID public key (GET /v1/me/onboarding → pushPublicKey) and the subscription goes to
 * PUT /v1/me/push-subscriptions. iPhone: works only from the home-screen app (iOS 16.4+), so the instructions come first there.
 */

export type PushOutcome = 'ok' | 'denied' | 'unsupported' | 'failed';

/** the browser can subscribe to push at all (service worker + PushManager + Notification) */
export function pushSupported(): boolean {
  try {
    return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  } catch {
    return false;
  }
}

/** the server key is base64url; PushManager wants the raw bytes */
export function vapidKeyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64url.length % 4)) % 4);
  const b64 = (base64url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

/** short device label for the list of devices ("Chrome na Androidzie"), never the full User-Agent */
export function deviceLabel(ua: string = navigator.userAgent): string {
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [browser, os].filter(Boolean).join(' · ') || 'browser';
}

/** asks for permission, registers the service worker, subscribes and saves the subscription on the account */
export async function subscribePush(api: Pick<GlucoApi, 'savePushSubscription'>, publicKey: string): Promise<PushOutcome> {
  if (!pushSupported()) return 'unsupported';
  let permission: NotificationPermission;
  try {
    permission = await Notification.requestPermission();
  } catch {
    return 'failed';
  }
  if (permission !== 'granted') return 'denied';
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    const ready = await navigator.serviceWorker.ready.then(() => reg, () => reg);
    const existing = await ready.pushManager.getSubscription();
    const sub = existing ?? (await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(publicKey) }));
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return 'failed';
    await api.savePushSubscription({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }, expirationTime: json.expirationTime ?? null, device: deviceLabel() });
    return 'ok';
  } catch {
    return 'failed';
  }
}
