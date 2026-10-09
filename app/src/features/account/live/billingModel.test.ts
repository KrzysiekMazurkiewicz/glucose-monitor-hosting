import { describe, expect, it } from 'vitest';
import type { InstanceDto, MeDto, PlanDto, PlansCatalogDto, SubscriptionDto } from '@/api/types';
import { trialDaysLeft } from '@/features/dashboard/AccountNav';
import { actionOf, isGranted, isTrial, monthlyPlan, personSub, renewalEnded, rowsOf, shownTier, withSubscription } from './billingModel';

const px = (priceMinor: number, purchasable = true) => ({ priceMinor, purchasable });

function plan(tier: 'standard' | 'plus', prices: PlanDto['prices']): PlanDto {
  return {
    id: tier,
    name: tier,
    description: '',
    tier,
    intervals: tier === 'plus' ? ['year'] : ['month', 'year'],
    sortOrder: 1,
    recommended: false,
    trialDays: null,
    features: [],
    prices,
  };
}

function sub(partial: Partial<SubscriptionDto['plan']> & Pick<SubscriptionDto['plan'], 'id' | 'priceMinor' | 'currency' | 'interval'>): SubscriptionDto {
  return {
    id: 'sub',
    status: 'active',
    plan: { name: partial.id, intervalCount: 1, ...partial },
    entitlements: [],
    billingMode: 'recurring',
    paymentMethod: 'card',
    blikMode: null,
    currentPeriodEnd: null,
    nextBillingAt: null,
    cancelAtPeriodEnd: false,
    renewalRequired: false,
    graceUntil: null,
    suspendedAt: null,
    suspensionReason: null,
    dataRetainedUntil: null,
    deletionScheduled: false,
    deletionRequestedByCustomer: false,
  };
}

const catalog = (items: PlanDto[]): PlansCatalogDto => ({ suggestedCurrency: 'EUR', items });

describe('monthlyPlan', () => {
  it('treats a paid snapshot without tier as Plus when the id is plus', () => {
    const offer = monthlyPlan(
      sub({ id: 'plus', priceMinor: 4990, currency: 'EUR', interval: 'year' }),
      catalog([plan('standard', { year: { EUR: px(3490) } }), plan('plus', { year: { EUR: px(4990) } })]),
      'en',
    );
    expect(offer).toMatchObject({ tier: 'plus', priceMinor: 4990, interval: 'year' });
  });

  it('keeps the price already on the subscription when that cell is not for sale', () => {
    const offer = monthlyPlan(
      sub({ id: 'plus', priceMinor: 4200, currency: 'EUR', interval: 'year' }),
      catalog([plan('plus', { year: { EUR: px(4990, false) } })]),
      'en',
    );
    expect(offer).toMatchObject({ tier: 'plus', priceMinor: 4200, currency: 'EUR' });
  });

  it('keeps the subscription price when the catalog has no cell for it', () => {
    const offer = monthlyPlan(
      sub({ id: 'standard-year-eur', tier: 'standard', priceMinor: 3490, currency: 'EUR', interval: 'year' }),
      catalog([plan('standard', { month: { EUR: px(349) } })]),
      'en',
    );
    expect(offer).toMatchObject({ tier: 'standard', priceMinor: 3490, interval: 'year' });
  });

  it('shows the price the customer is locked on, not today’s catalog price (an admin edit of the catalog only touches new orders)', () => {
    const offer = monthlyPlan(
      sub({ id: 'standard-month-eur', tier: 'standard', priceMinor: 349, currency: 'EUR', interval: 'month' }),
      catalog([plan('standard', { month: { EUR: px(499) } })]),
      'en',
    );
    expect(offer).toMatchObject({ tier: 'standard', priceMinor: 349, interval: 'month', currency: 'EUR' });
  });
});

const GRANT = { plan: 'plus', until: null, grantedAt: '2026-10-01T00:00:00Z', reason: 'family' } as const;
const trialSub = (grant?: SubscriptionDto['grant']): SubscriptionDto => ({ ...sub({ id: 'trial-14d', priceMinor: 0, currency: 'EUR', interval: 'day' }), grant: grant ?? null });
const inst = (id: string): InstanceDto => ({
  id, subdomain: id, url: `https://${id}.example.test`, legacyHost: null, legacyUntil: null, state: 'online', healthy: true, lastHealthAt: null,
  memLimitMb: 256, settings: {}, provisioning: null,
});
const me = (rows: { sub: SubscriptionDto; instance: InstanceDto }[]): MeDto => ({
  id: 'acc', email: 'a@example.test', role: 'customer', locale: 'en', timezone: 'UTC', createdAt: '2026-10-01T00:00:00Z', status: 'active', suspendedAt: null, dataDeletionAt: null,
  subscription: rows[0]!.sub, instance: rows[0]!.instance, instances: rows.map((r) => ({ subscription: r.sub, instance: r.instance })),
});

