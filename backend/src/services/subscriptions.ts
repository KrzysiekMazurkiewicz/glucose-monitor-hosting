import type { Ctx } from '../ctx.js';
import type { AfterCommit, Queryable, Tx } from '../db.js';
import { addDays } from '../domain/time.js';
import { transition, type SubEvent, type SubStatus, type Effect } from '../domain/state-machine.js';
import { audit } from './audit.js';
import { effectiveAdminLimits } from './admin-limits.js';
import { dropRetained } from './plans.js';
import { enqueueEmail } from './outbox.js';
import { ADMIN_PAUSE_REASON, ADMIN_RESUME_REASON, adminPausesBilling, enqueueProviderAction, providerSubsOf } from './provider-cancellations.js';

export interface SubRow {
  id: string;
  account_id: string;
  plan_id: string;
  status: SubStatus;
  provider: string;
  provider_sub_id: string | null;
  /** subskrypcja u dostawcy odpięta przejściem na płatność jednorazową (AUD-003, migracja 046) */
  previous_provider_sub_id: string | null;
  billing_mode: 'recurring' | 'manual_renewal';
  cancel_at_period_end: boolean;
  anchor_day: number | null;
  payment_method: string | null;
  current_period_end: Date | null;
  next_billing_at: Date | null;
  grace_until: Date | null;
  suspended_at: Date | null;
  delete_after: Date | null;
  deletion_reason: 'retention' | 'gdpr' | null;
  warn_deletion_at: Date | null;
  deletion_warned_at: Date | null;
  last_event_at: Date | null;
  suspended_by_admin: boolean;
  version: number;
  created_at: Date;
  /** ostatnia sesja Checkout zamówienia i kiedy powstała: od niej liczy się TTL pending_payment (migracja 047, AUD-037) */
  checkout_session_id: string | null;
  checkout_session_at: Date | null;
  /** wpłata w drodze (sesja zakończona przed obciążeniem, np. SEPA) i subskrypcja u dostawcy, którą ta sesja utworzyła (migracja 047, AUD-004) */
  payment_pending_at: Date | null;
  pending_provider_sub_id: string | null;
}

export async function lockSub(tx: Tx, id: string): Promise<SubRow | null> {
  const r = await tx.query('SELECT * FROM subscriptions WHERE id=$1 FOR UPDATE', [id]);
  return (r.rows[0] as SubRow) ?? null;
}

export type ApplyResult =
  | { applied: true; sub: SubRow; from: SubStatus; to: SubStatus }
  | { applied: false; noop: boolean; denied?: string; sub: SubRow };

export interface ApplyOpts {
  /** Baza dla grace_until (webhook: teraz; scheduler dla manual_renewal: koniec okresu). */
  graceBase?: Date;
  actor?: { type: 'system' | 'customer' | 'admin' | 'provider'; id?: string | null };
  reason?: string;
  /** Dodatkowe pola do UPDATE (np. current_period_end) zapisywane atomowo z przejściem. */
  set?: Record<string, unknown>;
  /** Dodatkowe pola audytu przejścia (np. powód wpisany przez admina); `reason` zostaje kodem maszynowym. */
  meta?: Record<string, unknown>;
}

/**
 * Terminy retencji po zawieszeniu liczone od `from`: ostrzeżenie po `dataAfterSuspendDays` (efektywny limit 30–90 z konsoli), a usunięcie danych
 * najwcześniej `DELETION_WARNING_DAYS` później. Jedno miejsce dla skutku `set_retention` i dla podglądu w oknie zawieszenia w panelu admina.
 */
export async function retentionFrom(ctx: Ctx, from: Date) {
  const dataAfterSuspendDays = (await effectiveAdminLimits(ctx)).dataAfterSuspendDays;
  const warningDays = ctx.config.deletionWarningDays;
  const warnAt = addDays(from, dataAfterSuspendDays);
  return { dataAfterSuspendDays, warningDays, warnAt, deleteAfter: addDays(warnAt, warningDays) };
}

/**
 * Jedyne miejsce, które zmienia `subscriptions.status`. Wymaga trzymanego FOR UPDATE (lockSub) na wierszu.
 * Czysta funkcja `transition` decyduje, tu wykonujemy skutki (pola czasu, kolejka, poczta, audyt).
 */
