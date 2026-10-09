import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { PUSH_ENDPOINT_MAX_LENGTH, PUSH_ENDPOINT_MESSAGES, pushEndpointProblem } from '../domain/push-endpoint.js';
import { isP256Point } from '../infra/web-push.js';
import { ensurePushChannel, prunePushChannel, pushCanSend } from './alert-channels.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';

/*
 * Powiadomienia push w przeglądarce (Web Push): subskrypcje urządzeń konta.
 * - Przeglądarka rejestruje service worker i subskrybuje push kluczem publicznym VAPID (GET /v1/me/onboarding → `pushPublicKey`), a potem
 *   oddaje nam endpoint i klucze szyfrowania (PUT /v1/me/push-subscriptions). Jedna przeglądarka = jedna subskrypcja (endpoint unikalny);
 *   powtórka tylko odświeża `last_seen_at`, a endpoint z innego konta przechodzi na nowe tylko z tymi samymi kluczami (ta sama przeglądarka,
 *   inne logowanie; audyt `push.moved`), inaczej 409 `push_endpoint_conflict`.
 * - Walidacja (422, nigdy 500): endpoint to adres usługi push przeglądarki (domain/push-endpoint.ts: FCM, Mozilla, Apple, WNS; https, ASCII, bez portu
 *   i danych logowania), bo serwer będzie na niego POST-ował; klucze to 87 i 22 znaki base64url, a `p256dh` musi być punktem krzywej P-256. Konto ma najwyżej MAX_PUSH_DEVICES urządzeń
 *   (przy zapisie ponad limit wypada najdawniej widziane).
 * - DELETE /v1/me/push-subscriptions z tym samym endpointem usuwa subskrypcję (wylogowanie z „Wyłącz alarmy”, cofnięta zgoda). Cudzy endpoint = 204 bez zmian.
 * - Pierwsze kroki › „Zainstaluj aplikację” liczy subskrypcje konta (P3). Bez kompletu kluczy VAPID (config) trasy odpowiadają 409 `push_not_configured`.
 * - Alarmy (P15): to są jedyne urządzenia, na które idzie push. Zapis subskrypcji zakłada też kanał push właściciela konta w alert_channels
 *   (odbiorca-właściciel, `ensurePushChannel`), a po usunięciu ostatniego urządzenia kanał zostaje z ustawieniami jako „bez urządzeń” (`prunePushChannel`,
 *   AUD-026). Sama wysyłka (VAPID + aes128gcm) to infra/web-push.ts, wołana z alerts.ts; 404 / 410 z usługi push usuwa urządzenie stąd.
 * - Audyt bez endpointu (adres u dostawcy push jest nieodgadywalnym tokenem, nie ma czego logować).
 */

/** base64url bez dopełnienia: klucz publiczny P-256 klienta = 65 bajtów (87 znaków) i naprawdę punkt tej krzywej (inaczej wysyłka by nigdy nie zadziałała), sekret auth = 16 bajtów (22 znaki) */
const p256dhKey = z.string().regex(/^[A-Za-z0-9_-]{87}$/, 'p256dh must be 87 base64url characters (a 65-byte P-256 point)').refine(isP256Point, 'p256dh is not a valid P-256 point');
const authKey = z.string().regex(/^[A-Za-z0-9_-]{22}$/, 'auth must be 22 base64url characters (16 bytes)');

/** ile urządzeń z push może mieć jedno konto; przy zapisie ponad limit wypada najdawniej widziane (last_seen_at) */
export const MAX_PUSH_DEVICES = 10;

