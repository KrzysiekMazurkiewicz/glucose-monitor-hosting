import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedCustomer, type CustomerSeed } from '@/api/mock/seed';
import { redirect } from '@/lib/redirect';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/**
 * Plan & invoices (/dashboard/billing): what a person's card says and offers in EVERY state of the subscription.
 * Rule of the page: nothing is taken away before the end of the paid period, nothing that does not work is shown as a button,
 * and an account whose access was granted by GlucareHub never looks like a trial or like an unpaid plan.
 */
const open = async (seed: CustomerSeed) => {
  const api = makeApi((db) => seedCustomer(db, seed));
  renderApp('/dashboard/billing', api);
  const card = await screen.findByTestId(/^billing-person-/);
  return { api, card };
};
const TRIAL = { planId: 'trial-14d' } as const;
const GRANT = { planId: 'trial-14d', billingMode: 'manual_renewal' } as const;

describe('Plan & invoices: the person card in every state', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('free trial: ends on a date, says what comes after, offers the plan, nothing renews, nothing to cancel', async () => {
    const { card } = await open(TRIAL);
    expect(within(card).getByTestId('billing-status')).toHaveTextContent('Free trial until');
    expect(within(card).getByTestId('billing-cta')).toHaveTextContent('Choose a plan and pay');
    expect(within(card).getByTestId('billing-price-note')).toHaveTextContent('after the trial');
    expect(within(card).getByTestId('billing-renewal')).toHaveTextContent('A free trial does not renew');
    expect(within(card).queryByTestId('billing-cancel')).not.toBeInTheDocument();
    expect(screen.getByTestId('billing-strip')).toBeInTheDocument();
  });

  it('free trial that has ended: says so and still offers the plan', async () => {
    const { card } = await open({ ...TRIAL, status: 'past_due' });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent('The free trial has ended');
    expect(within(card).getByTestId('billing-cta')).toHaveTextContent('Choose a plan and pay');
  });

  it('free trial that ended and was suspended (no access left): still the free plan to replace, never a plan to "restore" (a renewal is refused as free_plan)', async () => {
    const { card } = await open({ ...TRIAL, status: 'suspended' });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent('The free trial has ended');
    expect(within(card).getByTestId('billing-cta')).toHaveTextContent('Choose a plan and pay');
  });

  it('paid, card, automatic renewal: next charge, the price it is locked on, how renewal works, cancel – and no pay button', async () => {
    const { card } = await open({});
    expect(within(card).getByTestId('billing-status')).toHaveTextContent(/Renews /);
    expect(card).toHaveTextContent('Card');
    expect(card).toHaveTextContent('€3.49');
    expect(within(card).getByTestId('billing-renewal')).toHaveTextContent('Automatic');
    expect(within(card).getByTestId('billing-cancel')).toBeInTheDocument();
    expect(within(card).queryByTestId('billing-cta')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('billing-price-note')).not.toBeInTheDocument();
  });

  it('paid by BLIK (manual renewal): "Renew now", and the renewal text names the reminder days', async () => {
    const { card } = await open({ method: 'blik', planId: 'standard-month-pln' });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent(/Paid until /);
    expect(within(card).getByTestId('billing-cta')).toHaveTextContent('Renew now');
    const renewal = within(card).getByTestId('billing-renewal');
    expect(renewal).toHaveTextContent('Manual');
    expect(renewal).toHaveTextContent('7, 3, 1');
    expect(renewal).toHaveTextContent('Nothing is charged automatically');
  });

  it('cancelled renewal: access until the date, then it is suspended; "Resume renewal" undoes it', async () => {
    const user = userEvent.setup();
    const { api, card } = await open({ canceled: true });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent(/Ends /);
    expect(within(card).getByTestId('billing-renewal')).toHaveTextContent('Switched off: access until');
    expect(within(card).queryByTestId('billing-cancel')).not.toBeInTheDocument();
    const resume = vi.spyOn(api, 'resumeSubscription');
    await user.click(within(card).getByTestId('billing-resume-renewal'));
    await waitFor(() => expect(resume).toHaveBeenCalled());
    await waitFor(() => expect(within(screen.getByTestId(/^billing-person-/)).getByTestId('billing-status')).toHaveTextContent(/Renews /));
    expect(within(screen.getByTestId(/^billing-person-/)).getByTestId('billing-cancel')).toBeInTheDocument();
  });

  it('cancelling asks first, says nothing is taken before the end of the paid period, and then switches the renewal off', async () => {
    const user = userEvent.setup();
    const { api, card } = await open({});
    const cancel = vi.spyOn(api, 'cancelSubscription');
    await user.click(within(card).getByTestId('billing-cancel'));
    const dialog = await screen.findByRole('dialog');
    expect(cancel).not.toHaveBeenCalled();
    expect(dialog).toHaveTextContent(/stays online until/);
    await user.click(within(dialog).getByRole('button', { name: 'Yes, cancel' }));
    await waitFor(() => expect(cancel).toHaveBeenCalled());
    await waitFor(() => expect(within(screen.getByTestId(/^billing-person-/)).getByTestId('billing-status')).toHaveTextContent(/Ends /));
  });

  it('payment overdue: says by when to pay, offers "Pay now", renewal is paused', async () => {
    const { card } = await open({ status: 'past_due' });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent(/Payment overdue · pay by /);
    expect(within(card).getByTestId('billing-cta')).toHaveTextContent('Pay now');
    expect(within(card).getByTestId('billing-renewal')).toHaveTextContent('Paused until');
    expect(within(card).queryByTestId('billing-cancel')).not.toBeInTheDocument();
  });

  it('suspended for non-payment: data kept until a date, "Pay and restore"', async () => {
    const { card } = await open({ status: 'suspended' });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent(/Suspended – no payment · data kept until /);
    expect(within(card).getByTestId('billing-cta')).toHaveTextContent('Pay and restore');
    expect(within(card).queryByTestId('billing-cancel')).not.toBeInTheDocument();
  });

  it('suspended by an administrator: no payment can fix it, so no pay button – a pointer to support instead', async () => {
    const { card } = await open({ status: 'suspended', suspensionReason: 'admin' });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent('Suspended by an administrator');
    expect(within(card).queryByTestId('billing-cta')).not.toBeInTheDocument();
    expect(within(card).getByTestId('billing-admin-hint')).toHaveTextContent(/support/i);
  });

  it('a card has no "coming soon" placeholders: every button on it works', async () => {
    for (const seed of [TRIAL, {}, { canceled: true }, { status: 'past_due' }] as CustomerSeed[]) {
      const { card } = await open(seed);
      expect(card).not.toHaveTextContent(/\(soon\)/);
      for (const b of within(card).queryAllByRole('button')) expect(b).not.toBeDisabled();
      document.body.innerHTML = '';
    }
  });

  it('says how to get an invoice for a company: the details are entered at the card payment (collected by the payment provider), changes go to support', async () => {
    await open({});
    const note = await screen.findByTestId('billing-vat-note');
    expect(note).toHaveTextContent('I’m purchasing as a business');
    expect(note).toHaveTextContent('does not change invoices already issued');
    expect(note).not.toHaveTextContent('{email}');
    expect(note).not.toHaveTextContent('not supported yet');
  });
});

