import type { PushSubscriptionInput } from '@/api/types';

/*
 * Web Push of this browser (P15). The service worker (public/sw.js) shows the alarm with "On it" / "Snooze" buttons and answers
 * POST /v1/alerts/act with the token from the payload. Subscribing needs the VAPID public key from GET /v1/me/alerts; the
 * subscription goes to POST /v1/me/alerts/push as the owner's push channel. iPhone: works only from the home-screen app (iOS 16.4+)
 * and never breaks through "Do Not Disturb".
 */

export const SW_PATH = '/sw.js';

export function pushSupport(): { ok: boolean; reason: 'unsupported' | 'insecure' | null } {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return { ok: false, reason: 'unsupported' };
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return { ok: false, reason: 'unsupported' };
  if (!window.isSecureContext) return { ok: false, reason: 'insecure' };
  return { ok: true, reason: null };
}

/** registers the worker once (idempotent); the browser keeps it between visits */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupport().ok) return null;
  try {
    return await navigator.serviceWorker.register(SW_PATH, { scope: '/' });
  } catch {
    return null;
  }
}

const b64uToBytes = (s: string): Uint8Array => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob(`${s}${pad}`.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const bytesToB64u = (b: ArrayBuffer | null): string => (b ? btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : '');

export function toInput(sub: PushSubscription, label?: string): PushSubscriptionInput {
  return { endpoint: sub.endpoint, keys: { p256dh: bytesToB64u(sub.getKey('p256dh')), auth: bytesToB64u(sub.getKey('auth')) }, ...(label ? { label } : {}) };
}

/** short device label for the recipients list (no user agent string, which would be personal data of a kind) */
export function deviceLabel(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Browser';
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupport().ok) return null;
  const reg = (await navigator.serviceWorker.getRegistration(SW_PATH)) ?? (await registerServiceWorker());
  if (!reg) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** asks for permission and subscribes; 'denied' when the browser blocks notifications */
export async function subscribeToPush(publicKey: string): Promise<PushSubscriptionInput | 'denied'> {
  const reg = (await navigator.serviceWorker.getRegistration(SW_PATH)) ?? (await registerServiceWorker());
  if (!reg) throw new Error('service worker unavailable');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  const existing = await reg.pushManager.getSubscription();
  const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(publicKey) as BufferSource }));
  return toInput(sub, deviceLabel());
}

/** unsubscribes this browser; returns the endpoint to tell the backend (null when there was none) */
export async function unsubscribeFromPush(): Promise<string | null> {
  const sub = await currentPushSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  try { await sub.unsubscribe(); } catch { /* the backend side is removed anyway */ }
  return endpoint;
}
