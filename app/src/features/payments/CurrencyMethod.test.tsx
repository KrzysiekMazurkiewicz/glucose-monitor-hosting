import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { capabilities, paymentMethods } from '@/api/mock/catalog';
import type { PaymentMethodInfoDto } from '@/api/types';
import { effectiveMethod, methodsBlockedFor, modeOf } from '@/features/plans/usePlans';
import i18n from '@/i18n';
import { redirect } from '@/lib/redirect';
import { confirmEmailInWizard, makeApi, renderApp, setupI18n } from '@/test/render';

type User = ReturnType<typeof userEvent.setup>;
const SECRET = 'correct-horse-battery';

describe('payment-methods helpers – everything comes from GET /v1/payment-methods (nothing hard-coded)', () => {
  const info = (method: PaymentMethodInfoDto['method'], currencies: string[], recurring: boolean): PaymentMethodInfoDto => ({ method, currencies, recurring, manualRenewal: !recurring });
  const all = [info('card', ['EUR', 'PLN'], true), info('blik', ['PLN'], false), info('p24', ['PLN'], false), info('sepa_debit', ['EUR'], true)];

  it('methodsBlockedFor lists the methods the server has in general but that do not take this currency', () => {
    const eur = all.filter((m) => m.currencies.includes('EUR'));
    expect(methodsBlockedFor(all, eur, 'EUR').map((m) => m.method)).toEqual(['blik', 'p24']);
    const pln = all.filter((m) => m.currencies.includes('PLN'));
    expect(methodsBlockedFor(all, pln, 'PLN').map((m) => m.method)).toEqual(['sepa_debit']);
    expect(methodsBlockedFor(undefined, pln, 'PLN')).toEqual([]);
  });

  it('effectiveMethod keeps the choice when it is listed, otherwise the first offered one; an empty list yields nothing (no guessing)', () => {
    expect(effectiveMethod(all, 'blik')).toBe('blik');
    expect(effectiveMethod(all.slice(1), 'card')).toBe('blik');
    expect(effectiveMethod([], 'card')).toBeUndefined();
    expect(effectiveMethod(undefined, 'card')).toBeUndefined();
  });

  it('modeOf: recurring vs manual_renewal', () => {
    expect(modeOf(all[0])).toBe('recurring');
    expect(modeOf(all[1])).toBe('manual_renewal');
    expect(modeOf(undefined)).toBeUndefined();
  });

  it('the mock capabilities and payment-methods share one source: card EUR+PLN, BLIK PLN, P24 PLN, SEPA EUR; PayPal only with the flag', () => {
    const flags = { blikRecurring: false, paypal: false };
    expect(capabilities(flags).currencies).toEqual({ card: ['EUR', 'PLN'], blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] });
    expect(capabilities({ ...flags, blikAnyCurrency: true }).currencies.blik).toEqual(['EUR', 'PLN']);
    expect(paymentMethods(flags, 'EUR').map((m) => m.method)).toEqual(['card', 'sepa_debit']);
    expect(paymentMethods(flags, 'PLN').map((m) => m.method)).toEqual(['card', 'blik', 'p24']);
    expect(paymentMethods({ ...flags, paypal: true }, 'EUR').map((m) => m.method)).toEqual(['card', 'paypal', 'sepa_debit']);
    expect(paymentMethods({ ...flags, noMethods: true })).toEqual([]);
  });
});

async function fillAccount(user: User) {
  await user.type(screen.getByLabelText('E-mail'), 'cur.user@example.com');
  await user.type(screen.getByLabelText('Password'), SECRET);
  await user.click(screen.getByRole('checkbox', { name: /I accept the/i }));
  await user.click(screen.getByRole('checkbox', { name: /health data/i }));
  await user.click(screen.getByRole('checkbox', { name: /not a medical device/i }));
}

async function toPaymentStep(user: User, sub: string, pln: boolean) {
  await user.click(await screen.findByRole('radio', { name: /Standard/ }));
  if (pln) await user.click(screen.getByRole('button', { name: 'PLN' }));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await fillAccount(user);
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await screen.findByRole('heading', { name: 'Set up your Nightscout' });
  await user.type(screen.getByLabelText('Your address'), sub);
  await user.type(screen.getByLabelText('API_SECRET'), SECRET);
  await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
  await user.click(screen.getByRole('button', { name: /continue/i }));
  await screen.findByRole('heading', { name: 'Payment' });
}

