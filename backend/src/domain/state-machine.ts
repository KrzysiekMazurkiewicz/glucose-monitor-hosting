/**
 * Czysta funkcja przejść maszyny stanów subskrypcji (bez I/O, bez zegara – czas w kontekście).
 * Diagram i opis: docs/STATE-MACHINE.md
 */
export const SUB_STATUSES = [
  'pending_payment',
  'provisioning',
  'active',
  'past_due',
  'suspended',
  'scheduled_deletion',
  'deleted',
  'failed',
] as const;
export type SubStatus = (typeof SUB_STATUSES)[number];

export const SUB_EVENTS = [
  'PAYMENT_SUCCEEDED', // wpłata (invoice.paid / płatność BLIK / cena 0 = aktywacja)
  'PROVISION_OK',
  'PROVISION_FAILED',
  'PROVISION_RETRY', // admin: failed -> provisioning
  'PAYMENT_OVERDUE', // nieudana płatność albo koniec okresu bez wpłaty
  'GRACE_EXPIRED',
  'SUBSCRIPTION_ENDED', // anulowanie dotarło do końca okresu / dostawca usunął subskrypcję
  'ADMIN_SUSPEND',
  'ADMIN_RESUME',
  'RETENTION_WARNING_DUE', // suspended -> scheduled_deletion (mail ostrzegawczy)
  'DELETION_DUE', // scheduled_deletion -> deleted (tylko po delete_after)
  'GDPR_DELETE_REQUESTED',
  'CHECKOUT_EXPIRED', // pending_payment bez wpłaty po TTL (brak zasobów do sprzątania)
] as const;
export type SubEvent = (typeof SUB_EVENTS)[number];

export type DeletionReason = 'retention' | 'gdpr';

export interface TransitionContext {
  now: Date;
  graceUntil?: Date | null;
  deleteAfter?: Date | null;
  deletionWarnedAt?: Date | null;
  deletionReason?: DeletionReason | null;
  /** suspended_at + retencja – najwcześniejszy moment przejścia suspended -> scheduled_deletion */
  retentionDueAt?: Date | null;
  /** subscriptions.suspended_by_admin – ręczne zawieszenie przez admina odporne na płatności */
  suspendedByAdmin?: boolean;
}

export type Effect =
  | 'start_provisioning'
  | 'mark_ready'
  | 'reconcile_instance' // kontener ma odpowiadać stanowi (start/stop) – dane NIGDY nie są kasowane
  | 'set_grace'
  | 'set_retention'
  | 'send_deletion_warning'
  | 'set_gdpr_deadline'
  | 'cancel_provider_subscription' // zatrzymaj rozliczanie u dostawcy (RODO / usunięcie); trwała kolejka provider_cancellations
  | 'pause_provider_billing' // wstrzymaj pobieranie u dostawcy (nieudane zakładanie po wpłacie)
  | 'resume_provider_billing' // wznów pobieranie wstrzymane przez pause_provider_billing (instancja działa)
  | 'admin_pause_provider_billing' // zawieszenie przez admina: wstrzymaj pobieranie subskrypcji cyklicznej u dostawcy (decyzja właściciela 9.10.2026)
  | 'admin_resume_provider_billing' // wznowienie przez admina: wznów tylko pobieranie wstrzymane przez admin_pause_provider_billing
  | 'set_admin_suspension' // ustaw suspended_by_admin=true
  | 'clear_dunning' // czyści też suspended_by_admin
  | 'purge_instance'
  | 'rollback_done';

export type TransitionResult =
  | { ok: true; from: SubStatus; to: SubStatus; noop: boolean; effects: Effect[] }
  | { ok: false; from: SubStatus; event: SubEvent; reason: string };

interface Rule {
  to: SubStatus;
  noop?: boolean;
  effects?: Effect[];
  guard?: (ctx: TransitionContext) => string | null; // zwraca powód odmowy albo null
  /** Gdy suspended_by_admin=true: po przejściu guardów zostajemy w tym samym statusie (bez skutków), zamiast przejść do `to`. */
  adminHold?: boolean;
}

const T = (to: SubStatus, effects: Effect[] = [], guard?: Rule['guard']): Rule => ({ to, effects, guard });
/** Jak T, ale przy suspended_by_admin=true status NIE zmienia się (płatność zapisuje się i przedłuża okres w wywołującym kodzie). */
const T_UNLESS_ADMIN_HELD = (to: SubStatus, effects: Effect[] = [], guard?: Rule['guard']): Rule => ({ to, effects, guard, adminHold: true });
const STAY = (status: SubStatus): Rule => ({ to: status, noop: true, effects: [] });

const toActiveEffects: Effect[] = ['clear_dunning', 'reconcile_instance'];

const gracePassed: Rule['guard'] = (c) =>
  !c.graceUntil ? 'no_grace_until' : c.now.getTime() >= c.graceUntil.getTime() ? null : 'grace_not_elapsed';

const deletionDue: Rule['guard'] = (c) => {
  if (!c.deleteAfter) return 'no_delete_after';
  if (c.now.getTime() < c.deleteAfter.getTime()) return 'before_delete_after';
  if (c.deletionReason !== 'gdpr' && !c.deletionWarnedAt) return 'warning_not_sent';
  return null;
};

const retentionElapsed: Rule['guard'] = (c) =>
  !c.retentionDueAt ? 'no_retention_due_at' : c.now.getTime() >= c.retentionDueAt.getTime() ? null : 'retention_not_elapsed';

const adminResumeFromDeletion: Rule['guard'] = (c) =>
  c.suspendedByAdmin && c.deletionReason === 'retention' ? null : 'not_admin_suspended_retention';