export async function applyEvent(ctx: Ctx, tx: Tx, after: AfterCommit, sub: SubRow, event: SubEvent, o: ApplyOpts = {}): Promise<ApplyResult> {
  const now = ctx.clock.now();
  const res = transition(sub.status, event, {
    now,
    graceUntil: sub.grace_until,
    deleteAfter: sub.delete_after,
    deletionWarnedAt: sub.deletion_warned_at,
    deletionReason: sub.deletion_reason,
    retentionDueAt: sub.warn_deletion_at,
    suspendedByAdmin: sub.suspended_by_admin,
  });
  if (!res.ok) return { applied: false, noop: false, denied: res.reason, sub };
  if (res.noop && !o.set) return { applied: false, noop: true, sub };

  const cfg = ctx.config;
  const u: Record<string, unknown> = { ...(o.set ?? {}) };
  const has = (e: Effect) => res.effects.includes(e);
  let mail: { template: string; payload: Record<string, unknown>; key: string } | null = null;

  if (event === 'PAYMENT_OVERDUE' && res.ok && !res.noop) await dropRetained(tx, sub.id);

  if (has('set_grace')) {
    u.grace_until = addDays(o.graceBase ?? now, cfg.graceDays);
    mail = { template: 'payment_failed', payload: { graceUntil: u.grace_until }, key: `pastdue:${sub.id}:${sub.version}` };
  }
  if (has('set_retention')) {
    // Termin kasowania liczy się TERAZ (wejście w suspended), nie w chwili purge.
    // warn_deletion_at = now + efektywne dataAfterSuspendDays; delete_after = to + DELETION_WARNING_DAYS.
    // Job później tylko porównuje zapisane znaczniki. Zmiana limitu nie rusza istniejących wierszy.
    const retention = await retentionFrom(ctx, now);
    u.suspended_at = now;
    u.warn_deletion_at = retention.warnAt;
    u.delete_after = retention.deleteAfter; // najwcześniejszy możliwy moment usunięcia; widoczny jako dataRetainedUntil
    u.deletion_reason = 'retention';
    u.grace_until = null;
    mail = { template: 'suspended', payload: { dataRetainedUntil: u.delete_after }, key: `suspended:${sub.id}:${sub.version}` };
  }
  if (has('set_admin_suspension')) u.suspended_by_admin = true;
  if (has('send_deletion_warning')) {
    const minDelete = addDays(now, cfg.deletionWarningDays);
    const cur = sub.delete_after;
    u.delete_after = cur && cur.getTime() > minDelete.getTime() ? cur : minDelete; // klient ZAWSZE dostaje pełne okno po mailu
    u.deletion_warned_at = now;
    mail = { template: 'deletion_warning', payload: { deleteAfter: u.delete_after }, key: `delwarn:${sub.id}:${sub.version}` };
  }
  if (has('set_gdpr_deadline')) {
    const dl = addDays(now, 0).getTime() + cfg.gdprDeleteDelayHours * 3_600_000;
    const cand = new Date(dl);
    u.delete_after = sub.delete_after && sub.delete_after.getTime() < cand.getTime() ? sub.delete_after : cand; // min(): RODO nie wydłuża
    u.deletion_reason = 'gdpr';
    u.deletion_warned_at = now;
    u.warn_deletion_at = null;
    if (!sub.suspended_at) u.suspended_at = now;
    const oneInstance = o.reason === 'instance_remove';
    mail = {
      template: oneInstance ? 'instance_removal_scheduled' : 'gdpr_deletion_scheduled',
      payload: { deleteAfter: u.delete_after },
      key: oneInstance ? `inst-rm:${sub.id}:${sub.version}` : `gdpr:${sub.id}:${sub.version}`,
    };
  }
  if (has('clear_dunning')) {
    Object.assign(u, { grace_until: null, suspended_at: null, delete_after: null, warn_deletion_at: null, deletion_warned_at: null, deletion_reason: null, suspended_by_admin: false });
    mail = { template: 'service_restored', payload: {}, key: `restored:${sub.id}:${sub.version}` };
  }

  u.status = res.to;
  u.version = sub.version + 1;
  u.updated_at = now;
  const cols = Object.keys(u);
  const vals = Object.values(u);
  const r = await tx.query(
    `UPDATE subscriptions SET ${cols.map((c, i) => `${c}=$${i + 2}`).join(', ')} WHERE id=$1 RETURNING *`,
    [sub.id, ...vals],
  );
  const next = r.rows[0] as SubRow;

  await audit(tx, now, {
    actorType: o.actor?.type ?? 'system',
    actorId: o.actor?.id ?? null,
    action: `subscription.${event}`,
    entityType: 'subscription',
    entityId: sub.id,
    meta: { ...(o.meta ?? {}), from: sub.status, to: res.to, version: next.version, ...(o.reason ? { reason: o.reason } : {}) }, // pola przejścia wygrywają z dodatkowymi
  });

  if (mail && !res.noop) {
    const acc = (await tx.query('SELECT email, locale FROM accounts WHERE id=$1', [sub.account_id])).rows[0];
    // free plan: nothing was charged and nothing can be renewed – the templates must not say "payment failed" / "renew"
    const locked = (sub as { locked_price_minor?: number | null }).locked_price_minor;
    const freePlan = locked === 0 || sub.plan_id === 'trial';
    if (acc)
      await enqueueEmail(tx, now, {
        to: acc.email,
        template: mail.template,
        payload: { ...mail.payload, locale: acc.locale, ...(freePlan ? { freePlan: true } : {}) },
        dedupeKey: mail.key,
      });
  }

  if (has('reconcile_instance') || res.to === 'suspended' || res.to === 'scheduled_deletion' || res.to === 'active') {
    const inst = (await tx.query(`SELECT id FROM instances WHERE subscription_id=$1 AND status IN ('running','stopped')`, [sub.id])).rows;
    for (const i of inst) after(() => ctx.queue.enqueue('instance.reconcile', { instanceId: i.id }, { jobId: `rec:${i.id}:${next.version}` }));
  }
  if (has('start_provisioning')) {
    const inst = (await tx.query(`SELECT id FROM instances WHERE subscription_id=$1 AND status IN ('requested','waitlisted','failed','provisioning')`, [sub.id])).rows;
    for (const i of inst) after(() => ctx.queue.enqueue('instance.provision', { instanceId: i.id }, { jobId: `prov-${i.id}-v${next.version}` }));
  }
  // zlecenia do dostawcy płatności w tej transakcji: trwała kolejka ponawiana do skutku, nie jedna próba po commicie (PR-14, AUD-009, AUD-056)
  if (has('cancel_provider_subscription')) {
    const reason = event === 'DELETION_DUE' ? `purge_${next.deletion_reason ?? 'retention'}` : o.reason ?? 'gdpr';
    for (const providerSubId of providerSubsOf(next)) await enqueueProviderAction(ctx, tx, after, { subscriptionId: sub.id, providerSubId, action: 'cancel', reason });
  }
  if (has('pause_provider_billing') && next.provider_sub_id) {
    await enqueueProviderAction(ctx, tx, after, { subscriptionId: sub.id, providerSubId: next.provider_sub_id, action: 'pause', reason: 'provision_failed' });
  }
  if (has('resume_provider_billing') && next.provider_sub_id) {
    await enqueueProviderAction(ctx, tx, after, { subscriptionId: sub.id, providerSubId: next.provider_sub_id, action: 'resume', reason: 'provision_ok' });
  }
  // zawieszenie przez admina: nie pobieramy opłat za usługę, którą sami zablokowaliśmy; wznowienie zdejmuje tylko to wstrzymanie (decyzja właściciela 9.10.2026)
  if (has('admin_pause_provider_billing') && adminPausesBilling(next)) {
    await enqueueProviderAction(ctx, tx, after, { subscriptionId: sub.id, providerSubId: next.provider_sub_id, action: 'pause', reason: ADMIN_PAUSE_REASON });
  }
  if (has('admin_resume_provider_billing') && next.provider_sub_id) {
    await enqueueProviderAction(ctx, tx, after, { subscriptionId: sub.id, providerSubId: next.provider_sub_id, action: 'resume', reason: ADMIN_RESUME_REASON });
  }
  return { applied: true, sub: next, from: sub.status, to: res.to };
}

