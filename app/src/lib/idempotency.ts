import { useCallback, useRef } from 'react';

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Holds one Idempotency-Key per logical operation ("attempt").
 * - the key is reused while the same operation is retried (e.g. after a network error, double click),
 *   so the backend never charges / provisions twice;
 * - a new key is issued when the payload fingerprint changes or after a definitive answer
 *   (success or an ApiError that is not a network failure) – call `settle()` for that.
 */
export function useIdempotencyKey() {
  const state = useRef<{ key: string; fingerprint: string } | null>(null);

  const keyFor = useCallback((fingerprint: string): string => {
    if (!state.current || state.current.fingerprint !== fingerprint) {
      state.current = { key: newIdempotencyKey(), fingerprint };
    }
    return state.current.key;
  }, []);

  const settle = useCallback(() => {
    state.current = null;
  }, []);

  return { keyFor, settle };
}
