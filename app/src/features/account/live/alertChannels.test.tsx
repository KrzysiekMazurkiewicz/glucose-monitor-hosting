import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('shows push for this device (unsupported in jsdom), the SMS budget and the iPhone caveat; a rule has four channel chips', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); db.alerts = { rules: {}, quiet: {}, history: [], recipients: [], smsUsed: 100 }; }));
    const ch = await screen.findByTestId('alerts-channels');
    expect(within(ch).getByTestId('alerts-push-unsupported')).toHaveTextContent('nie obsługuje push');
    expect(within(ch).getByTestId('alerts-push-iphone')).toHaveTextContent('Nie przeszkadzać');
    expect(within(ch).getByTestId('alerts-sms-usage')).toHaveTextContent('Limit SMS-ów na ten miesiąc wyczerpany');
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
    expect((await api.getAlerts()).recipients[0]!.channels).toEqual([]);
  });

  it('push: a server without VAPID keys says so instead of offering the switch', async () => {
    await setupI18n('pl');
    fakePushBrowser();
    renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); db.pushOff = true; }));
    const card = await screen.findByTestId('alerts-push', {}, { timeout: 5000 });
    expect(await within(card).findByTestId('alerts-push-off')).toHaveTextContent('nie włączył jeszcze push');
    expect(within(card).queryByTestId('alerts-push-enable')).not.toBeInTheDocument();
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

  it('a test alarm lists deliveries per channel in the history; the owner e-mail is one of them', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db);
      db.alerts = { rules: {}, quiet: {}, history: [], recipients: [{ id: 'r-k', name: 'Kamil', enabled: true, createdAt: '2026-09-01T10:00:00.000Z', channels: [
        { id: 'c1', kind: 'telegram', address: null, label: null, priority: 10, enabled: true, verified: true, failed: false, createdAt: '2026-09-01T10:00:00.000Z' },
        { id: 'c2', kind: 'sms', address: '+48•••200', label: null, priority: 10, enabled: true, verified: false, failed: false, createdAt: '2026-09-01T10:00:00.000Z' },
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
  });

  it('/alerts/act: the e-mail link saves "On it" with the token and offers Undo; a dead token says so', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db);
      const sub = db.subscription!.id;
      db.alerts = { rules: {}, quiet: {}, recipients: [], history: [{ id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'low', at: new Date().toISOString(), value: 66, status: 'sent', delivered: 'Kamil · SMS', ackedAt: null, ackedBy: null, undoneAt: null, undoneBy: null, events: [], telegram: true, email: true }] };
    });
    renderApp('/alerts/act?token=demo.h1&action=ack', api);
    const res = await screen.findByTestId('alert-act-result');
    expect(res).toHaveTextContent(/Zapisano: zajmujesz się tym\.|Saved: you are on it\./); // the message comes in the ACCOUNT's language (the mock account is en)
    expect((await api.getAlerts()).history[0]!.ackedAt).not.toBeNull();
    await user.click(screen.getByTestId('alert-act-undo'));
    await waitFor(() => expect(screen.getByTestId('alert-act-result')).toHaveTextContent(/Cofnięto\.|Undone\./));
    expect((await api.getAlerts()).history[0]!.ackedAt).toBeNull();
  });

  it('/alerts/act with an invalid token shows the dead-link note', async () => {
    await setupI18n('en');
    renderApp('/alerts/act?token=nope', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByTestId('alert-act-dead')).toHaveTextContent('This link has expired or is invalid');
  });
});
