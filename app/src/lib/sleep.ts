/**
 * A pause of `ms` that ends at once with an AbortError when `signal` aborts (nobody waits for an answer the caller gave up on). A module of its
 * own, without React: the HTTP adapter uses it too, and qa/contract bundles that adapter on its own.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });
}
