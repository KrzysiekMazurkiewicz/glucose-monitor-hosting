import { describe, expect, it } from 'vitest';
import { SUB_EVENTS, SUB_STATUSES, TRANSITIONS, allowedPairs, transition, type SubEvent, type SubStatus, type TransitionContext } from '../../src/domain/state-machine.js';

const NOW = new Date('2026-06-01T12:00:00Z');
const past = new Date(NOW.getTime() - 1000);
const future = new Date(NOW.getTime() + 1000);

// Kontekst, w którym wszystkie guardy są spełnione
const okCtx: TransitionContext = {
  now: NOW, graceUntil: past, deleteAfter: past, deletionWarnedAt: past, deletionReason: 'retention', retentionDueAt: past,
};

/**
 * NIEZALEŻNA (ręcznie spisana) tabela dozwolonych przejść: [from, event, to, noop]. Wszystko spoza tej tabeli musi być zabronione.
 * Test porównuje ją z implementacją w obie strony.
 */
const ALLOWED: Array<[SubStatus, SubEvent, SubStatus]> = [
  ['pending_payment', 'PAYMENT_SUCCEEDED', 'provisioning'],
  ['pending_payment', 'SUBSCRIPTION_ENDED', 'pending_payment'],
  ['pending_payment', 'CHECKOUT_EXPIRED', 'deleted'],
  ['pending_payment', 'GDPR_DELETE_REQUESTED', 'scheduled_deletion'],
  ['provisioning', 'PAYMENT_SUCCEEDED', 'provisioning'],
  ['provisioning', 'PROVISION_OK', 'active'],
  ['provisioning', 'PROVISION_FAILED', 'failed'],
  ['provisioning', 'GDPR_DELETE_REQUESTED', 'scheduled_deletion'],
  ['failed', 'PAYMENT_SUCCEEDED', 'failed'],
  ['failed', 'PROVISION_RETRY', 'provisioning'],
  ['failed', 'GDPR_DELETE_REQUESTED', 'scheduled_deletion'],
  ['active', 'PAYMENT_SUCCEEDED', 'active'],
  ['active', 'PAYMENT_OVERDUE', 'past_due'],
  ['active', 'SUBSCRIPTION_ENDED', 'suspended'],
  ['active', 'ADMIN_SUSPEND', 'suspended'],
  ['active', 'GDPR_DELETE_REQUESTED', 'scheduled_deletion'],
  ['past_due', 'PAYMENT_SUCCEEDED', 'active'],
  ['past_due', 'PAYMENT_OVERDUE', 'past_due'],
  ['past_due', 'GRACE_EXPIRED', 'suspended'],
  ['past_due', 'SUBSCRIPTION_ENDED', 'suspended'],
  ['past_due', 'ADMIN_SUSPEND', 'suspended'],
  ['past_due', 'GDPR_DELETE_REQUESTED', 'scheduled_deletion'],
  ['suspended', 'PAYMENT_SUCCEEDED', 'active'],
  ['suspended', 'ADMIN_RESUME', 'active'],
  ['suspended', 'SUBSCRIPTION_ENDED', 'suspended'],
  ['suspended', 'PAYMENT_OVERDUE', 'suspended'],
  ['suspended', 'RETENTION_WARNING_DUE', 'scheduled_deletion'],
  ['suspended', 'GDPR_DELETE_REQUESTED', 'scheduled_deletion'],
  ['scheduled_deletion', 'PAYMENT_SUCCEEDED', 'active'],
  ['scheduled_deletion', 'ADMIN_RESUME', 'active'], // guard: tylko suspended_by_admin + retention
  ['scheduled_deletion', 'SUBSCRIPTION_ENDED', 'scheduled_deletion'],
  ['scheduled_deletion', 'PAYMENT_OVERDUE', 'scheduled_deletion'],
  ['scheduled_deletion', 'GDPR_DELETE_REQUESTED', 'scheduled_deletion'],
  ['scheduled_deletion', 'DELETION_DUE', 'deleted'],
];
const key = (a: string, b: string) => `${a}|${b}`;
const allowedSet = new Map(ALLOWED.map(([f, e, t]) => [key(f, e), t]));