export const pushSubscriptionBody = z
  .object({
    // adres u dostawcy push: tylko hosty usług push przeglądarek (domain/push-endpoint.ts), bo serwer będzie na niego POST-ował (SSRF)
    endpoint: z.string().max(PUSH_ENDPOINT_MAX_LENGTH).superRefine((u, ctx) => {
      const problem = pushEndpointProblem(u);
      if (problem) ctx.addIssue({ code: 'custom', message: PUSH_ENDPOINT_MESSAGES[problem] });
    }),
    keys: z.object({ p256dh: p256dhKey, auth: authKey }).strict(),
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

/** subskrypcja jest możliwa tylko tam, gdzie alarmy naprawdę wyjdą push-em (komplet VAPID): przeglądarka nie zapisze urządzenia, którego serwer nie użyje */
export const pushAvailable = (ctx: Ctx): boolean => pushCanSend(ctx.config);

function assertConfigured(ctx: Ctx): void {
  if (!pushAvailable(ctx)) throw new ProblemError(409, 'push_not_configured', 'Web Push is not configured on this server (PUSH_VAPID_PUBLIC_KEY, PUSH_VAPID_PRIVATE_KEY, PUSH_VAPID_SUBJECT)');
}

/** po zapisie: ponad MAX_PUSH_DEVICES zostają najświeższe (zapisywany endpoint zawsze), reszta wypada; zwraca liczbę usuniętych */
async function trimDevices(tx: Queryable, accountId: string, keepEndpoint: string): Promise<number> {
  const r = await tx.query(
    `DELETE FROM push_subscriptions WHERE id IN (
       SELECT id FROM push_subscriptions WHERE account_id = $1
        ORDER BY (endpoint = $2) DESC, last_seen_at DESC, created_at DESC, id OFFSET $3)`,
    [accountId, keepEndpoint, MAX_PUSH_DEVICES],
  );
  return r.rowCount ?? 0;
}

export async function countPushDevices(ctx: Ctx, accountId: string): Promise<number> {
  return (await ctx.db.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE account_id=$1', [accountId])).rows[0]!.n as number;
}

/**
 * PUT /v1/me/push-subscriptions – zapisz subskrypcję tej przeglądarki (idempotentnie po endpoincie).
 * Endpoint zapisany na INNE konto przechodzi na to konto tylko z tymi samymi kluczami (p256dh i auth): ta sama przeglądarka ma po zalogowaniu na
 * inne konto te same klucze, a ktoś, kto zna sam endpoint (adres u dostawcy push), ich nie zna. Inaczej 409 `push_endpoint_conflict` i nic się nie
 * zmienia. Przeniesienie zostaje w audycie jako `push.moved` (stare i nowe konto, bez endpointu).
 */
export async function savePushSubscription(ctx: Ctx, accountId: string, b: PushSubscriptionBody): Promise<PushSubscriptionsView> {
  assertConfigured(ctx);
  const now = ctx.clock.now();
  const out = await withTx(ctx.db, async (tx) => {
    // ta sama przeglądarka mogła być zapisana na inne konto: tamto traci urządzenie (z ostatnim jego kanał push zostaje „bez urządzeń”)
    const before = (await tx.query('SELECT account_id FROM push_subscriptions WHERE endpoint=$1 FOR UPDATE', [b.endpoint])).rows[0] as { account_id: string } | undefined;
    // warunek w DO UPDATE (a nie tylko odczyt powyżej) trzyma regułę także przy dwóch równoległych zapisach tego samego endpointu
    const r = await tx.query(
      `INSERT INTO push_subscriptions(account_id, endpoint, p256dh, auth, user_agent, created_at, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$6)
       ON CONFLICT (endpoint) DO UPDATE SET account_id = EXCLUDED.account_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
         user_agent = COALESCE(EXCLUDED.user_agent, push_subscriptions.user_agent), last_seen_at = EXCLUDED.last_seen_at
         WHERE push_subscriptions.account_id = EXCLUDED.account_id
            OR (push_subscriptions.p256dh = EXCLUDED.p256dh AND push_subscriptions.auth = EXCLUDED.auth)
       RETURNING (xmax = 0) AS inserted`,
      [accountId, b.endpoint, b.keys.p256dh, b.keys.auth, b.device ?? null, now],
    );
    if (!r.rowCount) throw new ProblemError(409, 'push_endpoint_conflict', 'This push endpoint is registered on another account and the keys do not match');
    const movedFrom = before && before.account_id !== accountId ? before.account_id : null;
    if (movedFrom) await prunePushChannel(tx, movedFrom);
    await ensurePushChannel(tx, accountId, now);
    return { inserted: !!r.rows[0]!.inserted, movedFrom, evicted: await trimDevices(tx, accountId, b.endpoint) };
  });
  const evicted = out.evicted ? { evicted: out.evicted } : {};
  if (out.movedFrom) await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'push.moved', entityType: 'account', entityId: accountId, meta: { fromAccountId: out.movedFrom, toAccountId: accountId, device: b.device ?? null, ...evicted } });
  else if (out.inserted) await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'push.subscribed', entityType: 'account', entityId: accountId, meta: { device: b.device ?? null, ...evicted } });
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
