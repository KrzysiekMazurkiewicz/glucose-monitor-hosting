import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import i18n from '@/i18n';
import { redirect } from '@/lib/redirect';
import { confirmEmailInWizard, makeApi, renderApp, setupI18n } from '@/test/render';

const SECRET = 'correct-horse-battery';

async function fillAccount(user: ReturnType<typeof userEvent.setup>, email = 'new.user@example.com') {
  await user.type(screen.getByLabelText('E-mail'), email);
  await user.type(screen.getByLabelText('Password'), SECRET);
  await user.click(screen.getByRole('checkbox', { name: /I accept the/i }));
  await user.click(screen.getByRole('checkbox', { name: /health data/i }));
  await user.click(screen.getByRole('checkbox', { name: /not a medical device/i }));
}

async function fillNightscout(user: ReturnType<typeof userEvent.setup>, sub: string) {
  await user.type(screen.getByLabelText('Your address'), sub);
  await user.type(screen.getByLabelText('API_SECRET'), SECRET);
}

beforeEach(async () => {
  await setupI18n('en');
});

describe('wizard', () => {
  it('moves focus to the step heading and announces the step when navigating', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    const h1 = await screen.findByTestId('step-heading');
    await waitFor(() => expect(h1).toHaveFocus());
    await user.click(screen.getByRole('button', { name: /continue/i }));
    const h2 = await screen.findByRole('heading', { name: 'Create your account' });
    await waitFor(() => expect(h2).toHaveFocus());
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('Step 2 of 4: Account'));
  });

  it('shows an alert summary and focuses the first invalid field on step 2', async () => {
    const user = userEvent.setup();
    renderApp('/order/2');
    await user.click(await screen.findByRole('button', { name: /continue/i }));
    const summary = await screen.findByTestId('error-summary');
    expect(summary).toHaveAttribute('role', 'alert');
    expect(within(summary).getAllByRole('link').length).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(screen.getByLabelText('E-mail')).toHaveFocus());
    expect(screen.getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true');
    // clicking a summary link moves focus to the control
    await user.click(within(summary).getByRole('link', { name: /password is too weak/i }));
    expect(screen.getByLabelText('Password')).toHaveFocus();
  });

  it('rejects a weak password and accepts a long passphrase', async () => {
    const user = userEvent.setup();
    renderApp('/order/2');
    await user.type(await screen.findByLabelText('E-mail'), 'a@b.co');
    await user.type(screen.getByLabelText('Password'), 'short');
    await user.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByText(/at least 12 characters\. a long passphrase/i, { selector: '#pw-hint' })).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
  });

  it('checks subdomain availability (taken / reserved / free) through the API port', async () => {
    const user = userEvent.setup();
    renderApp('/order/3', undefined);
    // deep link before step 2 is complete redirects back to the first incomplete step
    await screen.findByRole('heading', { name: 'Create your account' });
    await fillAccount(user);
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Set up your Nightscout' });

    const sub = screen.getByLabelText('Your address');
    await user.type(sub, 'kasia-cgm');
    await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/"kasia-cgm" is already taken/));
    await user.clear(sub);
    await user.type(sub, 'admin');
    await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/"admin" is reserved/));
    await user.clear(sub);
    await user.type(sub, 'unit-free-one');
    await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent('Available: unit-free-one.example.test'));
    expect(screen.getByTestId('sub-live')).toHaveTextContent('Available');
  });

  it('free plan (price 0): no payment method, no redirect, signup + checkout exactly once, then provisioning', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    const { router } = renderApp('/order/1', api);
    await waitFor(() => expect(screen.getByTestId('due-today')).toHaveTextContent(/^\D*0\D*$/));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Create your account' });
    await fillAccount(user);
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Set up your Nightscout' });
    await fillNightscout(user, 'unit-free-flow');
    await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'No payment – card not needed' });
    expect(screen.queryByRole('radio', { name: /blik/i })).not.toBeInTheDocument();

    // renewal consent is required
    const submit = screen.getByTestId('pay-submit');
    await user.click(submit);
    expect(await screen.findByTestId('error-summary')).toHaveTextContent(/confirm automatic renewal/i);
    await user.click(screen.getByRole('checkbox', { name: /trial ends automatically/i }));
    await user.click(submit);
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/provision\/ins_/));
    expect(api.getDb().counters.signups).toBe(1);
    expect(api.getDb().subscription?.plan.id).toBe('trial');
    expect(api.getDb().instance?.subdomain).toBe('unit-free-flow');
    expect(go).not.toHaveBeenCalled();
  });
});

