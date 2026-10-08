import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { ApiError, makeProblem } from '@/api/problem';
import { clearCachedPlans } from '@/features/pricing/plansCache';
import i18n from '@/i18n';
import { redirect } from '@/lib/redirect';
import { confirmEmailInWizard, makeApi, renderApp, setupI18n } from '@/test/render';

type User = ReturnType<typeof userEvent.setup>;
const SECRET = 'correct-horse-battery';

async function toPaymentStep(user: User, sub: string, currency: 'EUR' | 'PLN') {
  await user.click(await screen.findByRole('radio', { name: /Standard/ }));
  if (currency === 'PLN') await user.click(screen.getByRole('button', { name: 'PLN' }));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await user.type(screen.getByLabelText('E-mail'), `${sub}@example.com`);
  await user.type(screen.getByLabelText('Password'), SECRET);
  await user.click(screen.getByRole('checkbox', { name: /I accept the/i }));
  await user.click(screen.getByRole('checkbox', { name: /health data/i }));
  await user.click(screen.getByRole('checkbox', { name: /not a medical device/i }));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await screen.findByRole('heading', { name: 'Set up your Nightscout' });
  await user.type(screen.getByLabelText('Your address'), sub);
  await user.type(screen.getByLabelText('API_SECRET'), SECRET);
  await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await screen.findByRole('heading', { name: 'Payment' });
}

const radios = () => within(screen.getByTestId('pay-methods')).getAllByRole('radio').map((r) => r.id);

