import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { hostLabelOf } from './host-label.js';
import { toClientStatus } from '../domain/client-status.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { applyEvent, lockSub } from './subscriptions.js';
import { processWebhookEvent, recordWebhookFailure } from './webhooks.js';
import { retryFailedProvisioning } from '../orchestrator/provisioning.js';
import { capacitySnapshot } from '../orchestrator/capacity.js';

type Unrefunded = { id: string; amountMinor: number; currency: string; receivedAt: string };
/** jsonb_agg zwraca czas w formacie Postgresa – normalizujemy do ISO 8601 UTC. */
const unrefunded = (x: { sub_id: string | null; unrefunded_payments: Array<Omit<Unrefunded, 'receivedAt'> & { receivedAt: string }> | null }): Unrefunded[] =>
  x.sub_id ? (x.unrefunded_payments ?? []).map((p) => ({ id: p.id, amountMinor: p.amountMinor, currency: p.currency, receivedAt: new Date(p.receivedAt).toISOString() })) : [];

/**
 * Klucze filtra `status` listy kont. Każdy wiersz (osoba = subskrypcja) ma jeden status widoczny w panelu (`display` w zapytaniu, reguły jak `statusOf` we froncie):
 * zawieszone > nieopłacone (odnowienie ręczne) albo płatność nieudana > błąd zakładania > w toku > dostęp przyznany > okres próbny > aktywne.
 * `past_due` to suma `unpaid` i `payment_failed`; `refund` (wpłata odebrana po zawieszeniu przez admina, jeszcze niezwrócona) nakłada się na pozostałe;
 * `all` to każdy klient z subskrypcją. Inny tekst w `status` to wewnętrzny status subskrypcji (zgodność wsteczna, np. `pending_payment`).
 */
export const ACCOUNT_STATUS_KEYS = ['all', 'active', 'trial', 'granted', 'past_due', 'payment_failed', 'unpaid', 'suspended', 'refund', 'failed'] as const;
export type AccountStatusKey = (typeof ACCOUNT_STATUS_KEYS)[number];
const isStatusKey = (s: string): s is AccountStatusKey => (ACCOUNT_STATUS_KEYS as readonly string[]).includes(s); // rozszerzenie do string[] tylko po to, by includes() przyjęło dowolny tekst

/** Wzorzec ILIKE „zawiera” dla wpisanego tekstu: znaki specjalne (\ % _) tracą znaczenie, zapytanie ma `ESCAPE '\'`. */
export const likeContains = (s: string): string => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/** Czy wiersz (`sub_id`, `display`, `has_refund`) pasuje do klucza filtra; `key` to wyrażenie SQL: parametr zapytania albo stała z ACCOUNT_STATUS_KEYS. */
const matches = (key: string) => `(
  (${key} = 'all' AND sub_id IS NOT NULL) OR (${key} = 'active' AND display = 'active') OR (${key} = 'trial' AND display = 'trial') OR (${key} = 'granted' AND display = 'granted')
  OR (${key} = 'past_due' AND display IN ('payment_failed', 'unpaid')) OR (${key} = 'payment_failed' AND display = 'payment_failed') OR (${key} = 'unpaid' AND display = 'unpaid')
  OR (${key} = 'suspended' AND display = 'suspended') OR (${key} = 'refund' AND has_refund) OR (${key} = 'failed' AND display = 'failed'))`;
/** Filtr statusu: brak parametrów = brak filtra (także konta bez subskrypcji), klucz = `matches`, inaczej wewnętrzny status subskrypcji. Numery to pozycje parametrów w zapytaniu. */
const statusOk = (key: number, raw: number) => `(($${key}::text IS NULL AND $${raw}::text IS NULL) OR ${matches(`$${key}::text`)} OR status = $${raw}::text)`;
const regionOk = (p: number) => `($${p}::text IS NULL OR region = $${p}::text)`;

