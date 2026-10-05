import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import i18n from '@/i18n';
import { redirect } from '@/lib/redirect';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/** The "Country" of step 1, what it does to the sign-up and the checkout, and the waiting list for the countries that are not open yet. */

const SECRET = 'correct-horse-battery';
type User = ReturnType<typeof userEvent.setup>;

async function fillAccount(user: User, email = 'new.user@example.com') {
  await user.type(screen.getByLabelText('E-mail'), email);
  await user.type(screen.getByLabelText('Password'), SECRET);
  await user.click(screen.getByRole('checkbox', { name: /I accept the/i }));
  await user.click(screen.getByRole('checkbox', { name: /health data/i }));
  await user.click(screen.getByRole('checkbox', { name: /not a medical device/i }));
}

async function fillNightscout(user: User, sub: string) {
  await user.type(await screen.findByLabelText('Your address'), sub);
  await user.type(screen.getByLabelText('API_SECRET'), SECRET);
  await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
}

const next = (user: User) => user.click(screen.getByRole('button', { name: /continue/i }));
const countryField = () => screen.findByLabelText('Country') as Promise<HTMLSelectElement>;

/** the free plan up to the payment step, past a country that is already chosen */
async function toPaymentStep(user: User, sub: string) {
  await next(user);
  await screen.findByRole('heading', { name: 'Create your account' });
  await fillAccount(user);
  await next(user);
  await fillNightscout(user, sub);
  await next(user);
  await screen.findByRole('heading', { name: 'No payment – card not needed' });
}

beforeEach(async () => {
  await setupI18n('en');
});

describe('step 1: the country field', () => {
  it('is pre-filled from the suggestion, says so, and lists the countries by name in the language of the page', async () => {
    renderApp('/order/1');
    const select = await countryField();
    await waitFor(() => expect(select).toHaveValue('PL'));
    expect(screen.getByText(/Suggested from your connection/i)).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Poland' })).toBeInTheDocument();
    expect(within(select).getAllByRole('option')).toHaveLength(251); // 250 countries + the placeholder
  });

  it('names the countries in Polish when the page is Polish', async () => {
    await setupI18n('pl');
    renderApp('/order/1');
    const select = (await screen.findByLabelText('Kraj')) as HTMLSelectElement;
    await waitFor(() => expect(select).toHaveValue('PL'));
    expect(within(select).getByRole('option', { name: 'Polska' })).toBeInTheDocument();
  });

  it('can be changed; once it differs from the suggestion the note about the suggestion is gone', async () => {
    const user = userEvent.setup();
    renderApp('/order/1');
    const select = await countryField();
    await waitFor(() => expect(select).toHaveValue('PL'));
    await user.selectOptions(select, 'CZ');
    expect(select).toHaveValue('CZ');
    expect(screen.queryByText(/Suggested from your connection/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Where you live/i)).toBeInTheDocument();
  });

  it('carries the country in the sign-up and in the checkout, and the account keeps it', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    const signup = vi.spyOn(api, 'signup');
    const checkout = vi.spyOn(api, 'checkout');
    const { router } = renderApp('/order/1', api);
    await user.selectOptions(await countryField(), 'CZ');
    await toPaymentStep(user, 'country-flow');
    await user.click(screen.getByRole('checkbox', { name: /trial ends automatically/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/provision\/ins_/));
    expect(signup).toHaveBeenCalledWith(expect.objectContaining({ country: 'CZ' }));
    expect(checkout.mock.calls[0]?.[0]).toMatchObject({ country: 'CZ' });
    expect(api.getDb().account?.country).toBe('CZ');
  });

  it('without a suggestion it asks: "Continue" says what is missing, moves focus to the field and stays on step 1; choosing a country goes on', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/order/1', makeApi((db) => void (db.flags.countryHint = null)));
    const select = await countryField();
    await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
    expect(select).toHaveValue('');
    await next(user);
    expect(await screen.findByText('Choose your country.')).toBeInTheDocument();
    await waitFor(() => expect(select).toHaveFocus());
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(router.state.location.pathname).toBe('/order/1');
    await user.selectOptions(select, 'PL');
    expect(screen.queryByText('Choose your country.')).not.toBeInTheDocument();
    await next(user);
    await screen.findByRole('heading', { name: 'Create your account' });
  });

  it('a click that beats the suggestion waits for it instead of asking', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const hint = api.getCountryHint.bind(api);
    // the suggestion answers late: the click comes first
    vi.spyOn(api, 'getCountryHint').mockImplementation(async (o) => {
      await new Promise((r) => setTimeout(r, 60));
      return hint(o);
    });
    const { router } = renderApp('/order/1', api);
    await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
    await next(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/2'));
    expect(screen.queryByText('Choose your country.')).not.toBeInTheDocument();
  });

  it('a failed suggestion is no suggestion: the field stays empty and asks', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    vi.spyOn(api, 'getCountryHint').mockRejectedValue(new Error('offline'));
    renderApp('/order/1', api);
    const select = await countryField();
    await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
    await next(user);
    expect(await screen.findByText('Choose your country.')).toBeInTheDocument();
    expect(select).toHaveValue('');
  });
});