describe('wizard step 4 – the payment methods come from GET /v1/payment-methods?currency=', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('EUR: card + SEPA Direct Debit – both recurring; the list is whatever the API returned (asked with ?currency=EUR)', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const spy = vi.spyOn(api, 'getPaymentMethods');
    renderApp('/order/1', api);
    await toPaymentStep(user, 'pm-eur', 'EUR');
    await waitFor(() => expect(radios()).toEqual(['pay-card', 'pay-sepa_debit']));
    expect(spy).toHaveBeenCalledWith('EUR', expect.anything());
    expect(screen.getByTestId('mode-card')).toHaveAttribute('data-mode', 'recurring');
    expect(screen.getByTestId('mode-card')).toHaveTextContent('Renews automatically');
    expect(screen.getByTestId('mode-sepa_debit')).toHaveTextContent('Renews automatically');
    expect(screen.getByRole('radio', { name: 'SEPA Direct Debit' })).toBeInTheDocument();
    // BLIK / P24 are explained, not silently missing
    expect(screen.getByTestId('method-blocked-blik')).toHaveTextContent('BLIK is not offered for plans in EUR (available in: PLN).');
    expect(screen.getByTestId('method-blocked-p24')).toHaveTextContent('Przelewy24 is not offered for plans in EUR (available in: PLN).');
  });

  it('PLN: card (recurring), BLIK and Przelewy24 (manual renewal – with the word, not only a colour); SEPA is explained', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    await toPaymentStep(user, 'pm-pln', 'PLN');
    await waitFor(() => expect(radios()).toEqual(['pay-card', 'pay-blik', 'pay-p24']));
    expect(screen.getByTestId('mode-card')).toHaveTextContent('Renews automatically');
    expect(screen.getByTestId('mode-blik')).toHaveAttribute('data-mode', 'manual_renewal');
    expect(screen.getByTestId('mode-blik')).toHaveTextContent('Manual renewal');
    expect(screen.getByTestId('mode-p24')).toHaveTextContent('Manual renewal');
    expect(screen.getByTestId('method-blocked-sepa_debit')).toHaveTextContent('SEPA Direct Debit is not offered for plans in PLN (available in: EUR).');
    // the radio is named by the method, described by the mode
    const p24 = screen.getByRole('radio', { name: 'Przelewy24' });
    expect(p24).toHaveAccessibleDescription(/Manual renewal/);
  });

  it('choosing a manual-renewal method explains the reminders and asks for the one-off-payment consent; a recurring one asks for the automatic-renewal consent', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    await toPaymentStep(user, 'pm-notes', 'PLN');
    await user.click(await screen.findByRole('radio', { name: 'Przelewy24' }));
    expect(await screen.findByTestId('method-mode-manual_renewal')).toHaveTextContent(/Przelewy24 is paid once per period.*7, 3, 1 days/s);
    expect(screen.getByRole('checkbox', { name: /Przelewy24 is a one-time payment/i })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Card' }));
    expect(await screen.findByTestId('method-mode-recurring')).toHaveTextContent(/Card renews automatically/);
    expect(screen.getByRole('checkbox', { name: /authorize automatic renewal/i })).toBeInTheDocument();
  });

  it('a currency change reloads the list: EUR → PLN → the methods change, a chosen method that is gone falls back to the first offered one', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const spy = vi.spyOn(api, 'getPaymentMethods');
    const { router } = renderApp('/order/1', api);
    await toPaymentStep(user, 'pm-switch', 'EUR');
    await waitFor(() => expect(radios()).toEqual(['pay-card', 'pay-sepa_debit']));
    await user.click(screen.getByRole('radio', { name: 'SEPA Direct Debit' }));
    // the customer goes back to the plan step, picks PLN and returns to the payment step (the draft is kept)
    await act(() => router.navigate('/order/1'));
    await user.click(await screen.findByRole('button', { name: 'PLN' }));
    await act(() => router.navigate('/order/4'));
    await waitFor(() => expect(radios()).toEqual(['pay-card', 'pay-blik', 'pay-p24']));
    expect(spy.mock.calls.some((c) => c[0] === 'PLN')).toBe(true);
    expect(screen.getByRole('radio', { name: 'Card' })).toBeChecked();
  });

  it('while the list loads: a status message, no radios, the pay button disabled', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const releases: (() => void)[] = [];
    const orig = api.getPaymentMethods.bind(api);
    api.getPaymentMethods = (c, o) => new Promise((res, rej) => void releases.push(() => orig(c, o).then(res, rej)));
    renderApp('/order/1', api);
    await toPaymentStep(user, 'pm-load', 'EUR');
    expect(await screen.findByTestId('pay-methods-loading')).toHaveAttribute('role', 'status');
    expect(screen.queryByTestId('pay-methods')).not.toBeInTheDocument();
    expect(screen.getByTestId('pay-submit')).toBeDisabled();
    await act(async () => releases.forEach((r) => r()));
    await screen.findByTestId('pay-methods');
  });

  it('without the catalogue the step says so with a retry – no blocked "Go to payment (€0)" button, no renewal text with a made-up price – and the retry brings the real price', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const { router } = renderApp('/order/1', api);
    await toPaymentStep(user, 'pm-nocat', 'EUR');
    await screen.findByTestId('pay-methods');
    await waitFor(() => expect(screen.getByTestId('pay-submit')).toHaveTextContent('Go to payment (€3.49)'));
    // the catalogue is gone (cache dropped) and the API fails when the payment step is opened again
    clearCachedPlans();
    const orig = api.getPlans.bind(api);
    let down = true;
    vi.spyOn(api, 'getPlans').mockImplementation((o) => (down ? Promise.reject(new ApiError(makeProblem('server_error', 503, 'down'))) : orig(o)));
    await act(() => router.navigate('/order/1'));
    await act(() => router.navigate('/order/4'));
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('pay-submit')).toBeDisabled();
    expect(screen.getByTestId('pay-submit')).toHaveTextContent('Continue');
    expect(screen.getByTestId('pay-submit')).not.toHaveTextContent(/€|0[.,]00/);
    expect(screen.queryByText(/€0/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('pay-methods')).not.toBeInTheDocument();
    down = false;
    await user.click(within(alert).getByRole('button', { name: /try again|retry/i }));
    await waitFor(() => expect(screen.getByTestId('pay-submit')).toHaveTextContent('Go to payment (€3.49)'));
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
  });

  it('API error → an alert with "Try again" that loads the list again', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const orig = api.getPaymentMethods.bind(api);
    let fail = true;
    api.getPaymentMethods = (c, o) => (fail ? Promise.reject(new ApiError(makeProblem('server_error', 503, 'down'))) : orig(c, o));
    renderApp('/order/1', api);
    await toPaymentStep(user, 'pm-err', 'EUR');
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.queryByTestId('pay-methods')).not.toBeInTheDocument();
    fail = false;
    await user.click(within(alert).getByRole('button', { name: /try again|retry/i }));
    await screen.findByTestId('pay-methods');
    expect(radios()).toEqual(['pay-card', 'pay-sepa_debit']);
  });

  it('empty list (PAYMENT_METHODS empty): a polite message, nothing to pay with, the button stays disabled', async () => {
    const user = userEvent.setup();
    renderApp('/order/1', makeApi((db) => void (db.flags.noMethods = true)));
    await toPaymentStep(user, 'pm-none', 'EUR');
    expect(await screen.findByTestId('pay-methods-empty')).toHaveTextContent('No payment method is available for plans in EUR right now.');
    expect(screen.queryByTestId('pay-methods')).not.toBeInTheDocument();
    expect(screen.getByTestId('pay-submit')).toBeDisabled();
  });

  it('p24 and sepa_debit reach the checkout request as chosen', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    renderApp('/order/1', api);
    await toPaymentStep(user, 'pm-sepa', 'EUR');
    await user.click(await screen.findByRole('radio', { name: 'SEPA Direct Debit' }));
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    const sent: (string | undefined)[] = [];
    const orig = api.checkout.bind(api);
    api.checkout = (req, key) => (sent.push(req.method), orig(req, key));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(['sepa_debit']);
    expect(api.getDb().subscription?.paymentMethod).toBe('sepa_debit');
    expect(api.getDb().subscription?.billingMode).toBe('recurring');
  });

  it('422 method_not_available: the message, the list is reloaded without that method, the first remaining one is selected, the order then goes through', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    renderApp('/order/1', api);
    await toPaymentStep(user, 'pm-gone', 'PLN');
    await user.click(await screen.findByRole('radio', { name: 'Przelewy24' }));
    await user.click(screen.getByRole('checkbox', { name: /one-time payment/i }));
    const sent: (string | undefined)[] = [];
    const orig = api.checkout.bind(api);
    api.checkout = (req, key) => {
      sent.push(req.method);
      return sent.length === 1 ? Promise.reject(new ApiError(makeProblem('method_not_available', 422, 'n/a', { method: 'p24' }))) : orig(req, key);
    };
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'method_not_available');
    expect(screen.getByTestId('currency-switched')).toHaveTextContent('Przelewy24 is no longer available');
    await waitFor(() => expect(radios()).toEqual(['pay-card', 'pay-blik']));
    expect(screen.getByRole('radio', { name: 'Card' })).toBeChecked();
    // the consent text now matches the card (automatic renewal); it must be given again for the new method
    const consent = await screen.findByRole('checkbox', { name: /authorize automatic renewal/i });
    if (consent.getAttribute('aria-checked') !== 'true') await user.click(consent);
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(['p24', 'card']);
  });

  it('is translated (PL labels)', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    await toPaymentStep(user, 'pm-pl', 'PLN');
    await screen.findByTestId('pay-methods');
    await act(() => i18n.changeLanguage('pl'));
    await waitFor(() => expect(screen.getByTestId('mode-p24')).toHaveTextContent('Odnowienie ręczne'));
    expect(screen.getByTestId('mode-card')).toHaveTextContent('Odnawia się automatycznie');
    await act(() => i18n.changeLanguage('en'));
  });
});