/**
 * Wiersze listy kont: konto × subskrypcja × instancja (bez usuniętych) z kolumnami potrzebnymi do filtrów. Parametry: $1 wzorzec `q` (albo NULL), $2 subskrypcja (albo NULL).
 * Wszystko, co zależy od tekstu z żądania, idzie parametrami: do SQL trafiają tylko stałe z kodu.
 */
export const ACCOUNT_ROWS = `
  refund_subs AS (
    SELECT DISTINCT pm.subscription_id
      FROM payments pm
      JOIN audit_log al ON al.meta->>'paymentId' = pm.provider_payment_id AND al.action = 'payment.received_on_admin_suspended'
                       AND al.entity_type = 'subscription' AND al.entity_id = pm.subscription_id::text
     WHERE pm.refund_handled_at IS NULL AND pm.subscription_id IS NOT NULL
  ),
  base AS (
    SELECT a.id AS account_id, a.created_at AS account_created_at, s.id AS sub_id, s.status, i.id AS inst_id, i.data_region AS region,
           CASE
             WHEN s.id IS NULL THEN NULL
             WHEN s.status IN ('suspended', 'scheduled_deletion') THEN 'suspended'
             WHEN s.status = 'past_due' THEN CASE WHEN s.billing_mode = 'manual_renewal' THEN 'unpaid' ELSE 'payment_failed' END
             WHEN s.status = 'failed' THEN 'failed'
             WHEN s.status <> 'active' THEN 'pending'
             WHEN g.subscription_id IS NOT NULL THEN 'granted'
             WHEN pl.tier = 'trial' THEN 'trial'
             ELSE 'active'
           END AS display,
           rs.subscription_id IS NOT NULL AS has_refund
      FROM accounts a
      LEFT JOIN subscriptions s ON s.account_id = a.id AND s.status <> 'deleted'
      LEFT JOIN plans pl ON pl.id = s.plan_id
      LEFT JOIN admin_grants g ON g.subscription_id = s.id
      LEFT JOIN refund_subs rs ON rs.subscription_id = s.id
      LEFT JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
     WHERE a.role = 'customer'
       AND ($1::text IS NULL OR a.email ILIKE $1 ESCAPE '\\' OR i.subdomain ILIKE $1 ESCAPE '\\')
       AND ($2::uuid IS NULL OR s.id = $2)
  )`;

/** Sumy liczone w SQL jako count(DISTINCT account_id): `total` (q + status + region), `regions_total` (q + status), po jednej sumie na klucz statusu (q + region). */
const FACETS_SQL = `WITH ${ACCOUNT_ROWS}
  SELECT count(DISTINCT account_id) FILTER (WHERE ${statusOk(4, 5)} AND ${regionOk(3)})::int AS total,
         count(DISTINCT account_id) FILTER (WHERE ${statusOk(4, 5)})::int AS regions_total,
         ${ACCOUNT_STATUS_KEYS.map((k) => `count(DISTINCT account_id) FILTER (WHERE ${matches(`'${k}'`)} AND ${regionOk(3)})::int AS c_${k}`).join(',\n         ')}
    FROM base`;
/** Regiony osób wśród kont pasujących do `q`, a w nich konta pasujące do statusu (region z zerem zostaje na liście). Parametry: $1, $2, $3 klucz statusu, $4 status wewnętrzny. */
const REGIONS_SQL = `WITH ${ACCOUNT_ROWS}
  SELECT region, count(DISTINCT account_id) FILTER (WHERE ${statusOk(3, 4)})::int AS n FROM base WHERE region IS NOT NULL GROUP BY region ORDER BY region`;
