import { describe, expect, it } from 'vitest';
import { seedConsole } from './mock/adminConsole';
import type { Db } from './mock/db';
import { seedAdmin } from './mock/seed';
import { toProblem } from './problem';
import type { AdminCustomerDto, AdminWebhookDto } from './types';
import { makeApi } from '@/test/render';

/*
 * PR-21: the mock keeps the contract of the backend for the confirmations of the admin panel (openapi: suspend / resume / unsuspend with `reason`,
 * GET …/impact, POST …/delete-person, GET …/webhooks/{id}/review, POST …/webhooks/{id}/resolve), so the screens are tested against the same rules.
 * Made-up data only.
 */

const code = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => toProblem(e));
const row = (n: number, over: Partial<AdminCustomerDto> = {}): AdminCustomerDto => ({
  id: `sub_${n}`, email: `konto${n}@example.test`, subdomain: `konto${n}`, plan: 'standard', accountStatus: 'active', suspendedByAdmin: false, billingMode: 'recurring',
  unrefundedPayments: [], paidWhileAdminSuspended: false, country: 'PL', region: 'eu-central', peopleInAccount: 1, mrrMinorEur: null, instanceState: 'online', ...over,
});
const apiOf = (rows: AdminCustomerDto[], setup?: (db: Db) => void) => makeApi((db) => {
  seedAdmin(db);
  db.adminCustomers = rows;
  setup?.(db);
});
const family = () => [
  row(1, { email: 'rodzina@example.test', subdomain: 'kasia-1', plan: 'trial' }),
  row(2, { email: 'rodzina@example.test', subdomain: 'ola-2' }),
  row(3, { email: 'rodzina@example.test', subdomain: 'jan-3', accountStatus: 'suspended', suspendedByAdmin: true }),
  row(4),
];

describe('mock: suspend, resume and unsuspend want a reason, as the backend does', () => {
  it.each([['empty', ''], ['spaces only', '     '], ['two characters', ' ab '], ['501 characters', 'x'.repeat(501)]])('suspend with a reason that is %s → 422 validation_error on `reason`, nothing changes', async (_n, reason) => {
    const api = apiOf(family());
    const p = await code(api.suspendCustomer('sub_2', reason));
    expect(p).toMatchObject({ status: 422, code: 'validation_error', errors: [{ field: 'reason' }] });
    expect((await api.listAdminCustomers({ status: 'all' })).find((c) => c.id === 'sub_2')?.accountStatus).toBe('active');
    expect(await code(api.resumeCustomer('sub_3', true, reason))).toMatchObject({ status: 422, code: 'validation_error' });
    expect((await api.listAdminCustomers({ status: 'all' })).find((c) => c.id === 'sub_3')?.accountStatus).toBe('suspended');
  });

  it('suspend answers with the date the data can be deleted (60 + 14 days from now); resume by the admin releases the account', async () => {
    const api = apiOf(family());
    const r = await api.suspendCustomer('sub_2', '  Prośba rodziny  ');
    expect(r).toMatchObject({ id: 'sub_2', status: 'suspended' });
    expect(Date.parse(r.deleteAfter!) - Date.now()).toBeGreaterThan(73.9 * 86_400_000);
    expect(Date.parse(r.deleteAfter!) - Date.now()).toBeLessThan(74.1 * 86_400_000);
    await api.resumeCustomer('sub_2', true, 'Wyjazd się skończył');
    expect((await api.listAdminCustomers({ status: 'all' })).find((c) => c.id === 'sub_2')).toMatchObject({ accountStatus: 'active', suspendedByAdmin: false });
  });
});

describe('mock: GET …/impact and POST …/delete-person', () => {
  it('impact lists every person of the account (not of the list), marks the asked one and counts the dates', async () => {
    const api = apiOf(family());
    const imp = await api.getAdminClientImpact('sub_2');
    expect(imp.people.map((p) => [p.subscriptionId, p.subdomain, p.tier, p.status, p.current])).toEqual([
      ['sub_1', 'kasia-1', 'trial', 'trial', false],
      ['sub_2', 'ola-2', 'standard', 'active', true],
      ['sub_3', 'jan-3', 'standard', 'suspended', false],
    ]);
    expect(imp.suspend).toMatchObject({ dataAfterSuspendDays: 60, warningDays: 14, billingPaused: true });
    expect(imp.resume.billingResumes).toBe(false); // active: nothing paused
    expect((await api.getAdminClientImpact('sub_3')).resume.billingResumes).toBe(true); // suspended by the admin, card: the suspension paused charging
    expect(imp.removePerson.windowHours).toBe(72);
    expect((await api.getAdminClientImpact('sub_1')).suspend.billingPaused).toBe(false); // a trial: nothing is charged, nothing to pause
    expect(await code(api.getAdminClientImpact('sub_404'))).toMatchObject({ status: 404, code: 'subscription_not_found' });
  });

  it('delete-person removes ONE person: the others stay; the e-mail of the account must match', async () => {
    const api = apiOf(family());
    expect(await code(api.deleteCustomerPerson('sub_2', 'ktos-inny@example.test'))).toMatchObject({ status: 422, code: 'confirm_mismatch' });
    expect(api.getDb().adminCustomers).toHaveLength(4);
    const r = await api.deleteCustomerPerson('sub_2', ' Rodzina@Example.test ');
    expect(r).toMatchObject({ subscriptionId: 'sub_2', peopleLeft: 2 });
    expect(Date.parse(r.deleteAfter!) - Date.now()).toBeGreaterThan(71.9 * 3_600_000);
    expect(api.getDb().adminCustomers.map((c) => c.subdomain)).toEqual(['kasia-1', 'jan-3', 'konto4']);
  });
});

