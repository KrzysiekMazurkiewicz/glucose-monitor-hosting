import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import type { AapsBuildDto, AapsStateDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { derivedView } from './AapsPage';

afterEach(() => vi.restoreAllMocks());

const subOf = async (api: ReturnType<typeof makeApi>) => (await api.getMe()).subscription!.id;

describe('Aplikacja AAPS (/dashboard/aaps)', () => {
  it('overview: installed → available version, last build, limits; the menu item is a real screen with BETA', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/aaps', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    const ov = await screen.findByTestId('aaps-overview');
    expect(within(ov).getByTestId('aaps-installed')).toHaveTextContent('3.4.2.5');
    expect(ov).toHaveTextContent('Dostępna');
    expect(ov).toHaveTextContent('3.4.2.6');
    expect(screen.getByTestId('aaps-last')).toHaveTextContent('Starsza');
    expect(screen.getByTestId('aaps-tiles')).toHaveTextContent('0 z 3 buildów');
    expect(screen.getByTestId('aaps-person')).toHaveTextContent('Aktualizacja');
    const link = within(screen.getByTestId('account-nav')).getByRole('link', { name: /^Aplikacja AAPS/ });
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(link).toHaveTextContent('BETA');
    // the demo bar exists only with the mock control (not in this http-like render)
    expect(screen.queryByTestId('aaps-demo')).not.toBeInTheDocument();
  });

  it('wizard: version → existing key → three consents → summary → queued; the build request carries the consents', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const create = vi.spyOn(api, 'createAapsBuild');
    renderApp('/dashboard/aaps', api);
    await user.click(await screen.findByTestId('aaps-start'));
    const wiz = await screen.findByTestId('aaps-wizard');
    // step 1: newest stable picked; Android 11 switches to the pinned 3.3.2.1 and can continue
    const phones = within(wiz).getByRole('radiogroup', { name: /Which Android/ });
    expect(within(wiz).getByRole('radio', { name: /3\.4\.2\.6/ })).toBeChecked();
    await user.click(within(phones).getByRole('radio', { name: 'Android 11' }));
    expect(within(wiz).getByRole('radio', { name: /3\.3\.2\.1/ })).toBeChecked();
    expect(within(wiz).getByTestId('aaps-next')).toBeEnabled();
    await user.click(within(phones).getByRole('radio', { name: 'Android 9–10' }));
    expect(within(wiz).getByRole('radio', { name: /3\.2\.0\.4/ })).toBeChecked();
    await user.click(within(phones).getByRole('radio', { name: 'Android 12 or newer' }));
    expect(within(wiz).getByRole('radio', { name: /3\.4\.2\.6/ })).toBeChecked();
    await user.click(within(wiz).getByRole('radio', { name: /3\.4\.2\.5/ }));
    expect(wiz).toHaveTextContent('Older version');
    await user.click(within(wiz).getByRole('radio', { name: /3\.4\.2\.6/ }));
    await user.click(within(wiz).getByTestId('aaps-next'));
    // step 2: built here → the existing key, marked as matching
    expect(within(wiz).getByRole('radio', { name: /Yes, built here in GlucareHub/ })).toBeChecked();
    expect(within(wiz).getByRole('radio', { name: /Klucz – kasia-cgm/ })).toBeChecked();
    expect(within(wiz).getByTestId('aaps-keys-q')).toHaveTextContent('Matches your answer');
    await user.click(within(wiz).getByTestId('aaps-next'));
    // step 3: all three consents
    expect(within(wiz).getByTestId('aaps-next')).toBeDisabled();
    expect(wiz).toHaveTextContent('Tick all 3 consents');
    for (const i of [0, 1, 2]) await user.click(within(wiz).getByTestId(`aaps-consent-${i}`));
    await user.click(within(wiz).getByTestId('aaps-next'));
    // step 4: summary
    const sum = within(wiz).getByTestId('aaps-summary');
    expect(sum).toHaveTextContent('3.4.2.6 · newest stable');
    expect(sum).toHaveTextContent('3 of 3 confirmed');
    await user.click(within(wiz).getByTestId('aaps-next'));
    expect(await screen.findByTestId('aaps-queue')).toHaveTextContent('Your order · AAPS 3.4.2.6');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ version: '3.4.2.6', variant: 'full', android: '12+', consents: { version: '2026-10', accepted: [true, true, true] }, notify: true }), expect.any(String));
    // cancel the order → back to the overview
    await user.click(screen.getByTestId('aaps-cancel'));
    expect(await screen.findByTestId('aaps-overview')).toBeInTheDocument();
  });

  it('first app: a new key needs a name and an 8+ character password and is created before the build', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    api.aapsDemo(await subOf(api), 'empty');
    const key = vi.spyOn(api, 'createAapsKey');
    renderApp('/dashboard/aaps', api);
    expect(await screen.findByTestId('aaps-empty')).toHaveTextContent('has no AAPS app yet');
    await user.click(screen.getByTestId('aaps-start'));
    const wiz = await screen.findByTestId('aaps-wizard');
    await user.click(within(wiz).getByTestId('aaps-next'));
    expect(within(wiz).getByRole('radio', { name: /No, this is the first installation/ })).toBeChecked();
    expect(within(wiz).getByRole('radio', { name: /Generate a new key/ })).toBeChecked();
    await user.type(within(wiz).getByTestId('aaps-key-pw'), 'short');
    expect(within(wiz).getByTestId('aaps-next')).toBeDisabled();
    await user.type(within(wiz).getByTestId('aaps-key-pw'), '-enough');
    await user.click(within(wiz).getByTestId('aaps-next'));
    for (const i of [0, 1, 2]) await user.click(within(wiz).getByTestId(`aaps-consent-${i}`));
    await user.click(within(wiz).getByTestId('aaps-next'));
    await user.click(within(wiz).getByTestId('aaps-next'));
    await screen.findByTestId('aaps-queue');
    expect(key).toHaveBeenCalledWith(expect.objectContaining({ name: 'Key – Kasia-cgm', password: 'short-enough' }));
  });

  it('building, done with SHA and a one-time link, error with logs and retry through the consents', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const sub = await subOf(api);
    api.aapsDemo(sub, 'building');
    const { unmount } = renderApp('/dashboard/aaps', api);
    const b = await screen.findByTestId('aaps-building');
    expect(b).toHaveTextContent('Building AAPS 3.4.2.6');
    expect(within(b).getByRole('progressbar')).toHaveAttribute('aria-valuenow');
    await user.click(within(b).getByRole('button', { name: 'Show logs' }));
    expect(within(b).getByTestId('aaps-logs')).toHaveTextContent('gradle');
    unmount();

    api.aapsDemo(sub, 'done');
    const dl = vi.spyOn(api, 'aapsDownload');
    const r2 = renderApp('/dashboard/aaps', api);
    expect(await screen.findByTestId('aaps-done')).toHaveTextContent('AAPS 3.4.2.6 for: Kasia-cgm is ready');
    expect(screen.getByTestId('aaps-sha')).toHaveTextContent(/^[0-9a-f]{64}$/);
    // the backend sends qrPng = null: a one-time link for the phone instead of a code
    await user.click(within(screen.getByTestId('aaps-qr')).getByRole('button', { name: 'Create a link for the phone' }));
    await waitFor(() => expect(dl).toHaveBeenCalled());
    expect(await screen.findByTestId('aaps-link-url')).toHaveTextContent(/\/v1\/aaps\/downloads\/[0-9a-f]{64}$/);
    expect(screen.getByTestId('aaps-link-left')).toHaveTextContent(/valid for 9:5\d more|valid for 10:00 more/);
    expect(screen.getByRole('link', { name: 'Open the link' })).toHaveAttribute('target', '_blank');
    expect(within(screen.getByTestId('aaps-qr')).queryByRole('img')).not.toBeInTheDocument();
    r2.unmount();

    api.aapsDemo(sub, 'error');
    renderApp('/dashboard/aaps', api);
    const err = await screen.findByTestId('aaps-error');
    expect(err).toHaveTextContent('zabrakło pamięci');
    expect(err).toHaveTextContent('did not use the daily limit');
    expect(screen.getByTestId('aaps-logs')).toHaveTextContent('OutOfMemoryError');
    await user.click(screen.getByTestId('aaps-retry'));
    // the retry reopens the wizard on the consents step (they must be ticked again)
    expect(within(await screen.findByTestId('aaps-wizard')).getByTestId('aaps-consents')).toBeInTheDocument();
  });

  it('history and keys & files: rows, encrypted key copy, deleting a file asks first', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const del = vi.spyOn(api, 'deleteAapsFile');
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    await user.click(screen.getByRole('button', { name: 'History' }));
    const rows = await screen.findAllByTestId('aaps-history-row');
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringMatching(/3\.4\.2\.5.*Ready/), expect.stringMatching(/3\.4\.2\.4.*Canceled/)]);
    await user.click(screen.getByTestId('aaps-back'));
    await user.click(await screen.findByRole('button', { name: 'Keys & files' }));
    expect(await screen.findAllByTestId('aaps-key-row')).toHaveLength(2);
    expect(screen.getAllByTestId('aaps-key-row')[0]).toHaveTextContent('in use');
    const file = screen.getByTestId('aaps-file-row');
    await user.click(within(file).getByRole('button', { name: 'Delete' }));
    const dlg = await screen.findByTestId('aaps-confirm');
    expect(dlg).toHaveTextContent('Delete the AAPS 3.4.2.5 file?');
    await user.click(within(dlg).getByTestId('aaps-confirm-yes'));
    await waitFor(() => expect(del).toHaveBeenCalled());
    expect(await screen.findByText('No saved files.')).toBeInTheDocument();
  });

  it('limit: starting a build shows the daily limit; not eligible: the gate links to People', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const sub = await subOf(api);
    api.aapsDemo(sub, 'limit');
    const r = renderApp('/dashboard/aaps', api);
    await user.click(await screen.findByTestId('aaps-start'));
    const lim = await screen.findByTestId('aaps-limit');
    expect(lim).toHaveTextContent('3/3');
    expect(screen.getByRole('button', { name: 'Build APK (tomorrow)' })).toBeDisabled();
    await expect(api.createAapsBuild({ subscriptionId: sub, version: '3.4.2.6', variant: 'full', android: '12+', keyId: 'x', consents: { version: '2026-10', accepted: [true, true, true] }, notify: false }, 'limit-test-key-1')).rejects.toMatchObject({ problem: { status: 409, code: 'aaps_limit_reached', limit: 3, resetsAt: expect.any(String) } });
    r.unmount();
    api.aapsDemo(sub, 'gate');
    renderApp('/dashboard/aaps', api);
    const gate = await screen.findByTestId('aaps-gate');
    expect(gate).toHaveTextContent('does not need AAPS');
    expect(gate).toHaveTextContent('Peny');
    expect(within(gate).getByRole('link', { name: 'Change the therapy' })).toHaveAttribute('href', '/dashboard/people');
  });
});

