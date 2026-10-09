import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/api/mock/db';
import { seedCustomer } from '@/api/mock/seed';
import { installPushBrowser, PUSH_TEST_ENDPOINT } from '@/test/pushBrowser';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Opieka › Powiadomienia (P15): recipients with channels, adding a person by SMS / e-mail, channel chips, push and SMS cards, deliveries in the history, the e-mail link page */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

/** a browser that can subscribe to push (service worker, PushManager, Notification) and remembers its subscription like the real one */
function fakePushBrowser() {
  let sub: { endpoint: string; toJSON: () => unknown; unsubscribe: () => Promise<boolean> } | null = null;
  const made = {
    endpoint: 'https://push.example/device-1',
    toJSON: () => ({ endpoint: 'https://push.example/device-1', expirationTime: null, keys: { p256dh: 'BPZ3k7mY1ZbQ6kYt0Gm5l4eIhQ6Hvx6yY1c0lH1nQ2gQ8bQ1', auth: 'k8JV6sjdbhAi1OTFoZ1qXg' } }),
    unsubscribe: vi.fn(async () => { sub = null; return true; }),
  };
  const registration = { pushManager: { getSubscription: vi.fn(async () => sub), subscribe: vi.fn(async () => (sub = made)) } };
  Object.defineProperty(navigator, 'serviceWorker', { value: { register: vi.fn(async () => registration), ready: Promise.resolve(registration), getRegistration: vi.fn(async () => registration) }, configurable: true });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn(async () => 'granted') });
  return { subscription: made, registration };
}

