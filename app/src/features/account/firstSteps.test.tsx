import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyAlerts } from '@/api/mock/alerts';
import type { Db } from '@/api/mock/db';
import { emptyOnboarding } from '@/api/mock/onboarding';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Start › Pierwsze kroki: the list is computed by the server from real data; optional steps can be skipped, the list hidden and brought back */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const DAY = 86_400_000;
const alarmOff = (db: Db) => {
  db.alerts = { ...emptyAlerts(), rules: { [db.subscription!.id]: { no_data: { enabled: false, threshold: 20, telegram: true, email: true } } } };
};
const state = (key: string) => screen.getByTestId(`first-step-${key}`).getAttribute('data-state');
const pill = () => screen.queryAllByTestId('first-steps-card');
const dataSource = (status: 'pending' | 'ok' | 'error') => ({ kind: 'uploader' as const, region: null, username: null, hasPassword: false, status, errorCode: null, errorRegion: null, checkedAt: null, changedAt: new Date().toISOString() });

describe('Pierwsze kroki (/dashboard/steps)', () => {
  it('lists the five steps from the real state, counts only finished ones and has no "soon" step any more', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    const update = vi.spyOn(api, 'updateOnboarding');
    renderApp('/dashboard/steps', api);
    const list = await screen.findByTestId('first-steps');
    for (const key of ['person', 'source', 'no_data_alarm', 'second_caregiver', 'app']) expect(within(list).getByTestId(`first-step-${key}`)).toBeInTheDocument();
    expect(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app'].map(state)).toEqual(['done', 'done', 'done', 'todo', 'todo']);
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('3 z 5 gotowe');
    const bar = screen.getByRole('progressbar', { name: 'Postęp pierwszych kroków' });
    expect(bar).toHaveAttribute('aria-valuenow', '3');
    expect(bar).toHaveAttribute('aria-valuemax', '5');
    // nothing is "coming soon" inside the list, and the old banner is gone
    expect(within(list).queryByText(/wkrótce/i)).not.toBeInTheDocument();
    expect(list.querySelector('[data-soon]')).toBeNull();
    // the menu pill reads the same server state
    expect(pill()[0]).toHaveTextContent('3 z 5');
    // a normal browser tab is not the installed app: nothing is reported
    expect(update).not.toHaveBeenCalled();
    // the optional steps say so
    expect(screen.getByTestId('first-step-app')).toHaveTextContent('Opcjonalny');
    expect(screen.getByTestId('first-step-person')).toHaveTextContent('Kasia-cgm'); // the person's name, not a number
  });

  it('the source step waits for the first reading (a saved source alone is not enough) and sends the owner to that person', async () => {
    await setupI18n('pl');
    const open = async (prepare: (db: Db) => void) => {
      const api = makeApi((db) => { seedCustomer(db); db.instance!.state = 'stopped'; prepare(db); });
      const view = renderApp('/dashboard/steps', api);
      await screen.findByTestId('first-steps');
      return { api, view };
    };
    let r = await open(() => undefined);
    expect(state('source')).toBe('todo');
    expect(screen.getByTestId('first-step-source')).toHaveTextContent('Libre, Dexcom lub AAPS');
    const sub = r.api.getDb().subscription!.id;
    expect(screen.getByTestId('first-step-source-cta')).toHaveAttribute('href', `/dashboard/sources?i=${sub}`);
    expect(screen.getByTestId('first-step-source-cta')).toHaveTextContent('Połącz');
    r.view.unmount();

    r = await open((db) => { db.dataSources = { [db.subscription!.id]: dataSource('pending') }; });
    expect(state('source')).toBe('todo');
    expect(screen.getByTestId('first-step-source')).toHaveTextContent('Czekamy na pierwszy odczyt');
    expect(screen.getByTestId('first-step-source-cta')).toHaveTextContent('Sprawdź');
    r.view.unmount();

    await open((db) => { db.dataSources = { [db.subscription!.id]: dataSource('error') }; });
    expect(screen.getByTestId('first-step-source')).toHaveTextContent('Źródło zgłasza błąd');
    expect(screen.getByTestId('first-step-source-cta')).toHaveTextContent('Napraw');
  });

  it('with two people a step is done only when everyone has it ("x z y osób") and the button leads to the first person who lacks it', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'onb-two-0001');
    // the new person is still being set up: once the instance is up, stop it, so that no reading arrives for this person
    await waitFor(async () => {
      await api.getMe(); // the mock settles the set-up steps lazily, on API calls
      expect(api.getDb().instance?.state).toBe('online');
    });
    api.getDb().instance!.state = 'stopped';
    renderApp('/dashboard/steps', api);
    await screen.findByTestId('first-steps');
    const second = api.getDb().subscription!.id;
    expect(state('source')).toBe('todo');
    expect(screen.getByTestId('first-step-source')).toHaveTextContent('1 z 2 osób ma już odczyty. Brakuje: Second-kid.');
    expect(screen.getByTestId('first-step-source-cta')).toHaveAttribute('href', `/dashboard/sources?i=${second}`);
    expect(screen.getByTestId('first-step-source-cta')).toHaveAccessibleName('Połącz: Second-kid');
  });

  it('turns the "no data" alarm on with one click, keeps the person\'s threshold and says where to change it', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => { seedCustomer(db); alarmOff(db); });
    const enable = vi.spyOn(api, 'enableNoDataAlarm');
    renderApp('/dashboard/steps', api);
    const row = await screen.findByTestId('first-step-no_data_alarm');
    expect(row).toHaveAttribute('data-state', 'todo');
    expect(row).toHaveTextContent('Zadziała po 20 min bez odczytu');
    await user.click(within(row).getByTestId('first-step-alarm-on'));
    await waitFor(() => expect(screen.getByTestId('first-step-no_data_alarm')).toHaveAttribute('data-state', 'done'));
    expect(enable).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('first-step-no_data_alarm')).toHaveTextContent('przyjdzie e-mailem');
    expect(screen.getByTestId('first-step-no_data_alarm')).toHaveTextContent('Push, SMS albo Telegram dodasz w Powiadomieniach');
    expect(await screen.findByTestId('toast')).toHaveTextContent('Alarm „brak danych” włączony');
    // really changed in the (mock) backend, not only on the screen
    const rule = (await api.getAlerts()).items[0]!.rules.find((x) => x.rule === 'no_data')!;
    expect(rule).toMatchObject({ enabled: true, email: true, telegram: true, threshold: 20 });
    expect(screen.queryByTestId('first-step-alarm-on')).not.toBeInTheDocument(); // no second click possible
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('3 z 5 gotowe');
  });

  it('skips and restores the optional steps; a skipped step does not count, and skipping both finishes the list with a one-off "all done" message', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-step-skip-app'));
    await waitFor(() => expect(state('app')).toBe('skipped'));
    expect(screen.getByTestId('first-step-app')).toHaveTextContent('Pominięty');
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('3 z 5 gotowe');
    expect(screen.queryByTestId('first-steps-allset')).not.toBeInTheDocument();
    // person, source and alarm are required: no "skip" for them
    for (const key of ['person', 'source', 'no_data_alarm']) expect(screen.queryByTestId(`first-step-skip-${key}`)).not.toBeInTheDocument();

    await user.click(screen.getByTestId('first-step-skip-second_caregiver'));
    const allSet = await screen.findByTestId('first-steps-allset');
    expect(allSet).toHaveTextContent('Wszystko gotowe');
    expect(allSet).toHaveTextContent(/Ta lista zniknie z menu/);
    expect(pill()[0]).toHaveTextContent('Gotowe');
    await user.click(screen.getByTestId('first-steps-allset-ok'));
    await waitFor(() => expect(screen.queryByTestId('first-steps-allset')).not.toBeInTheDocument());
    expect((await api.getOnboarding()).doneSeenAt).not.toBeNull(); // saved on the account: it does not come back on another device

    await user.click(screen.getByTestId('first-step-restore-app'));
    await waitFor(() => expect(state('app')).toBe('todo'));
    expect(screen.queryByTestId('first-steps-allset')).not.toBeInTheDocument();
  });

  it('hides the list from the menu (kept on the account), shows the way back, and the link brings it back', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-steps-hide'));
    await waitFor(() => expect(pill()).toHaveLength(0));
    expect(await screen.findByTestId('toast')).toHaveTextContent('Pokaż pierwsze kroki');
    expect(screen.getByTestId('first-steps-hidden')).toBeInTheDocument();
    expect(screen.getByTestId('first-steps')).toBeInTheDocument(); // the page still works
    expect(screen.queryByTestId('first-steps-hide')).not.toBeInTheDocument();
    expect((await api.getOnboarding()).visible).toBe(false);

    await user.click(screen.getAllByTestId('first-steps-show-nav')[0]!);
    await waitFor(() => expect(pill().length).toBeGreaterThan(0));
    expect(screen.queryByTestId('first-steps-hidden')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('first-steps-show-nav')).toHaveLength(0);
    expect((await api.getOnboarding()).visible).toBe(true);
  });

  it('can be folded without losing the progress', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/steps', makeApi((db) => seedCustomer(db)));
    const toggle = await screen.findByTestId('first-steps-collapse');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('first-steps-list')).not.toBeVisible();
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('3 z 5 gotowe');
    await user.click(toggle);
    expect(screen.getByTestId('first-steps-list')).toBeVisible();
    expect(screen.getByRole('list', { name: 'Kroki' })).toBeInTheDocument();
    window.localStorage.removeItem('gh-first-steps-collapsed');
  });

  it('the pill leaves the menu 3 days after "all done" and a link takes its place', async () => {
    await setupI18n('pl');
    const done = (ago: number) => (db: Db) => {
      seedCustomer(db);
      db.onboarding = { ...emptyOnboarding(), skipped: ['app', 'second_caregiver'], completedAt: new Date(Date.now() - ago).toISOString() };
    };
    const open = renderApp('/dashboard', makeApi(done(3 * DAY - 60_000)));
    await screen.findByTestId('start');
    await waitFor(() => expect(pill()[0]).toHaveTextContent('Gotowe')); // the pill first shows only its title, until the server answers
    open.unmount();

    renderApp('/dashboard', makeApi(done(3 * DAY + 60_000)));
    await screen.findByTestId('start');
    await waitFor(() => expect(screen.getAllByTestId('first-steps-show-nav').length).toBeGreaterThan(0));
    expect(pill()).toHaveLength(0);
  });

  it('the Start screen offers "Pokaż pierwsze kroki" while the list is hidden, and the link restores it and opens it', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => { seedCustomer(db); db.onboarding = { ...emptyOnboarding(), dismissedAt: new Date().toISOString() }; });
    const { router } = renderApp('/dashboard', api);
    const link = await screen.findByTestId('first-steps-show-inline');
    expect(pill()).toHaveLength(0);
    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard/steps'));
    expect((await api.getOnboarding()).visible).toBe(true);
    await waitFor(() => expect(pill().length).toBeGreaterThan(0));
  });

  it('a step whose screen is not in the plan is hidden, not locked; the no-data alarm and the second caregiver do not depend on the plan; without a Telegram bot the second-caregiver step stays (SMS / e-mail recipients, P15)', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => { seedCustomer(db); db.subscription!.entitlements = [{ key: 'screen_today', source: 'plan' }]; });
    const view = renderApp('/dashboard/steps', api);
    await screen.findByTestId('first-steps');
    // CONTRACT CHANGE (decyzja właściciela 5.10.2026): wcześniej bez ekranu Powiadomienia znikały też alarm i drugi opiekun; teraz znika tylko krok „źródło”
    expect(['person', 'no_data_alarm', 'second_caregiver', 'app'].map(state)).toEqual(['done', 'done', 'todo', 'todo']);
    expect(screen.queryByTestId('first-step-source')).not.toBeInTheDocument();
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('2 z 4 gotowe');
    view.unmount();

    renderApp('/dashboard/steps', makeApi((db) => { seedCustomer(db); db.alerts = { ...emptyAlerts(), telegram: false }; }));
    await screen.findByTestId('first-steps');
    // no bot: no Telegram invite, but the step is there – a recipient is added by SMS or e-mail in Notifications
    const caregiver = screen.getByTestId('first-step-second_caregiver');
    expect(within(caregiver).queryByTestId('first-step-invite')).not.toBeInTheDocument();
    expect(within(caregiver).getByTestId('first-step-add-recipient')).toHaveAttribute('href', '/dashboard/alerts');
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('3 z 5 gotowe');
  });

  it('a failed load shows the problem with a retry that brings the list back', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    vi.spyOn(api, 'getOnboarding').mockRejectedValueOnce(new Error('boom'));
    renderApp('/dashboard/steps', api);
    expect(await screen.findByTestId('problem-alert')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: /spróbuj ponownie|ponów/i })[0]!);
    expect(await screen.findByTestId('first-steps')).toBeInTheDocument();
  });

  it('is available in English and German', async () => {
    for (const [lang, title, person] of [['en', 'First steps', 'Add a person'], ['de', 'Erste Schritte', 'Person hinzufügen']] as const) {
      await setupI18n(lang);
      const { unmount } = renderApp('/dashboard/steps', makeApi((db) => seedCustomer(db)));
      await screen.findByTestId('first-steps');
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(title);
      expect(screen.getByTestId('first-step-person')).toHaveTextContent(person);
      expect(screen.getByTestId('first-step-app')).toHaveTextContent(lang === 'en' ? 'Install the app on your phone' : 'App auf dem Handy installieren');
      unmount();
    }
  });
});

