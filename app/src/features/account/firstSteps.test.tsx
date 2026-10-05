import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyAlerts } from '@/api/mock/alerts';
import type { Db } from '@/api/mock/db';
import { emptyOnboarding } from '@/api/mock/onboarding';
import { seedCustomer } from '@/api/mock/seed';
import { installPushBrowser, PUSH_TEST_ENDPOINT } from '@/test/pushBrowser';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * Start › Pierwsze kroki: the list is computed by the server from real data (P3: a reading in the last 24 h, the alarm with a recipient or
 * "almost done", a push subscription, the on-call step of family plans); optional steps can be skipped, the list hidden and brought back from Help.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

/** a browser that can subscribe to push: service worker, PushManager, Notification; `permission` is what the owner answers */
function fakePushBrowser(permission: NotificationPermission = 'granted') {
  const subscribe = vi.fn(async () => ({ toJSON: () => ({ endpoint: 'https://push.example/device-1', expirationTime: null, keys: { p256dh: 'BPZ3k7mY1ZbQ6kYt0Gm5l4eIhQ6Hvx6yY1c0lH1nQ2gQ8bQ1', auth: 'k8JV6sjdbhAi1OTFoZ1qXg' } }) }));
  const registration = { pushManager: { getSubscription: vi.fn(async () => null), subscribe } };
  const register = vi.fn(async () => registration);
  Object.defineProperty(navigator, 'serviceWorker', { value: { register, ready: Promise.resolve(registration) }, configurable: true });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission, requestPermission: vi.fn(async () => permission) });
  return { register, subscribe };
}

const DAY = 86_400_000;
const alarmOff = (db: Db) => {
  db.alerts = { ...emptyAlerts(), rules: { [db.subscription!.id]: { no_data: { enabled: false, threshold: 20, telegram: true, email: true } } } };
};
const state = (key: string) => screen.getByTestId(`first-step-${key}`).getAttribute('data-state');
const pill = () => screen.queryAllByTestId('first-steps-card');
const dataSource = (status: 'pending' | 'ok' | 'error') => ({ kind: 'uploader' as const, region: null, username: null, hasPassword: false, status, errorCode: null, errorRegion: null, checkedAt: null, changedAt: new Date().toISOString() });
/** the P3 test account after steps 1–4: Plus plan (Dyżury in the plan), readings flowing, the alarm on, Kamil and Ola on Telegram */
const family = (db: Db) => {
  seedCustomer(db, { planId: 'plus' });
  db.alerts = { ...emptyAlerts(), recipients: [{ id: 'r-kamil', name: 'Kamil', enabled: true, createdAt: new Date().toISOString() }, { id: 'r-ola', name: 'Ola', enabled: true, createdAt: new Date().toISOString() }] };
};