describe('mock: webhooks in manual review', () => {
  const waiting = (over: Partial<AdminWebhookDto>): AdminWebhookDto => ({
    id: 301, provider: 'stripe', eventId: 'evt_301', type: 'invoice.paid', status: 'manual_review', receivedAt: '2026-10-07T08:00:00.000Z', processedAt: null, attempts: 1, lastError: 'amount_or_currency_mismatch', resolution: null, ...over,
  });
  const withEvents = (...events: AdminWebhookDto[]) => apiOf(family(), (db) => {
    const c = (db.adminConsole = seedConsole(db.adminCustomers, Date.now()));
    c.webhooks = events;
    c.reviews = {};
  });

  it('the default demo has one event waiting, with a customer and the two amounts', async () => {
    const api = apiOf(family());
    const waitingNow = (await api.listAdminWebhooks()).filter((w) => w.status === 'manual_review');
    expect(waitingNow).toHaveLength(1);
    const review = await api.getAdminWebhookReview(waitingNow[0]!.id);
    expect(review).toMatchObject({ id: waitingNow[0]!.id, status: 'manual_review', reason: 'amount_or_currency_mismatch', received: { amountMinor: 200, currency: 'PLN' }, expected: [{ amountMinor: 2900, currency: 'PLN' }] });
    expect(review.customer?.email).toMatch(/@/);
    expect(await code(api.getAdminWebhookReview(999_999))).toMatchObject({ status: 404, code: 'webhook_event_not_found' });
  });

  it('approve settles an event a payment can settle; a second decision is 409 not_in_review; the reason is required', async () => {
    const api = withEvents(waiting({}));
    expect(await code(api.resolveAdminWebhook(301, 'approve', '   '))).toMatchObject({ status: 422, code: 'validation_error' });
    expect(await api.resolveAdminWebhook(301, 'approve', 'Klient zapłacił po rabacie')).toEqual({ id: 301, status: 'processed', resolution: 'approved', lastError: null });
    expect((await api.listAdminWebhooks())[0]).toMatchObject({ status: 'processed', resolution: 'approved' });
    expect(await code(api.resolveAdminWebhook(301, 'approve', 'Jeszcze raz'))).toMatchObject({ status: 409, code: 'not_in_review' });
    expect(await code(api.resolveAdminWebhook(999, 'approve', 'Nieznane'))).toMatchObject({ status: 404, code: 'webhook_event_not_found' });
  });

  it('approve of an event no approval can settle (a dispute) answers manual_review with no resolution and leaves it waiting; reject closes it', async () => {
    const api = withEvents(waiting({ id: 302, eventId: 'evt_302', type: 'charge.dispute.created', lastError: 'dispute_opened' }));
    expect(await api.resolveAdminWebhook(302, 'approve', 'Sprawdzone u operatora')).toEqual({ id: 302, status: 'manual_review', resolution: null, lastError: 'dispute_opened' });
    expect((await api.listAdminWebhooks())[0]).toMatchObject({ status: 'manual_review', resolution: null, lastError: 'dispute_opened' });
    expect(await api.resolveAdminWebhook(302, 'reject', 'Spór załatwiony poza systemem')).toEqual({ id: 302, status: 'rejected', resolution: 'rejected', lastError: 'dispute_opened' });
    expect((await api.listAdminWebhooks())[0]?.status).toBe('rejected');
  });

  // R2B-2: the backend has always wanted the reason for reject too (resolveBody); the mock keeps that rule, so the dialog of "Reject" is tested against it
  it.each([['empty', ''], ['spaces only', '     '], ['two characters', ' ab '], ['501 characters', 'x'.repeat(501)]])('reject with a reason that is %s → 422 validation_error on `reason`, the event keeps waiting', async (_n, reason) => {
    const api = withEvents(waiting({}));
    expect(await code(api.resolveAdminWebhook(301, 'reject', reason))).toMatchObject({ status: 422, code: 'validation_error', errors: [{ field: 'reason' }] });
    expect((await api.listAdminWebhooks())[0]).toMatchObject({ status: 'manual_review', resolution: null });
    expect(await api.resolveAdminWebhook(301, 'reject', '  Settled outside the system  ')).toEqual({ id: 301, status: 'rejected', resolution: 'rejected', lastError: 'amount_or_currency_mismatch' });
  });
});
