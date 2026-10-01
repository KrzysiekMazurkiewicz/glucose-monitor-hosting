/** the order wizard chunk – the landing page's main call to action leads there */
export const loadWizard = () => import('@/features/wizard/WizardPage');

/** warm a lazy chunk once the browser is idle (no effect on the first paint; a failed prefetch is retried on navigation) */
export function prefetchWhenIdle(load: () => Promise<unknown>): () => void {
  const run = () => void load().catch(() => undefined);
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(run, { timeout: 4000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(run, 2000); // Safari has no requestIdleCallback
  return () => clearTimeout(id);
}
