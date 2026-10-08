import { describe, expect, it } from 'vitest';
import type { AdminCustomerDto, AdminGrantDto } from '@/api/types';
import { statusOf } from './shared';

/* the client status pill: a grant counts only while it lasts (AUD-182) */

const NOW = Date.parse('2026-10-08T12:00:00.000Z');
const client = (o: Partial<AdminCustomerDto> = {}): AdminCustomerDto => ({
  id: 'sub_t1', email: 't1@example.test', subdomain: 't1', plan: 'standard', accountStatus: 'active', suspendedByAdmin: false, billingMode: 'manual_renewal',
  unrefundedPayments: [], paidWhileAdminSuspended: false, country: 'PL', region: 'eu-central', mrrMinorEur: 1499, instanceState: 'online', peopleInAccount: 1, ...o,
});
const grant = (until: string | null): AdminGrantDto => ({
  id: 'g1', subscriptionId: 'sub_t1', email: 't1@example.test', name: 't1', plan: 'plus', instanceIds: null, people: 1, reason: 'tester', note: null,
  grantedBy: 'admin@example.test', grantedAt: '2026-08-01T00:00:00.000Z', until, valueMinor: 4200, currency: 'PLN',
});

describe('statusOf and grants', () => {
  it('statusOf with an expired grant is not "Access granted"', () => {
    expect(statusOf(client(), [grant('2026-09-01T00:00:00.000Z')], NOW)).toBe('active');
    expect(statusOf(client({ plan: 'trial' }), [grant('2026-10-08T11:59:59.000Z')], NOW)).toBe('trial');
  });

  it('a grant without an end date or ending later is "Access granted"', () => {
    expect(statusOf(client(), [grant(null)], NOW)).toBe('granted');
    expect(statusOf(client(), [grant('2026-11-01T00:00:00.000Z')], NOW)).toBe('granted');
    expect(statusOf(client({ id: 'sub_other' }), [grant(null)], NOW)).toBe('active');
  });

  it('without `now` the current time decides', () => {
    expect(statusOf(client(), [grant(new Date(Date.now() - 60_000).toISOString())])).toBe('active');
    expect(statusOf(client(), [grant(new Date(Date.now() + 60 * 60_000).toISOString())])).toBe('granted');
  });
});
