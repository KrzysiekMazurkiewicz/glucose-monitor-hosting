/**
 * A pause of `ms` that ends at once with an AbortError when `signal` aborts (nobody waits for an answer the caller gave up on). A module of its
 * own, without React: the HTTP adapter uses it too, and qa/contract bundles that adapter on its own. The abort listener is removed when the
 * pause ends, so a long-lived signal does not collect one per pause.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