describe('derivedView', () => {
  const base = { eligible: true, active: null, last: null, lastDone: null, installed: null } as unknown as AapsStateDto;
  const b = (status: AapsBuildDto['status'], finishedAgoMs: number, id = status) => ({ id, status, finishedAt: new Date(Date.now() - finishedAgoMs).toISOString() }) as AapsBuildDto;
  const now = Date.now();
  it('gate, active builds, a fresh result, then the overview / empty', () => {
    expect(derivedView({ ...base, eligible: false }, now)).toBe('gate');
    expect(derivedView({ ...base, active: { status: 'queued' } as AapsBuildDto }, now)).toBe('queue');
    expect(derivedView({ ...base, active: { status: 'building' } as AapsBuildDto }, now)).toBe('building');
    const done = b('done', 60_000);
    expect(derivedView({ ...base, last: done, lastDone: done }, now)).toBe('done');
    const old = b('done', 3 * 86_400_000);
    expect(derivedView({ ...base, last: old, lastDone: old }, now)).toBe('overview');
    expect(derivedView({ ...base, last: b('error', 60_000), lastDone: old }, now)).toBe('error');
    expect(derivedView({ ...base, last: b('canceled', 60_000), lastDone: old }, now)).toBe('overview');
    expect(derivedView(base, now)).toBe('empty');
  });
});

