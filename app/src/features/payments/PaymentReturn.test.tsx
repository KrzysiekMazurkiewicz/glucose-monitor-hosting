import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redirect } from '@/lib/redirect';
import { seedCustomer } from '@/api/mock/seed';
import { confirmEmailInWizard, makeApi, renderApp, setupI18n } from '@/test/render';
import { backoffDelay } from './useConfirmPayment';

describe('backoff', () => {
  it('doubles from pollMs and is capped at 8 × pollMs', () => {
    expect([0, 1, 2, 3, 4, 9].map((n) => backoffDelay(n, 1000))).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
  });
});

describe('after Stripe (success URL /payment/return)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  /** customer is back from Stripe: the checkout is paid, the webhook has not landed yet */
  const confirming = (confirmMs: number, hold = false) =>
    makeApi((db) => {
      db.flags.confirmMs = confirmMs;
      db.flags.confirmHold = hold;
      seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', confirming: true });
    });

  it('shows "Confirming your payment" – never the old suspended state – and lands on an active dashboard once confirmed', async () => {
    const api = confirming(180);
    const { router } = renderApp('/payment/return?ctx=renewal', api);

    const box = await screen.findByTestId('confirming');
    expect(box).toHaveTextContent('Confirming your payment');
    expect(within(box).getByRole('status')).toBeInTheDocument();
    expect(screen.queryByTestId('suspended-banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-timeout')).not.toBeInTheDocument();

    // polled GET /me/subscription until the webhook flipped it – the screen then goes to the dashboard
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard/billing'));
    expect(await screen.findByTestId('billing-status')).toHaveTextContent(/paid until|renews/i);
    expect(screen.queryByTestId('suspended-banner')).not.toBeInTheDocument();
    expect((await api.getSubscription()).status).toBe('active');
  });

  it('keeps polling (several GET /me/subscription) while unconfirmed', async () => {
    const api = confirming(0, true);
    let reads = 0;
    const orig = api.getSubscription.bind(api);
    api.getSubscription = (o) => {
      reads += 1;
      return orig(o);
    };
    renderApp('/payment/return?ctx=renewal', api);
    await screen.findByTestId('confirming');
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3));
    expect(screen.getByTestId('confirming')).toBeInTheDocument();
  });

  it('timeout: "confirmation can take longer" + refresh button; refresh polls again and succeeds once the payment is confirmed', async () => {
    const user = userEvent.setup();
    const api = confirming(5, true);
    const { router } = renderApp('/payment/return?ctx=renewal', api);

    const timeout = await screen.findByTestId('confirm-timeout', undefined, { timeout: 3000 });
    expect(timeout).toHaveTextContent(/can take a little longer/i);
    expect(screen.queryByTestId('confirming')).not.toBeInTheDocument();
    expect(screen.queryByTestId('suspended-banner')).not.toBeInTheDocument();

    api.getDb().flags.confirmHold = false; // the webhook finally arrives
    await user.click(screen.getByTestId('confirm-refresh'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard/billing'));
    expect(await screen.findByTestId('billing-status')).toHaveTextContent(/paid until|renews/i);
  });

  it('after the first (initial) payment it waits for the webhook + instance build and continues to /provision/:id', async () => {
    const api = makeApi((db) => {
      db.flags.confirmMs = 60;
    });
    const consents = { terms: true as const, privacy: true as const, healthData: true as const, termsVersion: 'v' };
    await api.signup({ email: 'first@example.com', locale: 'en', timezone: 'UTC', consents });
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the payment
    const co = await api.checkout({ planId: 'standard-month-eur', subdomain: 'first-one', apiSecret: 'a-very-long-secret', method: 'card' }, 'key-first-1');
    // the customer approved on the (mock) Stripe page and was sent back to the success URL
    const back = api.completeCheckout(co.payment.checkoutUrl?.split('/').pop() ?? '', 'approve');
    expect(back).toMatch(/^\/payment\/return\?ctx=order&session_id=cs_/);
    const { router } = renderApp(back, api);
    expect(await screen.findByTestId('confirming')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe(`/provision/${co.instanceId}`));
  });
});