/** walks the wizard with the Standard plan up to the order summary (step 4) */
async function toPaymentStep(user: ReturnType<typeof userEvent.setup>, sub: string, pln: boolean) {
  await user.click(await screen.findByRole('radio', { name: /Standard/ }));
  if (pln) await user.click(screen.getByRole('button', { name: 'PLN' }));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await fillAccount(user);
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await screen.findByRole('heading', { name: 'Set up your Nightscout' });
  await fillNightscout(user, sub);
  await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await screen.findByRole('heading', { name: 'Payment' });
}

describe('wizard – step 4 = order summary + ONE redirect to Stripe Checkout', () => {
  it('there is no card / BLIK code input; methods are card and (PLN only) BLIK; PayPal is absent when the API does not report it', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    await toPaymentStep(user, 'unit-only-card', false);
    const methods = screen.getByTestId('pay-methods');
    expect(within(methods).getByRole('radio', { name: /Card/ })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /paypal/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/paypal/i)).not.toBeInTheDocument();
    // EUR: BLIK is not offered
    expect(within(methods).queryByRole('radio', { name: /blik/i })).not.toBeInTheDocument();
    // nothing to type on this step (only the renewal consent checkbox)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/BLIK code/i)).not.toBeInTheDocument();
    expect(screen.getByText(/redirected once to Stripe Checkout/i)).toBeInTheDocument();
  });

  it('PayPal appears only when the capabilities from the API list it', async () => {
    const user = userEvent.setup();
    renderApp('/order/1', makeApi((db) => void (db.flags.paypal = true)));
    await toPaymentStep(user, 'unit-with-paypal', false);
    expect(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /paypal/i })).toBeInTheDocument();
  });

  it('BLIK (PLN) in manual_renewal mode explains the reminders – no code input', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    await toPaymentStep(user, 'unit-blik-manual', true);
    await user.click(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /BLIK/ }));
    const note = await screen.findByTestId('blik-mode-manual_renewal');
    expect(note).toHaveTextContent(/reminders \(7, 3, 1 days before each renewal\)/);
    expect(note).toHaveTextContent(/Nothing is charged automatically/);
    expect(screen.queryByLabelText(/BLIK code/i)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /BLIK is a one-time payment/i })).toBeInTheDocument();
    expect(screen.queryByTestId('blik-mode-recurring')).not.toBeInTheDocument();
  });

  it('BLIK in recurring mode (API says so) shows the mandate text instead', async () => {
    const user = userEvent.setup();
    renderApp('/order/1', makeApi((db) => void (db.flags.blikRecurring = true)));
    await toPaymentStep(user, 'unit-blik-rec', true);
    await user.click(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /BLIK/ }));
    expect(await screen.findByTestId('blik-mode-recurring')).toHaveTextContent(/automatic renewals/i);
  });

  it('"Go to payment": signup once, checkout with an Idempotency-Key, then exactly ONE redirect to the checkout URL; a double click does not create two checkouts', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    renderApp('/order/1', api);
    await toPaymentStep(user, 'unit-redirect', false);
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    const btn = screen.getByTestId('pay-submit');
    await user.dblClick(btn);
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(go.mock.calls[0]?.[0]).toMatch(/^\/mock\/checkout\/cs_/);
    expect(api.getDb().counters.signups).toBe(1);
    expect(api.getDb().counters.checkouts).toBe(1);
    expect(api.getDb().subscription?.status).toBe('pending');
  });

  it('capacity_full from the backend sends the customer to the waiting list', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    const { router } = renderApp('/order/1', api);
    await toPaymentStep(user, 'unit-capfull', false);
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    api.getDb().capacity.taken = api.getDb().capacity.total; // the last seat is taken meanwhile
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(router.state.location.pathname).toBe('/waitlist'));
  });

  it('PayPal chosen, then 422 method_not_available (switched off meanwhile): translated message, the list is reloaded and the choice falls back to the card; the request carried method=paypal', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => void (db.flags.paypal = true));
    const { api: a } = renderApp('/order/1', api);
    await toPaymentStep(user, 'unit-paypal-off', false);
    await user.click(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /paypal/i }));
    await user.click(screen.getByRole('checkbox', { name: /authorize|renewal/i }));
    const sent: (string | undefined)[] = [];
    const orig = a.checkout.bind(a);
    a.checkout = (req, key) => {
      sent.push(req.method);
      a.getDb().flags.paypal = false; // the operator switched PayPal off
      return orig(req, key);
    };
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'method_not_available');
    expect(alert).toHaveTextContent(/not available right now/i);
    expect(sent).toEqual(['paypal']);
    await waitFor(() => expect(screen.queryByRole('radio', { name: /paypal/i })).not.toBeInTheDocument());
    expect(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /Card/ })).toBeChecked();
    expect(go).not.toHaveBeenCalled();
    // and with the card the order goes through
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(['paypal', 'card']);
  });

  it.each([
    ['invalid_chars', /not allowed\. Use only lowercase letters/i],
    ['too_short', /too short/i],
    ['too_long', /too long/i],
    ['invalid_edges', /start or end with a hyphen/i],
    ['reserved', /reserved/i],
  ])('422 subdomain_invalid with reason=%s: back to step 3, its own message at the subdomain field', async (reason, re) => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { router, api } = renderApp('/order/1', makeApi());
    await toPaymentStep(user, 'unit-reason', false);
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    api.checkout = () => Promise.reject(new ApiError(makeProblem('subdomain_invalid', 422, 'Unprocessable Entity', { detail: `Subdomain is not allowed: ${reason}`, reason })));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/3'));
    const input = await screen.findByLabelText('Your address');
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByTestId('error-summary')).toHaveTextContent(re);
    expect(go).not.toHaveBeenCalled();
    // typing a new value clears the stale server message
    await user.type(input, 'x');
    await waitFor(() => expect(screen.queryByTestId('error-summary')).not.toBeInTheDocument());
  });

  it('422 subdomain_invalid WITHOUT a reason (older backend): generic message at the subdomain field', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const { router, api } = renderApp('/order/1', makeApi());
    await toPaymentStep(user, 'unit-noreason', false);
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    api.checkout = () => Promise.reject(new ApiError(makeProblem('subdomain_invalid', 422, 'Unprocessable Entity')));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/3'));
    expect(await screen.findByTestId('error-summary')).toHaveTextContent(/This address is not valid: 3–40 letters/i);
  });
});