/** Strona kont ($6 limit, $7 offset) i wszystkie ich pasujące wiersze, od najnowszego konta; wiersz ma kształt jak dotąd (konto × subskrypcja × instancja). */
const PAGE_SQL = `WITH ${ACCOUNT_ROWS},
  matching AS (SELECT * FROM base WHERE ${statusOk(4, 5)} AND ${regionOk(3)}),
  page AS (SELECT account_id, account_created_at FROM matching GROUP BY account_id, account_created_at ORDER BY account_created_at DESC, account_id LIMIT $6 OFFSET $7)
  SELECT a.id, a.email, a.country, a.created_at, a.deleted_at, s.id AS sub_id, s.status, s.billing_mode, s.current_period_end, s.delete_after, s.suspended_by_admin, s.plan_id,
         i.subdomain, i.data_region AS region,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', pm.id, 'amountMinor', pm.amount_minor, 'currency', pm.currency, 'receivedAt', al.at) ORDER BY al.at, al.id), '[]'::jsonb)
            FROM payments pm
            JOIN audit_log al ON al.meta->>'paymentId' = pm.provider_payment_id AND al.action='payment.received_on_admin_suspended'
           WHERE pm.subscription_id = s.id AND al.entity_type='subscription' AND al.entity_id = s.id::text AND pm.refund_handled_at IS NULL) AS unrefunded_payments,
         (SELECT count(*)::int FROM subscriptions x WHERE x.account_id = a.id AND x.status <> 'deleted') AS people_in_account
    FROM matching m
    JOIN page p ON p.account_id = m.account_id
    JOIN accounts a ON a.id = m.account_id
    LEFT JOIN subscriptions s ON s.id = m.sub_id
    LEFT JOIN instances i ON i.id = m.inst_id
   ORDER BY a.created_at DESC, a.id, s.created_at NULLS FIRST, s.id, i.created_at, i.id`;

export interface AccountsFilter { limit: number; offset: number; status?: string; q?: string; region?: string; subscriptionId?: string }

/**
 * Admin widzi metadane operacyjne. Żadnych sekretów (API_SECRET, hasła Mongo) ani ustawień terapii.
 * Lista klientów dla panelu: wyszukiwanie (`q`), filtry (`status`, `region`, `subscriptionId`) i sumy robi baza. `limit`/`offset` liczą konta, a `items` to wszystkie wiersze
 * (osoby) kont ze strony. `total` = konta pasujące do wszystkich filtrów; `counts` = konta według statusu (q + region, bez filtra statusu); `regions` = konta według regionu
 * (q + status, bez filtra regionu). Bez `status` lista obejmuje też konta bez subskrypcji (zgodność wsteczna); `status=all` to sami klienci z subskrypcją.
 */
export async function adminListAccounts(ctx: Ctx, f: AccountsFilter) {
  const needle = f.q?.trim();
  const status = f.status?.trim();
  const key = status && isStatusKey(status) ? status : null;
  const raw = status && key === null ? status : null;
  const pattern = needle ? likeContains(needle) : null;
  const region = f.region?.trim() || null;
  const sub = f.subscriptionId ?? null;
  const [facets, regionRows, page] = await Promise.all([
    ctx.db.query(FACETS_SQL, [pattern, sub, region, key, raw]),
    ctx.db.query(REGIONS_SQL, [pattern, sub, key, raw]),
    ctx.db.query(PAGE_SQL, [pattern, sub, region, key, raw, f.limit, f.offset]),
  ]);
  const t: Record<string, number> = facets.rows[0];
  return {
    items: page.rows.map((x) => ({
      id: x.id, email: x.email, country: (x.country as string | null) ?? null, createdAt: x.created_at, deleted: !!x.deleted_at,
      subscription: x.sub_id ? { id: x.sub_id, status: x.status, clientStatus: toClientStatus(x.status), billingMode: x.billing_mode, planId: x.plan_id, currentPeriodEnd: x.current_period_end, deleteAfter: x.delete_after, suspendedByAdmin: x.suspended_by_admin, paidWhileAdminSuspended: unrefunded(x).length > 0, unrefundedPayments: unrefunded(x) } : null,
      subdomain: x.subdomain ?? null,
      region: (x.region as string | null) ?? null, // region danych osoby (instancji tej subskrypcji); null = konto bez osoby
      peopleInAccount: x.people_in_account, // wszystkie osoby (żywe subskrypcje) konta, niezależnie od filtrów: tyle usunie „Usuń konto”
    })),
    total: t.total,
    // fromEntries gubi typ kluczy; klucze to dokładnie ACCOUNT_STATUS_KEYS, a każdy ma swoją kolumnę c_<klucz> w FACETS_SQL
    counts: Object.fromEntries(ACCOUNT_STATUS_KEYS.map((k) => [k, t[`c_${k}`]])) as Record<AccountStatusKey, number>,
    regions: { total: t.regions_total, items: regionRows.rows.map((r) => ({ key: r.region, count: r.n })) },
  };
}