describe('a grant covers the people it names', () => {
  it('a grant without a list (whole subscription) or listing this person covers them; one listing OTHER people does not', () => {
    const a = inst('ins-a');
    expect(personSub(trialSub({ ...GRANT, instanceIds: null }), a).grant).not.toBeNull();
    expect(personSub(trialSub({ ...GRANT }), a).grant).not.toBeNull(); // older backend: no instanceIds
    expect(personSub(trialSub({ ...GRANT, instanceIds: ['ins-a', 'ins-b'] }), a).grant).not.toBeNull();
    expect(personSub(trialSub({ ...GRANT, instanceIds: ['ins-b'] }), a).grant).toBeNull();
    expect(personSub(trialSub({ ...GRANT, instanceIds: ['ins-b'] }), null).grant).not.toBeNull(); // no instance to compare: keep what the API said
    expect(personSub(trialSub(), a).grant).toBeNull();
  });

  it('rowsOf applies it per person, so a person it does not cover is a trial again', () => {
    const rows = rowsOf(me([{ sub: trialSub({ ...GRANT, instanceIds: ['ins-b'] }), instance: inst('ins-a') }]));
    expect(rows).toHaveLength(1);
    expect(isGranted(rows[0]!.sub)).toBe(false);
    expect(isTrial(rows[0]!.sub)).toBe(true);
    const covered = rowsOf(me([{ sub: trialSub({ ...GRANT, instanceIds: ['ins-a'] }), instance: inst('ins-a') }]));
    expect(isGranted(covered[0]!.sub)).toBe(true);
    expect(isTrial(covered[0]!.sub)).toBe(false);
  });

  it('a granted person shows the plan the grant gives, a trial shows trial', () => {
    expect(shownTier(trialSub({ ...GRANT, plan: 'plus' }))).toBe('plus');
    expect(shownTier(trialSub({ ...GRANT, plan: 'hosting' }))).toBe('standard');
    expect(shownTier(trialSub())).toBe('trial');
  });

  it('no payment action while the grant runs, the usual one when it does not cover the person', () => {
    expect(actionOf(trialSub({ ...GRANT }), true)).toBeNull();
    expect(actionOf(trialSub(), true)).toBe('upgrade');
  });

  it('a suspended, ended trial has no access left (source none) and is still the free plan to replace, not one to "restore"', () => {
    const ended = { ...trialSub(), status: 'suspended', access: { source: 'none', tier: 'trial', until: null, features: [] } } as SubscriptionDto;
    expect(isTrial(ended)).toBe(true);
    expect(actionOf(ended, true)).toBe('upgrade');
  });
});

describe('renewalEnded: the automatic renewal ended at the provider (AUD-013)', () => {
  const paid = () => sub({ id: 'standard-month-eur', priceMinor: 349, currency: 'EUR', interval: 'month' });
  it('only a recurring subscription the server marks as ended at the provider; older backends (no field) keep the portal', () => {
    expect(renewalEnded({ ...paid(), status: 'suspended', providerSubscriptionEnded: true })).toBe(true);
    expect(renewalEnded({ ...paid(), status: 'suspended', providerSubscriptionEnded: false })).toBe(false);
    expect(renewalEnded({ ...paid(), status: 'suspended' })).toBe(false);
    expect(renewalEnded({ ...paid(), status: 'suspended', billingMode: 'manual_renewal', providerSubscriptionEnded: true })).toBe(false);
  });

  it('the row action stays "resume" (pay and resume)', () => {
    expect(actionOf({ ...paid(), status: 'suspended', suspensionReason: 'payment', providerSubscriptionEnded: true }, true)).toBe('resume');
  });
});

describe('withSubscription', () => {
  it('replaces one subscription in `subscription` and in `instances[]`, leaving the others alone', () => {
    const a = { sub: { ...trialSub(), id: 's-a' }, instance: inst('ins-a') };
    const b = { sub: { ...trialSub(), id: 's-b' }, instance: inst('ins-b') };
    const next = withSubscription(me([a, b]), { ...b.sub, cancelAtPeriodEnd: true });
    expect(next.instances!.find((x) => x.subscription.id === 's-b')!.subscription.cancelAtPeriodEnd).toBe(true);
    expect(next.instances!.find((x) => x.subscription.id === 's-a')!.subscription.cancelAtPeriodEnd).toBe(false);
    expect(next.subscription!.id).toBe('s-a');
    expect(next.subscription!.cancelAtPeriodEnd).toBe(false);
    const main = withSubscription(me([a, b]), { ...a.sub, cancelAtPeriodEnd: true });
    expect(main.subscription!.cancelAtPeriodEnd).toBe(true);
  });
});

describe('trialDaysLeft (menu countdown)', () => {
  const now = Date.parse('2026-10-05T00:00:00Z');
  const running = (grant?: SubscriptionDto['grant']) => ({ ...trialSub(grant), currentPeriodEnd: '2026-10-09T00:00:00Z' });
  it('counts the days of a running trial, nothing for a granted person, and keeps counting when the grant covers only other people', () => {
    expect(trialDaysLeft(me([{ sub: running(), instance: inst('ins-a') }]), now)).toBe(4);
    expect(trialDaysLeft(me([{ sub: running({ ...GRANT }), instance: inst('ins-a') }]), now)).toBeNull();
    expect(trialDaysLeft(me([{ sub: running({ ...GRANT, instanceIds: ['ins-b'] }), instance: inst('ins-a') }]), now)).toBe(4);
  });
});
