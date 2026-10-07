import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { redirect } from '@/lib/redirect';
import { confirmEmailInWizard, makeApi, renderApp, setupI18n } from '@/test/render';

/**
 * Stale wizard session: the draft (sessionStorage) says `accountCreated` (= signedUp) but the session cookie is gone / the account was deleted.
 * Before the fix the wizard skipped POST /v1/signup, POST /v1/checkout answered 401 and the customer saw "This sign-in link is not valid…".
 */

const SECRET = 'correct-horse-battery';
const EMAIL = 'stale.user@example.com';
const LANGS = ['en', 'pl', 'de'] as const;
type Lang = (typeof LANGS)[number];

/** the session-lost banner (role=alert) per language: what it says … */
const SESSION_RE: Record<Lang, RegExp> = {
  en: /Your session has expired/,
  pl: /Sesja wygasła/,
  de: /Ihre Sitzung ist abgelaufen/,
};
/** … and what it must NOT say (the magic-link wording) */
const LINK_RE: Record<Lang, RegExp> = {
  en: /sign-in link|not valid|already used/i,
  pl: /link do logowania|nieprawidłowy|został już użyty/i,
  de: /Anmelde-Link|ungültig|bereits verwendet/i,
};

function seedDraft(lang: Lang) {
  window.sessionStorage.setItem(
    'gh-wizard-v2',
    JSON.stringify({
      plan: 'trial',
      country: 'PL', // a draft that passed step 1 carries the country; without it the payment step sends the customer back there
      email: EMAIL,
      authMode: 'password',
      consents: { terms: true, health: true, adult: true, marketing: false },
      subdomain: 'stale-sess',
      nsLang: lang,
      accountCreated: EMAIL,
    }),
  );
}

const draftOf = () => JSON.parse(window.sessionStorage.getItem('gh-wizard-v2') ?? '{}') as { accountCreated: string | null; email: string };

/** a mock backend that still knows the account (so a re-signup is accepted); `session` = whether the cookie is alive */
function apiWith(session: boolean) {
  return makeApi((db) => {
    db.account = { id: 'acc_stale', email: EMAIL, locale: 'en', timezone: 'UTC', createdAt: new Date().toISOString() };
    db.session = session ? { email: EMAIL, role: 'customer' } : null;
  });
}

function expectSessionBanner(lang: Lang) {
  const banner = screen.getByTestId('wizard-session-lost');
  expect(banner).toHaveAttribute('role', 'alert');
  expect(banner).toHaveTextContent(SESSION_RE[lang]);
  expect(banner).not.toHaveTextContent(LINK_RE[lang]);
  return banner;
}

beforeEach(async () => {
  await setupI18n('en');
});