/** a window that is closed right now whatever the time of the test run (UTC, opens in 3 h, 2 h long) */
function closedWindow() {
  const h = new Date().getUTCHours();
  const hh = (n: number) => `${String((h + n) % 24).padStart(2, '0')}:00`;
  return { enabled: true, start: hh(3), end: hh(5), timezone: 'UTC', days: [1, 2, 3, 4, 5, 6, 7] as number[], opens: hh(3) };
}

describe('Aplikacja AAPS – build window in the queue (read-only, GET /v1/me/aaps/builder)', () => {
  const win = closedWindow();
  const queueApi = async () => {
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.aapsWindow = { enabled: win.enabled, start: win.start, end: win.end, timezone: win.timezone, days: win.days };
    });
    const id = await subOf(api);
    api.aapsDemo(id, 'queue');
    return api;
  };

  it('PL: "Start o HH:MM" (time of next_window_start in the window zone) replaces "Start za ok. N min"; the note names the window', async () => {
    await setupI18n('pl');
    const api = await queueApi();
    renderApp('/dashboard/aaps', api);
    const q = await screen.findByTestId('aaps-queue');
    await waitFor(() => expect(within(q).getByTestId('aaps-queue-start')).toHaveTextContent(`Start o ${win.opens}`));
    expect(within(q).getByTestId('aaps-queue-window')).toHaveTextContent(`Budujemy tylko w oknie ${win.start}–${win.end} (UTC)`);
    expect(q).toHaveTextContent(`start o ${win.opens}`);
    expect(q).not.toHaveTextContent('Start za ok.');
  });

  it('EN / DE wording', async () => {
    await setupI18n('en');
    renderApp('/dashboard/aaps', await queueApi());
    await waitFor(() => expect(screen.getByTestId('aaps-queue-start')).toHaveTextContent(`Starts at ${win.opens}`));
    await setupI18n('de');
    renderApp('/dashboard/aaps', await queueApi());
    await waitFor(() => expect(screen.getAllByTestId('aaps-queue-start').at(-1)).toHaveTextContent(`Start um ${win.opens}`));
  });

  it('no window (builds around the clock) or a failing endpoint → the old "in N min" text', async () => {
    await setupI18n('en');
    const api = await queueApi();
    api.getDb().aapsWindow = { enabled: false, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] };
    const spy = vi.spyOn(api, 'getAapsBuilder');
    renderApp('/dashboard/aaps', api);
    const q = await screen.findByTestId('aaps-queue');
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(within(q).getByTestId('aaps-queue-start')).toHaveTextContent(/Starts in about \d+ min|Starts any moment/);
    expect(within(q).queryByTestId('aaps-queue-window')).not.toBeInTheDocument();
  });

  it('a failing builder endpoint does not break the queue', async () => {
    await setupI18n('en');
    const api = await queueApi();
    vi.spyOn(api, 'getAapsBuilder').mockRejectedValue(new Error('boom'));
    renderApp('/dashboard/aaps', api);
    const q = await screen.findByTestId('aaps-queue');
    expect(within(q).getByTestId('aaps-queue-start')).toHaveTextContent(/Starts in about \d+ min/);
  });
});
