import { describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import type { SignupRequest } from '@/api/types';
import { makeApi } from '@/test/render';

/*
 * The mock answers like the backend (backend/test/integration/renewal-after-end.test.ts): a new checkout once the provider ended an automatic
 * renewal (AUD-013), and one free trial per account (AUD-058) unless the account has an active grant (owner decision 9.10.2026).
 */

const CONSENTS = { terms: true, privacy: true, healthData: true, termsVersion: 'test' } as const;
const signupBody = (email: string): SignupRequest => ({ email, password: 'correct-horse-battery', locale: 'en', timezone: 'UTC', consents: CONSENTS });
const trialOrder = (subdomain: string, planId = 'trial-14d') => ({ planId, subdomain, apiSecret: 'free-secret-1234567', method: 'card' as const });
const caught = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { problem: { code: string; status: number; method?: string } });
const ENDED = { status: 'suspended', method: 'card', planId: 'standard-month-eur', providerEnded: true } as const;

describe('mock API: paying after the automatic renewal ended at the provider (AUD-013)', () => {
  it('the subscription says so; renew opens a checkout that renews automatically, at the same price; paid → active, no longer ended', async () => {
    const api = makeApi((db) => seedCustomer(db, ENDED));
    const sub = await api.getSubscription();
    expect(sub).toMatchObject({ status: 'suspended', billingMode: 'recurring', providerSubscriptionEnded: true });
    const r = await api.renew({ method: 'card' }, 'renew-ended-0001');
    expect(r.payment).toMatchObject({ billingMode: 'recurring', method: 'card', amountMinor: sub.plan.priceMinor, currency: 'EUR' });
    api.completeCheckout(r.payment.checkoutUrl?.split('/').pop() ?? '', 'approve');
    await vi.waitFor(async () => expect((await api.getSubscription()).status).toBe('active'), { timeout: 2000, interval: 10 });
    expect(await api.getSubscription()).toMatchObject({ billingMode: 'recurring', providerSubscriptionEnded: false, suspensionReason: null });
  });

  it('a method that does not renew automatically is 422 method_not_available; a suspended renewal that did not end stays 409 not_manual_renewal', async () => {
    const pln = makeApi((db) => seedCustomer(db, { ...ENDED, planId: 'standard-month-pln' }));
    expect(await caught(pln.renew({ method: 'blik' }, 'renew-ended-0002'))).toMatchObject({ problem: { code: 'method_not_available', status: 422, method: 'blik' } });
    const portal = makeApi((db) => seedCustomer(db, { ...ENDED, providerEnded: false }));
    expect((await portal.getSubscription()).providerSubscriptionEnded).toBe(false);
    expect(await caught(portal.renew({ method: 'card' }, 'renew-ended-0003'))).toMatchObject({ problem: { code: 'not_manual_renewal', status: 409 } });
  });
});

describe('mock API: one free trial per account (AUD-058)', () => {
  it('a second trial order is 409 trial_already_used and changes nothing; a paid order still works', async () => {
    const api = makeApi();
    await api.signup(signupBody('trial.once@example.com'));
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    const first = await api.checkout(trialOrder('trial-first'), 'trial-once-0001');
    expect(await caught(api.checkout(trialOrder('trial-second'), 'trial-once-0002'))).toMatchObject({ problem: { code: 'trial_already_used', status: 409 } });
    expect(api.getDb().subscription?.id).toBe(first.subscriptionId);
    expect(api.getDb().others ?? []).toEqual([]);
    const paid = await api.checkout(trialOrder('paid-second', 'standard-month-eur'), 'trial-once-0003');
    expect(paid.payment.checkoutUrl).toBeTruthy();
  });

  it('a customer seeded on a trial has used it', async () => {
    const api = makeApi((db) => seedCustomer(db, { planId: 'trial-14d' }));
    expect(await caught(api.checkout(trialOrder('trial-again'), 'trial-once-0004'))).toMatchObject({ problem: { code: 'trial_already_used' } });
  });

  it('an account with an active grant orders a trial for the next person; once the grant has ended it is 409 again (owner decision 9.10.2026)', async () => {
    const granted = makeApi((db) => seedCustomer(db, { planId: 'trial-14d', grant: { plan: 'hosting', untilDays: null } }));
    const second = await granted.checkout(trialOrder('trial-second-child'), 'trial-grant-0001');
    expect(second.payment).toMatchObject({ method: 'none', amountMinor: 0 });
    const dated = makeApi((db) => seedCustomer(db, { planId: 'trial-14d', grant: { plan: 'plus', untilDays: 30 } }));
    expect((await dated.checkout(trialOrder('trial-dated-grant'), 'trial-grant-0002')).payment.method).toBe('none');
    const ended = makeApi((db) => seedCustomer(db, { planId: 'trial-14d', grant: { plan: 'hosting', untilDays: -1 } }));
    expect(await caught(ended.checkout(trialOrder('trial-after-grant'), 'trial-grant-0003'))).toMatchObject({ problem: { code: 'trial_already_used', status: 409 } });
  });
});