describe('Notifications – channels (/dashboard/alerts)', () => {
  it('adds a person with an SMS number, then an e-mail channel; a bad number is a 422 shown in the form; a chip toggles the channel', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const add = vi.spyOn(api, 'addAlertRecipient');
    renderApp('/dashboard/alerts', api);
    const ch = await screen.findByTestId('alerts-channels');
    expect(ch).toHaveTextContent('Nikt jeszcze nie odbiera alarmów');
    await user.click(within(ch).getByTestId('alerts-add-recipient-open'));
    const form = within(ch).getByTestId('alerts-add-recipient');
    await user.type(within(form).getByTestId('alerts-add-name'), 'Babcia Ela');
    await user.type(within(form).getByTestId('alerts-add-address'), '500 100 200');
    await user.click(within(form).getByTestId('alerts-add-submit'));
    await waitFor(() => expect(within(ch).getByTestId('alerts-add-recipient')).toHaveTextContent(/format międzynarodowy|invalid_phone|validation/i));
    await user.clear(within(form).getByTestId('alerts-add-address'));
    await user.type(within(form).getByTestId('alerts-add-address'), '+48 500 100 200');
    await user.selectOptions(within(form).getByTestId('alerts-add-units'), 'mmol');
    await user.click(within(form).getByTestId('alerts-add-submit'));
    await waitFor(() => expect(add).toHaveBeenLastCalledWith({ name: 'Babcia Ela', locale: null, units: 'mmol', channel: { kind: 'sms', address: '+48 500 100 200' } }));
    const list = await within(ch).findByTestId('alerts-recipients');
    await waitFor(() => expect(list).toHaveTextContent('Babcia Ela'));
    expect(list).toHaveTextContent('mmol/L');
    const sms = within(list).getByTestId('alerts-channel-sms');
    expect(sms).toHaveTextContent('+48•••200');
    expect(sms).toHaveAttribute('data-on', 'true');

    // e-mail as a second channel of the same person
    await user.click(within(list).getByTestId('alerts-add-channel-open'));
    const addCh = within(list).getByTestId('alerts-add-channel');
    await user.selectOptions(within(addCh).getByTestId('alerts-channel-kind'), 'email');
    await user.type(within(addCh).getByTestId('alerts-channel-address'), 'Babcia@Example.test');
    await user.click(within(addCh).getByTestId('alerts-channel-submit'));
    await waitFor(() => expect(within(list).getByTestId('alerts-channel-email')).toHaveTextContent('ba•••@example.test'));

    // the chip turns the channel off and on again
    await user.click(within(within(list).getByTestId('alerts-channel-sms')).getByRole('button', { pressed: true }));
    await waitFor(() => expect(within(list).getByTestId('alerts-channel-sms')).toHaveAttribute('data-on', 'false'));
    expect((await api.getAlerts()).recipients[0]!.channels.find((c) => c.kind === 'sms')!.enabled).toBe(false);
  });

  it('the hint at the phone number: reply "1" / "2" only when the SMS sender takes replies (a number); a named sender gets a hint without that promise', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    for (const replies of [true, false]) {
      const view = renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); if (replies) db.alerts = { rules: {}, quiet: {}, history: [], recipients: [], smsReplies: true }; }));
      const ch = await screen.findByTestId('alerts-channels');
      await user.click(within(ch).getByTestId('alerts-add-recipient-open'));
      const hint = within(within(ch).getByTestId('alerts-add-recipient')).getByTestId('alerts-add-sms-hint');
      if (replies) expect(hint).toHaveTextContent('Odpowiedź „1” na SMS = „Zajmuję się”');
      else {
        expect(hint).not.toHaveTextContent('Odpowiedź „1”');
        expect(hint).toHaveTextContent('nie da się odpowiedzieć');
      }
      view.unmount();
    }
  });

  it('shows push for this device (unsupported in jsdom), the SMS budget and the iPhone caveat; a rule has four channel chips', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); db.alerts = { rules: {}, quiet: {}, history: [], recipients: [], smsUsed: 100 }; }));
    const ch = await screen.findByTestId('alerts-channels');
    expect(within(ch).getByTestId('alerts-push-unsupported')).toHaveTextContent('nie obsługuje push');
    expect(within(ch).getByTestId('alerts-push-iphone')).toHaveTextContent('Nie przeszkadzać');
    expect(within(ch).getByTestId('alerts-sms-usage')).toHaveTextContent('Limit SMS-ów na ten miesiąc wyczerpany');
    // PR-12: "very low" still goes by SMS after the limit is used up
    expect(within(ch).getByTestId('alerts-sms-usage')).toHaveTextContent('Bardzo niski cukier dalej idzie SMS-em');
    const low = screen.getByTestId('alert-rule-low');
    for (const name of [/Push dla „Niski cukier”/, /Telegram dla „Niski cukier”/, /SMS dla „Niski cukier”/, /E-mail dla „Niski cukier”/]) expect(within(low).getByRole('button', { name })).toBeInTheDocument();
    expect(within(low).getByRole('button', { name: /SMS dla „Niski cukier”/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByTestId('alert-rule-high')).getByRole('button', { name: /SMS dla „Wysoki cukier”/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('push on this device: one switch saves the device on the account (the shared PUT /v1/me/push-subscriptions), the owner appears with ONE push chip, and turning it off removes the device again', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const { subscription } = fakePushBrowser();
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'savePushSubscription');
    const del = vi.spyOn(api, 'deletePushSubscription');
    renderApp('/dashboard/alerts', api);
    const card = await screen.findByTestId('alerts-push', {}, { timeout: 5000 });
    const enable = await within(card).findByTestId('alerts-push-enable');
    await waitFor(() => expect(enable).toBeEnabled());
    await user.click(enable);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0]).toMatchObject({ endpoint: 'https://push.example/device-1', keys: { p256dh: expect.any(String), auth: expect.any(String) } });
    expect(await within(card).findByTestId('alerts-push-on')).toBeInTheDocument();
    expect(card).toHaveTextContent('Urządzeń z push: 1');
    // the owner is a recipient now, with the single push channel (not one per device)
    const list = await screen.findByTestId('alerts-recipients');
    expect(within(list).getAllByTestId('alerts-channel-push')).toHaveLength(1);
    expect(list).toHaveTextContent('· Ty'); // the owner of the account
    expect((await api.getAlerts()).recipients[0]).toMatchObject({ isOwner: true, channels: [{ kind: 'push', enabled: true }] });

    await user.click(within(card).getByTestId('alerts-push-disable'));
    await waitFor(() => expect(del).toHaveBeenCalledWith('https://push.example/device-1'));
    expect(subscription.unsubscribe).toHaveBeenCalled();
    await waitFor(() => expect(within(card).queryByTestId('alerts-push-on')).not.toBeInTheDocument());
    expect((await api.getAlerts()).channels.push.devices).toBe(0);
    // CONTRACT CHANGE (AUD-026): the owner keeps the push channel and its settings, marked "no devices" (it used to vanish with the last device)
    expect((await api.getAlerts()).recipients[0]!.channels).toMatchObject([{ kind: 'push', enabled: true, noDevices: true }]);
    expect(await within(list).findByTestId('alerts-push-no-devices')).toBeInTheDocument();
  });

  it('push: a server without VAPID keys says so instead of offering the switch', async () => {
    await setupI18n('pl');
    fakePushBrowser();
    renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); db.pushOff = true; }));
    const card = await screen.findByTestId('alerts-push', {}, { timeout: 5000 });
    expect(await within(card).findByTestId('alerts-push-off')).toHaveTextContent('nie włączył jeszcze push');
    expect(within(card).queryByTestId('alerts-push-enable')).not.toBeInTheDocument();
  });

  it('push and SMS: a server whose variables are incomplete says "Channel X: incomplete server configuration" (not "not enabled yet"), the other channels stay usable (QA Q14)', async () => {
    await setupI18n('pl');
    fakePushBrowser();
    renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); db.pushOff = true; db.pushMisconfigured = true; db.alerts = { ...(db.alerts ?? { rules: {}, quiet: {}, recipients: [], history: [] }), sms: false, smsMisconfigured: true }; }));
    const push = await screen.findByTestId('alerts-push-misconfigured', {}, { timeout: 5000 });
    expect(push).toHaveTextContent('Kanał push: niepełna konfiguracja serwera');
    expect(screen.queryByTestId('alerts-push-off')).not.toBeInTheDocument();
    expect(screen.queryByTestId('alerts-push-enable')).not.toBeInTheDocument();
    expect(screen.getByTestId('alerts-sms-misconfigured')).toHaveTextContent('Kanał SMS: niepełna konfiguracja serwera');
    expect(screen.queryByTestId('alerts-sms-off')).not.toBeInTheDocument();
    expect(screen.getByTestId('alerts-add-recipient-open')).toBeEnabled(); // reszta panelu działa
  });

  it('push: denied permission is shown and nothing is saved', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const { registration } = fakePushBrowser();
    (Notification.requestPermission as ReturnType<typeof vi.fn>).mockResolvedValue('denied');
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'savePushSubscription');
    renderApp('/dashboard/alerts', api);
    const card = await screen.findByTestId('alerts-push', {}, { timeout: 5000 });
    const enable = await within(card).findByTestId('alerts-push-enable');
    await waitFor(() => expect(enable).toBeEnabled());
    await user.click(enable);
    expect(await within(card).findByTestId('alerts-push-denied')).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
  });

  it('push: a closed permission prompt says "try again" (not "blocked"), saves nothing, and the next try works (QA F6)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const browser = installPushBrowser({ permission: 'default' });
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'savePushSubscription');
    renderApp('/dashboard/alerts', api);
    const card = await screen.findByTestId('alerts-push', {}, { timeout: 5000 });
    const enable = await within(card).findByTestId('alerts-push-enable');
    await waitFor(() => expect(enable).toBeEnabled());
    await user.click(enable);
    expect(await within(card).findByTestId('alerts-push-dismissed')).toHaveTextContent('Nie wybrano odpowiedzi');
    expect(within(card).queryByTestId('alerts-push-denied')).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    browser.requestPermission.mockResolvedValue('granted');
    await user.click(within(card).getByTestId('alerts-push-enable'));
    expect(await within(card).findByTestId('alerts-push-on')).toBeInTheDocument();
    expect(within(card).queryByTestId('alerts-push-dismissed')).not.toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('push off: the browser is unsubscribed even when the account side fails, and the card then shows "off" together with the error (QA F4)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const browser = installPushBrowser({ permission: 'granted' });
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/alerts', api);
    const card = await screen.findByTestId('alerts-push', {}, { timeout: 5000 });
    const enable = await within(card).findByTestId('alerts-push-enable');
    await waitFor(() => expect(enable).toBeEnabled());
    await user.click(enable);
    expect(await within(card).findByTestId('alerts-push-on')).toBeInTheDocument();
    const del = vi.spyOn(api, 'deletePushSubscription').mockRejectedValueOnce(new Error('offline'));
    await user.click(within(card).getByTestId('alerts-push-disable'));
    await waitFor(() => expect(browser.subscription.unsubscribe).toHaveBeenCalledTimes(1));
    expect(del).toHaveBeenCalledWith(PUSH_TEST_ENDPOINT);
    expect(await within(card).findByTestId('alerts-push-enable')).toBeInTheDocument();
    expect(within(card).queryByTestId('alerts-push-on')).not.toBeInTheDocument();
    expect(within(card).getByRole('alert')).toBeInTheDocument(); // the failure is reported, not swallowed
  });

  it('kosz odbiorcy otwiera potwierdzenie, Anuluj nic nie usuwa (AUD-153): the question names the person and what goes with them; only "Remove" removes', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    await api.addAlertRecipient({ name: 'Babcia Zosia', locale: null, units: null, channel: { kind: 'sms', address: '+48 500 100 200' } });
    const del = vi.spyOn(api, 'deleteAlertRecipient');
    renderApp('/dashboard/alerts', api);
    const list = await screen.findByTestId('alerts-recipients');
    await user.click(within(list).getByRole('button', { name: 'Usuń: Babcia Zosia' }));
    const ask = await screen.findByTestId('alerts-remove-confirm');
    expect(ask).toHaveTextContent('Babcia Zosia');
    expect(ask).toHaveTextContent('Dyżur');
    await user.click(within(ask).getByTestId('alerts-remove-cancel'));
    await waitFor(() => expect(screen.queryByTestId('alerts-remove-confirm')).not.toBeInTheDocument());
    expect(del).not.toHaveBeenCalled();
    expect(within(list).getByText('Babcia Zosia')).toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: 'Usuń: Babcia Zosia' }));
    await user.click(within(await screen.findByTestId('alerts-remove-confirm')).getByTestId('alerts-remove-go'));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Babcia Zosia')).not.toBeInTheDocument());
  });

  it('kosz kanału push asks first and says it removes push from ALL devices of the account (with their number); Cancel keeps them (AUD-153)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    for (const name of ['phone', 'laptop']) await api.savePushSubscription({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: 'p', auth: 'a' }, expirationTime: null, device: name });
    const owner = (await api.getAlerts()).recipients.find((r) => r.isOwner)!;
    const del = vi.spyOn(api, 'deleteAlertChannel');
    renderApp('/dashboard/alerts', api);
    const list = await screen.findByTestId('alerts-recipients');
    await user.click(within(list).getByRole('button', { name: `Usuń kanał Push: ${owner.name}` }));
    const ask = await screen.findByTestId('alerts-remove-confirm');
    expect(ask).toHaveTextContent('wszystkich urządzeń konta (2)');
    await user.click(within(ask).getByTestId('alerts-remove-cancel'));
    await waitFor(() => expect(screen.queryByTestId('alerts-remove-confirm')).not.toBeInTheDocument());
    expect(del).not.toHaveBeenCalled();
    expect((await api.getAlerts()).channels.push.devices).toBe(2);

    await user.click(within(list).getByRole('button', { name: `Usuń kanał Push: ${owner.name}` }));
    await user.click(within(await screen.findByTestId('alerts-remove-confirm')).getByTestId('alerts-remove-go'));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    expect((await api.getAlerts()).channels.push.devices).toBe(0);
  });

  it('kosz kanału SMS, e-mail i Telegram też pyta najpierw (decyzja właściciela 9.10.2026): Anuluj nic nie usuwa, „Usuń” usuwa tylko ten kanał; przy ostatnim kanale pytanie mówi, że alarm do osoby nie dojdzie', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const uncle = await api.addAlertRecipient({ name: 'Wujek Tadek', locale: null, units: null, channel: { kind: 'sms', address: '+48 600 700 800' } });
    await api.addAlertChannel(uncle.id, { kind: 'email', address: 'wujek@example.test' });
    await api.createTelegramLink(uncle.id);
    const channels = () => api.getAlerts().then((a) => a.recipients.find((r) => r.id === uncle.id)!.channels);
    const ids = Object.fromEntries((await channels()).map((c) => [c.kind, c.id]));
    expect(Object.keys(ids).sort()).toEqual(['email', 'sms', 'telegram']);
    const del = vi.spyOn(api, 'deleteAlertChannel');
    renderApp('/dashboard/alerts', api);
    const list = await screen.findByTestId('alerts-recipients');
    const trash = (ch: string) => within(list).getByRole('button', { name: `Usuń kanał ${ch}: Wujek Tadek` });
    const confirmFor = async (ch: string) => {
      await user.click(trash(ch));
      const ask = await screen.findByTestId('alerts-remove-confirm');
      await waitFor(() => expect(within(ask).getByTestId('alerts-remove-cancel')).toHaveFocus());
      return ask;
    };

    // SMS: the question names the person, the number and what bringing it back takes; Cancel keeps the channel
    let ask = await confirmFor('SMS');
    expect(ask).toHaveTextContent('Usunąć kanał SMS: Wujek Tadek?');
    expect(ask).toHaveTextContent('+48•••800');
    expect(ask).toHaveTextContent('potwierdzić kodem z SMS-a');
    expect(ask).not.toHaveTextContent('jedyny kanał');
    await user.click(within(ask).getByTestId('alerts-remove-cancel'));
    await waitFor(() => expect(screen.queryByTestId('alerts-remove-confirm')).not.toBeInTheDocument());
    expect(del).not.toHaveBeenCalled();
    expect((await channels()).map((c) => c.kind).sort()).toEqual(['email', 'sms', 'telegram']);
    // „Usuń” removes the SMS channel only
    await user.click(within(await confirmFor('SMS')).getByTestId('alerts-remove-go'));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    expect(del).toHaveBeenLastCalledWith(uncle.id, ids.sms);
    await waitFor(() => expect(within(list).queryByTestId('alerts-channel-sms')).not.toBeInTheDocument());

    // e-mail: Cancel keeps it, „Usuń” removes it
    ask = await confirmFor('E-mail');
    expect(ask).toHaveTextContent('wu•••@example.test');
    await user.click(within(ask).getByTestId('alerts-remove-cancel'));
    await waitFor(() => expect(screen.queryByTestId('alerts-remove-confirm')).not.toBeInTheDocument());
    expect(del).toHaveBeenCalledTimes(1);
    await user.click(within(await confirmFor('E-mail')).getByTestId('alerts-remove-go'));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(2));
    expect(del).toHaveBeenLastCalledWith(uncle.id, ids.email);

    // Telegram, now the only channel: the question says no alarm will reach the person; Cancel keeps it, „Usuń” removes it
    ask = await confirmFor('Telegram');
    expect(ask).toHaveTextContent('nowy link');
    expect(ask).toHaveTextContent('To jedyny kanał tej osoby');
    await user.click(within(ask).getByTestId('alerts-remove-cancel'));
    await waitFor(() => expect(screen.queryByTestId('alerts-remove-confirm')).not.toBeInTheDocument());
    expect(del).toHaveBeenCalledTimes(2);
    expect((await channels()).map((c) => c.kind)).toEqual(['telegram']);
    await user.click(within(await confirmFor('Telegram')).getByTestId('alerts-remove-go'));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(3));
    expect(del).toHaveBeenLastCalledWith(uncle.id, ids.telegram);
    expect(await channels()).toEqual([]);
  });

  it('the channel question in English and German comes from the page copy, not from the Polish text', async () => {
    for (const [lang, title] of [['en', 'Remove the SMS channel of Uncle Ted?'], ['de', 'SMS-Kanal von Uncle Ted entfernen?']] as const) {
      await setupI18n(lang);
      const user = userEvent.setup();
      const api = makeApi((db) => seedCustomer(db));
      await api.addAlertRecipient({ name: 'Uncle Ted', locale: null, units: null, channel: { kind: 'sms', address: '+44 7700 900123' } });
      const del = vi.spyOn(api, 'deleteAlertChannel');
      const view = renderApp('/dashboard/alerts', api);
      const list = await screen.findByTestId('alerts-recipients');
      await user.click(within(within(list).getByTestId('alerts-channel-sms')).getAllByRole('button').at(-1)!);
      const ask = await screen.findByTestId('alerts-remove-confirm');
      expect(ask, lang).toHaveTextContent(title);
      expect(ask, lang).not.toHaveTextContent('Usunąć');
      await user.click(within(ask).getByTestId('alerts-remove-cancel'));
      expect(del).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it('a push channel without devices (AUD-026): the owner shows a warning, and a test alarm puts "skipped (no devices)" for push in the history', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    await api.savePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/phone', keys: { p256dh: 'p', auth: 'a' }, expirationTime: null, device: 'phone' });
    await api.deletePushSubscription('https://fcm.googleapis.com/fcm/send/phone');
    const owner = (await api.getAlerts()).recipients.find((r) => r.isOwner)!;
    renderApp('/dashboard/alerts', api);
    const list = await screen.findByTestId('alerts-recipients');
    expect(await within(list).findByTestId('alerts-push-no-devices')).toHaveTextContent('żadne urządzenie');
    expect(within(list).getByTestId('alerts-channel-push')).toHaveAttribute('data-no-devices', 'true');
    await user.click(screen.getByTestId('alerts-test'));
    const hist = screen.getByTestId('alerts-history');
    await waitFor(() => expect(within(hist).getByTestId('alert-events-toggle')).toBeInTheDocument());
    await user.click(within(hist).getByTestId('alert-events-toggle'));
    expect(within(hist).getByTestId('alert-deliveries')).toHaveTextContent(`${owner.name} · Push · pominięte (brak urządzeń)`);
  });

  it('a test alarm lists deliveries per channel in the history; the owner e-mail is one of them', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db);
      db.alerts = { rules: {}, quiet: {}, history: [], recipients: [{ id: 'r-k', name: 'Kamil', enabled: true, createdAt: '2026-09-01T10:00:00.000Z', channels: [
        { id: 'c1', kind: 'telegram', address: null, label: null, priority: 10, enabled: true, verified: true, failed: false, createdAt: '2026-09-01T10:00:00.000Z', verifyStatus: 'verified', verifySentAt: null, verifyDeadline: null },
        { id: 'c2', kind: 'sms', address: '+48•••200', label: null, priority: 10, enabled: true, verified: true, failed: false, createdAt: '2026-09-01T10:00:00.000Z', verifyStatus: 'verified', verifySentAt: null, verifyDeadline: null },
        // an e-mail waiting for the confirmation (AUD-006): the test skips it, the history says why
        { id: 'c3', kind: 'email', address: 'ka•••@example.test', label: null, priority: 10, enabled: true, verified: false, failed: false, createdAt: '2026-09-01T10:00:00.000Z', verifyStatus: 'pending', verifySentAt: '2026-09-01T10:00:00.000Z', verifyDeadline: null },
      ] }] };
    });
    renderApp('/dashboard/alerts', api);
    await user.click(await screen.findByTestId('alerts-test'));
    const hist = screen.getByTestId('alerts-history');
    await waitFor(() => expect(hist).toHaveTextContent('Kamil · Telegram, SMS; e-mail'));
    await user.click(within(hist).getByTestId('alert-events-toggle'));
    const del = within(hist).getByTestId('alert-deliveries');
    expect(del).toHaveTextContent('Kamil · Telegram · doręczone');
    expect(del).toHaveTextContent('Kamil · SMS · wysłane');
    expect(del).toHaveTextContent('Kamil · E-mail · pominięte (niepotwierdzony)');
  });

  /** the account has one alarm (low, 66) nobody has taken care of; the demo token of the mock is `demo.<alarm id>` */
  const withAlarm = (db: Db) => {
    seedCustomer(db);
    const sub = db.subscription!.id;
    db.alerts = { rules: {}, quiet: {}, recipients: [], history: [{ id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'low', at: new Date().toISOString(), value: 66, status: 'sent', delivered: 'Kamil · SMS', ackedAt: null, ackedBy: null, undoneAt: null, undoneBy: null, events: [], telegram: true, email: true }] };
  };

  it('/alerts/act: the e-mail link only ASKS (opening saves nothing); the confirm button saves "On it" once with the token and offers Undo', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(withAlarm);
    const act = vi.spyOn(api, 'actOnAlert');
    renderApp('/alerts/act?token=demo.h1&action=ack', api);
    const confirm = await screen.findByTestId('alert-act-confirm');
    expect(confirm).toHaveTextContent('Potwierdź: zajmuję się');
    expect(screen.getByTestId('alert-act-ask')).toHaveTextContent('Reszta rodziny zobaczy, że działasz');
    expect(screen.getByTestId('alert-act-nosave')).toHaveTextContent('Samo otwarcie tej strony niczego nie zapisuje');
    // a link scanner that opens the page and runs its script gets here and no further: nothing was posted, the alarm is untouched
    await new Promise((r) => setTimeout(r, 50));
    expect(act).not.toHaveBeenCalled();
    expect(screen.queryByTestId('alert-act-result')).not.toBeInTheDocument();
    expect((await api.getAlerts()).history[0]!.ackedAt).toBeNull();

    await user.click(confirm);
    const res = await screen.findByTestId('alert-act-result');
    // the message comes in the ACCOUNT's language (the mock account is en) and says how long "On it" holds (low: 60 min, AUD-007)
    expect(res).toHaveTextContent(/Zapisano: zajmujesz się tym\. Ponowienia wstrzymane na 60 min\.|Saved: you are on it\. Repeats paused for 60 min\./);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledWith({ token: 'demo.h1', action: 'ack' });
    expect((await api.getAlerts()).history[0]!.ackedAt).not.toBeNull();
    expect(screen.queryByTestId('alert-act-confirm')).not.toBeInTheDocument(); // answered: the question is gone
    await user.click(screen.getByTestId('alert-act-undo'));
    await waitFor(() => expect(screen.getByTestId('alert-act-result')).toHaveTextContent(/Cofnięto\.|Undone\./));
    expect((await api.getAlerts()).history[0]!.ackedAt).toBeNull();
  });

  it('/alerts/act: "On it" from an alarm that is already over (a newer alarm of the rule came) answers "already over", changes nothing and offers no buttons (AUD-065)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      withAlarm(db);
      const old = db.alerts!.history[0]!;
      db.alerts!.history.unshift({ ...old, id: 'h2', at: new Date(Date.parse(old.at) + 3_600_000).toISOString(), events: [] });
    });
    renderApp('/alerts/act?token=demo.h1&action=ack', api);
    expect(await screen.findByTestId('alert-act-ask')).toHaveTextContent('ponowienia ucichną na 30–60 min');
    await user.click(screen.getByTestId('alert-act-confirm'));
    const res = await screen.findByTestId('alert-act-result');
    expect(res).toHaveAttribute('data-ok', 'false');
    expect(res).toHaveTextContent(/Ten alarm już minął\.|This alarm is already over\./);
    expect(screen.getByTestId('alert-act-over')).toHaveTextContent('Jeśli trwa nowy alarm, potwierdź go z jego własnej wiadomości.');
    expect(screen.queryByTestId('alert-act-undo')).not.toBeInTheDocument();
    expect(screen.queryByTestId('alert-act-ack')).not.toBeInTheDocument();
    expect((await api.getAlerts()).history.find((x) => x.id === 'h1')!.ackedAt).toBeNull();
  });

  it('/alerts/act in German: the question, the button and the hint come from the page copy (EN/PL/DE)', async () => {
    await setupI18n('de');
    renderApp('/alerts/act?token=demo.h1&action=ack', makeApi(withAlarm));
    expect(await screen.findByTestId('alert-act-confirm')).toHaveTextContent('Bestätigen: Ich kümmere mich');
    expect(screen.getByTestId('alert-act-ask')).toHaveTextContent('die Wiederholungen pausieren 30–60 Min.');
    expect(screen.getByTestId('alert-act-nosave')).toHaveTextContent('Das Öffnen dieser Seite allein speichert nichts.');
  });

  it('/alerts/act: the token travels in the URL fragment (kept out of the query, so out of Referer and access logs) and the page works from it (QA Q11)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(withAlarm);
    const act = vi.spyOn(api, 'actOnAlert');
    const view = renderApp('/alerts/act?action=snooze#token=demo.h1', api);
    await user.click(await screen.findByTestId('alert-act-confirm'));
    expect(await screen.findByTestId('alert-act-result')).toHaveAttribute('data-ok', 'true');
    expect(act).toHaveBeenCalledWith({ token: 'demo.h1', action: 'snooze' });
    view.unmount();

    renderApp('/alerts/act#token=nope', makeApi((db) => seedCustomer(db)));
    await user.click(await screen.findByTestId('alert-act-confirm'));
    expect(await screen.findByTestId('alert-act-dead')).toBeInTheDocument();
  });

  it('/alerts/act: a double click posts once, and the same link opened again after the alarm was taken answers "already"', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(withAlarm);
    const act = vi.spyOn(api, 'actOnAlert');
    const first = renderApp('/alerts/act?token=demo.h1', api); // no `action` in the link = "On it"
    await user.dblClick(await screen.findByTestId('alert-act-confirm'));
    await screen.findByTestId('alert-act-result');
    expect(act).toHaveBeenCalledTimes(1);
    first.unmount();

    // someone opens the same link again (a second family member, the same e-mail twice): asked again, the click is answered "already", nothing changes
    renderApp('/alerts/act?token=demo.h1', api);
    await user.click(await screen.findByTestId('alert-act-confirm'));
    const again = await screen.findByTestId('alert-act-result');
    expect(again).toHaveTextContent(/To już zapisane|Already saved/);
    expect(again).toHaveAttribute('data-ok', 'false');
    expect(act).toHaveBeenCalledTimes(2);
    expect((await api.getAlerts()).history[0]!.events.filter((e) => e.action === 'ack')).toHaveLength(1);
    expect(screen.queryByTestId('alert-act-confirm')).not.toBeInTheDocument();
  });

  it('/alerts/act?action=snooze and ?action=undo ask with their own button too: no state change until the click', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    for (const [action, label, reason] of [['snooze', 'Potwierdź: drzemka', /Drzemka|Snoozed/], ['undo', 'Potwierdź: cofnij', /To już zapisane|Already saved/]] as const) {
      const api = makeApi(withAlarm);
      const act = vi.spyOn(api, 'actOnAlert');
      const view = renderApp(`/alerts/act?token=demo.h1&action=${action}`, api);
      const confirm = await screen.findByTestId('alert-act-confirm');
      expect(confirm).toHaveTextContent(label);
      await new Promise((r) => setTimeout(r, 30));
      expect(act, action).not.toHaveBeenCalled();
      await user.click(confirm);
      expect(await screen.findByTestId('alert-act-result')).toHaveTextContent(reason);
      expect(act, action).toHaveBeenCalledWith({ token: 'demo.h1', action });
      expect(act, action).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it('/alerts/act: a failed request keeps the question (retry is one more click) and shows the error', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(withAlarm);
    const act = vi.spyOn(api, 'actOnAlert').mockRejectedValueOnce(new Error('offline'));
    renderApp('/alerts/act?token=demo.h1', api);
    await user.click(await screen.findByTestId('alert-act-confirm'));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('alert-act-confirm')).toBeEnabled(); // still there: tap again
    await user.click(screen.getByTestId('alert-act-confirm'));
    expect(await screen.findByTestId('alert-act-result')).toHaveAttribute('data-ok', 'true');
    expect(act).toHaveBeenCalledTimes(2);
  });

  it('/alerts/act with an invalid token: the click finds out and shows the dead-link note instead of the question; no token at all is dead at once, without a button', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const view = renderApp('/alerts/act?token=nope', makeApi((db) => seedCustomer(db)));
    await user.click(await screen.findByTestId('alert-act-confirm'));
    expect(await screen.findByTestId('alert-act-dead')).toHaveTextContent('This link has expired or is invalid');
    expect(screen.queryByTestId('alert-act-confirm')).not.toBeInTheDocument();
    view.unmount();

    renderApp('/alerts/act', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByTestId('alert-act-dead')).toBeInTheDocument();
    expect(screen.queryByTestId('alert-act-confirm')).not.toBeInTheDocument();
  });
});
