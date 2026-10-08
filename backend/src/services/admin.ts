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

/** Admin widzi metadane operacyjne. Żadnych sekretów (API_SECRET, hasła Mongo) ani ustawień terapii. */
export async function adminListAccounts(ctx: Ctx, q: { limit: number; offset: number; status?: string }) {
  const r = await ctx.db.query(
    `SELECT a.id, a.email, a.country, a.created_at, a.deleted_at, s.id AS sub_id, s.status, s.billing_mode, s.current_period_end, s.delete_after, s.suspended_by_admin, s.plan_id, i.subdomain, i.data_region AS region,
            (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', pm.id, 'amountMinor', pm.amount_minor, 'currency', pm.currency, 'receivedAt', al.at) ORDER BY al.at, al.id), '[]'::jsonb)
               FROM payments pm
               JOIN audit_log al ON al.meta->>'paymentId' = pm.provider_payment_id AND al.action='payment.received_on_admin_suspended'
              WHERE pm.subscription_id = s.id AND al.entity_type='subscription' AND al.entity_id = s.id::text AND pm.refund_handled_at IS NULL) AS unrefunded_payments
       FROM accounts a LEFT JOIN subscriptions s ON s.account_id=a.id AND s.status <> 'deleted' LEFT JOIN instances i ON i.subscription_id=s.id AND i.status <> 'deleted'
      WHERE a.role='customer' AND ($3::text IS NULL OR s.status=$3) ORDER BY a.created_at DESC, a.id, s.created_at NULLS FIRST, s.id LIMIT $1 OFFSET $2`,
    [q.limit, q.offset, q.status ?? null],
  );
  return r.rows.map((x) => ({
    id: x.id, email: x.email, country: (x.country as string | null) ?? null, createdAt: x.created_at, deleted: !!x.deleted_at,
    subscription: x.sub_id ? { id: x.sub_id, status: x.status, clientStatus: toClientStatus(x.status), billingMode: x.billing_mode, planId: x.plan_id, currentPeriodEnd: x.current_period_end, deleteAfter: x.delete_after, suspendedByAdmin: x.suspended_by_admin, paidWhileAdminSuspended: unrefunded(x).length > 0, unrefundedPayments: unrefunded(x) } : null,
    subdomain: x.subdomain ?? null,
    region: (x.region as string | null) ?? null, // region danych osoby (instancji tej subskrypcji); null = konto bez osoby
  }));
}

export async function adminListInstances(ctx: Ctx, q: { limit: number; offset: number }) {
  const r = await ctx.db.query(
    `SELECT id, account_id, subscription_id, subdomain, status, host_id, data_region, mem_limit_mb, last_health_at, health_ok, provision_step FROM instances ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
    [q.limit, q.offset],
  );
  const cap = await capacitySnapshot(ctx);
  return {
    capacity: { total: cap.total, used: cap.used, free: cap.free, taken: cap.taken, waitlist: cap.waitlist },
    items: r.rows.map((i) => ({
      id: i.id, accountId: i.account_id, subscriptionId: i.subscription_id, subdomain: i.subdomain, status: i.status, hostId: hostLabelOf(ctx.config, i.host_id), serverId: i.host_id, region: i.data_region, memLimitMb: i.mem_limit_mb,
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

/** Ręczny review zdarzenia w `manual_review`: approve = zastosuj mimo niezgodności (force), reject = odnotuj bez skutku. */
export async function adminResolveWebhook(ctx: Ctx, adminId: string, id: number, resolution: 'approve' | 'reject', reason: string) {
  const now = ctx.clock.now();
  const ev = (await ctx.db.query('SELECT id, status FROM webhook_events WHERE id=$1', [id])).rows[0];
  if (!ev) throw new ProblemError(404, 'webhook_event_not_found', 'No such event');
  if (ev.status !== 'manual_review') throw new ProblemError(409, 'not_in_review', 'Event is not awaiting manual review');
  if (resolution === 'reject') {
    const r = await ctx.db.query(
      `UPDATE webhook_events SET status='rejected', review_resolution='rejected', reviewed_by=$2, reviewed_at=$3, review_reason=$4 WHERE id=$1 AND status='manual_review'`,
      [id, adminId, now, reason],
    );
    if (r.rowCount !== 1) throw new ProblemError(409, 'not_in_review', 'Event is not awaiting manual review');
    await audit(ctx.db, now, { actorType: 'admin', actorId: adminId, action: 'webhook.review_rejected', entityType: 'webhook_event', entityId: String(id), meta: { reason } });
    return { id, status: 'rejected' };
  }
  const out = await processWebhookEvent(ctx, id, { force: true });
  await ctx.db.query(`UPDATE webhook_events SET review_resolution='approved', reviewed_by=$2, reviewed_at=$3, review_reason=$4 WHERE id=$1`, [id, adminId, now, reason]);
  await audit(ctx.db, now, { actorType: 'admin', actorId: adminId, action: 'webhook.review_approved', entityType: 'webhook_event', entityId: String(id), meta: { reason, outcome: out } });
  return { id, status: out };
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

export async function adminSuspend(ctx: Ctx, adminId: string, subscriptionId: string) {
  return withTx(ctx.db, async (tx, after) => {
    const s = await lockSub(tx, subscriptionId);
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
    const r = await applyEvent(ctx, tx, after, s, 'ADMIN_SUSPEND', { actor: { type: 'admin', id: adminId } });
    if (!r.applied) throw new ProblemError(409, 'transition_not_allowed', `Cannot suspend from ${s.status}`);
    return { id: s.id, status: toClientStatus(r.sub.status) };
  });
}

export async function adminResume(ctx: Ctx, adminId: string, subscriptionId: string) {
  return withTx(ctx.db, async (tx, after) => {
    const s = await lockSub(tx, subscriptionId);
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
    const r = await applyEvent(ctx, tx, after, s, 'ADMIN_RESUME', { actor: { type: 'admin', id: adminId } });
    if (!r.applied) throw new ProblemError(409, 'transition_not_allowed', `Cannot resume from ${s.status}`);
    return { id: s.id, status: toClientStatus(r.sub.status) };
  });
}

/**
 * Zdjęcie ręcznego zawieszenia: suspended_by_admin=false + powrót do active (zdarzenie ADMIN_RESUME: czyści dunning i retencję, wznawia kontener).
 * Działa tylko na koncie zawieszonym przez admina (w przeciwnym razie 409 not_suspended_by_admin). Audyt: subscription.ADMIN_RESUME z reason=unsuspend.
 * 2FA: trasa leży w tym samym zakresie co reszta panelu admina (requireAdmin).
 */
export async function adminUnsuspend(ctx: Ctx, adminId: string, subscriptionId: string) {
  return withTx(ctx.db, async (tx, after) => {
    const s = await lockSub(tx, subscriptionId);
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
    if (!s.suspended_by_admin) throw new ProblemError(409, 'not_suspended_by_admin', 'Subscription is not suspended by an administrator');
    const r = await applyEvent(ctx, tx, after, s, 'ADMIN_RESUME', { actor: { type: 'admin', id: adminId }, reason: 'unsuspend' });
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