/** Żywe instancje (bez usuniętych, które tylko zajmowałyby miejsce na liście) od najnowszej, `total` = wszystkie żywe, `email` = właściciel konta. */
export async function adminListInstances(ctx: Ctx, q: { limit: number; offset: number }) {
  const r = await ctx.db.query(
    `SELECT i.id, i.account_id, i.subscription_id, i.subdomain, i.status, i.host_id, i.data_region, i.mem_limit_mb, i.last_health_at, i.health_ok, i.provision_step, a.email
       FROM instances i LEFT JOIN accounts a ON a.id = i.account_id
      WHERE i.status <> 'deleted' ORDER BY i.created_at DESC, i.id LIMIT $1 OFFSET $2`,
    [q.limit, q.offset],
  );
  const total = Number((await ctx.db.query(`SELECT count(*)::int AS n FROM instances WHERE status <> 'deleted'`)).rows[0].n);
  const cap = await capacitySnapshot(ctx);
  return {
    capacity: { total: cap.total, used: cap.used, free: cap.free, taken: cap.taken, waitlist: cap.waitlist },
    total,
    items: r.rows.map((i) => ({
      id: i.id, accountId: i.account_id, subscriptionId: i.subscription_id, email: (i.email as string | null) ?? null, subdomain: i.subdomain, status: i.status, hostId: hostLabelOf(ctx.config, i.host_id), serverId: i.host_id, region: i.data_region, memLimitMb: i.mem_limit_mb,
      lastHealthAt: i.last_health_at, healthy: i.health_ok, provisionStep: i.provision_step, metrics: null,
    })),
  };
}

/**
 * Zdarzenia dostawcy płatności od najnowszego; `status` zawęża, `offset` stronicuje, `total` to wszystkie zdarzenia w tym statusie (albo w ogóle).
 * „Wymaga uwagi” czyta `manual_review` i `failed` właśnie tak, a nie z okna najnowszych N: zdarzenie czekające na człowieka nie wypada z widoku
 * pod nowszymi, zignorowanymi i przetworzonymi (AUD-020).
 */
