import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

/*
 * Coming back from a dead one-time link: GET /v1/aaps/downloads/{token} answers a browser with 303 → {APP_URL}/aaps?download=expired.
 * /aaps is forwarded to /dashboard/aaps, the screen shows a role="alert" with a button for a new link; closing removes the parameter.
 */

const subOf = async (api: ReturnType<typeof makeApi>) => (await api.getMe()).subscription!.id;
const DONE = async () => {
  const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
  api.aapsDemo(await subOf(api), 'done');
  return api;
};

describe('/aaps?download=expired', () => {
  it('is forwarded to /dashboard/aaps?download=expired; other parameters are dropped, a plain /aaps goes to the screen', async () => {
    await setupI18n('en');
    const a = renderApp('/aaps?download=expired&x=1', await DONE());
    await waitFor(() => expect(a.router.state.location.pathname).toBe('/dashboard/aaps'));
    expect(a.router.state.location.search).toBe('?download=expired');
    a.unmount();
    const b = renderApp('/aaps?download=other', await DONE());
    await waitFor(() => expect(b.router.state.location.pathname).toBe('/dashboard/aaps'));
    expect(b.router.state.location.search).toBe('');
  });

  it.each([
    ['pl', 'Link do pobrania wygasł lub został już użyty — wygeneruj nowy', 'Wygeneruj nowy link'],
    ['en', 'The download link has expired or was already used — generate a new one', 'Generate a new link'],
    ['de', 'Der Download-Link ist abgelaufen oder wurde schon benutzt — erzeuge einen neuen', 'Neuen Link erzeugen'],
  ] as const)('%s: a role="alert" with the message and a button for a new link', async (lang, msg, btn) => {
    await setupI18n(lang);
    renderApp('/dashboard/aaps?download=expired', await DONE());
    const box = await screen.findByTestId('aaps-expired-notice');
    expect(box).toHaveAttribute('role', 'alert');
    expect(box).toHaveTextContent(msg);
    expect(await within(box).findByRole('button', { name: btn })).toBeEnabled();
  });

  it('"Generate a new link" asks for a link of the picked person\'s latest finished build, shows it and drops the parameter', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = await DONE();
    const sub = await subOf(api);
    const dl = vi.spyOn(api, 'aapsDownload');
    const r = renderApp('/dashboard/aaps?download=expired', api);
    await user.click(await screen.findByTestId('aaps-expired-new'));
    expect(await screen.findByTestId('aaps-link-url')).toHaveTextContent(/downloads\/[0-9a-f]{64}$/);
    expect(dl).toHaveBeenCalledTimes(1);
    expect(dl).toHaveBeenCalledWith((await api.getAaps(sub)).lastDone!.id, sub);
    expect(screen.queryByTestId('aaps-expired-notice')).not.toBeInTheDocument();
    expect(r.router.state.location.search).toBe('');
  });

  it('closing removes the parameter and keeps the rest of the address (the picked person)', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = await DONE();
    const sub = await subOf(api);
    const dl = vi.spyOn(api, 'aapsDownload');
    const r = renderApp(`/dashboard/aaps?i=${sub}&download=expired`, api);
    const box = await screen.findByTestId('aaps-expired-notice');
    await user.click(within(box).getByRole('button', { name: 'Close the message' }));
    expect(screen.queryByTestId('aaps-expired-notice')).not.toBeInTheDocument();
    expect(r.router.state.location.search).toBe(`?i=${sub}`);
    expect(dl).not.toHaveBeenCalled();
  });

  it('no finished file: the message stays, there is no "new link" button, only "Close"', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    api.aapsDemo(await subOf(api), 'empty');
    renderApp('/dashboard/aaps?download=expired', api);
    const box = await screen.findByTestId('aaps-expired-notice');
    await waitFor(() => expect(box).toHaveTextContent('There is no finished file to download right now'));
    expect(within(box).queryByTestId('aaps-expired-new')).not.toBeInTheDocument();
    expect(within(box).getByTestId('aaps-expired-close')).toBeInTheDocument();
  });

  it('without a session: sign-in first, then back to /dashboard/aaps?download=expired', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.session = null;
    });
    const r = renderApp('/aaps?download=expired', api);
    await waitFor(() => expect(r.router.state.location.pathname).toBe('/login'));
    expect(r.router.state.location.state).toMatchObject({ reason: 'expired', from: '/dashboard/aaps?download=expired' });
    await user.type(await screen.findByLabelText('E-mail'), 'krzysztof@example.com');
    await user.type(screen.getByLabelText('Password'), 'long-enough-pw');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    await waitFor(() => expect(r.router.state.location.pathname).toBe('/dashboard/aaps'));
    expect(r.router.state.location.search).toBe('?download=expired');
    expect(await screen.findByTestId('aaps-expired-notice')).toBeInTheDocument();
  });

  it('login ignores a `from` that is not an own /dashboard path', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const r = renderApp('/login', makeApi());
    await r.router.navigate('/login', { state: { reason: 'expired', from: '//evil.example/dashboard' }, replace: true });
    await user.type(await screen.findByLabelText('E-mail'), 'krzysztof@example.com');
    await user.type(screen.getByLabelText('Password'), 'long-enough-pw');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    await waitFor(() => expect(r.router.state.location.pathname).toBe('/dashboard'));
  });
});
