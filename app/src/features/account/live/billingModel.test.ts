import { describe, expect, it } from 'vitest';
import type { PlanDto, PlansCatalogDto, SubscriptionDto } from '@/api/types';
import { monthlyPlan } from './billingModel';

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
});