/**
 * Subskrypcja cykliczna, której przypięta subskrypcja u dostawcy już się skończyła (AUD-013): `suspended` albo `scheduled_deletion` po retencji,
 * a od zawieszenia (`suspended_at`) w audycie jest SUBSCRIPTION_ENDED. Oba źródła tego zdarzenia znaczą koniec u dostawcy: `customer.subscription.deleted`
 * przypiętej subskrypcji (np. Stripe po nieudanych próbach) i koniec okresu po anulowaniu odnowienia (scheduler; Stripe kończy ją w tej samej chwili).
 * Portal dostawcy jej nie wznowi, więc płatność to nowa sesja Checkout (`renew`), a jej faktura przepina `provider_sub_id` (`renewal_after_end`).
 * Zawieszenie po karencji bez tego zdarzenia zostaje przy portalu: subskrypcja u dostawcy może dalej ponawiać płatność.
 */
export async function providerSubEnded(
  q: Queryable, sub: Pick<SubRow, 'id' | 'status' | 'billing_mode' | 'provider_sub_id' | 'deletion_reason' | 'suspended_at'>,
): Promise<boolean> {
  if (sub.billing_mode !== 'recurring' || !sub.provider_sub_id || !sub.suspended_at) return false;
  if (sub.status !== 'suspended' && !(sub.status === 'scheduled_deletion' && sub.deletion_reason === 'retention')) return false;
  const r = await q.query(
    `SELECT 1 FROM audit_log WHERE entity_type='subscription' AND entity_id=$1 AND action='subscription.SUBSCRIPTION_ENDED' AND at >= $2 LIMIT 1`,
    [sub.id, sub.suspended_at],
  );
  return (r.rowCount ?? 0) > 0;
}