describe('wizard step 4 – BLIK and a plan in EUR', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('normal capabilities: no BLIK for EUR, a note says why; for PLN BLIK is offered and the note is gone', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    await toPaymentStep(user, 'cur-eur-note', false);
    expect(within(screen.getByTestId('pay-methods')).queryByRole('radio', { name: /blik/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('method-blocked-blik')).toHaveTextContent('BLIK is not offered for plans in EUR (available in: PLN).');
  });

  it('PLN plan: BLIK is offered, no "not offered" note', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    await toPaymentStep(user, 'cur-pln-ok', true);
    expect(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /blik/i })).toBeInTheDocument();
    expect(screen.queryByTestId('method-blocked-blik')).not.toBeInTheDocument();
  });

  it('stale capabilities (BLIK listed for EUR): 422 currency_not_supported_for_method → says what to do, offers "Pay by card" and the order then goes through with the card', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => void (db.flags.blikAnyCurrency = true));
    renderApp('/order/1', api);
    await toPaymentStep(user, 'cur-eur-stale', false);
    await user.click(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /blik/i }));
    await user.click(screen.getByRole('checkbox', { name: /one-time payment|authorize|renewal/i }));
    const sent: (string | undefined)[] = [];
    const orig = api.checkout.bind(api);
    api.checkout = (req, key) => (sent.push(req.method), orig(req, key));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'currency_not_supported_for_method');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('currency-error-text')).toHaveTextContent('BLIK is available only in PLN, but this plan is billed in EUR. Pay by card or change the plan to a PLN variant.');
    expect(within(alert).getByRole('link', { name: 'Change plan or currency' })).toHaveAttribute('href', '/order/1');
    expect(sent).toEqual(['blik']);
    expect(api.getDb().counters.checkouts).toBe(0);
    expect(go).not.toHaveBeenCalled();

    // stale answer refreshed: the list no longer offers BLIK for EUR
    api.getDb().flags.blikAnyCurrency = false;
    await user.click(within(alert).getByTestId('currency-switch-card'));
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('currency-switched')).toHaveTextContent(/switched the payment method to card/i);
    await waitFor(() => expect(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /Card/ })).toBeChecked());
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(['blik', 'card']);
  });

  it.each([
    ['pl', /Metoda BLIK jest dostępna tylko w walucie: PLN, a ten plan jest rozliczany w EUR\. Zapłać kartą albo zmień plan na wariant w PLN\./, 'Zapłać kartą', 'Zmień plan lub walutę'],
    ['de', /BLIK ist nur in PLN verfügbar, dieser Tarif wird aber in EUR abgerechnet\. Zahlen Sie per Karte oder wechseln Sie zu einem Tarif in PLN\./, 'Mit Karte zahlen', 'Tarif oder Währung ändern'],
  ] as const)('%s: message, card button and plan link are translated', async (lang, text, sw, change) => {
    const user = userEvent.setup();
    const api = makeApi((db) => void (db.flags.blikAnyCurrency = true));
    renderApp('/order/1', api);
    await toPaymentStep(user, `cur-eur-${lang}`, false);
    await user.click(within(screen.getByTestId('pay-methods')).getByRole('radio', { name: /blik/i }));
    await user.click(screen.getByRole('checkbox', { name: /one-time payment|authorize|renewal/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await screen.findByTestId('problem-alert');
    await act(() => i18n.changeLanguage(lang));
    // the language change may move the (untouched) currency to PLN → the methods list is reloaded; the card button comes back with the answer
    await waitFor(() => expect(screen.getByTestId('currency-error-text')).toHaveTextContent(text));
    expect(screen.getByRole('button', { name: sw })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: change })).toBeInTheDocument();
  });
});

