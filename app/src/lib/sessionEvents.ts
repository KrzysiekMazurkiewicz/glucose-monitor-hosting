/**
 * Tiny event bus for "the server says the session is gone" (401 `invalid_token` / `unauthorized` on an authenticated call).
 * The HTTP adapter (and the mock, which mirrors it) emit it; AuthContext listens, flips the UI to "signed out" and announces it.
 * Kept outside React so adapters need no knowledge of the component tree.
 */
const bus = new EventTarget();
const NAME = 'gh-session-expired';

export function emitSessionExpired(): void {
  bus.dispatchEvent(new Event(NAME));
}

/** returns the unsubscribe function */
export function onSessionExpired(cb: () => void): () => void {
  bus.addEventListener(NAME, cb);
  return () => bus.removeEventListener(NAME, cb);
}
