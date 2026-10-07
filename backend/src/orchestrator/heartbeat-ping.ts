import type { AppConfig } from '../config.js';
import type { Ctx } from '../ctx.js';

/** ping strażnika czeka najwyżej tyle (healthchecks.io odpowiada w ułamku sekundy; wiszący nie może trzymać pętli alarmów) */
export const HEARTBEAT_PING_TIMEOUT_MS = 5_000;

/** ostrzeżenie przy starcie orchestratora w produkcji bez strażnika (pinguje tylko orchestrator, więc nie lista production-config wspólna z API) */
export function heartbeatStartupWarning(config: Pick<AppConfig, 'env' | 'alertsHeartbeatUrl'>): string | null {
  if (config.env !== 'production' || config.alertsHeartbeatUrl) return null;
  return 'ALERTS_HEARTBEAT_URL is empty: a stopped alarm engine (power cut, hung loop, crash loop) notifies nobody – set a healthchecks.io ping URL (docs/ORCHESTRATOR.md)';
}

/** adres pingu: sukces = sam URL, błąd = `<URL>/fail` (konwencja healthchecks.io) */
export function heartbeatPingUrl(base: string, ok: boolean): string {
  if (ok) return base;
  const u = new URL(base);
  u.pathname = `${u.pathname.replace(/\/$/, '')}/fail`;
  return u.toString();
}

/**
 * Zewnętrzny strażnik silnika alarmów (AUD-018): po przebiegu care pętla woła ten ping – sukces, gdy ocena i wysyłka alarmów skończyły się bez błędu,
 * `/fail`, gdy któraś zawiodła. Brak pingu przez okres + grace (zgaszony serwer, zawieszona pętla) = powiadomienie od healthchecks.io.
 * Żądanie bez treści i bez danych osobowych; błąd albo przekroczony czas tylko w logu – nigdy wyjątek do ticku.
 */
export async function pingAlertsHeartbeat(ctx: Ctx, ok: boolean, timeoutMs = HEARTBEAT_PING_TIMEOUT_MS): Promise<'sent' | 'skipped' | 'failed'> {
  const base = ctx.config.alertsHeartbeatUrl;
  if (!base) return 'skipped';
  try {
    const res = await fetch(heartbeatPingUrl(base, ok), { method: 'GET', signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (!res.ok) {
      ctx.log.warn({ status: res.status, ok }, 'alerts heartbeat ping rejected');
      return 'failed';
    }
    return 'sent';
  } catch (e) {
    ctx.log.warn({ err: (e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message, ok }, 'alerts heartbeat ping failed');
    return 'failed';
  }
}