describe('state machine – allowed transitions (table-driven)', () => {
  it.each(ALLOWED)('%s --%s--> %s', (from, event, to) => {
    // jedyny guard wymagający flagi: scheduled_deletion --ADMIN_RESUME--> active (tylko konto zawieszone przez admina)
    const r = transition(from, event, { ...okCtx, suspendedByAdmin: from === 'scheduled_deletion' && event === 'ADMIN_RESUME' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.to).toBe(to);
  });
  it('implementation table equals the independent spec (no extra, no missing)', () => {
    const impl = allowedPairs().map(([f, e, t]) => `${f}|${e}|${t}`).sort();
    const spec = ALLOWED.map(([f, e, t]) => `${f}|${e}|${t}`).sort();
    expect(impl).toEqual(spec);
  });
});

describe('state machine – forbidden transitions (all remaining status x event pairs)', () => {
  const forbidden: Array<[SubStatus, SubEvent]> = [];
  for (const s of SUB_STATUSES) for (const e of SUB_EVENTS) if (!allowedSet.has(key(s, e))) forbidden.push([s, e]);
  it('there are forbidden pairs to check', () => expect(forbidden.length).toBe(SUB_STATUSES.length * SUB_EVENTS.length - ALLOWED.length));
  it.each(forbidden)('%s x %s is rejected', (from, event) => {
    const r = transition(from, event, okCtx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('transition_not_allowed');
  });
});

describe('state machine – hard rules', () => {
  it('suspended can NEVER go directly to deleted (no event does it)', () => {
    for (const e of SUB_EVENTS) {
      const r = transition('suspended', e, okCtx);
      if (r.ok) expect(r.to).not.toBe('deleted');
    }
  });
  it('the only way into deleted from a live data state is scheduled_deletion --DELETION_DUE--> (plus empty pending_payment expiry)', () => {
    const into = allowedPairs().filter(([, , t]) => t === 'deleted').map(([f, e]) => `${f}|${e}`).sort();
    expect(into).toEqual(['pending_payment|CHECKOUT_EXPIRED', 'scheduled_deletion|DELETION_DUE']);
  });
  it('deleted is terminal', () => {
    expect(Object.keys(TRANSITIONS.deleted)).toHaveLength(0);
    for (const e of SUB_EVENTS) expect(transition('deleted', e, okCtx).ok).toBe(false);
  });
  it('deletion never happens before delete_after', () => {
    const r = transition('scheduled_deletion', 'DELETION_DUE', { ...okCtx, deleteAfter: future });
    expect(r).toMatchObject({ ok: false, reason: 'before_delete_after' });
  });
  it('deletion at exactly delete_after is allowed, 1 ms before is not', () => {
    expect(transition('scheduled_deletion', 'DELETION_DUE', { ...okCtx, deleteAfter: NOW }).ok).toBe(true);
    expect(transition('scheduled_deletion', 'DELETION_DUE', { ...okCtx, deleteAfter: new Date(NOW.getTime() + 1) }).ok).toBe(false);
  });
  it('deletion without delete_after is refused', () => {
    expect(transition('scheduled_deletion', 'DELETION_DUE', { ...okCtx, deleteAfter: null })).toMatchObject({ ok: false, reason: 'no_delete_after' });
  });
  it('retention deletion requires the warning e-mail to have been sent; GDPR deletion does not', () => {
    expect(transition('scheduled_deletion', 'DELETION_DUE', { ...okCtx, deletionWarnedAt: null })).toMatchObject({ ok: false, reason: 'warning_not_sent' });
    expect(transition('scheduled_deletion', 'DELETION_DUE', { ...okCtx, deletionWarnedAt: null, deletionReason: 'gdpr' }).ok).toBe(true);
  });
  it('GRACE_EXPIRED needs grace_until to be in the past', () => {
    expect(transition('past_due', 'GRACE_EXPIRED', { ...okCtx, graceUntil: future })).toMatchObject({ ok: false, reason: 'grace_not_elapsed' });
    expect(transition('past_due', 'GRACE_EXPIRED', { ...okCtx, graceUntil: NOW }).ok).toBe(true);
    expect(transition('past_due', 'GRACE_EXPIRED', { ...okCtx, graceUntil: null })).toMatchObject({ ok: false });
  });
  it('RETENTION_WARNING_DUE needs the retention period to have elapsed', () => {
    expect(transition('suspended', 'RETENTION_WARNING_DUE', { ...okCtx, retentionDueAt: future })).toMatchObject({ ok: false, reason: 'retention_not_elapsed' });
    expect(transition('suspended', 'RETENTION_WARNING_DUE', { ...okCtx, retentionDueAt: null })).toMatchObject({ ok: false });
  });
  it('payment restores service from scheduled_deletion only for retention-driven deletion, never for a GDPR request', () => {
    expect(transition('scheduled_deletion', 'PAYMENT_SUCCEEDED', { ...okCtx, deletionReason: 'retention' }).ok).toBe(true);
    expect(transition('scheduled_deletion', 'PAYMENT_SUCCEEDED', { ...okCtx, deletionReason: 'gdpr' })).toMatchObject({ ok: false, reason: 'deletion_requested_by_customer' });
  });
  it('GDPR deletion request is accepted from every non-terminal state', () => {
    for (const s of SUB_STATUSES) {
      const r = transition(s, 'GDPR_DELETE_REQUESTED', okCtx);
      if (s === 'deleted') expect(r.ok).toBe(false);
      else {
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.to).toBe('scheduled_deletion');
      }
    }
  });
  it('no transition effect of suspension purges data (purge_instance only on DELETION_DUE)', () => {
    for (const [f, e] of allowedPairs().map(([f, e]) => [f, e] as const)) {
      const r = transition(f, e, okCtx);
      if (r.ok && r.effects.includes('purge_instance')) expect([f, e]).toEqual(['scheduled_deletion', 'DELETION_DUE']);
    }
  });
  it('failed provisioning: rollback effect is declared', () => {
    const r = transition('provisioning', 'PROVISION_FAILED', okCtx);
    expect(r.ok && r.effects).toContain('rollback_done');
  });
  it('service ending without payment stops billing at the provider (PR-14): purge and every GDPR request cancel, failed provisioning pauses, success resumes; an admin suspension pauses and the admin resume resumes (owner decision 9.10.2026)', () => {
    // jedyny guard z flagą: scheduled_deletion --ADMIN_RESUME--> active (konto zawieszone przez admina)
    const effectsOf = (f: SubStatus, e: SubEvent) => { const r = transition(f, e, { ...okCtx, suspendedByAdmin: f === 'scheduled_deletion' && e === 'ADMIN_RESUME' }); return r.ok ? r.effects : []; };
    expect(effectsOf('scheduled_deletion', 'DELETION_DUE')).toContain('cancel_provider_subscription');
    for (const s of SUB_STATUSES) if (s !== 'deleted') expect(effectsOf(s, 'GDPR_DELETE_REQUESTED'), s).toContain('cancel_provider_subscription');
    expect(effectsOf('provisioning', 'PROVISION_FAILED')).toContain('pause_provider_billing');
    expect(effectsOf('provisioning', 'PROVISION_OK')).toContain('resume_provider_billing');
    for (const s of ['active', 'past_due'] as const) expect(effectsOf(s, 'ADMIN_SUSPEND'), s).toContain('admin_pause_provider_billing');
    for (const s of ['suspended', 'scheduled_deletion'] as const) expect(effectsOf(s, 'ADMIN_RESUME'), s).toContain('admin_resume_provider_billing');
    // tylko te przejścia ruszają rozliczenia u dostawcy
    const billing = allowedPairs().filter(([f, e]) => effectsOf(f, e).some((x) => x.endsWith('_provider_subscription') || x.endsWith('_provider_billing'))).map(([f, e]) => `${f}|${e}`);
    expect(billing.filter((p) => !p.endsWith('|GDPR_DELETE_REQUESTED')).sort()).toEqual([
      'active|ADMIN_SUSPEND', 'past_due|ADMIN_SUSPEND', 'provisioning|PROVISION_FAILED', 'provisioning|PROVISION_OK',
      'scheduled_deletion|ADMIN_RESUME', 'scheduled_deletion|DELETION_DUE', 'suspended|ADMIN_RESUME',
    ]);
  });
  it('transition is pure: same input, same output, input untouched', () => {
    const ctx = { ...okCtx };
    const a = transition('past_due', 'PAYMENT_SUCCEEDED', ctx);
    const b = transition('past_due', 'PAYMENT_SUCCEEDED', ctx);
    expect(a).toEqual(b);
    expect(ctx).toEqual(okCtx);
  });
});

describe('state machine – suspended_by_admin (ręczne zawieszenie odporne na płatności)', () => {
  const held: TransitionContext = { ...okCtx, suspendedByAdmin: true };
  it('ADMIN_SUSPEND sets the flag (effect) and suspends from active and past_due', () => {
    for (const s of ['active', 'past_due'] as const) {
      const r = transition(s, 'ADMIN_SUSPEND', okCtx);
      expect(r).toMatchObject({ ok: true, to: 'suspended' });
      if (r.ok) expect(r.effects).toContain('set_admin_suspension');
    }
  });
  it('PAYMENT_SUCCEEDED on suspended with the flag: stays suspended, noop, NO effects (no reconcile => container not resumed)', () => {
    expect(transition('suspended', 'PAYMENT_SUCCEEDED', held)).toEqual({ ok: true, from: 'suspended', to: 'suspended', noop: true, effects: [] });
  });
  it('PAYMENT_SUCCEEDED on scheduled_deletion(retention) with the flag: stays scheduled_deletion, noop', () => {
    expect(transition('scheduled_deletion', 'PAYMENT_SUCCEEDED', held)).toEqual({ ok: true, from: 'scheduled_deletion', to: 'scheduled_deletion', noop: true, effects: [] });
  });
  it('REGRESSION: PAYMENT_SUCCEEDED on suspended WITHOUT the flag still restores active', () => {
    for (const ctx of [okCtx, { ...okCtx, suspendedByAdmin: false }]) {
      const r = transition('suspended', 'PAYMENT_SUCCEEDED', ctx);
      expect(r).toMatchObject({ ok: true, to: 'active', noop: false });
      if (r.ok) expect(r.effects).toEqual(['clear_dunning', 'reconcile_instance']);
    }
  });
  it('ADMIN_RESUME from suspended => active and clears dunning (which also clears the flag)', () => {
    const r = transition('suspended', 'ADMIN_RESUME', held);
    expect(r).toMatchObject({ ok: true, to: 'active' });
    if (r.ok) expect(r.effects).toContain('clear_dunning');
  });
  it('RETENTION_WARNING_DUE for an admin-suspended account uses the same retention clock as non-payment (no extra hold)', () => {
    const due = { ...held, retentionDueAt: past, deleteAfter: future };
    expect(transition('suspended', 'RETENTION_WARNING_DUE', due)).toMatchObject({ ok: true, to: 'scheduled_deletion' });
    expect(transition('suspended', 'RETENTION_WARNING_DUE', { ...held, retentionDueAt: future, deleteAfter: future })).toMatchObject({ ok: false, reason: 'retention_not_elapsed' });
    expect(transition('suspended', 'RETENTION_WARNING_DUE', { ...okCtx, retentionDueAt: past, deleteAfter: future }).ok).toBe(true); // bez flagi: bez zmian
    // wynik identyczny z kontem bez flagi
    expect(transition('suspended', 'RETENTION_WARNING_DUE', due)).toEqual(transition('suspended', 'RETENTION_WARNING_DUE', { ...due, suspendedByAdmin: false }));
  });
  it('ADMIN_RESUME from scheduled_deletion only for a flagged, retention-driven deletion (never undoes a GDPR request)', () => {
    expect(transition('scheduled_deletion', 'ADMIN_RESUME', held).ok).toBe(true);
    expect(transition('scheduled_deletion', 'ADMIN_RESUME', okCtx)).toMatchObject({ ok: false, reason: 'not_admin_suspended_retention' });
    expect(transition('scheduled_deletion', 'ADMIN_RESUME', { ...held, deletionReason: 'gdpr' })).toMatchObject({ ok: false });
  });
  it('the flag never opens a path to deleted and GDPR deletion still works with it', () => {
    expect(transition('suspended', 'GDPR_DELETE_REQUESTED', held)).toMatchObject({ ok: true, to: 'scheduled_deletion' });
    for (const e of SUB_EVENTS) { const r = transition('suspended', e, held); if (r.ok) expect(r.to).not.toBe('deleted'); }
  });
});
