import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedCustomer, type CustomerSeed } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/**
 * People page: a FREE trial that ran out is a trial that ended, not a failed payment. There was never a payment, so the page must not say
 * "we could not charge your last payment", must not offer "Pay now" for a plan of 0, and must send the person to "Choose plan and pay".
 */
describe('free trial that has ended (grace period and suspension)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });
  const open = async (seed: CustomerSeed, mode: 'mock' | 'http' = 'mock') => {
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, seed)), false, mode);
    return screen.findByTestId('sub-badge');
  };

  it('grace period: badge, banner and button say the trial ended and offer the plan; no dunning banner, no "Pay now", no countdown', async () => {
    const badge = await open({ planId: 'trial-14d', status: 'past_due' });
    expect(badge).toHaveTextContent('Trial ended');
    expect(screen.getByTestId('instance-list')).toHaveTextContent('Trial ended');
    const banner = screen.getByTestId('trial-ended-banner');
    expect(banner).toHaveTextContent('Your free trial has ended');
    expect(banner).toHaveTextContent(/Choose a plan and pay by /);
    expect(within(banner).getByTestId('trial-upgrade')).toHaveTextContent('Choose plan and pay');
    expect(screen.queryByTestId('pastdue-banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pay-now')).not.toBeInTheDocument();
    expect(screen.queryByText(/could not charge/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Free trial – ends/)).not.toBeInTheDocument();
    const card = screen.getByRole('region', { name: /Subscription & billing/ });
    expect(card).toHaveTextContent('Trial ended');
    expect(card).not.toHaveTextContent('Trial ends');
  });

  it('suspended after the trial: the banner says the trial ended and the data was NOT deleted, and offers the plan instead of "Pay and resume"', async () => {
    const badge = await open({ planId: 'trial-14d', status: 'suspended' });
    expect(badge).toHaveTextContent('Trial ended');
    const banner = screen.getByTestId('suspended-banner');
    expect(banner).toHaveTextContent('Your free trial ended and your instance is suspended');
    expect(screen.getByTestId('suspended-keep')).toHaveTextContent(/The free trial is over/);
    expect(screen.getByTestId('suspended-keep')).toHaveTextContent(/kept until/);
    expect(banner).not.toHaveTextContent(/Payment is overdue/);
    expect(within(banner).getByTestId('trial-upgrade')).toHaveTextContent('Choose plan and pay');
    expect(screen.queryByTestId('pay-resume')).not.toBeInTheDocument();
  });

  it('a running trial still shows the countdown banner, not the ended one', async () => {
    const badge = await open({ planId: 'trial-14d' });
    expect(badge).toHaveTextContent('Free trial');
    expect(screen.getByText(/Free trial – ends/)).toBeInTheDocument();
    expect(screen.queryByTestId('trial-ended-banner')).not.toBeInTheDocument();
  });

  it('a PAID plan keeps the payment wording: "Payment failed", the dunning banner and "Pay now"; suspended: "Unpaid" and "Pay and resume"', async () => {
    const failed = await open({ status: 'past_due' });
    expect(failed).toHaveTextContent('Payment failed');
    expect(screen.getByTestId('pastdue-banner')).toBeInTheDocument();
    expect(screen.getByTestId('pay-now')).toBeInTheDocument();
    expect(screen.queryByTestId('trial-ended-banner')).not.toBeInTheDocument();
  });

  it('a paid account suspended for non-payment keeps "Unpaid" and "Pay and resume"', async () => {
    const unpaid = await open({ status: 'suspended' });
    expect(unpaid).toHaveTextContent('Unpaid');
    expect(screen.getByTestId('pay-resume')).toBeInTheDocument();
    expect(screen.queryByTestId('trial-upgrade')).not.toBeInTheDocument();
  });

  it('in test mode (no paid plan to choose) the ended trial says so plainly and offers no payment button', async () => {
    const api = makeApi((db) => seedCustomer(db, { planId: 'trial-14d', status: 'past_due' }));
    const all = api.getPlans.bind(api);
    api.getPlans = async (o) => ({ ...(await all(o)), items: (await all(o)).items.filter((p) => p.tier === 'trial') });
    renderApp('/dashboard/people', api, false, 'http');
    expect(await screen.findByTestId('trial-ended-banner')).toBeInTheDocument();
    expect(screen.getByTestId('trial-test-mode')).toHaveTextContent(/test version/i);
    expect(screen.queryByTestId('trial-upgrade')).not.toBeInTheDocument();
  });
});