describe('step 1: a country that is not open yet', () => {
  it('United States: the waiting-list notice replaces "Continue", with the way to the form', async () => {
    const user = userEvent.setup();
    renderApp('/order/1', makeApi((db) => void (db.flags.countryHint = 'US')));
    const notice = await screen.findByTestId('country-closed');
    expect(notice).toHaveTextContent('GlucareHub is not available in this country yet (United States)');
    expect(within(notice).getByRole('link', { name: 'Join the waiting list' })).toHaveAttribute('href', '/waitlist');
    expect(screen.getByRole('button', { name: /continue/i })).toBeDisabled();
    // another country takes the notice away and "Continue" works again
    await user.selectOptions(await countryField(), 'DE');
    expect(screen.queryByTestId('country-closed')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled();
  });

  it('Canada is on the list too, and the notice names it', async () => {
    renderApp('/order/1', makeApi((db) => void (db.flags.countryHint = 'CA')));
    expect(await screen.findByTestId('country-closed')).toHaveTextContent('(Canada)');
  });

  it('the waiting-list form comes with the country, sends it, and answers for that country without a place in a queue', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => void (db.flags.countryHint = 'CA'));
    const joined = vi.spyOn(api, 'joinWaitlist');
    const { router } = renderApp('/order/1', api);
    await user.click(within(await screen.findByTestId('country-closed')).getByRole('link', { name: 'Join the waiting list' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/waitlist'));
    expect(await screen.findByTestId('wl-country-closed')).toHaveTextContent('(Canada)'); // the page is its own chunk: wait for it
    expect(await countryField()).toHaveValue('CA');
    await user.type(screen.getByLabelText('E-mail'), 'ca.person@example.com');
    await user.click(screen.getByRole('checkbox', { name: /I agree to be e-mailed/i }));
    await user.click(screen.getByRole('button', { name: 'Join the waiting list' }));
    const ok = await screen.findByTestId('wl-ok');
    expect(ok).toHaveTextContent('We saved ca.person@example.com for Canada.');
    expect(ok).not.toHaveTextContent(/position/i);
    expect(joined).toHaveBeenCalledWith(expect.objectContaining({ email: 'ca.person@example.com', country: 'CA', consent: true }));
    expect(api.getDb().waitlistCountry).toEqual({ 'ca.person@example.com': 'CA' });
  });

  it('the server is the authority: a country it refuses (here Poland) at the payment sends the order to the waiting list, with that country', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => void (db.flags.closedCountries = ['PL']));
    const { router } = renderApp('/order/1', api);
    await toPaymentStepFrom(user, router);
    await user.click(screen.getByRole('checkbox', { name: /trial ends automatically/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/waitlist'));
    expect(await screen.findByTestId('wl-country-closed')).toHaveTextContent('(Poland)');
    expect(await countryField()).toHaveValue('PL');
    // nothing was created
    expect(api.getDb().counters.signups).toBe(0);
    expect(api.getDb().account).toBeNull();
  });

  async function toPaymentStepFrom(user: User, router: { state: { location: { pathname: string } } }) {
    await countryField();
    await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
    await toPaymentStep(user, 'refused-flow');
    expect(router.state.location.pathname).toBe('/order/4');
  }
});

describe('the account decides when it has a country', () => {
  it('a signed-in customer whose account has a country is not asked', async () => {
    renderApp('/order/1', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByTestId('add-instance-note')).toBeInTheDocument();
    await screen.findByRole('radio', { name: /Standard/ });
    expect(screen.queryByLabelText('Country')).not.toBeInTheDocument();
  });

  it('a signed-in customer whose account has none is asked, and the checkout saves the answer', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => {
      seedCustomer(db);
      db.account!.country = null;
    });
    const signup = vi.spyOn(api, 'signup');
    const checkout = vi.spyOn(api, 'checkout');
    const { router } = renderApp('/order/1', api);
    const select = await countryField();
    await waitFor(() => expect(select).toHaveValue('PL'));
    await user.selectOptions(select, 'SK');
    await next(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/3'));
    await fillNightscout(user, 'another-sk');
    await next(user);
    await screen.findByRole('heading', { name: 'No payment – card not needed' });
    await user.click(screen.getByRole('checkbox', { name: /trial ends automatically/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/provision\/ins_/));
    expect(signup).not.toHaveBeenCalled();
    expect(checkout.mock.calls[0]?.[0]).toMatchObject({ country: 'SK' });
    expect(api.getDb().account?.country).toBe('SK');
  });

  it('once the wizard has created the account, the field is locked and says why', async () => {
    const email = 'locked.user@example.com';
    window.sessionStorage.setItem('gh-wizard-v2', JSON.stringify({ plan: 'trial', country: 'PL', email, accountCreated: email, subdomain: 'locked-sub' }));
    const api = makeApi((db) => {
      db.account = { id: 'acc_locked', email, locale: 'en', timezone: 'UTC', country: 'PL', createdAt: new Date().toISOString() };
      db.session = { email, role: 'customer' };
    });
    renderApp('/order/1', api, true);
    const select = await countryField();
    expect(select).toBeDisabled();
    expect(select).toHaveValue('PL');
    expect(screen.getByText(/The country is saved with your account/i)).toBeInTheDocument();
  });
});

describe('the payment step does not let the order go on without a country', () => {
  it('a visit to step 2 that skipped step 1 is sent back to the field before anything is created', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => void (db.flags.countryHint = null));
    const signup = vi.spyOn(api, 'signup');
    const { router } = renderApp('/order/1', api);
    await countryField();
    await act(async () => {
      await router.navigate('/order/2');
    });
    await screen.findByRole('heading', { name: 'Create your account' });
    await fillAccount(user);
    await next(user);
    await fillNightscout(user, 'skipped-step');
    await next(user);
    await screen.findByRole('heading', { name: 'No payment – card not needed' });
    await user.click(screen.getByRole('checkbox', { name: /trial ends automatically/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/1'));
    expect(await screen.findByText('Choose your country.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Country')).toBeInTheDocument());
    expect(signup).not.toHaveBeenCalled();
    expect(api.getDb().account).toBeNull();
  });
});

describe('the waiting list for a full beta takes a country too (it is optional there)', () => {
  it('sends the one that was chosen and keeps answering with the place in the queue', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const joined = vi.spyOn(api, 'joinWaitlist');
    renderApp('/waitlist', api);
    const select = await countryField();
    expect(select).toHaveValue('');
    expect(screen.queryByTestId('wl-country-closed')).not.toBeInTheDocument();
    await user.selectOptions(select, 'DE');
    await user.type(screen.getByLabelText('E-mail'), 'de.person@example.com');
    await user.click(screen.getByRole('checkbox', { name: /I agree to be e-mailed/i }));
    await user.click(screen.getByRole('button', { name: 'Join the waiting list' }));
    const ok = await screen.findByTestId('wl-ok');
    expect(ok).toHaveTextContent(/Your position: #\d+/);
    expect(joined).toHaveBeenCalledWith(expect.objectContaining({ country: 'DE' }));
  });

  it('works without a country, as before', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const joined = vi.spyOn(api, 'joinWaitlist');
    renderApp('/waitlist', api);
    await user.type(await screen.findByLabelText('E-mail'), 'any.person@example.com');
    await user.click(screen.getByRole('checkbox', { name: /I agree to be e-mailed/i }));
    await user.click(screen.getByRole('button', { name: 'Join the waiting list' }));
    await screen.findByTestId('wl-ok');
    expect(joined.mock.calls[0]?.[0]).not.toHaveProperty('country');
  });
});

describe('texts', () => {
  it('the privacy policy says that the country the customer declares is processed (to be reviewed by a lawyer)', async () => {
    for (const [lang, re] of [['en', /the country you declare/i], ['pl', /kraj, który deklarujesz/i], ['de', /das bei der Registrierung von Ihnen angegebene Land/]] as const) {
      await i18n.changeLanguage(lang);
      expect(i18n.t('privacy_p2'), lang).toMatch(re);
    }
    await i18n.changeLanguage('en');
  });

  it('the two new problem codes have a message in every language', async () => {
    for (const lang of ['en', 'pl', 'de']) {
      await i18n.changeLanguage(lang);
      for (const code of ['region_not_open', 'country_locked']) expect(i18n.t(`problem_${code}`, { defaultValue: '' }), `${lang} ${code}`).not.toBe('');
    }
    await i18n.changeLanguage('en');
  });
});
