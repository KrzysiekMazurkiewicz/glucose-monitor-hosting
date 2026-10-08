import type { GlucoApi } from '@/api/ports';

/*
 * Web Push of this browser: ONE module for Pierwsze kroki and Powiadomienia (P3 + P15). The service worker (public/sw.js: push only, no
 * offline cache, it shows the alarm with "On it" / "Snooze" buttons) is registered lazily, the moment the owner turns notifications on,
 * never at app start. The browser subscribes with the server's VAPID public key (GET /v1/me/onboarding → pushPublicKey, or GET
 * /v1/me/alerts → channels.push.publicKey) and the subscription goes to PUT /v1/me/push-subscriptions; from then on the server sends the
 * account's alarms to every such device. iPhone: works only from the home-screen app (iOS 16.4+) and never breaks through "Do Not Disturb".
 */

export const SW_PATH = '/sw.js';

/**
 * ok = this browser is subscribed and saved on the account; denied = the browser blocks notifications for the site (settings, not another prompt);
 * dismissed = the permission prompt was closed without an answer ("default": ask again); unsupported = no Push API here; failed = anything else.
 */
export type PushOutcome = 'ok' | 'denied' | 'dismissed' | 'unsupported' | 'failed';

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

/**
 * the browser's subscription was made with another server key than `key` (the VAPID pair changed, e.g. a move to a new server): the push service refuses every
 * send to it, so it has to be replaced (AUD-150). A browser without `PushSubscription.options` gives nothing to compare: its subscription is kept, as before.
 */
function madeWithOtherKey(sub: PushSubscription, key: Uint8Array): boolean {
  const options: PushSubscriptionOptions | undefined = sub.options;
  if (!options) return false;
  if (!options.applicationServerKey) return true;
  const have = new Uint8Array(options.applicationServerKey);
  return have.length !== key.length || have.some((b, i) => b !== key[i]);
}

/** asks for permission, registers the service worker, subscribes (again, when the server key changed) and saves the subscription on the account */
export async function subscribePush(api: Pick<GlucoApi, 'savePushSubscription'>, publicKey: string): Promise<PushOutcome> {
  if (!pushSupported()) return 'unsupported';
  let permission: NotificationPermission;
  try {
    permission = await Notification.requestPermission();
  } catch {
    return 'failed';
  }
  if (permission === 'denied') return 'denied';
  if (permission !== 'granted') return 'dismissed'; // "default": the prompt was closed without a choice, so asking again is possible
  try {
    const reg = await navigator.serviceWorker.register(SW_PATH, { scope: '/' });
    const ready = await navigator.serviceWorker.ready.then(() => reg, () => reg);
    const key = vapidKeyBytes(publicKey);
    let existing = await ready.pushManager.getSubscription();
    // saving the old one again would show "on" while no alarm reaches this device: drop it and subscribe with the current key (AUD-150)
    if (existing && madeWithOtherKey(existing, key)) {
      await existing.unsubscribe();
      existing = null;
    }
    const sub = existing ?? (await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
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

/**
 * this browser holds a push subscription – the sign-out asks before turning it off (AUD-026). Bounded: a service worker that does not answer within `timeoutMs`
 * counts as none, so the sign-out never waits on it and leaves push as it is.
 */
export async function hasPushSubscription(timeoutMs = 1500): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    return !!(await Promise.race([currentPushSubscription(), limit]));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * turns push off on this browser: removes the device on the account and unsubscribes the browser; false when this browser was not subscribed.
 * Both are always attempted (a failed request must not leave the browser subscribed, a failed unsubscribe must not leave the device on the account);
 * the account side's error, if any, is rethrown at the end so the caller can say so.
 */
export async function unsubscribePush(api: Pick<GlucoApi, 'deletePushSubscription'>): Promise<boolean> {
  const sub = await currentPushSubscription();
  if (!sub) return false;
  let failure: unknown = null;
  try {
    await api.deletePushSubscription(sub.endpoint);
  } catch (e) {
    failure = e;
  }
  try {
    await sub.unsubscribe();
  } catch {
    /* the account side is the one that stops the alarms */
  }
  if (failure) throw failure;
  return true;
}

/**
 * sign-out with "Turn off the alarms here" (AUD-026: only on that answer): takes THIS browser off the account's push devices before the session goes, so
 * the alarms of this account stop reaching a shared computer. Best effort and bounded: it never fails the sign-out and never holds it for longer than `timeoutMs`.
 */
export async function releasePushOnSignOut(api: Pick<GlucoApi, 'deletePushSubscription'>, timeoutMs = 3000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); });
  try {
    await Promise.race([unsubscribePush(api).then(() => undefined, () => undefined), limit]);
  } finally {
    clearTimeout(timer);
  }
}