describe('Pierwsze kroki (/dashboard/steps)', () => {
  it('lists the five steps of a standard plan from the real state, counts only finished ones and has no "soon" step any more', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    const update = vi.spyOn(api, 'updateOnboarding');
    renderApp('/dashboard/steps', api);
    const list = await screen.findByTestId('first-steps');
    for (const key of ['person', 'source', 'no_data_alarm', 'second_caregiver', 'app']) expect(within(list).getByTestId(`first-step-${key}`)).toBeInTheDocument();
    expect(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app'].map(state)).toEqual(['done', 'done', 'done', 'todo', 'todo']);
    // the second caregiver is a recipient: SMS, Telegram or e-mail; push goes only to the account owner's devices (QA F1b), so it is not promised to the caregiver
    const caregiver = screen.getByTestId('first-step-second_caregiver');
    expect(caregiver).toHaveTextContent('drugi opiekun nadal dostaje alarm – SMS-em, na Telegramie albo e-mailem');
    expect(caregiver).toHaveTextContent('push dostaje tylko właściciel konta');
    expect(caregiver).not.toHaveTextContent('push, SMS-em');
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
    expect(list.querySelector('[data-almost]')).toBeNull();
  });

  it('the test account after steps 1–4 (Plus plan, readings, alarm, two caregivers) shows "4 z 6 gotowe" with the on-call step and a button to every place', async () => {
    await setupI18n('pl');
    const api = makeApi(family);
    renderApp('/dashboard/steps', api);
    const list = await screen.findByTestId('first-steps');
    expect(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app', 'shifts'].map(state)).toEqual(['done', 'done', 'done', 'done', 'todo', 'todo']);
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('4 z 6 gotowe');
    expect(pill()[0]).toHaveTextContent('4 z 6');
    expect(within(list).queryByText(/wkrótce/i)).not.toBeInTheDocument();
    expect(list.querySelector('[data-soon]')).toBeNull();
    // the family step leads to Dyżury and can be skipped; the app step offers push on this device and the instructions
    expect(screen.getByTestId('first-step-shifts')).toHaveTextContent('Ustaw dyżury');
    expect(screen.getByTestId('first-step-shifts-cta')).toHaveAttribute('href', '/dashboard/shifts');
    expect(screen.getByTestId('first-step-skip-shifts')).toBeInTheDocument();
    expect(screen.getByTestId('first-step-push')).toHaveTextContent('Włącz powiadomienia');
    expect(screen.getByTestId('first-step-install')).toBeInTheDocument();
    expect(screen.getByTestId('first-step-second_caregiver')).toHaveTextContent('co najmniej dwie osoby (2)');
    expect(screen.getByTestId('first-step-no_data_alarm')).toHaveTextContent('Zmień w Powiadomieniach');
  });

  it('the on-call step is done once the schedule is on, and a standard plan without Dyżury has no such step', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => { family(db); db.shifts = { enabled: true, dayStart: '07:00', nightStart: '22:00', escalateMin: 10, urgentAll: true, nightReport: false, overrides: [], week: [], lastReport: null }; });
    const view = renderApp('/dashboard/steps', api);
    await screen.findByTestId('first-steps');
    expect(state('shifts')).toBe('done');
    expect(screen.getByTestId('first-step-shifts')).toHaveTextContent('Grafik dyżurów jest włączony');
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('5 z 6 gotowe');
    view.unmount();
    renderApp('/dashboard/steps', makeApi((db) => seedCustomer(db)));
    await screen.findByTestId('first-steps');
    expect(screen.queryByTestId('first-step-shifts')).not.toBeInTheDocument();
  });

  it('a reading older than 24 h does not count: the step says when the last reading was and sends the owner to check the source', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => { seedCustomer(db); db.dataSources = { [db.subscription!.id]: { ...dataSource('ok'), staleMin: 25 * 60 } }; });
    renderApp('/dashboard/steps', api);
    await screen.findByTestId('first-steps');
    expect(state('source')).toBe('todo');
    expect(screen.getByTestId('first-step-source')).toHaveTextContent('Ostatni odczyt 25 h temu');
    expect(screen.getByTestId('first-step-source')).toHaveTextContent('ostatnich 24 h');
    expect(screen.getByTestId('first-step-source-cta')).toHaveTextContent('Sprawdź');
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('2 z 5 gotowe');
  });

  it('an alarm that is on but reaches nobody is "almost done": a badge, the reason and a button to add a recipient instead of "turn on"', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db);
      db.alerts = { ...emptyAlerts(), rules: { [db.subscription!.id]: { no_data: { enabled: true, threshold: 20, telegram: true, email: false } } } };
    });
    renderApp('/dashboard/steps', api);
    const row = await screen.findByTestId('first-step-no_data_alarm');
    expect(row).toHaveAttribute('data-state', 'todo');
    expect(row).toHaveAttribute('data-almost', 'true');
    expect(within(row).getByTestId('first-step-almost')).toHaveTextContent('Prawie gotowe');
    expect(row).toHaveTextContent('Prawie gotowe – dodaj odbiorcę');
    expect(within(row).getByTestId('first-step-alarm-recipient')).toHaveAttribute('href', '/dashboard/alerts');
    expect(within(row).queryByTestId('first-step-alarm-on')).not.toBeInTheDocument();
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('2 z 5 gotowe');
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
    expect(allSet).toHaveTextContent(/ta lista zniknie z menu/);
    expect(pill()[0]).toHaveTextContent('Gotowe');
    await user.click(screen.getByTestId('first-steps-allset-ok'));
    await waitFor(() => expect(screen.queryByTestId('first-steps-allset')).not.toBeInTheDocument());
    expect((await api.getOnboarding()).doneSeenAt).not.toBeNull(); // saved on the account: it does not come back on another device
    // confirmed "all done": the list leaves the menu, the way back is the link under Help
    await waitFor(() => expect(pill()).toHaveLength(0));
    expect(screen.getAllByTestId('first-steps-show-nav').length).toBeGreaterThan(0);
    expect(screen.getByTestId('first-steps-hidden')).toHaveTextContent('sekcji Pomoc');

    await user.click(screen.getByTestId('first-step-restore-app'));
    await waitFor(() => expect(state('app')).toBe('todo'));
    expect(screen.queryByTestId('first-steps-allset')).not.toBeInTheDocument();
  });

  it('hides the list from the menu (kept on the account), shows the way back under Help, and the link brings it back', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-steps-hide'));
    await waitFor(() => expect(pill()).toHaveLength(0));
    expect(await screen.findByTestId('toast')).toHaveTextContent('Pokaż pierwsze kroki');
    // the link sits in the Help group at the bottom of the menu, right after "Pomoc"
    const nav = screen.getAllByTestId('account-nav')[0]!;
    const help = within(nav).getByText('Pomoc');
    expect(help.nextElementSibling).toBe(within(nav).getByTestId('first-steps-show-nav'));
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

  it('without a Telegram bot the on-call step of a family plan stays: a schedule is made of recipients of any channel (P15)', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      family(db);
      db.alerts = { ...db.alerts!, telegram: false };
    });
    renderApp('/dashboard/steps', api);
    await screen.findByTestId('first-steps');
    expect(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app', 'shifts'].map(state)).toEqual(['done', 'done', 'done', 'done', 'todo', 'todo']);
    expect(screen.getByTestId('first-step-shifts-cta')).toHaveAttribute('href', '/dashboard/shifts');
    expect((await api.getOnboarding()).telegramAvailable).toBe(false);
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('4 z 6 gotowe');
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
    expect(dialog).toHaveTextContent('Włącz powiadomienia'); // with push on the server the step is done by turning notifications on
    expect(state('app')).toBe('todo');
  });

  it('without push keys on the server the dialog says the step ticks itself from the home screen', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/steps', makeApi((db) => { seedCustomer(db); db.pushOff = true; }));
    await user.click(await screen.findByTestId('first-step-install'));
    expect(await screen.findByTestId('first-steps-install')).toHaveTextContent('Krok zaznaczy się sam');
    expect(screen.queryByTestId('first-step-push')).not.toBeInTheDocument();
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

  it('reports the installed (standalone) mode once, from any account screen; without push keys on the server that finishes the step everywhere', async () => {
    await setupI18n('pl');
    vi.spyOn(window, 'matchMedia').mockImplementation(((q: string) => ({ matches: q.includes('standalone'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never);
    const api = makeApi((db) => { seedCustomer(db); db.pushOff = true; });
    const update = vi.spyOn(api, 'updateOnboarding');
    renderApp('/dashboard', api);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ appInstalled: true }));
    await waitFor(async () => expect((await api.getOnboarding()).steps.find((s) => s.key === 'app')).toMatchObject({ state: 'done', installed: true, pushDevices: null }));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('with push on the server the standalone mode alone is not enough: the step waits for a push subscription', async () => {
    await setupI18n('pl');
    vi.spyOn(window, 'matchMedia').mockImplementation(((q: string) => ({ matches: q.includes('standalone'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never);
    const api = makeApi((db) => seedCustomer(db));
    const update = vi.spyOn(api, 'updateOnboarding');
    renderApp('/dashboard/steps', api);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ appInstalled: true }));
    await waitFor(async () => expect((await api.getOnboarding()).steps.find((s) => s.key === 'app')).toMatchObject({ state: 'todo', installed: true, pushDevices: 0 }));
    expect(state('app')).toBe('todo');
  });
});

describe('aplikacja: powiadomienia push na tym urządzeniu', () => {
  it('asks for permission, registers the push-only service worker, saves the subscription on the account and the step is done', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const browser = fakePushBrowser('granted');
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'savePushSubscription');
    renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-step-push'));
    await waitFor(() => expect(state('app')).toBe('done'));
    expect(browser.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(browser.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true, applicationServerKey: expect.any(Uint8Array) }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0]).toMatchObject({ endpoint: 'https://push.example/device-1', keys: { p256dh: expect.any(String), auth: expect.any(String) } });
    expect(save.mock.calls[0]![0].device).toMatch(/./); // a short device label, never the full User-Agent
    expect(save.mock.calls[0]![0].device!.length).toBeLessThan(40);
    expect(screen.getByTestId('first-step-app')).toHaveTextContent('na jednym urządzeniu');
    expect(await screen.findByTestId('toast')).toHaveTextContent('Powiadomienia włączone');
    expect(screen.getByTestId('first-steps-done')).toHaveTextContent('4 z 5 gotowe');
    // really on the (mock) account, and this device can still be added again without a duplicate
    expect((await api.getOnboarding()).steps.find((s) => s.key === 'app')).toMatchObject({ state: 'done', pushDevices: 1 });
    expect(screen.getByTestId('first-step-push')).toHaveTextContent('Włącz na tym urządzeniu');
    expect(screen.queryByTestId('first-step-install')).not.toBeInTheDocument();
  });

  it('explains a refused permission and a browser without push, and the step stays to do', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    fakePushBrowser('denied');
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'savePushSubscription');
    const view = renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-step-push'));
    expect(await screen.findByTestId('first-step-push-note')).toHaveTextContent('zablokowała powiadomienia');
    expect(save).not.toHaveBeenCalled();
    expect(state('app')).toBe('todo');
    view.unmount();
    vi.unstubAllGlobals();
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;

    renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-step-push'));
    expect(await screen.findByTestId('first-step-push-note')).toHaveTextContent('nie obsługuje powiadomień push');
    expect(screen.getByTestId('first-step-push-note')).toHaveTextContent('iPhonie');
    expect(state('app')).toBe('todo');
  });
});