describe('Stripe cancel_url (/payment/return?ctx=…&canceled=1)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  /** a counting wrapper: every read the screen makes */
  const spied = (prepare?: Parameters<typeof makeApi>[0]) => {
    const api = makeApi(prepare);
    const reads = { subscription: 0, me: 0, other: 0 };
    const sub = api.getSubscription.bind(api);
    const me = api.getMe.bind(api);
    api.getSubscription = (o) => (reads.subscription++, sub(o));
    api.getMe = (o) => (reads.me++, me(o));
    return { api, reads };
  };

  it('order: a readable "payment cancelled" screen, focus on it, NO polling (no GET /me/subscription, no "Confirming")', async () => {
    const { api, reads } = spied();
    renderApp('/payment/return?ctx=order&canceled=1', api);
    const box = await screen.findByTestId('payment-canceled');
    await waitFor(() => expect(box).toHaveFocus());
    expect(screen.getByRole('heading', { level: 1, name: 'Payment cancelled' })).toBeInTheDocument();
    expect(box).toHaveTextContent(/No money was taken/);
    expect(box).toHaveTextContent(/API_SECRET/);
    expect(within(box).getByRole('status')).toBeInTheDocument();
    expect(screen.queryByTestId('confirming')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-timeout')).not.toBeInTheDocument();
    // wait longer than several polling rounds (VITE_POLL_MS=15) – still nothing was requested
    await new Promise((r) => setTimeout(r, 300));
    expect(reads.subscription).toBe(0);
    expect(reads.me).toBe(0);
    expect(screen.queryByTestId('confirming')).not.toBeInTheDocument();
  });

  it('order: "Back to payment" goes to the payment step of the wizard', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/payment/return?ctx=order&canceled=1');
    await user.click(await screen.findByTestId('canceled-back'));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/order\/[1-4]$/));
  });

  it('renewal: same screen without polling, back to the dashboard', async () => {
    const user = userEvent.setup();
    const { api, reads } = spied((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' }));
    const { router } = renderApp('/payment/return?ctx=renewal&canceled=1', api);
    const box = await screen.findByTestId('payment-canceled');
    expect(box).toHaveTextContent(/subscription stays as it was/i);
    await new Promise((r) => setTimeout(r, 200));
    expect(reads.subscription).toBe(0);
    await user.click(within(box).getByTestId('canceled-back'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard/billing'));
  });

  it('mock Stripe page "cancel" lands on it; success still polls (canceled is absent)', async () => {
    const api = makeApi();
    const consents = { terms: true as const, privacy: true as const, healthData: true as const, termsVersion: 'v' };
    await api.signup({ email: 'c@example.com', locale: 'en', timezone: 'UTC', consents });
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the payment
    const co = await api.checkout({ planId: 'standard-month-eur', subdomain: 'cancel-one', apiSecret: 'a-very-long-secret', method: 'card' }, 'key-cancel-1');
    const back = api.completeCheckout(co.payment.checkoutUrl?.split('/').pop() ?? '', 'cancel');
    expect(back).toBe('/payment/return?ctx=order&canceled=1');
    renderApp(back, api);
    expect(await screen.findByTestId('payment-canceled')).toBeInTheDocument();
  });

  it.each([
    ['pl', 'Płatność anulowana', /Nic nie zostało pobrane/],
    ['de', 'Zahlung abgebrochen', /nichts abgebucht/],
  ] as const)('%s is translated', async (lang, h, p) => {
    await setupI18n(lang);
    renderApp('/payment/return?ctx=order&canceled=1');
    expect(await screen.findByRole('heading', { level: 1, name: h })).toBeInTheDocument();
    expect(screen.getByTestId('payment-canceled')).toHaveTextContent(p);
    await setupI18n('en');
  });
});

describe('step 3 after a cancelled Stripe payment (?canceled=1)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  async function cancelledOrder(user: ReturnType<typeof userEvent.setup>) {
    // the order was created and abandoned on the Stripe page: the draft survives in sessionStorage, the API_SECRET (memory only) does not
    const api = makeApi();
    const first = renderApp('/order/1', api);
    await user.click(await screen.findByRole('radio', { name: /Standard/ }));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await user.type(await screen.findByLabelText('E-mail'), 'cancel.user@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
    await user.click(screen.getByRole('checkbox', { name: /I accept the/i }));
    await user.click(screen.getByRole('checkbox', { name: /health data/i }));
    await user.click(screen.getByRole('checkbox', { name: /not a medical device/i }));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await user.type(await screen.findByLabelText('Your address'), 'cancel-secret-one');
    await user.type(screen.getByLabelText('API_SECRET'), 'correct-horse-battery');
    await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Payment' });
    // the customer pays: the account is created (signup) and the order goes to Stripe – this is what persists `accountCreated`
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    await user.click(screen.getByRole('checkbox', { name: /authorize|renewal/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(redirect.to).toHaveBeenCalled());
    first.unmount(); // full page navigation to Stripe: memory is gone
    return api;
  }

  it('"Back to payment" → step 3 with a visible hint at API_SECRET (type it again, the same secret you intend to use); the field is empty', async () => {
    const user = userEvent.setup();
    const api = await cancelledOrder(user);
    const { router } = renderApp('/payment/return?ctx=order&canceled=1', api, true);
    await user.click(await screen.findByTestId('canceled-back'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/3'));
    expect(router.state.location.search).toBe('?canceled=1');
    const hint = await screen.findByTestId('secret-canceled-hint');
    expect(hint).toHaveTextContent('Enter your API_SECRET again');
    expect(hint).toHaveTextContent(/same secret you intend to use/i);
    const input = screen.getByLabelText('API_SECRET');
    expect(input).toHaveValue('');
    expect(input.getAttribute('aria-describedby')).toContain('sec-canceled');
    // the rest of the draft was kept
    expect(screen.getByLabelText('Your address')).toHaveValue('cancel-secret-one');
  });

  it('no hint on a normal visit of step 3', async () => {
    renderApp('/order/3');
    await screen.findByRole('heading', { name: 'Create your account' }); // guard → step 2 (nothing filled in)
    expect(screen.queryByTestId('secret-canceled-hint')).not.toBeInTheDocument();
  });

  it.each([
    ['pl', 'Wpisz API_SECRET od nowa', /ten sam sekret/i],
    ['de', 'API_SECRET erneut eingeben', /dasselbe Secret/i],
  ] as const)('%s is translated', async (lang, h, p) => {
    const user = userEvent.setup();
    const api = await cancelledOrder(user);
    await setupI18n(lang);
    renderApp('/order/4?canceled=1', api, true);
    const hint = await screen.findByTestId('secret-canceled-hint');
    expect(hint).toHaveTextContent(h);
    expect(hint).toHaveTextContent(p);
    await setupI18n('en');
  });
});
