import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/api/mock/db';
import { seedCustomer } from '@/api/mock/seed';
import { ApiError, makeProblem } from '@/api/problem';
import type { AppDeviceStatusDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * Opieka › Powiadomienia › Odbiorcy i kanały: phones with the GlucareHub app (owner's request 10.10.2026) – what the server sees of each phone, the test
 * push the phone confirms (or does not), disconnecting; no phones = one line, a server without the route = no card.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
function phone(over: Partial<AppDeviceStatusDto> = {}): AppDeviceStatusDto {
  return {
    id: 'd1', label: 'moto g86 5G', platform: 'android', role: 'owner', appVersion: '0.2.2', osVersion: '15',
    createdAt: ago(3 * 24 * 60 * MIN), lastSeenAt: ago(2 * MIN), liveView: true, alarms: true, push: true, lastPushAt: ago(4 * MIN), lastFetchAt: ago(2 * MIN),
    lastPushReceivedAt: ago(4 * MIN), notifications: true, batteryUnrestricted: false, pauseWhenUnused: true, widgets: 1, test: { requestedAt: null, sentAt: null }, ...over,
  };
}

async function open(prepare: (db: Db) => void) {
  await setupI18n('pl');
  const api = makeApi((db) => {
    seedCustomer(db);
    prepare(db);
  });
  renderApp('/dashboard/alerts', api);
  return { api, card: await screen.findByTestId('alerts-phones') };
}

/** fake clock that still lets the mock and React run; user events advance it too */
function clock() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('Powiadomienia: phones with the app', () => {
  it('shows what the server sees: name, system and app version, connected, lock-screen view, push arriving, notifications, battery saving', async () => {
    const { card } = await open((db) => { db.appDevices = [phone()]; });
    const row = within(card).getByTestId('alerts-phone');
    expect(card).toHaveTextContent('Telefony z aplikacją GlucareHub');
    expect(row).toHaveTextContent('moto g86 5G');
    expect(row).toHaveTextContent('Android 15 · aplikacja 0.2.2');
    expect(within(row).getByTestId('alerts-phone-link')).toHaveTextContent('Połączony: pobrał dane 2 min temu.');
    expect(within(row).getByTestId('alerts-phone-alarms')).toHaveTextContent('✓ włączone: telefon dzwoni przy alarmach');
    expect(within(row).getByTestId('alerts-phone-live')).toHaveTextContent('✓ włączony');
    expect(within(row).getByTestId('alerts-phone-push')).toHaveTextContent('✓ dochodzi, ostatni 4 min temu');
    expect(within(row).getByTestId('alerts-phone-notif')).toHaveTextContent('✓ włączone');
    expect(within(row).getByTestId('alerts-phone-battery')).toHaveTextContent('! oszczędzanie włączone: Android może usypiać aplikację');
    expect(within(row).getByTestId('alerts-phone-pause')).toHaveTextContent('! włączone: Android może wstrzymać aplikację');
    expect(within(row).getByTestId('alerts-phone-widget')).toHaveTextContent('✓ na ekranie głównym');
    expect(within(row).getByTestId('alerts-phone-test')).toBeEnabled();
  });

  it('a phone that went quiet, and one without the lock-screen view, push or reported states (old app)', async () => {
    const { card } = await open((db) => {
      db.appDevices = [
        phone({ lastFetchAt: ago(3 * 60 * MIN) }),
        phone({ id: 'd2', label: null, appVersion: '0.2.1', osVersion: null, liveView: false, alarms: false, push: false, lastSeenAt: ago(5 * 24 * 60 * MIN), lastFetchAt: null, lastPushAt: null, lastPushReceivedAt: null, notifications: null, batteryUnrestricted: null, pauseWhenUnused: null, widgets: null }),
      ];
    });
    const [quiet, plain] = within(card).getAllByTestId('alerts-phone');
    expect(within(quiet!).getByTestId('alerts-phone-link')).toHaveTextContent('Ostatnie pobranie danych 3 godz. temu: telefon może być wyłączony, bez internetu albo uśpiony przez Androida.');
    expect(plain).toHaveTextContent('Android · aplikacja 0.2.1');
    expect(within(plain!).getByTestId('alerts-phone-link')).toHaveTextContent('Ostatnio w aplikacji 5 dni temu.');
    expect(within(plain!).getByTestId('alerts-phone-live')).toHaveTextContent('wyłączony (w aplikacji: Ustawienia)');
    expect(within(plain!).getByTestId('alerts-phone-alarms')).toHaveTextContent('wyłączone (w aplikacji: Ustawienia)');
    expect(within(plain!).getByTestId('alerts-phone-push')).toHaveTextContent('! brak: otwórz aplikację na telefonie');
    expect(within(plain!).getByTestId('alerts-phone-notif')).toHaveTextContent('telefon jeszcze nie zgłosił');
    expect(within(plain!).getByTestId('alerts-phone-pause')).toHaveTextContent('telefon jeszcze nie zgłosił');
    expect(within(plain!).getByTestId('alerts-phone-widget')).toHaveTextContent('telefon jeszcze nie zgłosił');
    expect(within(quiet!).getByTestId('alerts-phone-widget')).toHaveTextContent('✓ na ekranie głównym');
    expect(within(plain!).getByTestId('alerts-phone-test')).toBeDisabled();
  });

  it('the test: "sending" at once, then "arrived" when the phone reports the push; a second test within 30 s says when it can go', async () => {
    const user = clock();
    const { api, card } = await open((db) => { db.appDevices = [phone()]; });
    const send = vi.spyOn(api, 'testAppDevice');
    const row = within(card).getByTestId('alerts-phone');
    await user.click(within(row).getByTestId('alerts-phone-test'));
    expect(send).toHaveBeenCalledWith('d1');
    expect(await within(row).findByTestId('alerts-phone-result')).toHaveTextContent('Wysyłam test przez Firebase…');
    expect(within(row).getByTestId('alerts-phone-test')).toBeDisabled();
    await pass(3_500);
    await waitFor(() => expect(within(row).getByTestId('alerts-phone-result')).toHaveTextContent(/^✓ Dotarło: telefon potwierdził odbiór o \d\d:\d\d\. Na telefonie jest powiadomienie testowe\.$/));
    expect(within(row).getByTestId('alerts-phone-push')).toHaveTextContent('✓ dochodzi, ostatni');
    await user.click(within(row).getByTestId('alerts-phone-test'));
    expect(await within(row).findByTestId('alerts-phone-wait')).toHaveTextContent(/^Test poszedł przed chwilą\. Następny możesz wysłać za \d+ s\.$/);
  });

  it('a phone that does not answer: "waiting", then after a minute "did not confirm" with what to check', async () => {
    const user = clock();
    const { card } = await open((db) => { db.appDevices = [{ ...phone(), mockSilent: true }]; });
    const row = within(card).getByTestId('alerts-phone');
    await user.click(within(row).getByTestId('alerts-phone-test'));
    await pass(3_500);
    await waitFor(() => expect(within(row).getByTestId('alerts-phone-result')).toHaveTextContent(/^Wysłano o \d\d:\d\d\. Czekam, aż telefon potwierdzi odbiór…$/));
    await pass(62_000);
    await waitFor(() => expect(within(row).getByTestId('alerts-phone-result')).toHaveTextContent('Telefon nie potwierdził odbioru testu wysłanego o'));
    expect(within(row).getByTestId('alerts-phone-result')).toHaveTextContent('Sprawdź w telefonie internet i baterię (GlucareHub: Bez ograniczeń)');
    expect(within(row).getByTestId('alerts-phone-test')).toBeEnabled();
  });

  it('an app before 0.2.2 gets the test but cannot show or confirm it: the panel says to install the new version', async () => {
    const user = clock();
    const { card } = await open((db) => { db.appDevices = [phone({ appVersion: '0.2.1', lastPushReceivedAt: null })]; });
    const row = within(card).getByTestId('alerts-phone');
    expect(within(row).getByTestId('alerts-phone-push')).toHaveTextContent('zarejestrowany, odbiór jeszcze niepotwierdzony');
    await user.click(within(row).getByTestId('alerts-phone-test'));
    await pass(3_500);
    await waitFor(() => expect(within(row).getByTestId('alerts-phone-result')).toHaveTextContent('ta wersja aplikacji nie pokazuje testu i nie potwierdza odbioru. Zainstaluj wersję 0.2.2 lub nowszą.'));
  });

  it('disconnecting asks first; then the phone is gone and the card says no phone is signed in', async () => {
    const user = userEvent.setup();
    const { api, card } = await open((db) => { db.appDevices = [phone()]; });
    const revoke = vi.spyOn(api, 'revokeAppDevice');
    await user.click(within(card).getByTestId('alerts-phone-remove'));
    const ask = await screen.findByTestId('alerts-remove-confirm');
    expect(ask).toHaveTextContent('Odłączyć telefon moto g86 5G?');
    expect(ask).toHaveTextContent('Telefon przestanie pobierać cukier na blokadę i dostawać push.');
    await user.click(within(ask).getByTestId('alerts-remove-cancel'));
    expect(revoke).not.toHaveBeenCalled();
    await user.click(within(card).getByTestId('alerts-phone-remove'));
    const go = within(await screen.findByTestId('alerts-remove-confirm')).getByTestId('alerts-remove-go');
    expect(go).toHaveTextContent('Odłącz');
    await user.click(go);
    expect(revoke).toHaveBeenCalledWith('d1');
    expect(await within(card).findByTestId('alerts-phones-none')).toHaveTextContent('Żaden telefon nie jest zalogowany na tym koncie w aplikacji GlucareHub.');
  });

  it('push in the rules is a channel when only phones get it (no Web Push on the server, like production)', async () => {
    const { card } = await open((db) => {
      db.pushOff = true;
      db.appDevices = [phone()];
    });
    expect(card).toBeInTheDocument();
    const rule = screen.getByTestId('alert-rule-urgent_low');
    expect(within(rule).getByRole('button', { name: /Push/ })).toBeEnabled();
  });

  it('without Web Push and without a phone with alarms, push in the rules stays off', async () => {
    await open((db) => {
      db.pushOff = true;
      db.appDevices = [phone({ alarms: false })];
    });
    expect(within(screen.getByTestId('alert-rule-urgent_low')).getByRole('button', { name: /Push/ })).toBeDisabled();
  });

  it('the owner allows or blocks changing alarms in the phone app (owner request 10.10.2026); allowed by default', async () => {
    const { api, card } = await open((db) => { db.appDevices = [phone()]; });
    const user = userEvent.setup();
    const set = vi.spyOn(api, 'setAlertsAppEdit');
    const box = within(card).getByTestId('alerts-app-edit');
    expect(box).toHaveTextContent('Zmiana alarmów w aplikacji');
    expect(within(box).getByTestId('alerts-app-edit-state')).toHaveTextContent('Dozwolona: na telefonie można zmieniać reguły, progi i godziny ciszy.');
    const sw = within(box).getByRole('switch', { name: 'Pozwól zmieniać alarmy w aplikacji na telefonie' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await user.click(sw);
    expect(set).toHaveBeenCalledWith(false);
    await waitFor(() => expect(within(box).getByTestId('alerts-app-edit-state')).toHaveTextContent('Zablokowana: telefon pokazuje ustawienia, ale ich nie zmienia.'));
    expect(within(box).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    expect((await screen.findAllByText('Zmiana alarmów w aplikacji zablokowana.')).length).toBeGreaterThan(0);
  });

  it('a rule muted from the phone until the episode ends says so; the history names the mute', async () => {
    const at = new Date().toISOString();
    await open((db) => {
      db.appDevices = [phone()];
      const sub = db.subscription!.id;
      db.alerts = {
        rules: {}, quiet: {}, recipients: [], active: { [sub]: ['low', 'high'] }, muted: { [sub]: ['low'] },
        history: [{ id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'low', at, value: 64, status: 'sent', delivered: null, ackedAt: null, ackedBy: null, undoneAt: null, undoneBy: null, events: [{ action: 'mute', by: 'Anna', at, via: 'push' }], telegram: false, email: false }],
      };
    });
    const user = userEvent.setup();
    expect(within(screen.getByTestId('alert-rule-low')).getByTestId('alert-active')).toHaveTextContent('Wyciszony do końca');
    expect(within(screen.getByTestId('alert-rule-high')).getByTestId('alert-active')).toHaveTextContent('Trwa teraz');
    const history = screen.getByTestId('alerts-history');
    await user.click(within(history).getAllByRole('button', { expanded: false })[0]!);
    expect(within(history).getByTestId('alert-clicks')).toHaveTextContent(/Anna: wyciszenie do końca alarmu - \d\d:\d\d \(przez Push\)/);
  });

  it('backup for people with the phone app (B11): Telegram and SMS wait 3 min by default, changed in its own card; the history shows a waiting backup with its time', async () => {
    const at = new Date().toISOString();
    const due = new Date(Date.now() + 3 * 60_000).toISOString();
    await open((db) => {
      db.appDevices = [phone()];
      const sub = db.subscription!.id;
      db.alerts = {
        rules: {}, quiet: {}, recipients: [],
        history: [{ id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'low', at, value: 64, status: 'sent', delivered: 'Anna · Push', ackedAt: null, ackedBy: null, undoneAt: null, undoneBy: null, events: [], telegram: false, email: false,
          deliveries: [
            { recipientId: 'r1', recipient: 'Anna', channel: 'push', status: 'sent', error: null, at, updatedAt: at },
            { recipientId: 'r1', recipient: 'Anna', channel: 'sms', status: 'waiting', error: null, at, updatedAt: at, dueAt: due },
            { recipientId: 'r1', recipient: 'Anna', channel: 'telegram', status: 'waiting', error: null, at, updatedAt: at, dueAt: due },
          ] }],
      };
    });
    const user = userEvent.setup();
    const box = screen.getByTestId('alerts-sms-fallback');
    expect(box).toHaveTextContent('Zapas, gdy telefon nie potwierdzi');
    expect(box).toHaveTextContent('Telegram i SMS idą dopiero wtedy, gdy telefon nie potwierdzi alarmu');
    const select = within(box).getByTestId('alerts-sms-fallback-select') as HTMLSelectElement;
    expect(select.value).toBe('3');
    expect(within(box).getByRole('option', { name: 'gdy telefon nie potwierdzi w 3 min' })).toBeInTheDocument();
    await user.selectOptions(select, '0');
    expect((await screen.findAllByText('Zapisano: Telegram i SMS od razu (wszystko naraz).')).length).toBeGreaterThan(0);
    const history = screen.getByTestId('alerts-history');
    await user.click(within(history).getAllByRole('button', { expanded: false })[0]!);
    expect(within(history).getByText(/Anna · SMS · czeka \(zapas o \d\d:\d\d\)/)).toBeInTheDocument();
    expect(within(history).getByText(/Anna · Telegram · czeka \(zapas o \d\d:\d\d\)/)).toBeInTheDocument();
  });

  it('the backup card shows without SMS on the server (Telegram waits for the phone too); a phone with notifications off is a failed delivery with the reason', async () => {
    const at = new Date().toISOString();
    await open((db) => {
      db.appDevices = [phone()];
      const sub = db.subscription!.id;
      db.alerts = {
        rules: {}, quiet: {}, recipients: [], sms: false,
        history: [{ id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'low', at, value: 64, status: 'sent', delivered: 'Anna · Push', ackedAt: null, ackedBy: null, undoneAt: null, undoneBy: null, events: [], telegram: false, email: false,
          deliveries: [{ recipientId: 'r1', recipient: 'Anna', channel: 'push', status: 'failed', error: 'notifications_off', at, updatedAt: at }] }],
      };
    });
    const user = userEvent.setup();
    expect(screen.getByTestId('alerts-sms-off')).toBeInTheDocument();
    expect(screen.getByTestId('alerts-sms-fallback-select')).toHaveValue('3');
    const history = screen.getByTestId('alerts-history');
    await user.click(within(history).getAllByRole('button', { expanded: false })[0]!);
    expect(within(history).getByText('Anna · Push · błąd (powiadomienia wyłączone w telefonie)')).toBeInTheDocument();
  });

  it('caregivers (B8): a code for the own phone of another person, not the owner; the phone shows up with the person when it connects', async () => {
    const created = new Date().toISOString();
    const { api } = await open((db) => {
      db.appDevices = [phone()];
      db.alerts = {
        rules: {}, quiet: {}, history: [],
        recipients: [
          { id: 'r-owner', name: 'Anna', enabled: true, createdAt: created, isOwner: true, channels: [] },
          { id: 'r-babcia', name: 'Babcia Ela', enabled: true, createdAt: created, channels: [] },
        ],
      };
    });
    const user = userEvent.setup();
    const rows = await screen.findAllByTestId('alerts-recipient');
    const owner = rows.find((r) => r.getAttribute('data-recipient-id') === 'r-owner')!;
    const babcia = rows.find((r) => r.getAttribute('data-recipient-id') === 'r-babcia')!;
    expect(within(owner).queryByTestId('alerts-pair-open')).not.toBeInTheDocument();
    const create = vi.spyOn(api, 'createAppPairing').mockResolvedValue({ recipientId: 'r-babcia', code: 'K7XR-48PD-Q2', expiresAt: new Date(Date.now() + 60 * MIN).toISOString() });
    await user.click(within(babcia).getByRole('button', { name: 'Telefon z aplikacją: Babcia Ela' }));
    const panel = await within(babcia).findByTestId('alerts-pair');
    expect(await within(panel).findByTestId('alerts-pair-code')).toHaveTextContent('K7XR-48PD-Q2');
    expect(panel).toHaveTextContent('Telefon z aplikacją dla: Babcia Ela');
    expect(panel).toHaveTextContent('Wybierz „Mam kod od rodziny”.');
    expect(panel).toHaveTextContent(/Kod działa raz, do \d\d:\d\d\. Gdy telefon się połączy, dostaniesz e-mail\./);
    expect(create).toHaveBeenCalledWith('r-babcia');

    // the phone connects: the list shows it with the person, the panel closes
    const list = api.listAppDevices.bind(api);
    vi.spyOn(api, 'listAppDevices').mockImplementation(async (o) => {
      const r = await list(o);
      return { ...r, items: [...r.items, phone({ id: 'd-babcia', label: 'Galaxy A15', role: 'caregiver', recipientId: 'r-babcia', recipientName: 'Babcia Ela' })] };
    });
    await waitFor(() => expect(screen.queryByTestId('alerts-pair')).not.toBeInTheDocument(), { timeout: 8000 });
    const card = await screen.findByTestId('alerts-phones');
    await waitFor(() => expect(within(card).getAllByTestId('alerts-phone')).toHaveLength(2));
    expect(within(card).getAllByTestId('alerts-phone')[1]).toHaveTextContent('Galaxy A15');
    expect(within(card).getAllByTestId('alerts-phone')[1]).toHaveTextContent('telefon osoby: Babcia Ela');
  }, 15_000);

  it('says where push goes: any person can have their own phone with the app; a new channel hints the owner’s devices or the code from “Telefon z aplikacją”', async () => {
    const created = new Date().toISOString();
    await open((db) => {
      db.appDevices = [phone()];
      db.alerts = {
        rules: {}, quiet: {}, history: [],
        recipients: [
          { id: 'r-owner', name: 'Anna', enabled: true, createdAt: created, isOwner: true, channels: [] },
          { id: 'r-babcia', name: 'Babcia Ela', enabled: true, createdAt: created, channels: [] },
        ],
      };
    });
    const user = userEvent.setup();
    const ch = screen.getByTestId('alerts-channels');
    expect(ch).toHaveTextContent('Każda osoba może mieć kilka kanałów: Telegram, SMS, e-mail i push na własny telefon z aplikacją GlucareHub.');
    const rows = within(ch).getAllByTestId('alerts-recipient');
    const owner = rows.find((r) => r.getAttribute('data-recipient-id') === 'r-owner')!;
    const babcia = rows.find((r) => r.getAttribute('data-recipient-id') === 'r-babcia')!;
    await user.click(within(babcia).getByTestId('alerts-add-channel-open'));
    expect(screen.getByTestId('alerts-add-channel')).toHaveTextContent('Push na telefon tej osoby: przycisk „Telefon z aplikacją” przy jej imieniu daje kod');
    await user.click(within(owner).getByTestId('alerts-add-channel-open'));
    const form = screen.getByTestId('alerts-add-channel');
    expect(form).toHaveTextContent('Push to urządzenia właściciela konta: telefon z aplikacją GlucareHub (po zalogowaniu) i przeglądarka');
    expect(form).not.toHaveTextContent('Push na telefon tej osoby');
  });

  it('a code for a person with 3 phones says what to do', async () => {
    const created = new Date().toISOString();
    const { api } = await open((db) => {
      db.alerts = { rules: {}, quiet: {}, history: [], recipients: [{ id: 'r-babcia', name: 'Babcia Ela', enabled: true, createdAt: created, channels: [] }] };
    });
    vi.spyOn(api, 'createAppPairing').mockRejectedValue(new ApiError(makeProblem('caregiver_phone_limit', 409, 'At most 3 phones per recipient')));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Telefon z aplikacją: Babcia Ela' }));
    expect(await screen.findByText(/Ta osoba ma już 3 telefony z aplikacją/)).toBeInTheDocument();
    expect(screen.queryByTestId('alerts-pair-code')).not.toBeInTheDocument();
  });

  it('a server without the route (404, e.g. during a rollback) shows no card; the rest of the page works', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    const list = vi.spyOn(api, 'listAppDevices').mockRejectedValue(new ApiError(makeProblem('not_found', 404, 'Not Found')));
    renderApp('/dashboard/alerts', api);
    await screen.findByTestId('alerts-push');
    await waitFor(() => expect(list).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('alerts-phones')).not.toBeInTheDocument();
  });
});