describe('payment dialog (renewal) – the same list from the API', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('PLN subscription: card, BLIK, Przelewy24 with their renewal marker; the chosen one goes to /me/renew', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' }));
    renderApp('/dashboard/people', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByTestId('dlg-methods');
    expect(within(within(dialog).getByTestId('dlg-methods')).getAllByRole('radio').map((r) => r.id)).toEqual(['dpm-card', 'dpm-blik', 'dpm-p24']);
    expect(within(dialog).getByTestId('mode-p24')).toHaveTextContent('Manual renewal');
    expect(within(dialog).getByTestId('mode-card')).toHaveTextContent('Renews automatically');
    expect(within(dialog).getByRole('radio', { name: 'BLIK' })).toBeChecked();
    await user.click(within(dialog).getByRole('radio', { name: 'Przelewy24' }));
    const sent: (string | undefined)[] = [];
    const orig = api.renew.bind(api);
    api.renew = (req, key) => (sent.push(req.method), orig(req, key));
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(['p24']);
  });

  it('422 method_not_available in the dialog: translated, the method disappears from the list, the first remaining one is selected', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' }));
    renderApp('/dashboard/people', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByTestId('dlg-methods');
    api.renew = () => Promise.reject(new ApiError(makeProblem('method_not_available', 422, 'n/a', { method: 'blik' })));
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    expect((await within(dialog).findByTestId('problem-alert')).textContent).toMatch(/not available right now/);
    await waitFor(() => expect(within(dialog).queryByRole('radio', { name: 'BLIK' })).not.toBeInTheDocument());
    expect(within(dialog).getByRole('radio', { name: 'Card' })).toBeChecked();
    expect(within(dialog).getByTestId('currency-switched')).toHaveTextContent('BLIK is no longer available');
  });
});
