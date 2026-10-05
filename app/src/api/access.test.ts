import { describe, expect, it } from 'vitest';
import { accessOf, deriveAccess, withAccess } from './access';
import type { SubscriptionDto } from './types';

const base: SubscriptionDto = {
  id: 's1', status: 'active',
  plan: { id: 'trial-14d', name: 'Trial', priceMinor: 0, currency: 'EUR', interval: 'day', intervalCount: 14, tier: 'trial' },
  entitlements: [{ key: 'screen_today', source: 'plan' }, { key: 'backups', source: 'plan' }],
  billingMode: 'manual_renewal', paymentMethod: 'none', blikMode: null,
  currentPeriodEnd: '2026-10-18T00:00:00.000Z', nextBillingAt: null, cancelAtPeriodEnd: false, renewalRequired: false,
  graceUntil: null, suspendedAt: null, suspensionReason: null, dataRetainedUntil: null, deletionScheduled: false, deletionRequestedByCustomer: false,
  grant: null,
};

describe('deriveAccess – the same rule as the backend accessOf', () => {
  it('a running free plan is a trial ending with the period', () => {
    expect(deriveAccess(base)).toEqual({
      source: 'trial', tier: 'trial', until: '2026-10-18T00:00:00.000Z',
      features: [{ key: 'backups', enabled: true, reason: 'plan' }, { key: 'screen_today', enabled: true, reason: 'plan' }],
    });
  });
  it('a grant wins over the trial: tier from the grant, until from the grant (null = no end)', () => {
    const g = { ...base, grant: { plan: 'plus' as const, until: null, grantedAt: '2026-10-01T00:00:00.000Z', reason: 'family' as const, instanceIds: null } };
    expect(deriveAccess(g)).toMatchObject({ source: 'grant', tier: 'plus', until: null });
    const h = { ...g, grant: { ...g.grant, plan: 'hosting' as const, until: '2026-12-01T00:00:00.000Z' } };
    expect(deriveAccess(h)).toMatchObject({ source: 'grant', tier: 'standard', until: '2026-12-01T00:00:00.000Z' });
  });
  it('a paid plan is paid while active or past_due; pending / suspended without kept features is none; kept features only = retained', () => {
    const paid = { ...base, plan: { ...base.plan, id: 'standard-month-eur', priceMinor: 349, tier: 'standard' as const } };
    expect(deriveAccess(paid)).toMatchObject({ source: 'paid', tier: 'standard', until: base.currentPeriodEnd });
    expect(deriveAccess({ ...paid, status: 'past_due' }).source).toBe('paid');
    expect(deriveAccess({ ...paid, status: 'pending' })).toMatchObject({ source: 'none', until: null });
    expect(deriveAccess({ ...paid, status: 'suspended' }).source).toBe('none');
    expect(deriveAccess({ ...paid, status: 'suspended', entitlements: [{ key: 'screen_journal', source: 'retained' }] })).toMatchObject({ source: 'retained' });
  });
  it('accessOf prefers the server field; withAccess recomputes it', () => {
    const server = { ...base, access: { source: 'paid' as const, tier: 'plus' as const, until: null, features: [] } };
    expect(accessOf(server).source).toBe('paid');
    expect(accessOf(base).source).toBe('trial');
    expect(withAccess(server).access?.source).toBe('trial');
  });
});
