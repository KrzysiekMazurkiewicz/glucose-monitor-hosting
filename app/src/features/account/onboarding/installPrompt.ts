/*
 * Chrome (Android and desktop) offers installation through the `beforeinstallprompt` event. It fires once, early, and only if the
 * page meets the installability criteria (manifest, icons, HTTPS), so the listener is registered when the app starts (main.tsx)
 * and the event is kept here until the owner asks for it in the "add to home screen" instructions. Safari on iPhone has no such
 * event: there the instructions describe the Share menu.
 */

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep our own button, no mini-infobar
    deferred = e as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    emit();
  });
}

/** the saved install offer of this browser, null when there is none (or it was used) */
export function installOffer(): BeforeInstallPromptEvent | null {
  return deferred;
}

export function clearInstallOffer(): void {
  deferred = null;
  emit();
}

/** for useSyncExternalStore: the dialog follows the offer, also when the event arrives after it was opened */
export function subscribeInstallOffer(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** the visitor uses an iPhone or iPad (Safari, where installation goes through the Share menu) */
export function isIos(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof document !== 'undefined' && 'ontouchend' in document);
}