describe('Plan & invoices: changing the payment method (automatic renewal)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('only a person on automatic renewal gets the button – not a trial, a manual renewal, a cancelled renewal or a granted access', async () => {
    const { card } = await open({});
    expect(within(card).getByTestId('billing-change-method')).toBeInTheDocument();
    for (const seed of [TRIAL, { method: 'blik', planId: 'standard-month-pln' }, { canceled: true }, { ...GRANT, grant: { plan: 'plus', untilDays: null } }] as CustomerSeed[]) {
      document.body.innerHTML = '';
      const other = await open(seed);
      expect(within(other.card).queryByTestId('billing-change-method'), JSON.stringify(seed)).not.toBeInTheDocument();
    }
  });

  it('opens a dialog that says nothing is charged, has no amount or discount field, and sends the person to the payment portal', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { api, card } = await open({});
    const update = vi.spyOn(api, 'updatePaymentMethod');
    await user.click(within(card).getByTestId('billing-change-method'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Change payment method');
    expect(dialog).toHaveTextContent('Going there does not charge anything');
    expect(within(dialog).queryByRole('button', { name: 'I have a discount code' })).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('€');
    await user.click(within(dialog).getByRole('button', { name: 'Go to the payment panel' }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0]?.[1]).toBe(api.getDb().subscription!.id);
    await waitFor(() => expect(redirect.to).toHaveBeenCalledTimes(1));
  });

  it('a card customer whose payment failed can pay: "Pay now" goes to the portal for THAT person', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { api, card } = await open({ status: 'past_due' });
    const update = vi.spyOn(api, 'updatePaymentMethod');
    await user.click(within(card).getByTestId('billing-cta'));
    await user.click(await within(await screen.findByRole('dialog')).findByTestId('pay-dialog-go'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0]?.[1]).toBe(api.getDb().subscription!.id);
    await waitFor(() => expect(redirect.to).toHaveBeenCalledTimes(1));
  });

  it('a provider error is shown in the dialog (portal not configured) and nothing leaves the page', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { api, card } = await open({});
    vi.spyOn(api, 'updatePaymentMethod').mockRejectedValue(new ApiError(makeProblem('payment_provider_error', 502, 'Bad gateway')));
    await user.click(within(card).getByTestId('billing-change-method'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    expect(await within(dialog).findByText(/payment provider is not responding/i)).toBeInTheDocument();
    expect(redirect.to).not.toHaveBeenCalled();
  });

  it('a card renewal that ended at the provider: "Pay and resume" opens a new checkout for THAT person, not the portal, only with methods that renew automatically (AUD-013)', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { api, card } = await open({ status: 'suspended', method: 'card', planId: 'standard-month-pln', providerEnded: true });
    const renew = vi.spyOn(api, 'renew');
    const portal = vi.spyOn(api, 'updatePaymentMethod');
    await user.click(within(card).getByTestId('billing-cta'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('pay-restart-note')).toHaveTextContent('The automatic renewal has ended');
    await within(dialog).findByTestId('dlg-methods');
    expect(dialog.querySelector('#dpm-card')).not.toBeNull();
    // BLIK and Przelewy24 in PLN are paid once: they would not renew, so the new checkout does not offer them
    expect(dialog.querySelector('#dpm-blik')).toBeNull();
    expect(dialog.querySelector('#dpm-p24')).toBeNull();
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await waitFor(() => expect(renew).toHaveBeenCalled());
    expect(renew.mock.calls[0]?.[0]).toMatchObject({ method: 'card' });
    expect(renew.mock.calls[0]?.[2]).toBe(api.getDb().subscription!.id);
    expect(portal).not.toHaveBeenCalled();
    await waitFor(() => expect(redirect.to).toHaveBeenCalledTimes(1));
  });

  it('a card renewal suspended while the provider still retries the charge keeps the portal', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { api, card } = await open({ status: 'suspended', method: 'card', planId: 'standard-month-eur' });
    const renew = vi.spyOn(api, 'renew');
    const portal = vi.spyOn(api, 'updatePaymentMethod');
    await user.click(within(card).getByTestId('billing-cta'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByTestId('pay-restart-note')).not.toBeInTheDocument();
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await waitFor(() => expect(portal).toHaveBeenCalled());
    expect(renew).not.toHaveBeenCalled();
  });
});

