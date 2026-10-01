import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { capabilities } from '@/api/mock/catalog';
import type { PaymentCapabilitiesDto } from '@/api/types';
import { blikModeOf, methodsBlockedFor, methodsFor } from '@/features/plans/usePlans';
import i18n from '@/i18n';
import { redirect } from '@/lib/redirect';
import { makeApi, renderApp, setupI18n } from '@/test/render';

type User = ReturnType<typeof userEvent.setup>;
const SECRET = 'correct-horse-battery';

describe('methodsFor – filtering by capabilities.currencies (nothing hard-coded)', () => {
  const caps = (over: Partial<PaymentCapabilitiesDto> = {}): PaymentCapabilitiesDto => ({
    methods: ['card', 'blik'],
    currencies: { card: ['EUR', 'PLN'], blik: ['PLN'] },
    blikMode: 'manual_renewal',
    reminderDays: [7, 3, 1],
    ...over,
  });

  it('card in every listed currency, BLIK only where the server says so; the blocked ones are reported', () => {
    expect(methodsFor(caps(), 'PLN')).toEqual(['card', 'blik']);
    expect(methodsFor(caps(), 'EUR')).toEqual(['card']);
    expect(methodsBlockedFor(caps(), 'EUR')).toEqual(['blik']);
    expect(methodsBlockedFor(caps(), 'PLN')).toEqual([]);
  });

  it('follows the server: BLIK listed for EUR → offered; a method without a currency entry is not restricted; an empty list hides it', () => {
    expect(methodsFor(caps({ currencies: { card: ['EUR', 'PLN'], blik: ['EUR', 'PLN'] } }), 'EUR')).toEqual(['card', 'blik']);
    expect(methodsFor(caps({ currencies: {} }), 'EUR')).toEqual(['card', 'blik']);
    expect(methodsFor(caps({ currencies: { card: [], blik: ['PLN'] } }), 'EUR')).toEqual([]);
    expect(methodsFor(caps({ methods: ['card', 'blik', 'paypal'], currencies: { card: ['EUR'], blik: ['PLN'], paypal: ['EUR', 'PLN'] } }), 'EUR')).toEqual(['card', 'paypal']);
  });

  it('before the capabilities are loaded only the card is offered; blikMode defaults to manual_renewal', () => {
    expect(methodsFor(undefined, 'PLN')).toEqual(['card']);
    expect(blikModeOf(undefined)).toBe('manual_renewal');
  });

  it('the mock capabilities have the backend shape {card:[EUR,PLN], blik:[PLN]}', () => {
    expect(capabilities({ blikRecurring: false, paypal: false }).currencies).toEqual({ card: ['EUR', 'PLN'], blik: ['PLN'] });
    expect(capabilities({ blikRecurring: false, paypal: false, blikAnyCurrency: true }).currencies.blik).toEqual(['EUR', 'PLN']);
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
    await screen.findByTestId('problem-alert');
    await act(() => i18n.changeLanguage(lang));
    expect(screen.getByTestId('currency-error-text')).toHaveTextContent(text);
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
    renderApp('/dashboard', seed());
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
    const orig = api.getPaymentCapabilities.bind(api);
    api.getPaymentCapabilities = (o) => gate.then(() => orig(o));
    renderApp('/dashboard', api);
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('pay-dialog-go')).toBeDisabled();
    await act(async () => { release(); });
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'BLIK' })).toBeChecked());
    expect(within(dialog).getByTestId('pay-dialog-go')).toBeEnabled();
  });

  it('422 currency_not_supported_for_method on /me/renew: "BLIK is available only in PLN. Pay by card or …", visible "Pay by card" button, then renewal with the card', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = seed(true);
    renderApp('/dashboard', api);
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

  it('no card in the capabilities for that currency → no "Pay by card" button, the text asks for another method', async () => {
    const user = userEvent.setup();
    const api = seed(true);
    api.getPaymentCapabilities = () =>
      Promise.resolve({ methods: ['card', 'blik'], currencies: { card: ['PLN'], blik: ['EUR', 'PLN'] }, blikMode: 'manual_renewal', reminderDays: [7, 3, 1] });
    renderApp('/dashboard', api);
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
    renderApp('/dashboard', seed(true));
    await user.click(await screen.findByTestId('pay-resume'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByTestId('pay-dialog-go'));
    await within(dialog).findByTestId('problem-alert');
    await act(() => i18n.changeLanguage(lang));
    expect(within(dialog).getByTestId('currency-error-text')).toHaveTextContent(text);
    expect(within(dialog).getByRole('button', { name: sw })).toBeInTheDocument();
  });
});
