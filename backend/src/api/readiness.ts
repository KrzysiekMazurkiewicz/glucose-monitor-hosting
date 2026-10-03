export type ReadyCheck = () => Promise<unknown>;
export type ReadyStatus = 'ok' | 'fail';

/** Limit na jedną zależność: pula pg bez połączenia i ioredis potrafią czekać bez końca, a sonda musi odpowiedzieć przed swoim timeoutem. */
export const READY_CHECK_TIMEOUT_MS = 2000;

function within(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout after ${ms} ms`)), ms);
    p.then(() => { clearTimeout(t); resolve(); }, (e: unknown) => { clearTimeout(t); reject(e); });
  });
}

/** Wszystkie sprawdzenia równolegle. `errors` (komunikaty) tylko do logu serwera, odpowiedź HTTP dostaje same statusy. */
export async function runReadyChecks(checks: Record<string, ReadyCheck>, timeoutMs = READY_CHECK_TIMEOUT_MS) {
  const status: Record<string, ReadyStatus> = {};
  const errors: Record<string, string> = {};
  await Promise.all(Object.entries(checks).map(async ([name, fn]) => {
    try {
      await within(Promise.resolve().then(fn), timeoutMs);
      status[name] = 'ok';
    } catch (e) {
      status[name] = 'fail';
      errors[name] = (e as Error)?.message ?? String(e);
    }
  }));
  return { ok: Object.values(status).every((s) => s === 'ok'), status, errors };
}