describe.each(LANGS)('stale wizard session [%s]', (lang) => {
  beforeEach(async () => {
    await setupI18n(lang);
  });

  it('1. signedUp draft + GET /v1/me 401 at the wizard start → back to step 2 (signup), banner role=alert with focus, no error on the payment step, no checkout', async () => {
    seedDraft(lang);
    const api = apiWith(false);
    const me = vi.spyOn(api, 'getMe');
    const checkout = vi.spyOn(api, 'checkout');
    const { router } = renderApp('/order/3', api, true);
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/2'));
    expect(me).toHaveBeenCalled();
    const banner = await screen.findByTestId('wizard-session-lost');
    expectSessionBanner(lang);
    await waitFor(() => expect(banner).toHaveFocus());
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
    expect(checkout).not.toHaveBeenCalled();
    // the sign-up is forgotten in the draft
    await waitFor(() => expect(draftOf().accountCreated).toBeNull());
    // and the password is needed again
    expect((document.getElementById('f-pw') as HTMLInputElement).value).toBe('');
  });

  it('1b. valid session (GET /v1/me 200): the draft is trusted – the wizard stays on step 3 and the banner never shows', async () => {
    seedDraft(lang);
    const api = apiWith(true);
    const me = vi.spyOn(api, 'getMe');
    const { router } = renderApp('/order/3', api, true);
    await waitFor(() => expect(me).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    expect(router.state.location.pathname).toBe('/order/3');
    expect(screen.queryByTestId('wizard-session-lost')).not.toBeInTheDocument();
    expect(draftOf().accountCreated).toBe(EMAIL);
  });

  it('1c. GET /v1/me fails with a network error: that says nothing about the session – the draft stays', async () => {
    seedDraft(lang);
    const api = apiWith(true);
    api.getMe = () => Promise.reject(new TypeError('Failed to fetch'));
    const { router } = renderApp('/order/3', api, true);
    await new Promise((r) => setTimeout(r, 30));
    expect(router.state.location.pathname).toBe('/order/3');
    expect(draftOf().accountCreated).toBe(EMAIL);
  });

  it.each([
    ['invalid_token', 'cookie session gone / account deleted'],
    ['unauthorized', 'no credentials at all'],
  ] as const)('2. 401 %s from POST /v1/checkout (%s) clears signedUp, forces a new signup on step 2 and shows the session text, not the link text', async (code, _why) => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    seedDraft(lang);
    const api = apiWith(true);
    const { router } = renderApp('/order/3', api, true);
    // secrets are memory-only: after the "reload" the API_SECRET is typed again
    await user.type(await screen.findByLabelText('API_SECRET'), SECRET);
    await user.click(screen.getByRole('button', { name: /^(continue|dalej|weiter)/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/4'));
    await waitFor(() => expect(screen.getByTestId('due-today')).toHaveTextContent(/^\D*0\D*$/));
    // the session dies between the check on entering step 4 and the click on "pay"
    if (code === 'invalid_token') api.getDb().session = null;
    else api.checkout = () => Promise.reject(new ApiError(makeProblem('unauthorized', 401, 'Unauthorized')));
    await user.click(document.getElementById('c-renew')!);
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/2'));
    const banner = await screen.findByTestId('wizard-session-lost');
    expectSessionBanner(lang);
    await waitFor(() => expect(banner).toHaveFocus());
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
    expect(draftOf().accountCreated).toBeNull();
    expect(api.getDb().counters.checkouts).toBe(0);
  });

  it('2b. after the forced re-signup the order goes through: POST /v1/signup is called again, then checkout', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    seedDraft(lang);
    const api = apiWith(false);
    const { router } = renderApp('/order/3', api, true);
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/2'));
    await screen.findByTestId('wizard-session-lost');
    await user.type(document.getElementById('f-pw')!, SECRET);
    await user.click(screen.getByRole('button', { name: /^(continue|dalej|weiter)/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/3'));
    expect(screen.queryByTestId('wizard-session-lost')).not.toBeInTheDocument();
    await user.type(await screen.findByLabelText('API_SECRET'), SECRET);
    await user.click(screen.getByRole('button', { name: /^(continue|dalej|weiter)/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/4'));
    await waitFor(() => expect(screen.getByTestId('due-today')).toHaveTextContent(/^\D*0\D*$/));
    await user.click(document.getElementById('c-renew')!);
    await user.click(screen.getByTestId('pay-submit'));
    await confirmEmailInWizard(user, api);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/provision\/ins_/));
    expect(api.getDb().counters.signups).toBe(1);
    expect(draftOf().accountCreated).toBe(EMAIL);
  });

  it('3. the generic problem_invalid_token text is about the session, not a sign-in link (the link wording lives in the verify_* screens only)', async () => {
    const { default: i18n } = await import('@/i18n');
    const msg = i18n.t('problem_invalid_token');
    expect(msg).toMatch({ en: /session/i, pl: /sesja/i, de: /Sitzung/ }[lang]);
    expect(msg).not.toMatch(/link/i);
    // … while the real magic-link screen keeps its link wording
    expect(i18n.t('verify_invalid_h')).toMatch(/link/i);
    expect(i18n.t('verify_invalid_p')).toMatch(/link/i);
  });
});