export async function adminListWebhooks(ctx: Ctx, q: { status?: string; limit: number; offset?: number }) {
  const [r, t] = await Promise.all([
    ctx.db.query(
      `SELECT id, provider, event_id, type, status, received_at, processed_at, attempts, last_error, review_resolution FROM webhook_events
        WHERE ($1::text IS NULL OR status=$1) ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [q.status ?? null, q.limit, q.offset ?? 0],
    ),
    ctx.db.query(`SELECT count(*)::int AS n FROM webhook_events WHERE ($1::text IS NULL OR status=$1)`, [q.status ?? null]),
  ]);
  return {
    items: r.rows.map((w) => ({
      id: w.id, provider: w.provider, eventId: w.event_id, type: w.type, status: w.status, receivedAt: w.received_at,
      processedAt: w.processed_at, attempts: w.attempts, lastError: w.last_error, resolution: w.review_resolution,
    })),
    total: t.rows[0].n as number,
  };
}

/**
 * Ręczny review zdarzenia w `manual_review`: approve = zastosuj mimo niezgodności (force), reject = odnotuj bez skutku.
 * Odpowiedź odtwarza zapisany wiersz zdarzenia (`status`, `resolution`, `lastError`). „Zatwierdzone” (`approved`) jest tylko zdarzenie, które po `force`
 * przestało czekać: gdy wynik to dalej `manual_review` (np. spór, wpłata za subskrypcję usuniętą z RODO), `review_*` zostają puste, a admin dostaje wynik
 * zamiast fałszywego „rozpatrzone”. Dwa równoległe zatwierdzenia: drugie widzi zmieniony status pod blokadą wiersza i dostaje 409 `not_in_review`.
 */
export async function adminResolveWebhook(ctx: Ctx, adminId: string, id: number, resolution: 'approve' | 'reject', reason: string) {
  const now = ctx.clock.now();
  const ev = (await ctx.db.query('SELECT id, status FROM webhook_events WHERE id=$1', [id])).rows[0];
  if (!ev) throw new ProblemError(404, 'webhook_event_not_found', 'No such event');
  if (ev.status !== 'manual_review') throw new ProblemError(409, 'not_in_review', 'Event is not awaiting manual review');
  const stored = async () => {
    const r = (await ctx.db.query('SELECT status, review_resolution, last_error FROM webhook_events WHERE id=$1', [id])).rows[0];
    return { id, status: r.status as string, resolution: (r.review_resolution as 'approved' | 'rejected' | null) ?? null, lastError: (r.last_error as string | null) ?? null };
  };
  if (resolution === 'reject') {
    const r = await ctx.db.query(
      `UPDATE webhook_events SET status='rejected', review_resolution='rejected', reviewed_by=$2, reviewed_at=$3, review_reason=$4 WHERE id=$1 AND status='manual_review'`,
      [id, adminId, now, reason],
    );
    if (r.rowCount !== 1) throw new ProblemError(409, 'not_in_review', 'Event is not awaiting manual review');
    await audit(ctx.db, now, { actorType: 'admin', actorId: adminId, action: 'webhook.review_rejected', entityType: 'webhook_event', entityId: String(id), meta: { reason } });
    return stored();
  }
  const out = await processWebhookEvent(ctx, id, { force: true });
  // 'already_done' / 'not_found': ktoś rozstrzygnął zdarzenie między sprawdzeniem statusu a blokadą wiersza
  if (out === 'already_done' || out === 'not_found') throw new ProblemError(409, 'not_in_review', 'Event is not awaiting manual review');
  if (out === 'manual_review') {
    const row = await stored();
    await audit(ctx.db, now, { actorType: 'admin', actorId: adminId, action: 'webhook.review_approve_no_effect', entityType: 'webhook_event', entityId: String(id), meta: { reason, lastError: row.lastError } });
    return row;
  }
  await ctx.db.query(`UPDATE webhook_events SET review_resolution='approved', reviewed_by=$2, reviewed_at=$3, review_reason=$4 WHERE id=$1`, [id, adminId, now, reason]);
  await audit(ctx.db, now, { actorType: 'admin', actorId: adminId, action: 'webhook.review_approved', entityType: 'webhook_event', entityId: String(id), meta: { reason, outcome: out } });
  return stored();
}

/** Tylko właściciel panelu (role support i finance dostają 403), jak zapis ustawień i usunięcie konta; rola jest sprawdzana przed odczytem czegokolwiek. */
async function assertPanelOwner(ctx: Ctx, adminId: string, message: string): Promise<void> {
  const row = (await ctx.db.query(`SELECT panel_role FROM accounts WHERE id=$1 AND role='admin' AND deleted_at IS NULL`, [adminId])).rows[0] as { panel_role: string | null } | undefined;
  if (!row || row.panel_role === 'support' || row.panel_role === 'finance') throw new ProblemError(403, 'forbidden', message);
}

/**
 * Ponowienie zdarzenia `failed` (AUD-061): kolejka wyczerpała próby (baza, Stripe API przy zwrotach i sporach, błąd w kodzie), więc efekt wpłaty
 * (przedłużenie okresu, aktywacja) nie został zastosowany. To samo `processWebhookEvent` co worker i ręczne zatwierdzenie, ale BEZ `force`: reguły
 * `manual_review` bez zmian (niezgodna kwota znów trafi do przeglądu, a nie zostanie przyjęta po cichu). Jedno przetworzenie na zdarzenie:
 * `processWebhookEvent` bierze FOR UPDATE na wierszu i sprawdza status POD blokadą, więc dwa kliknięcia albo dwa żądania naraz dają jedno przetworzenie
 * (drugie widzi `processed` i dostaje 409 `not_failed`), a efekt jest zapisany razem ze statusem zdarzenia (jedna wpłata). Rola: owner. Audyt:
 * `webhook.retried` (wynik) albo `webhook.retry_failed`. Błąd przetwarzania zostaje na zdarzeniu (attempts, last_error), a zdarzenie dalej jest `failed`.
 */
export async function adminRetryWebhook(ctx: Ctx, adminId: string, id: number) {
  await assertPanelOwner(ctx, adminId, 'Only the owner of the panel can process a failed event again');
  const ev = (await ctx.db.query('SELECT id, status, type FROM webhook_events WHERE id=$1', [id])).rows[0];
  if (!ev) throw new ProblemError(404, 'webhook_event_not_found', 'No such event');
  if (ev.status !== 'failed') throw new ProblemError(409, 'not_failed', 'Only an event that failed can be processed again');
  let out: Awaited<ReturnType<typeof processWebhookEvent>>;
  try {
    out = await processWebhookEvent(ctx, id);
  } catch (e) {
    await recordWebhookFailure(ctx, id, e as Error, true).catch(() => {});
    // najlepszym wysiłkiem: awaria bazy w tej ścieżce nie może zasłonić właściwego błędu
    await audit(ctx.db, ctx.clock.now(), { actorType: 'admin', actorId: adminId, action: 'webhook.retry_failed', entityType: 'webhook_event', entityId: String(id), meta: { type: ev.type } }).catch(() => {});
    ctx.log.warn({ eventRowId: id, type: ev.type }, 'failed webhook event could not be processed again');
    throw new ProblemError(502, 'webhook_retry_failed', 'The event could not be processed again; the error is stored on the event');
  }
  // ktoś był pierwszy (drugie kliknięcie, inny admin): efekt zastosowany raz, tu nic się nie stało
  if (out === 'already_done' || out === 'not_found') throw new ProblemError(409, 'not_failed', 'Only an event that failed can be processed again');
  await audit(ctx.db, ctx.clock.now(), { actorType: 'admin', actorId: adminId, action: 'webhook.retried', entityType: 'webhook_event', entityId: String(id), meta: { outcome: out, type: ev.type } });
  return { id, status: out };
}

/** Zawieszenie ręczne. `reason` (powód admina, już przycięty) trafia do audytu jako `meta.adminReason`; odpowiedź niesie termin usunięcia danych zapisany przez serwer. */
export async function adminSuspend(ctx: Ctx, adminId: string, subscriptionId: string, reason: string) {
  return withTx(ctx.db, async (tx, after) => {
    const s = await lockSub(tx, subscriptionId);
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
    const r = await applyEvent(ctx, tx, after, s, 'ADMIN_SUSPEND', { actor: { type: 'admin', id: adminId }, meta: { adminReason: reason } });
    if (!r.applied) throw new ProblemError(409, 'transition_not_allowed', `Cannot suspend from ${s.status}`);
    return { id: s.id, status: toClientStatus(r.sub.status), deleteAfter: r.sub.delete_after ? r.sub.delete_after.toISOString() : null };
  });
}

export async function adminResume(ctx: Ctx, adminId: string, subscriptionId: string, reason: string) {
  return withTx(ctx.db, async (tx, after) => {
    const s = await lockSub(tx, subscriptionId);
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
    const r = await applyEvent(ctx, tx, after, s, 'ADMIN_RESUME', { actor: { type: 'admin', id: adminId }, meta: { adminReason: reason } });
    if (!r.applied) throw new ProblemError(409, 'transition_not_allowed', `Cannot resume from ${s.status}`);
    return { id: s.id, status: toClientStatus(r.sub.status) };
  });
}

/**
 * Zdjęcie ręcznego zawieszenia: suspended_by_admin=false + powrót do active (zdarzenie ADMIN_RESUME: czyści dunning i retencję, wznawia kontener).
 * Działa tylko na koncie zawieszonym przez admina (w przeciwnym razie 409 not_suspended_by_admin). Audyt: subscription.ADMIN_RESUME z reason=unsuspend.
 * 2FA: trasa leży w tym samym zakresie co reszta panelu admina (requireAdmin).
 */
export async function adminUnsuspend(ctx: Ctx, adminId: string, subscriptionId: string, reason: string) {
  return withTx(ctx.db, async (tx, after) => {
    const s = await lockSub(tx, subscriptionId);
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
    if (!s.suspended_by_admin) throw new ProblemError(409, 'not_suspended_by_admin', 'Subscription is not suspended by an administrator');
    const r = await applyEvent(ctx, tx, after, s, 'ADMIN_RESUME', { actor: { type: 'admin', id: adminId }, reason: 'unsuspend', meta: { adminReason: reason } });
    if (!r.applied) throw new ProblemError(409, 'transition_not_allowed', `Cannot unsuspend from ${s.status}`);
    return { id: s.id, status: toClientStatus(r.sub.status) };
  });
}

/**
 * Oznacza wpłatę odebraną na koncie zawieszonym przez admina jako „zwrot obsłużony” (support zwrócił środki poza systemem).
 * :id = payments.id. 404 – brak płatności; 409 `payment_not_received_on_admin_suspended` – brak wpisu audytu payment.received_on_admin_suspended
 * dla tej płatności. Idempotentne: powtórka nie zmienia znacznika i nie dopisuje audytu (alreadyMarked=true). Wpis received_on_admin_suspended zostaje.
 */
export async function adminMarkPaymentRefunded(ctx: Ctx, adminId: string, paymentId: string) {
  return withTx(ctx.db, async (tx) => {
    const p = (await tx.query('SELECT id, subscription_id, provider_payment_id, refund_handled_at FROM payments WHERE id=$1 FOR UPDATE', [paymentId])).rows[0];
    if (!p) throw new ProblemError(404, 'payment_not_found', 'No such payment');
    const received = p.subscription_id && (await tx.query(
      `SELECT 1 FROM audit_log WHERE action='payment.received_on_admin_suspended' AND entity_type='subscription' AND entity_id=$1 AND meta->>'paymentId'=$2 LIMIT 1`,
      [p.subscription_id, p.provider_payment_id])).rowCount;
    if (!received) throw new ProblemError(409, 'payment_not_received_on_admin_suspended', 'Payment was not received on an account suspended by an administrator');
    if (p.refund_handled_at) return { id: p.id, refundHandledAt: p.refund_handled_at as Date, alreadyMarked: true };
    const now = ctx.clock.now();
    await tx.query('UPDATE payments SET refund_handled_at=$2 WHERE id=$1', [p.id, now]);
    await audit(tx, now, { actorType: 'admin', actorId: adminId, action: 'payment.refund_marked', entityType: 'subscription', entityId: p.subscription_id, meta: { paymentId: p.provider_payment_id, paymentRowId: p.id } });
    return { id: p.id, refundHandledAt: now, alreadyMarked: false };
  });
}

export async function adminRetryProvisioning(ctx: Ctx, adminId: string, subscriptionId: string) {
  const ok = await retryFailedProvisioning(ctx, subscriptionId, adminId);
  if (!ok) throw new ProblemError(409, 'transition_not_allowed', 'Only failed provisioning can be retried');
  return { id: subscriptionId, status: 'pending' as const };
}
