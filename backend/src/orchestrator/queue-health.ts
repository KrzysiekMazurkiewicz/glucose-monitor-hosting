import type { Ctx } from '../ctx.js';

/**
 * Zdrowie kolejki zadań (AUD-119): worker BullMQ, który przestał brać zadania, nie zatrzymuje pętli, więc /healthz był zielony, a wpłaty i zakładanie
 * instancji stały. Mierzymy skutek: wiek najstarszego webhooka w statusie `received` i najdłużej stojącej instancji w `provisioning` (bez postępu sagi).
 * Przekroczenie progów (QUEUE_WEBHOOK_MAX_AGE_MINUTES, QUEUE_PROVISIONING_MAX_AGE_MINUTES) = problem: /healthz 503 i zadanie `queueHealth` z błędem
 * w heartbeat pętli utrzymania. Tylko liczby, bez identyfikatorów i danych klientów.
 */
export interface QueueHealth { checkedAt: number; oldestReceivedWebhookMin: number | null; stuckProvisioningMin: number | null; problems: ('webhooks' | 'provisioning')[] }

let latest: QueueHealth | null = null;
/** ostatni pomiar (pętla utrzymania); null przed pierwszym */
export const latestQueueHealth = (): QueueHealth | null => latest;

export async function checkQueueHealth(ctx: Ctx): Promise<QueueHealth> {
  const now = ctx.clock.now().getTime();
  const minutes = (at: Date | null | undefined) => (at ? Math.floor((now - new Date(at).getTime()) / 60_000) : null);
  const webhook = minutes((await ctx.db.query(`SELECT min(received_at) AS at FROM webhook_events WHERE status='received'`)).rows[0]?.at);
  const provisioning = minutes((await ctx.db.query(`SELECT min(updated_at) AS at FROM instances WHERE status='provisioning' AND host_id=$1`, [ctx.config.hostId])).rows[0]?.at);
  const t = ctx.config.queueHealth;
  const problems: QueueHealth['problems'] = [];
  if (webhook !== null && webhook > t.webhookMaxAgeMin) problems.push('webhooks');
  if (provisioning !== null && provisioning > t.provisioningMaxAgeMin) problems.push('provisioning');
  latest = { checkedAt: now, oldestReceivedWebhookMin: webhook, stuckProvisioningMin: provisioning, problems };
  return latest;
}
