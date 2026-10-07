import type { Ctx } from '../ctx.js';

export type ComponentState = 'operational' | 'degraded' | 'outage';
export type StatusComponent = { code: 'web' | 'instances' | 'alerts' | 'background'; state: ComponentState };

/** zadania pętli opieki, których błąd znaczy „alarmy / odczyty w panelu nie działają w pełni” (`alerts` = heartbeat sprzed podziału na ocenę i wysyłkę) */
const CARE_CRITICAL = ['glucose', 'glucoseOutage', 'alerts', 'alertsEvaluate', 'alertsFlush']; // glucoseOutage: masowa awaria pobierania z Nightscoutów (AUD-030)

interface Beat { loop: string; finished_at: Date; stale_after_ms: number; failed_tasks: string[] }

/**
 * Publiczny stan usługi – tylko stany komponentów i liczby, bez danych klientów; ten sam wynik dla każdego (cache).
 *  - web: odpowiada samo API,
 *  - instances: sondy Nightscoutów; pojedyncza niedziałająca instancja (np. błąd konfiguracji klienta) nie psuje statusu,
 *    pogorszenie od 20% niedziałających (min. 2), awaria od 50%,
 *  - alerts: pętla opieki orchestratora (odczyty i alarmy); bot Telegrama (TELEGRAM_BOT_TOKEN) stoi ⇒ pogorszenie (e-mail działa dalej),
 *  - background: pętla rozliczeń i utrzymania (płatności, zakładanie instancji, sondy, poczta).
 * Pętla bez przebiegu w ostatnich 3 interwałach (orchestrator_heartbeats) = awaria komponentu, zadanie z błędem = pogorszenie.
 * Bez żadnego heartbeatu (dev, testy, API bez orchestratora) komponentów orchestratora nie pokazujemy.
 * Całość: awaria, gdy nie działa większość instancji albo stoi cały orchestrator; inaczej pogorszenie, gdy którykolwiek komponent.
 */
export async function serviceState(ctx: Ctx, instances: { online: number; offline: number }): Promise<{ status: ComponentState; components: StatusComponent[] }> {
  const now = ctx.clock.now().getTime();
  const beats = (await ctx.db.query(
    `SELECT DISTINCT ON (loop) loop, finished_at, stale_after_ms, failed_tasks FROM orchestrator_heartbeats ORDER BY loop, finished_at DESC`,
  )).rows as Beat[];
  const loop = (name: string, critical?: string[]): ComponentState | null => {
    const b = beats.find((x) => x.loop === name);
    if (!b) return null;
    if (now - b.finished_at.getTime() > b.stale_after_ms) return 'outage';
    return b.failed_tasks.some((t) => !critical || critical.includes(t)) ? 'degraded' : 'operational';
  };

  const total = instances.online + instances.offline;
  const share = total ? instances.offline / total : 0;
  const inst: ComponentState = instances.offline >= 2 && share >= 0.5 ? 'outage' : instances.offline >= 2 && share >= 0.2 ? 'degraded' : 'operational';
  const components: StatusComponent[] = [{ code: 'web', state: 'operational' }, { code: 'instances', state: inst }];

  const care = loop('care', CARE_CRITICAL);
  // z konfiguracji, nie z ctx.telegram: status liczy API, a klienta bota ma tylko orchestrator (ten sam env)
  const bot = ctx.config.telegram.token ? loop('telegram') : null;
  if (care) components.push({ code: 'alerts', state: care === 'operational' && bot && bot !== 'operational' ? 'degraded' : care });
  const bg = loop('maintenance');
  if (bg) components.push({ code: 'background', state: bg });

  const status: ComponentState = inst === 'outage' || (care === 'outage' && bg === 'outage')
    ? 'outage'
    : components.some((c) => c.state !== 'operational') ? 'degraded' : 'operational';
  return { status, components };
}