describe('Plan & invoices: access granted by GlucareHub', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('no end date: a pill instead of a price, "Not applicable" instead of a missing payment method and renewal, nothing to pay or cancel', async () => {
    const { card } = await open({ ...GRANT, grant: { plan: 'plus', untilDays: null, reason: 'family' } });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent('Access granted by GlucareHub · no end date');
    expect(within(card).getByTestId('billing-grant-pill')).toHaveTextContent('Access granted');
    expect(within(card).getByTestId('billing-method')).toHaveTextContent('Not applicable');
    expect(within(card).getByTestId('billing-method')).not.toHaveClass('text-g-low');
    expect(within(card).getByTestId('billing-renewal')).toHaveTextContent('Not applicable');
    expect(card).toHaveTextContent('Plus');
    expect(card).not.toHaveTextContent('Free trial');
    expect(card).not.toHaveTextContent('Not added');
    expect(within(card).queryByTestId('billing-cta')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('billing-cancel')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('billing-price-note')).not.toBeInTheDocument();
  });

  it('with an end date: shows it; the strip says the plan is covered, not paid', async () => {
    const { card } = await open({ ...GRANT, grant: { plan: 'hosting', untilDays: 80, reason: 'tester' } });
    expect(within(card).getByTestId('billing-status')).toHaveTextContent(/Access granted by GlucareHub · until /);
    expect(within(card).queryByTestId('billing-cta')).not.toBeInTheDocument();
    const strip = screen.getByTestId('billing-covered-strip');
    expect(strip).toHaveTextContent('paid, or granted by GlucareHub');
    expect(screen.queryByTestId('billing-paid-strip')).not.toBeInTheDocument();
  });

  it('an account that really paid keeps the "every person has a paid plan" strip', async () => {
    await open({});
    expect(screen.getByTestId('billing-paid-strip')).toHaveTextContent('Every person has a paid plan.');
    expect(screen.queryByTestId('billing-covered-strip')).not.toBeInTheDocument();
  });
});

describe('Plan & invoices: payment history', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('lists the period each payment covers and links the invoice when there is one – no "soon" label', async () => {
    renderApp('/dashboard/billing', makeApi((db) => seedCustomer(db)));
    const history = await screen.findByTestId('billing-history');
    await waitFor(() => expect(within(history).getAllByRole('row').length).toBeGreaterThan(1));
    const heads = within(history).getAllByRole('columnheader').map((c) => c.textContent);
    expect(heads).toEqual(expect.arrayContaining(['Date', 'Person', 'Amount', 'Method', 'Status', 'Invoice']));
    const links = within(history).getAllByTestId('billing-invoice-link');
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) {
      expect(a).toHaveAttribute('href', expect.stringMatching(/^https:\/\//));
      expect(a).toHaveAttribute('target', '_blank');
      expect(a.getAttribute('rel')).toContain('noopener');
    }
    expect(history).not.toHaveTextContent(/\(soon\)/);
  });
});

describe('Plan & invoices: paying', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('"Choose a plan and pay" opens the payment dialog with the discount-code field', async () => {
    const user = userEvent.setup();
    const { card } = await open(TRIAL);
    await user.click(within(card).getByTestId('billing-cta'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'I have a discount code' })).toBeInTheDocument();
  });
});