describe('wizard – the e-mail address is confirmed before the payment (AUD-001)', () => {
  it('after the sign-up the step says "Check your inbox" and takes no payment; a resend works once a minute; continuing before the click says so; after the click the order goes to Stripe', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    const checkout = vi.spyOn(api, 'checkout');
    renderApp('/order/1', api);
    await toPaymentStep(user, 'unit-email-check', false);
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    await user.click(screen.getByTestId('pay-submit'));
    const panel = await screen.findByTestId('email-check');
    expect(panel).toHaveTextContent('Check your inbox');
    expect(panel).toHaveTextContent('We sent a confirmation link to new.user@example.com');
    expect(api.getDb().counters.signups).toBe(1);
    expect(checkout).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(within(panel).getByTestId('email-check-wrong')).toHaveAttribute('href', '/order/2');
    // no mailbox in a unit test and no demo control: the button that "clicks" the link exists only in the demo build
    expect(screen.queryByTestId('email-check-demo')).not.toBeInTheDocument();

    // "Send the link again" right away: the server says to wait (429 verification_resend_throttled), in words
    await user.click(within(panel).getByTestId('email-check-resend'));
    expect(await within(panel).findByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'verification_resend_throttled');

    // continuing before clicking the link: 409 email_not_verified → the panel says it is not confirmed yet
    await user.click(screen.getByTestId('pay-submit'));
    expect(await screen.findByTestId('email-check-not-yet')).toHaveTextContent('The address is not confirmed yet');
    expect(go).not.toHaveBeenCalled();

    // the customer clicked the link (any tab): the same button continues to Stripe, with ONE signup
    api.confirmEmail();
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(api.getDb().counters.signups).toBe(1);
    expect(await api.getMe()).toMatchObject({ emailVerified: true });
  });

  it('the code from the e-mail typed in the step confirms the address without losing the password; a wrong code says how many tries are left; the order goes on to Stripe', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    const verify = vi.spyOn(api, 'verifyEmailCode');
    renderApp('/order/1', api);
    await toPaymentStep(user, 'unit-email-code', false);
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    await user.click(screen.getByTestId('pay-submit'));
    const panel = await screen.findByTestId('email-check');
    const code = api.getDb().account!.verifyCode!;
    expect(code).toMatch(/^\d{6}$/);
    const field = within(panel).getByLabelText('Code from the e-mail');
    expect(field).toHaveAttribute('autocomplete', 'one-time-code');
    expect(field).toHaveAttribute('inputmode', 'numeric');
    await user.type(field, code === '111111' ? '222222' : '111111');
    await user.click(within(panel).getByTestId('email-check-code-submit'));
    expect(await within(panel).findByTestId('problem-alert')).toHaveTextContent('This code does not match. Tries left: 4.');
    expect(go).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, `${code.slice(0, 3)} ${code.slice(3)}`);
    await user.click(within(panel).getByTestId('email-check-code-submit'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(verify).toHaveBeenLastCalledWith(`${code.slice(0, 3)} ${code.slice(3)}`);
    expect(await api.getMe()).toMatchObject({ emailVerified: true, passwordSet: true });
    expect(api.getDb().counters.signups).toBe(1);
  });

  it('pl and de: the code field and its refusals are translated', async () => {
    for (const [lang, code, wrong] of [['pl', 'Kod z maila', 'Ten kod nie pasuje. Pozostałe próby: 2.'], ['de', 'Code aus der E-Mail', 'Dieser Code passt nicht. Verbleibende Versuche: 2.']] as const) {
      await setupI18n(lang);
      expect(i18n.t('email_check_code_label')).toBe(code);
      expect(i18n.t('problem_verification_code_invalid_n', { n: 2 })).toBe(wrong);
      for (const k of ['email_check_code_p', 'email_check_code_submit', 'problem_verification_code_invalid', 'problem_verification_code_locked'] as const) expect(i18n.t(k), `${lang}:${k}`).not.toBe(k);
    }
    await setupI18n('en');
  });

  it('pl and de: the step and the refusal are translated', async () => {
    for (const [lang, h, notYet] of [['pl', 'Sprawdź skrzynkę', 'Adres nie jest jeszcze potwierdzony'], ['de', 'Bitte prüfen Sie Ihr Postfach', 'Die Adresse ist noch nicht bestätigt']] as const) {
      await setupI18n(lang);
      expect(i18n.t('email_check_h')).toBe(h);
      expect(i18n.t('email_check_not_yet')).toContain(notYet);
      expect(i18n.t('problem_email_not_verified')).not.toBe('problem_email_not_verified');
    }
    await setupI18n('en');
  });
});
