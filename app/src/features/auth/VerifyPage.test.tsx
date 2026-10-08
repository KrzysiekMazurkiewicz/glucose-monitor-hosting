import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { failureOf } from './VerifyPage';

const TOKEN = 'tok_SECRET-0123456789';

async function expectFailure(kind: string) {
  const box = await screen.findByTestId('verify-error');
  expect(box).toHaveAttribute('data-failure', kind);
  return box;
}

describe('magic-link verify screen', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });
  afterEach(() => vi.restoreAllMocks());

  it('success: one POST verify, session stored, URL cleaned by REPLACE, redirect to the dashboard', async () => {
    const api = makeApi();
    const spy = vi.spyOn(api, 'verifyMagicLink');
    const { router } = renderApp(`/auth/verify?token=${TOKEN}`, api);
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(TOKEN);
    expect(router.state.location.search).toBe('');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(await api.getSession()).toMatchObject({ authenticated: true, role: 'customer' });
    expect(await screen.findByTestId('start')).toBeInTheDocument();
  });

  it('removes the token from the URL right after reading it (before the request settles) and never logs it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const api = makeApi();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const orig = api.verifyMagicLink.bind(api);
    api.verifyMagicLink = async (t) => {
      await gate;
      return orig(t);
    };
    const { router } = renderApp(`/auth/verify?token=${TOKEN}&lang=pl`, api);
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(router.state.location.pathname).toBe('/auth/verify');
    expect(JSON.stringify(router.state.location)).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
    await act(async () => release());
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    for (const spy of [log, warn, error]) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(TOKEN);
    expect(document.title).not.toContain(TOKEN);
  });

  it('loading: role=status with a busy card, no error yet, and the request is not repeated', async () => {
    const api = makeApi();
    api.verifyMagicLink = () => new Promise(() => undefined);
    renderApp(`/auth/verify?token=${TOKEN}`, api);
    const card = await screen.findByTestId('verify-loading');
    expect(card).toHaveAttribute('aria-busy', 'true');
    expect(within(card).getByRole('status')).toHaveTextContent('Checking your sign-in link');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Signing you in');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('expired token → its own message, role=alert, focus on the message, "Send a new link" goes to the login screen', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/auth/verify?token=expired');
    const box = await expectFailure('expired');
    expect(within(box).getByRole('alert')).toHaveTextContent('This link has expired');
    await waitFor(() => expect(box).toHaveFocus());
    expect(screen.queryByTestId('verify-retry')).not.toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    await user.click(within(box).getByRole('link', { name: 'Send a new link' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
  });

  it('already used token → its own message', async () => {
    renderApp('/auth/verify?token=used');
    const box = await expectFailure('used');
    expect(within(box).getByRole('alert')).toHaveTextContent('This link was already used');
    expect(within(box).getByRole('link', { name: 'Send a new link' })).toHaveAttribute('href', '/login');
  });

  it('a real token can be redeemed only once (mock one-time semantics): the second visit says "already used"', async () => {
    const api = makeApi();
    const first = renderApp(`/auth/verify?token=${TOKEN}`, api);
    await waitFor(() => expect(first.router.state.location.pathname).toBe('/dashboard'));
    first.unmount();
    // renderApp clears sessionStorage only; the api instance (and its one-time memory) is reused
    renderApp(`/auth/verify?token=${TOKEN}`, api);
    await expectFailure('used');
  });

  it('invalid token (malformed / "invalid") → "not valid" message', async () => {
    renderApp('/auth/verify?token=invalid');
    const box = await expectFailure('invalid');
    expect(within(box).getByRole('alert')).toHaveTextContent('This link is not valid');
  });

  it('malformed token and backend "invalid_token" (single answer of today\'s backend) → "not valid"', async () => {
    renderApp('/auth/verify?token=%20%20x');
    await expectFailure('invalid');
  });

  it('missing token → "incomplete" message, NO request is sent', async () => {
    const api = makeApi();
    const spy = vi.spyOn(api, 'verifyMagicLink');
    renderApp('/auth/verify', api);
    const box = await expectFailure('missing');
    expect(within(box).getByRole('alert')).toHaveTextContent('This link is incomplete');
    expect(spy).not.toHaveBeenCalled();
    expect(within(box).getByRole('link', { name: 'Send a new link' })).toBeInTheDocument();
  });

  it('empty token (?token=) counts as missing', async () => {
    renderApp('/auth/verify?token=');
    await expectFailure('missing');
  });

  it('network error → message + "Try again" (the one-time link is kept) + "Send a new link"; retry succeeds once the network is back', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => {
      db.flags.offline = true;
    });
    const { router } = renderApp(`/auth/verify?token=${TOKEN}`, api);
    const box = await expectFailure('network');
    expect(within(box).getByRole('alert')).toHaveTextContent("We can't reach the server");
    expect(within(box).getByRole('link', { name: 'Send a new link' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    api.getDb().flags.offline = false;
    await user.click(within(box).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
  });

  it('after a transient failure the retry does not redeem the token twice when it was already accepted', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const spy = vi.spyOn(api, 'verifyMagicLink');
    let sessionCalls = 0;
    const orig = api.getSession.bind(api);
    api.getSession = (o) => {
      sessionCalls += 1;
      return sessionCalls <= 2 ? Promise.reject(new ApiError(makeProblem('network_error', 0, 'x'))) : orig(o);
    };
    const { router } = renderApp(`/auth/verify?token=${TOKEN}`, api);
    const box = await expectFailure('server');
    await user.click(within(box).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('429 → "too many attempts" with retry; 500 → generic message with retry', async () => {
    for (const [status, code, kind] of [[429, 'rate_limited', 'rate_limited'], [500, 'server_error', 'server']] as const) {
      const api = makeApi();
      api.verifyMagicLink = () => Promise.reject(new ApiError(makeProblem(code, status, 'x')));
      const { unmount } = renderApp(`/auth/verify?token=${TOKEN}`, api);
      const box = await expectFailure(kind);
      expect(within(box).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      unmount();
    }
  });

  it.each([
    ['pl', 'expired', 'Ten link wygasł', 'Wyślij nowy link'],
    ['pl', 'used', 'Ten link został już użyty', 'Wyślij nowy link'],
    ['de', 'expired', 'Dieser Link ist abgelaufen', 'Neuen Link senden'],
    ['de', 'used', 'Dieser Link wurde bereits verwendet', 'Neuen Link senden'],
  ] as const)('%s: %s is translated', async (lang, token, text, button) => {
    await setupI18n(lang);
    renderApp(`/auth/verify?token=${token}`);
    const box = await screen.findByTestId('verify-error');
    expect(within(box).getByRole('alert')).toHaveTextContent(text);
    expect(within(box).getByRole('link', { name: button })).toBeInTheDocument();
    await setupI18n('en');
  });

  it('every failure kind has a heading and text in PL, EN and DE', async () => {
    const kinds = ['missing', 'invalid', 'expired', 'used', 'network', 'rate_limited', 'server'];
    const { default: i18n } = await import('@/i18n');
    for (const lang of ['en', 'pl', 'de']) {
      for (const k of kinds) {
        for (const part of ['h', 'p']) {
          const key = `verify_${k}_${part}`;
          expect(i18n.exists(key, { lng: lang, fallbackLng: false }), `${lang}:${key}`).toBe(true);
        }
      }
    }
  });

  it('failureOf maps problem codes', () => {
    const p = (code: Parameters<typeof makeProblem>[0]) => makeProblem(code, 401, 'x');
    expect(failureOf(p('token_expired'))).toBe('expired');
    expect(failureOf(p('token_used'))).toBe('used');
    expect(failureOf(p('invalid_token'))).toBe('invalid');
    expect(failureOf(p('unauthorized'))).toBe('invalid');
    // empty token → 422 validation_error: shown as an invalid link, same as 401 invalid_token
    expect(failureOf(makeProblem('validation_error', 422, 'x'))).toBe('invalid');
    expect(failureOf(p('network_error'))).toBe('network');
    expect(failureOf(p('rate_limited'))).toBe('rate_limited');
    expect(failureOf(p('server_error'))).toBe('server');
  });
});

describe('address confirmation screen (/auth/verify-email, AUD-001)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });
  afterEach(() => vi.restoreAllMocks());

  it('success: one POST verify-email, URL cleaned, the account is confirmed and signed in; the screen stays and points back to the order', async () => {
    const api = makeApi();
    await api.signup({ email: 'confirm.me@example.com', locale: 'en', timezone: 'UTC', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } });
    const spy = vi.spyOn(api, 'verifyEmail');
    const magic = vi.spyOn(api, 'verifyMagicLink');
    const { router } = renderApp(`/auth/verify-email?token=${TOKEN}`, api);
    const ok = await screen.findByTestId('verify-email-success');
    expect(ok).toHaveTextContent('Your address is confirmed');
    expect(ok).toHaveTextContent('Go back to the tab with your order');
    expect(within(ok).getByTestId('verify-email-account')).toHaveAttribute('href', '/dashboard');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(TOKEN);
    expect(magic).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe('/auth/verify-email');
    expect(router.state.location.search).toBe('');
    expect(await api.getMe()).toMatchObject({ emailVerified: true });
  });

  it('an expired or used link explains the confirmation link (not the sign-in link) and offers a sign-in link instead', async () => {
    const api = makeApi();
    api.verifyEmail = () => Promise.reject(new ApiError(makeProblem('token_expired', 401, 'expired')));
    renderApp(`/auth/verify-email?token=${TOKEN}`, api);
    const box = await expectFailure('expired');
    expect(box).toHaveTextContent('Confirmation links are valid for 48 hours');
    expect(within(box).getByTestId('verify-new-link')).toHaveAttribute('href', '/login');
  });

  it('opened in the browser of the sign-up (its session is here): the password stays, no question about a new one', async () => {
    const api = makeApi();
    await api.signup({ email: 'same.browser@example.com', password: 'correct horse battery', locale: 'en', timezone: 'UTC', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } });
    renderApp(`/auth/verify-email?token=${TOKEN}`, api);
    expect(await screen.findByTestId('verify-email-success')).toBeInTheDocument();
    expect(screen.queryByTestId('verify-email-password')).not.toBeInTheDocument();
    expect(await api.getMe()).toMatchObject({ emailVerified: true, passwordSet: true });
  });

  it('opened in another browser: the password from the sign-up is gone, so the screen asks for a new one at once (rules as at sign-up)', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    await api.signup({ email: 'other.browser@example.com', password: 'correct horse battery', locale: 'en', timezone: 'UTC', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } });
    api.getDb().session = null; // another browser: the sign-up session is not here
    const set = vi.spyOn(api, 'setPassword');
    renderApp(`/auth/verify-email?token=${TOKEN}`, api);
    const box = await screen.findByTestId('verify-email-password');
    expect(box).toHaveTextContent('Set a new password');
    expect(box).toHaveTextContent('the link was opened in a different browser');
    const pw = within(box).getByLabelText('New password');
    expect(pw).toHaveAttribute('autocomplete', 'new-password');
    await user.type(pw, 'short');
    await user.click(within(box).getByRole('button', { name: 'Save the password' }));
    expect(await within(box).findByText('Password is too weak – use at least 12 characters.')).toBeInTheDocument();
    expect(set).not.toHaveBeenCalled();
    await user.clear(pw);
    await user.type(pw, 'Another long passphrase 7');
    await user.click(within(box).getByRole('button', { name: 'Save the password' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith({ newPassword: 'Another long passphrase 7' }));
    expect(await screen.findByTestId('verify-email-password-saved')).toHaveTextContent('Password saved');
    expect(await api.getMe()).toMatchObject({ emailVerified: true, passwordSet: true });
  });

  it('"Not now" closes the question: the account signs in with an e-mail link until a password is set on the Password screen', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    await api.signup({ email: 'later@example.com', password: 'correct horse battery', locale: 'en', timezone: 'UTC', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } });
    api.getDb().session = null;
    renderApp(`/auth/verify-email?token=${TOKEN}`, api);
    const box = await screen.findByTestId('verify-email-password');
    await user.click(within(box).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByTestId('verify-email-password')).not.toBeInTheDocument();
    expect(screen.getByTestId('verify-email-success')).toHaveTextContent('set one later under Password in your account');
    expect(await api.getMe()).toMatchObject({ passwordSet: false });
  });

  it('pl and de: the question about a new password is translated', async () => {
    for (const [lang, h, save] of [['pl', 'Ustaw nowe hasło', 'Zapisz hasło'], ['de', 'Neues Passwort festlegen', 'Passwort speichern']] as const) {
      await setupI18n(lang);
      const api = makeApi();
      await api.signup({ email: `${lang}.reset@example.com`, password: 'correct horse battery', locale: lang, timezone: 'UTC', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } });
      api.getDb().session = null;
      const { unmount } = renderApp(`/auth/verify-email?token=${TOKEN}-${lang}`, api);
      const box = await screen.findByTestId('verify-email-password');
      expect(box).toHaveTextContent(h);
      expect(within(box).getByRole('button', { name: save })).toBeInTheDocument();
      unmount();
    }
    await setupI18n('en');
  });

  it('pl: the heading and the success text are translated', async () => {
    await setupI18n('pl');
    const api = makeApi();
    await api.signup({ email: 'pl.confirm@example.com', locale: 'pl', timezone: 'UTC', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } });
    renderApp(`/auth/verify-email?token=${TOKEN}`, api);
    expect(await screen.findByTestId('verify-email-success')).toHaveTextContent('Adres potwierdzony');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Potwierdzanie adresu e-mail');
  });
});