describe('drugi opiekun: zaproszenie na istniejącym mechanizmie odbiorców', () => {
  it('creates one Telegram invite with a QR code and a link, then notices the person who joined', async () => {
    await setupI18n('pl');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const api = makeApi((db) => seedCustomer(db));
    const create = vi.spyOn(api, 'createTelegramLink');
    renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-step-invite'));
    expect(await screen.findByTestId('first-steps-invite-qr')).toBeInTheDocument();
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('first-steps-invite-open')).toHaveAttribute('href', expect.stringMatching(/^https:\/\/t\.me\//));
    expect(screen.getByTestId('first-step-second_caregiver')).toHaveTextContent('Odbiorcy alarmów: 0 z 2');
    // the demo recipient presses Start 6 s after the invite; the list asks every 4 s
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await screen.findByTestId('first-steps-invite-joined')).toBeInTheDocument();
    expect(screen.getByTestId('first-step-second_caregiver')).toHaveTextContent('Odbiorcy alarmów: 1 z 2');
    expect(state('second_caregiver')).toBe('todo'); // one recipient is not two
    await user.click(screen.getByTestId('first-steps-invite-close'));
    expect(screen.queryByTestId('first-steps-invite')).not.toBeInTheDocument();
  });
});

describe('aplikacja: instrukcja, kod QR i wykrycie trybu standalone', () => {
  it('shows the iPhone and Android instructions and a QR code that opens the app; the step ticks itself, nothing to confirm', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/steps', makeApi((db) => seedCustomer(db)));
    await user.click(await screen.findByTestId('first-step-install'));
    const dialog = await screen.findByTestId('first-steps-install');
    expect(within(dialog).getByTestId('first-steps-install-qr')).toBeInTheDocument();
    expect(within(dialog).getByTestId('first-steps-install-url')).toHaveTextContent(`${window.location.origin}/dashboard`);
    expect(within(dialog).getByTestId('first-steps-install-android')).toHaveTextContent('Zainstaluj aplikację');
    expect(within(dialog).queryByTestId('first-steps-install-now')).not.toBeInTheDocument(); // this browser offered no install
    await user.click(within(dialog).getByTestId('first-steps-install-tab-ios'));
    expect(within(dialog).getByRole('tab', { name: 'iPhone' })).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByTestId('first-steps-install-ios')).toHaveTextContent('Do ekranu początkowego');
    expect(within(dialog).getByTestId('first-steps-install-ios')).toHaveTextContent('Safari');
    expect(dialog).toHaveTextContent('Krok zaznaczy się sam');
    expect(state('app')).toBe('todo');
  });

  it('offers a one-tap install where the browser provides it', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/steps', makeApi((db) => seedCustomer(db)));
    await screen.findByTestId('first-steps');
    const prompt = vi.fn(async () => undefined);
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' as const }) }));
    await user.click(screen.getByTestId('first-step-install'));
    await user.click(await screen.findByTestId('first-steps-install-now'));
    expect(prompt).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('first-steps-install-now')).not.toBeInTheDocument());
  });

  it('reports the installed (standalone) mode once, from any account screen, and the step is done everywhere', async () => {
    await setupI18n('pl');
    vi.spyOn(window, 'matchMedia').mockImplementation(((q: string) => ({ matches: q.includes('standalone'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never);
    const api = makeApi((db) => seedCustomer(db));
    const update = vi.spyOn(api, 'updateOnboarding');
    renderApp('/dashboard', api);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ appInstalled: true }));
    await waitFor(async () => expect((await api.getOnboarding()).steps.find((s) => s.key === 'app')).toMatchObject({ state: 'done', installed: true }));
    expect(update).toHaveBeenCalledTimes(1);
  });
});