const paymentRestoresFromDeletion: Rule['guard'] = (c) =>
  c.deletionReason === 'retention' ? null : 'deletion_requested_by_customer';

/** Tabela przejść: status -> zdarzenie -> reguła. Brak wpisu = przejście ZABRONIONE. */
export const TRANSITIONS: Record<SubStatus, Partial<Record<SubEvent, Rule>>> = {
  pending_payment: {
    PAYMENT_SUCCEEDED: T('provisioning', ['start_provisioning']),
    SUBSCRIPTION_ENDED: STAY('pending_payment'),
    CHECKOUT_EXPIRED: T('deleted', []),
    GDPR_DELETE_REQUESTED: T('scheduled_deletion', ['set_gdpr_deadline', 'cancel_provider_subscription']),
  },
  provisioning: {
    PAYMENT_SUCCEEDED: STAY('provisioning'), // duplikat dowodu płatności (np. checkout.completed po invoice.paid)
    PROVISION_OK: T('active', ['mark_ready', 'resume_provider_billing']),
    PROVISION_FAILED: T('failed', ['rollback_done', 'pause_provider_billing']),
    GDPR_DELETE_REQUESTED: T('scheduled_deletion', ['set_gdpr_deadline', 'cancel_provider_subscription']),
  },
  failed: {
    PAYMENT_SUCCEEDED: STAY('failed'),
    PROVISION_RETRY: T('provisioning', ['start_provisioning']),
    GDPR_DELETE_REQUESTED: T('scheduled_deletion', ['set_gdpr_deadline', 'cancel_provider_subscription']),
  },
  active: {
    PAYMENT_SUCCEEDED: STAY('active'), // odnowienie: przedłużenie okresu
    PAYMENT_OVERDUE: T('past_due', ['set_grace']),
    SUBSCRIPTION_ENDED: T('suspended', ['set_retention', 'reconcile_instance']),
    ADMIN_SUSPEND: T('suspended', ['set_retention', 'set_admin_suspension', 'reconcile_instance', 'admin_pause_provider_billing']),
    GDPR_DELETE_REQUESTED: T('scheduled_deletion', ['set_gdpr_deadline', 'cancel_provider_subscription', 'reconcile_instance']),
  },
  past_due: {
    PAYMENT_SUCCEEDED: T('active', toActiveEffects),
    PAYMENT_OVERDUE: STAY('past_due'),
    GRACE_EXPIRED: T('suspended', ['set_retention', 'reconcile_instance'], gracePassed),
    SUBSCRIPTION_ENDED: T('suspended', ['set_retention', 'reconcile_instance']),
    ADMIN_SUSPEND: T('suspended', ['set_retention', 'set_admin_suspension', 'reconcile_instance', 'admin_pause_provider_billing']),
    GDPR_DELETE_REQUESTED: T('scheduled_deletion', ['set_gdpr_deadline', 'cancel_provider_subscription', 'reconcile_instance']),
  },
  suspended: {
    PAYMENT_SUCCEEDED: T_UNLESS_ADMIN_HELD('active', toActiveEffects), // suspended_by_admin=true => status bez zmian
    ADMIN_RESUME: T('active', [...toActiveEffects, 'admin_resume_provider_billing']),
    SUBSCRIPTION_ENDED: STAY('suspended'),
    PAYMENT_OVERDUE: STAY('suspended'),
    RETENTION_WARNING_DUE: T('scheduled_deletion', ['send_deletion_warning'], retentionElapsed), // admin też podlega retencji: ten sam zegar co brak płatności (RETENTION_DAYS od zawieszenia)
    GDPR_DELETE_REQUESTED: T('scheduled_deletion', ['set_gdpr_deadline', 'cancel_provider_subscription']),
    // BRAK suspended -> deleted: zawieszenie nigdy nie kasuje danych.
  },
  scheduled_deletion: {
    PAYMENT_SUCCEEDED: T_UNLESS_ADMIN_HELD('active', toActiveEffects, paymentRestoresFromDeletion),
    ADMIN_RESUME: T('active', [...toActiveEffects, 'admin_resume_provider_billing'], adminResumeFromDeletion), // tylko konto zawieszone przez admina, które po retencji weszło w scheduled_deletion
    SUBSCRIPTION_ENDED: STAY('scheduled_deletion'),
    PAYMENT_OVERDUE: STAY('scheduled_deletion'),
    GDPR_DELETE_REQUESTED: { to: 'scheduled_deletion', noop: false, effects: ['set_gdpr_deadline', 'cancel_provider_subscription'] },
    DELETION_DUE: T('deleted', ['purge_instance', 'cancel_provider_subscription'], deletionDue),
  },
  deleted: {},
};

export function transition(from: SubStatus, event: SubEvent, ctx: TransitionContext): TransitionResult {
  const rule = TRANSITIONS[from]?.[event];
  if (!rule) return { ok: false, from, event, reason: 'transition_not_allowed' };
  if (rule.guard) {
    const denied = rule.guard(ctx);
    if (denied) return { ok: false, from, event, reason: denied };
  }
  if (rule.adminHold && ctx.suspendedByAdmin) return { ok: true, from, to: from, noop: true, effects: [] };
  return { ok: true, from, to: rule.to, noop: !!rule.noop, effects: rule.effects ?? [] };
}

/** Do testów/dokumentacji: lista dozwolonych par (status, zdarzenie). */
export function allowedPairs(): Array<[SubStatus, SubEvent, SubStatus]> {
  const out: Array<[SubStatus, SubEvent, SubStatus]> = [];
  for (const s of SUB_STATUSES) for (const [e, r] of Object.entries(TRANSITIONS[s])) out.push([s, e as SubEvent, r!.to]);
  return out;
}
