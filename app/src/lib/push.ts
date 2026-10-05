import type { GlucoApi } from '@/api/ports';

/*
 * Web Push of this browser: ONE module for Pierwsze kroki and Powiadomienia (P3 + P15). The service worker (public/sw.js: push only, no
 * offline cache, it shows the alarm with "On it" / "Snooze" buttons) is registered lazily, the moment the owner turns notifications on,
 * never at app start. The browser subscribes with the server's VAPID public key (GET /v1/me/onboarding → pushPublicKey, or GET
 * /v1/me/alerts → channels.push.publicKey) and the subscription goes to PUT /v1/me/push-subscriptions; from then on the server sends the
 * account's alarms to every such device. iPhone: works only from the home-screen app (iOS 16.4+) and never breaks through "Do Not Disturb".
 */

export const SW_PATH = '/sw.js';

export type PushOutcome = 'ok' | 'denied' | 'unsupported' | 'failed';

/** the browser can subscribe to push at all (service worker + PushManager + Notification, secure context); `reason` says why not */
export function pushSupport(): { ok: boolean; reason: 'unsupported' | 'insecure' | null } {
  try {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return { ok: false, reason: 'unsupported' };
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return { ok: false, reason: 'unsupported' };
    if (window.isSecureContext === false) return { ok: false, reason: 'insecure' };
    return { ok: true, reason: null };
  } catch {
    return { ok: false, reason: 'unsupported' };
  }
}

export const pushSupported = (): boolean => pushSupport().ok;

/** the server key is base64url; PushManager wants the raw bytes */
export function vapidKeyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64url.length % 4)) % 4);
  const b64 = (base64url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

/** short device label for the list of devices ("Chrome · Android"), never the full User-Agent */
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
    const reg = await navigator.serviceWorker.register(SW_PATH, { scope: '/' });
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

/** the push subscription of THIS browser, if there is one (no service worker registered yet = never subscribed here) */
export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    return (await reg?.pushManager.getSubscription()) ?? null;
  } catch {
    return null;
  }
}

/** turns push off on this browser: unsubscribes it and removes the device on the account; false when this browser was not subscribed */
export async function unsubscribePush(api: Pick<GlucoApi, 'deletePushSubscription'>): Promise<boolean> {
  const sub = await currentPushSubscription();
  if (!sub) return false;
  const endpoint = sub.endpoint;
  try {
    await sub.unsubscribe();
  } catch {
    /* the account side is removed anyway */
  }
  await api.deletePushSubscription(endpoint);
  return true;
}
