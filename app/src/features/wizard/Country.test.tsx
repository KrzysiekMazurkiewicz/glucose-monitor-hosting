import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { DEMO_EMAIL, seedCustomer } from '@/api/mock/seed';
import { COUNTRY_HINT_TIMEOUT_MS } from '@/features/landing/countryHint';
import i18n from '@/i18n';
import { redirect } from '@/lib/redirect';
import { confirmEmailInWizard, makeApi, renderApp, setupI18n } from '@/test/render';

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
const placeholder = () => screen.getByRole('option', { name: 'Choose your country' });
const renewBox = () => screen.getByRole('checkbox', { name: /trial ends automatically/i });
/** the draft as the wizard keeps it in the session storage */
const draftOf = () => JSON.parse(window.sessionStorage.getItem('gh-wizard-v2') ?? '{}') as { country?: string; accountCreated?: string | null };
/** a wizard that has created the account (the sign-up went through) and is back on step 1 */
const seedCreated = (email: string, country = 'PL') => window.sessionStorage.setItem('gh-wizard-v2', JSON.stringify({ plan: 'trial', country, email, accountCreated: email, subdomain: 'created-sub' }));
const accountOf = (email: string, country: string | null) => ({ id: 'acc_created', email, locale: 'en', timezone: 'UTC', country, createdAt: new Date().toISOString() });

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
    await confirmEmailInWizard(user, api);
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

  it('a click that beats a suggestion that never comes waits for the limit, not for ever: then the field asks for a country and the wizard stays on step 1', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const api = makeApi();
      vi.spyOn(api, 'getCountryHint').mockImplementation(() => new Promise(() => undefined));
      const { router } = renderApp('/order/1', api);
      await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
      await next(user); // before the answer: it waits for it
      expect(screen.queryByText('Choose your country.')).not.toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COUNTRY_HINT_TIMEOUT_MS);
      });
      expect(await screen.findByText('Choose your country.')).toBeInTheDocument();
      expect(await countryField()).toHaveValue('');
      expect(router.state.location.pathname).toBe('/order/1');
    } finally {
      vi.useRealTimers();
    }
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

  it('a customer who clears the suggested country is asked for one: "Continue" does not slip through to step 2 with an empty field', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/order/1');
    const select = await countryField();
    await waitFor(() => expect(select).toHaveValue('PL'));
    await user.selectOptions(select, placeholder());
    expect(select).toHaveValue('');
    await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
    await next(user);
    expect(await screen.findByText('Choose your country.')).toBeInTheDocument();
    await waitFor(() => expect(select).toHaveFocus());
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(router.state.location.pathname).toBe('/order/1');
    // and the empty choice stays the customer's: nothing puts the suggestion back
    expect(select).toHaveValue('');
  });

  it('a click that beats the suggestion still takes the suggestion, once; after that an empty field is a choice', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const hint = api.getCountryHint.bind(api);
    vi.spyOn(api, 'getCountryHint').mockImplementation(async (o) => {
      await new Promise((r) => setTimeout(r, 60));
      return hint(o);
    });
    const { router } = renderApp('/order/1', api);
    await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
    await next(user); // before the answer: waits for it and goes on with Poland
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/2'));
    await act(async () => {
      await router.navigate('/order/1');
    });
    const select = await countryField();
    expect(select).toHaveValue('PL');
    await user.selectOptions(select, placeholder());
    await next(user); // the answer is in: the empty field is asked for, not refilled
    expect(await screen.findByText('Choose your country.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/order/1');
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

  it('a customer who clears a suggested closed country gets the question, not a button that does nothing', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/order/1', makeApi((db) => void (db.flags.countryHint = 'US')));
    await screen.findByTestId('country-closed');
    await user.selectOptions(await countryField(), placeholder());
    expect(screen.queryByTestId('country-closed')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
    await next(user);
    expect(await screen.findByText('Choose your country.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/order/1');
  });

  it('a click that beats a suggestion that is a closed country ends on the waiting-list notice (the answer goes into the draft)', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => void (db.flags.countryHint = 'US'));
    const hint = api.getCountryHint.bind(api);
    vi.spyOn(api, 'getCountryHint').mockImplementation(async (o) => {
      await new Promise((r) => setTimeout(r, 60));
      return hint(o);
    });
    const { router } = renderApp('/order/1', api);
    await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeEnabled());
    await next(user);
    expect(await screen.findByTestId('country-closed')).toHaveTextContent('(United States)');
    expect(router.state.location.pathname).toBe('/order/1');
    expect(draftOf().country).toBe('US');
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
    const api = makeApi((db) => void (db.flags.closedCountries = { PL: 'eu-test' }));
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

  it('once the wizard has created the account the field stays open: a correction goes to the server and the draft follows', async () => {
    const user = userEvent.setup();
    const email = 'created.user@example.com';
    seedCreated(email);
    const api = makeApi((db) => {
      db.account = accountOf(email, 'PL');
      db.session = { email, role: 'customer' };
    });
    const setCountry = vi.spyOn(api, 'setCountry');
    renderApp('/order/1', api, true);
    const select = await countryField();
    expect(select).toBeEnabled();
    expect(select).toHaveValue('PL');
    expect(screen.getByText(/You can still correct it here/i)).toBeInTheDocument();
    expect(placeholder()).toBeDisabled(); // the account has a country: no way back to none
    await user.selectOptions(select, 'DE');
    await waitFor(() => expect(select).toHaveValue('DE'));
    expect(setCountry).toHaveBeenCalledWith('DE');
    expect(api.getDb().account?.country).toBe('DE');
    expect(draftOf().country).toBe('DE');
    expect(select).toBeEnabled();
  });

  it('the server refuses the correction (a person exists): the message is at the field and the choice stays what the account has', async () => {
    const user = userEvent.setup();
    seedCreated(DEMO_EMAIL);
    const api = makeApi((db) => seedCustomer(db)); // the demo account: country PL, one person
    renderApp('/order/1', api, true);
    const select = await countryField();
    await user.selectOptions(select, 'DE');
    // the message is at the field (also announced in the live region, hence the id)
    await waitFor(() => expect(document.getElementById('f-country-err')).toHaveTextContent('The country can no longer be changed here. Contact support.'));
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select).toHaveValue('PL');
    expect(api.getDb().account?.country).toBe('PL');
    expect(draftOf().country).toBe('PL');
    // choosing again clears the old message
    await user.selectOptions(select, 'PL');
    expect(document.getElementById('f-country-err')).toBeNull();
  });

  it('a correction to a country that is not open yet shows the waiting-list notice and leaves the account as it was; going back clears it', async () => {
    const user = userEvent.setup();
    const email = 'closed.user@example.com';
    seedCreated(email);
    const api = makeApi((db) => {
      db.account = accountOf(email, 'PL');
      db.session = { email, role: 'customer' };
    });
    renderApp('/order/1', api, true);
    const select = await countryField();
    await user.selectOptions(select, 'US');
    expect(await screen.findByTestId('country-closed')).toHaveTextContent('(United States)');
    expect(screen.getByRole('button', { name: /continue/i })).toBeDisabled();
    expect(api.getDb().account?.country).toBe('PL');
    await user.selectOptions(select, 'PL');
    await waitFor(() => expect(screen.queryByTestId('country-closed')).not.toBeInTheDocument());
    expect(select).toHaveValue('PL');
  });

  it('a session that died meanwhile forgets the sign-up and carries the new country to the next one', async () => {
    const user = userEvent.setup();
    const email = 'dead.session@example.com';
    seedCreated(email);
    const api = makeApi((db) => {
      db.account = accountOf(email, 'PL');
      db.session = { email, role: 'customer' };
    });
    vi.spyOn(api, 'setCountry').mockRejectedValue(new ApiError(makeProblem('invalid_token', 401, 'Unauthorized')));
    renderApp('/order/1', api, true);
    const select = await countryField();
    await user.selectOptions(select, 'DE');
    await waitFor(() => expect(draftOf().accountCreated).toBeNull());
    expect(draftOf().country).toBe('DE');
    expect(select).toHaveValue('DE');
    expect(select).toBeEnabled();
  });

  it('the usual path: the sign-up went through, the checkout was refused, the customer corrects the country and orders again', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi();
    const signup = vi.spyOn(api, 'signup');
    const checkout = vi.spyOn(api, 'checkout').mockRejectedValueOnce(new ApiError(makeProblem('payment_provider_error', 502, 'Bad Gateway')));
    const { router } = renderApp('/order/1', api);
    await waitFor(async () => expect(await countryField()).toHaveValue('PL'));
    await toPaymentStep(user, 'second-try');
    await user.click(renewBox());
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    expect(await screen.findByTestId('problem-alert')).toBeInTheDocument();
    expect(signup).toHaveBeenCalledTimes(1);
    expect(api.getDb().account?.country).toBe('PL');
    // back on step 1 the account exists, and the country can still be corrected
    await act(async () => {
      await router.navigate('/order/1');
    });
    const select = await countryField();
    expect(select).toBeEnabled();
    await user.selectOptions(select, 'DE');
    await waitFor(() => expect(api.getDb().account?.country).toBe('DE'));
    await waitFor(() => expect(select).toBeEnabled());
    await next(user);
    await screen.findByRole('heading', { name: 'Create your account' });
    await next(user);
    await screen.findByRole('heading', { name: 'Set up your Nightscout' });
    await next(user);
    await screen.findByRole('heading', { name: 'No payment – card not needed' });
    if (renewBox().getAttribute('aria-checked') !== 'true') await user.click(renewBox());
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/provision\/ins_/));
    expect(signup).toHaveBeenCalledTimes(1); // the account exists: no second sign-up
    expect(checkout).toHaveBeenCalledTimes(2);
    expect(checkout.mock.calls[1]?.[0]).toMatchObject({ country: 'DE' });
    expect(api.getDb().account?.country).toBe('DE');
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
