import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { ensurePushChannel, prunePushChannel } from './alert-channels.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';

/*
 * Powiadomienia push w przeglądarce (Web Push): subskrypcje urządzeń konta.
 * - Przeglądarka rejestruje service worker i subskrybuje push kluczem publicznym VAPID (GET /v1/me/onboarding → `pushPublicKey`), a potem
 *   oddaje nam endpoint i klucze szyfrowania (PUT /v1/me/push-subscriptions). Jedna przeglądarka = jedna subskrypcja (endpoint unikalny);
 *   powtórka tylko odświeża `last_seen_at`, a endpoint z innego konta przechodzi na nowe (ta sama przeglądarka, inne logowanie).
 * - DELETE /v1/me/push-subscriptions z tym samym endpointem usuwa subskrypcję (wylogowanie, cofnięta zgoda). Cudzy endpoint = 204 bez zmian.
 * - Pierwsze kroki › „Zainstaluj aplikację” liczy subskrypcje konta (P3). Bez klucza publicznego trasy odpowiadają 409 `push_not_configured`.
 * - Alarmy (P15): to są jedyne urządzenia, na które idzie push. Zapis subskrypcji zakłada też kanał push właściciela konta w alert_channels
 *   (odbiorca-właściciel, `ensurePushChannel`), a usunięcie ostatniego urządzenia zdejmuje ten kanał (`prunePushChannel`). Sama wysyłka
 *   (VAPID + aes128gcm) to infra/web-push.ts, wołana z alerts.ts; 404 / 410 z usługi push usuwa urządzenie stąd.
 * - Audyt bez endpointu (adres u dostawcy push jest nieodgadywalnym tokenem, nie ma czego logować).
 */

const b64url = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+=*$/);

export const pushSubscriptionBody = z
  .object({
    endpoint: z.string().url().max(2048).refine((u) => u.startsWith('https://'), { message: 'endpoint must be https' }),
    keys: z.object({ p256dh: b64url, auth: b64url }).strict(),
    /** z PushSubscription.toJSON(); przyjmowany, ale nie zapisywany (odnowienie robi przeglądarka) */
    expirationTime: z.number().nullable().optional(),
    /** etykieta urządzenia w interfejsie (np. „Chrome na Androidzie”), bez pełnego User-Agenta */
    device: z.string().trim().max(80).optional(),
  })
  .strict();
export type PushSubscriptionBody = z.infer<typeof pushSubscriptionBody>;

export const pushUnsubscribeBody = z.object({ endpoint: z.string().url().max(2048) }).strict();

export interface PushSubscriptionsView {
  /** ile urządzeń konta ma subskrypcję */
  devices: number;
}

export const pushAvailable = (ctx: Ctx): boolean => !!ctx.config.push.publicKey;

function assertConfigured(ctx: Ctx): void {
  if (!pushAvailable(ctx)) throw new ProblemError(409, 'push_not_configured', 'Web Push is not configured on this server (PUSH_VAPID_PUBLIC_KEY)');
}

export async function countPushDevices(ctx: Ctx, accountId: string): Promise<number> {
  return (await ctx.db.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE account_id=$1', [accountId])).rows[0]!.n as number;
}

/** PUT /v1/me/push-subscriptions – zapisz subskrypcję tej przeglądarki (idempotentnie po endpoincie) */
export async function savePushSubscription(ctx: Ctx, accountId: string, b: PushSubscriptionBody): Promise<PushSubscriptionsView> {
  assertConfigured(ctx);
  const now = ctx.clock.now();
  const inserted = await withTx(ctx.db, async (tx) => {
    // ta sama przeglądarka mogła być zapisana na inne konto: tamto traci urządzenie (a z ostatnim – kanał push właściciela)
    const before = (await tx.query('SELECT account_id FROM push_subscriptions WHERE endpoint=$1 FOR UPDATE', [b.endpoint])).rows[0] as { account_id: string } | undefined;
    const r = await tx.query(
      `INSERT INTO push_subscriptions(account_id, endpoint, p256dh, auth, user_agent, created_at, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$6)
       ON CONFLICT (endpoint) DO UPDATE SET account_id = EXCLUDED.account_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
         user_agent = COALESCE(EXCLUDED.user_agent, push_subscriptions.user_agent), last_seen_at = EXCLUDED.last_seen_at
       RETURNING (xmax = 0) AS inserted`,
      [accountId, b.endpoint, b.keys.p256dh, b.keys.auth, b.device ?? null, now],
    );
    if (before && before.account_id !== accountId) await prunePushChannel(tx, before.account_id);
    await ensurePushChannel(tx, accountId, now);
    return !!r.rows[0]!.inserted;
  });
  if (inserted) await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'push.subscribed', entityType: 'account', entityId: accountId, meta: { device: b.device ?? null } });
  return { devices: await countPushDevices(ctx, accountId) };
}

/** DELETE /v1/me/push-subscriptions – usuń subskrypcję tej przeglądarki; cudzy albo nieznany endpoint niczego nie zmienia */
export async function deletePushSubscription(ctx: Ctx, accountId: string, endpoint: string): Promise<void> {
  const now = ctx.clock.now();
  const removed = await withTx(ctx.db, async (tx) => {
    const r = await tx.query('DELETE FROM push_subscriptions WHERE account_id=$1 AND endpoint=$2', [accountId, endpoint]);
    if (r.rowCount) await prunePushChannel(tx, accountId);
    return !!r.rowCount;
  });
  if (removed) await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'push.unsubscribed', entityType: 'account', entityId: accountId });
}