describe('renewal dialog – BLIK and a plan in EUR', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });
  const seed = (flags = false) =>
    makeApi((db) => {
      db.flags.blikAnyCurrency = flags;
      seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', planId: 'standard-month-eur', method: 'blik', billingMode: 'manual_renewal' });
    });

  it('with correct capabilities the dialog does not offer BLIK for an EUR plan and explains why (card preselected)', async () => {
    const user = userEvent.setup();
    renderApp('/dashboard/people', seed());
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    expect(within(within(dialog).getByTestId('dlg-methods')).queryByRole('radio', { name: /blik/i })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: 'Card' })).toBeChecked();
    expect(within(dialog).getByTestId('method-blocked-blik')).toHaveTextContent(/BLIK is not offered for plans in EUR/);
  });

  it('while the capabilities are still loading the pay button is disabled (no silent fallback from BLIK to the card)', async () => {
    const user = userEvent.setup();
    const api = seed(true);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const orig = api.getPaymentMethods.bind(api);
    api.getPaymentMethods = (c, o) => gate.then(() => orig(c, o));
    renderApp('/dashboard/people', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    // main: GET /payment-methods is the source of truth; until it answers nothing is offered and the button is disabled
    expect(within(dialog).getByTestId('pay-dialog-go')).toBeDisabled();
    await act(async () => { release(); });
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'BLIK' })).toBeChecked());
    expect(within(dialog).getByTestId('pay-dialog-go')).toBeEnabled();
  });

  it('422 currency_not_supported_for_method on /me/renew: "BLIK is available only in PLN. Pay by card or …", visible "Pay by card" button, then renewal with the card', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = seed(true);
    renderApp('/dashboard/people', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: 'BLIK' })).toBeChecked(); // the subscription was paid with BLIK
    const sent: (string | undefined)[] = [];
    const orig = api.renew.bind(api);
    api.renew = (req, key) => (sent.push(req.method), orig(req, key));
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    const alert = await within(dialog).findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'currency_not_supported_for_method');
    expect(within(dialog).getByTestId('currency-error-text')).toHaveTextContent(
      'BLIK is available only in PLN, but your plan is billed in EUR. Pay by card or ask support to move you to a PLN plan.',
    );
    expect(within(dialog).getByTestId('currency-contact')).toHaveAttribute('href', expect.stringMatching(/^mailto:/));
    const card = within(dialog).getByTestId('currency-switch-card');
    expect(card).toBeVisible();
    expect(go).not.toHaveBeenCalled();
    api.getDb().flags.blikAnyCurrency = false;
    await user.click(card);
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'Card' })).toBeChecked());
    expect(within(dialog).getByTestId('currency-switched')).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(sent).toEqual(['blik', 'card']);
    expect(api.getDb().counters.renewals).toBe(1);
  });

  it('no card in the payment-methods list for that currency → no "Pay by card" button, the text asks for another method', async () => {
    const user = userEvent.setup();
    const api = seed(true);
    // the server lists no card for the plan's currency (EUR) – only BLIK (stale cache)
    const blikOnly: PaymentMethodInfoDto[] = [{ method: 'blik', currencies: ['EUR', 'PLN'], recurring: false, manualRenewal: true }];
    api.getPaymentMethods = (currency) => Promise.resolve(currency ? blikOnly : [...blikOnly, { method: 'card', currencies: ['PLN'], recurring: true, manualRenewal: false }]);
    renderApp('/dashboard/people', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await within(dialog).findByTestId('problem-alert');
    expect(within(dialog).queryByTestId('currency-switch-card')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('currency-error-text')).toHaveTextContent(/Choose another payment method or ask support/);
  });

  it.each([
    ['pl', /Metoda BLIK jest dostępna tylko w walucie: PLN, a Twój plan jest rozliczany w EUR\. Zapłać kartą albo poproś wsparcie o przeniesienie na plan w PLN\./, 'Zapłać kartą'],
    ['de', /BLIK ist nur in PLN verfügbar, Ihr Tarif wird aber in EUR abgerechnet\. Zahlen Sie per Karte oder bitten Sie den Support, Sie auf einen Tarif in PLN umzustellen\./, 'Mit Karte zahlen'],
  ] as const)('%s is translated', async (lang, text, sw) => {
    const user = userEvent.setup();
    renderApp('/dashboard/people', seed(true));
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await within(dialog).findByTestId('problem-alert');
    await act(() => i18n.changeLanguage(lang));
    expect(within(dialog).getByTestId('currency-error-text')).toHaveTextContent(text);
    expect(within(dialog).getByRole('button', { name: sw })).toBeInTheDocument();
  });
});