describe('aplikacja: uczciwe teksty o push, wyłączanie i okno zgody (QA F1, F4, F6)', () => {
  /** an older backend (P3 only) has a public key but does not send alarms and does not say which channels it offers */
  const withoutSending = (api: ReturnType<typeof makeApi>) => {
    const real = api.getOnboarding.bind(api);
    vi.spyOn(api, 'getOnboarding').mockImplementation(async (...args) => {
      const { channels: _channels, ...rest } = await real(...args);
      return rest;
    });
  };

  it('a server without push keys never mentions push alarms in the step, and offers no push button (F1)', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/steps', makeApi((db) => { seedCustomer(db); db.pushOff = true; }));
    const app = await screen.findByTestId('first-step-app');
    expect(app).toHaveTextContent('Dodaj GlucareHub do ekranu początkowego');
    expect(app).not.toHaveTextContent(/push|powiadomień|alarm/i);
    expect(within(app).queryByTestId('first-step-push')).not.toBeInTheDocument();
  });

  it('a server that sends push alarms promises them before the device is on, and afterwards says "turned on", not "works", and points at the test alarm (F1)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    installPushBrowser({ permission: 'granted' });
    renderApp('/dashboard/steps', makeApi((db) => seedCustomer(db)));
    const app = await screen.findByTestId('first-step-app');
    expect(app).toHaveTextContent('alarmy przyjdą na telefon także przy zamkniętej aplikacji');
    expect(within(app).queryByTestId('first-step-push-check')).not.toBeInTheDocument();
    await user.click(within(app).getByTestId('first-step-push'));
    await waitFor(() => expect(state('app')).toBe('done'));
    expect(app).toHaveTextContent('Powiadomienia push są włączone na jednym urządzeniu');
    expect(app).toHaveTextContent('sprawdzisz alarmem testowym w Powiadomieniach');
    expect(app).not.toHaveTextContent(/działają/);
    expect(within(app).getByTestId('first-step-push-check')).toHaveAttribute('href', '/dashboard/alerts');
  });

  it('a backend that holds the device but does not send says so, before and after, and offers no test (F1: "saved device" is not "push alarms on")', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    installPushBrowser({ permission: 'granted' });
    const api = makeApi((db) => seedCustomer(db));
    withoutSending(api);
    renderApp('/dashboard/steps', api);
    const app = await screen.findByTestId('first-step-app');
    expect(app).toHaveTextContent('ten serwer nie wysyła jeszcze alarmów push');
    expect(app).not.toHaveTextContent('alarmy przyjdą na telefon');
    await user.click(within(app).getByTestId('first-step-push'));
    await waitFor(() => expect(state('app')).toBe('done'));
    expect(app).toHaveTextContent('Zapisane urządzenia: 1');
    expect(app).toHaveTextContent('nie wysyła jeszcze alarmów push');
    expect(app).not.toHaveTextContent(/są włączone|działają/);
    expect(within(app).queryByTestId('first-step-push-check')).not.toBeInTheDocument();
  });

  it('a closed permission prompt says "try again" (not "blocked"), nothing is saved, and the next try goes through (F6)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const browser = installPushBrowser({ permission: 'default' });
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'savePushSubscription');
    renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-step-push'));
    const note = await screen.findByTestId('first-step-push-note');
    expect(note).toHaveTextContent('Nie wybrano odpowiedzi w oknie przeglądarki');
    expect(note).not.toHaveTextContent('zablokowała');
    expect(save).not.toHaveBeenCalled();
    expect(browser.registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(state('app')).toBe('todo');
    browser.requestPermission.mockResolvedValue('granted');
    await user.click(screen.getByTestId('first-step-push'));
    await waitFor(() => expect(state('app')).toBe('done'));
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('first-step-push-note')).not.toBeInTheDocument();
  });

  it('"Wyłącz na tym urządzeniu" in the step removes the device from the account and unsubscribes the browser; the step goes back to "to do" (F4)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const browser = installPushBrowser({ permission: 'granted' });
    const api = makeApi((db) => seedCustomer(db));
    const del = vi.spyOn(api, 'deletePushSubscription');
    renderApp('/dashboard/steps', api);
    await user.click(await screen.findByTestId('first-step-push'));
    await waitFor(() => expect(state('app')).toBe('done'));
    // this browser is on: the step offers "turn off" here instead of "turn on" again
    const off = await screen.findByTestId('first-step-push-off');
    expect(off).toHaveTextContent('Wyłącz na tym urządzeniu');
    expect(screen.queryByTestId('first-step-push')).not.toBeInTheDocument();
    await user.click(off);
    await waitFor(() => expect(state('app')).toBe('todo'));
    expect(del).toHaveBeenCalledWith(PUSH_TEST_ENDPOINT);
    expect(browser.subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect((await api.getOnboarding()).steps.find((x) => x.key === 'app')).toMatchObject({ state: 'todo', pushDevices: 0 });
    expect(await screen.findByTestId('toast')).toHaveTextContent('wyłączone');
    expect(await screen.findByTestId('first-step-push')).toHaveTextContent('Włącz powiadomienia');
  });

  it('a browser that is not subscribed here does not get the "turn off" button even when the account has a device elsewhere (F4)', async () => {
    await setupI18n('pl');
    installPushBrowser({ permission: 'granted', subscribed: false });
    const api = makeApi((db) => seedCustomer(db));
    await api.savePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/other-phone', keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) }, device: 'Chrome na Androidzie' });
    renderApp('/dashboard/steps', api);
    const app = await screen.findByTestId('first-step-app');
    expect(state('app')).toBe('done');
    expect(within(app).queryByTestId('first-step-push-off')).not.toBeInTheDocument();
    expect(within(app).getByTestId('first-step-push')).toHaveTextContent('Włącz na tym urządzeniu');
  });
});

describe('„wszystko gotowe” (QA F8, atrapa jak serwer)', () => {
  it('potwierdzenie przed ukończeniem listy jest ignorowane, więc komunikat czeka na pierwsze ukończenie', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => { seedCustomer(db); db.alerts = { ...emptyAlerts(), rules: { [db.subscription!.id]: { no_data: { enabled: false, threshold: 20, telegram: true, email: true } } } }; });
    expect((await api.updateOnboarding({ doneSeen: true })).doneSeenAt).toBeNull(); // nic jeszcze nie ukończone
    await api.updateOnboarding({ skip: { step: 'second_caregiver', skipped: true } });
    await api.updateOnboarding({ skip: { step: 'app', skipped: true } });
    await api.enableNoDataAlarm();
    const done = await api.getOnboarding();
    expect(done).toMatchObject({ allDone: true, visible: true, doneSeenAt: null });
    expect((await api.updateOnboarding({ doneSeen: true })).visible).toBe(false);
  });
});
