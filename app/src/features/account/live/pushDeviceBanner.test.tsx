import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { installPushBrowser, removePushBrowser } from '@/test/pushBrowser';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * Start after signing in (AUD-026): the account gets alarms by push, but THIS browser holds no subscription (signed out with "Turn off", a new phone, cleared site
 * data) – a banner says push alarms are off on this device and leads to Powiadomienia. Without a single device left it warns that push reaches nobody.
 */

afterEach(() => {
  vi.restoreAllMocks();
  removePushBrowser();
});

const OTHER = 'https://fcm.googleapis.com/fcm/send/other-phone';
const device = (endpoint: string) => ({ endpoint, keys: { p256dh: 'p', auth: 'a' }, expirationTime: null, device: 'Android' });
/** the Start page has rendered and the banner's checks (this browser's subscription, GET /v1/me/alerts) had time to finish */
async function startSettled() {
  await screen.findByTestId('start');
  await new Promise((r) => setTimeout(r, 50));
}

describe('Start: push alarms off on this device (AUD-026)', () => {
  it('a browser without a subscription, on an account whose push goes to another phone: "Push alarms are off on this device" with the way to Powiadomienia', async () => {
    await setupI18n('pl');
    installPushBrowser({ subscribed: false });
    const api = makeApi((db) => seedCustomer(db));
    await api.savePushSubscription(device(OTHER));
    renderApp('/dashboard', api);
    const banner = await screen.findByTestId('push-device-banner');
    expect(banner).toHaveTextContent('Alarmy push na tym urządzeniu są wyłączone');
    expect(banner).toHaveTextContent('na innych urządzeniach');
    expect(screen.getByTestId('push-device-banner-link')).toHaveAttribute('href', '/dashboard/alerts');
  });

  it('no device of the account has push any more (the only phone signed out with "Turn off"): the banner warns that push alarms reach nobody', async () => {
    await setupI18n('pl');
    installPushBrowser({ subscribed: false });
    const api = makeApi((db) => seedCustomer(db));
    await api.savePushSubscription(device(OTHER));
    await api.deletePushSubscription(OTHER);
    renderApp('/dashboard', api);
    const banner = await screen.findByTestId('push-device-banner');
    expect(banner).toHaveTextContent('Alarmy push na tym urządzeniu są wyłączone');
    expect(banner).toHaveTextContent('żadne urządzenie');
  });

  it('no banner on a subscribed browser (and no extra request), on an account without a push channel, or without the Push API', async () => {
    await setupI18n('pl');
    installPushBrowser({ subscribed: true });
    const subscribed = makeApi((db) => seedCustomer(db));
    await subscribed.savePushSubscription(device(OTHER));
    const read = vi.spyOn(subscribed, 'getAlerts');
    const first = renderApp('/dashboard', subscribed);
    await startSettled();
    expect(screen.queryByTestId('push-device-banner')).not.toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    first.unmount();
    removePushBrowser();

    installPushBrowser({ subscribed: false });
    const noChannel = makeApi((db) => seedCustomer(db));
    const asked = vi.spyOn(noChannel, 'getAlerts');
    const second = renderApp('/dashboard', noChannel);
    await startSettled();
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(screen.queryByTestId('push-device-banner')).not.toBeInTheDocument();
    second.unmount();
    removePushBrowser();

    const noPushApi = makeApi((db) => seedCustomer(db));
    await noPushApi.savePushSubscription(device(OTHER));
    renderApp('/dashboard', noPushApi);
    await startSettled();
    expect(screen.queryByTestId('push-device-banner')).not.toBeInTheDocument();
  });
});
