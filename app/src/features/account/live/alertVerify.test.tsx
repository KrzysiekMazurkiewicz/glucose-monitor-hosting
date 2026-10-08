import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/api/mock/db';
import { seedCustomer } from '@/api/mock/seed';
import type { AlertChannelDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * Odbiorcy alarmów: potwierdzanie e-maila i SMS (AUD-006). Lista odbiorców mówi, na co czeka kanał (link, kod, okres przejściowy, wyłączony po 14 dniach,
 * wypis), wysyła prośbę ponownie i przyjmuje kod z SMS-a; strony z maila /alerts/confirm i /alerts/unsubscribe pytają, zanim cokolwiek zapiszą. PL i DE.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

const at = '2026-09-01T10:00:00.000Z';
const channel = (x: Partial<AlertChannelDto> & Pick<AlertChannelDto, 'id' | 'kind'>): AlertChannelDto => ({
  address: x.kind === 'sms' ? '+48•••200' : 'ba•••@example.test', label: null, priority: 10, enabled: true, verified: false, failed: false, createdAt: at,
  verifyStatus: 'pending', verifySentAt: at, verifyDeadline: null, ...x,
});
/** Babcia with channels in every state a family can see */
const withStates = (db: Db) => {
  seedCustomer(db);
  db.alerts = { rules: {}, quiet: {}, history: [], recipients: [
    { id: 'r-b', name: 'Babcia', enabled: true, createdAt: at, channels: [
      channel({ id: 'c-mail', kind: 'email' }),
      channel({ id: 'c-grace', kind: 'email', address: 'ol•••@example.test', verifyStatus: 'grace', verifyDeadline: '2026-10-22T10:00:00.000Z' }),
      channel({ id: 'c-lapsed', kind: 'sms', address: '+48•••300', enabled: false, verifyStatus: 'lapsed', verifyDeadline: '2026-09-15T10:00:00.000Z' }),
      channel({ id: 'c-unsub', kind: 'email', address: 'ta•••@example.test', enabled: false, verifyStatus: 'unsubscribed' }),
    ] },
  ] };
};

describe('Notifications – confirming the recipients’ e-mail and SMS (AUD-006)', () => {
  it('PL: a new SMS number waits for the code; a wrong code says how many attempts are left, the right one confirms it and the request box goes away', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const verify = vi.spyOn(api, 'verifyAlertChannel');
    renderApp('/dashboard/alerts', api);
    const ch = await screen.findByTestId('alerts-channels');
    await user.click(within(ch).getByTestId('alerts-add-recipient-open'));
    const form = within(ch).getByTestId('alerts-add-recipient');
    expect(within(form).getByTestId('alerts-add-verify-hint')).toHaveTextContent('Alarmy pójdą dopiero po potwierdzeniu');
    await user.type(within(form).getByTestId('alerts-add-name'), 'Ola');
    await user.type(within(form).getByTestId('alerts-add-address'), '+48 600 100 200');
    await user.click(within(form).getByTestId('alerts-add-submit'));
    const box = await within(ch).findByTestId('alerts-verify');
    expect(box).toHaveAttribute('data-status', 'pending');
    expect(box).toHaveTextContent('SMS +48•••200 · Czeka na potwierdzenie – na ten numer wysłaliśmy kod');
    expect(within(ch).getByTestId('alerts-channel-sms')).toHaveAttribute('data-verify', 'pending');
    expect(within(within(ch).getByTestId('alerts-channel-sms')).getByRole('button', { pressed: true })).toHaveAccessibleName(/czeka na potwierdzenie/);

    const submit = within(box).getByTestId('alerts-verify-submit');
    expect(submit).toBeDisabled(); // six digits first
    await user.type(within(box).getByTestId('alerts-verify-code'), '000000');
    await user.click(submit);
    await waitFor(() => expect(within(box).getByTestId('problem-alert')).toHaveTextContent('To nie jest kod z SMS-a'));
    expect(within(box).getByTestId('alerts-verify-attempts')).toHaveTextContent('Zostało prób: 4.');

    await user.clear(within(box).getByTestId('alerts-verify-code'));
    await user.type(within(box).getByTestId('alerts-verify-code'), '123 456');
    await user.click(within(box).getByTestId('alerts-verify-submit'));
    await waitFor(() => expect(within(ch).queryByTestId('alerts-verify')).not.toBeInTheDocument());
    expect(verify).toHaveBeenLastCalledWith(expect.any(String), expect.any(String), '123456');
    expect(within(ch).getByTestId('alerts-channel-sms')).toHaveAttribute('data-verify', 'verified');
    expect((await api.getAlerts()).recipients[0]!.channels[0]).toMatchObject({ verified: true, verifyStatus: 'verified' });
  });

  it('PL: every state has its own sentence; “Wyślij ponownie” sends a new link (the first click within a minute of the last one is refused with a reason)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(withStates);
    const resend = vi.spyOn(api, 'resendAlertChannelVerification');
    renderApp('/dashboard/alerts', api);
    const boxes = await screen.findAllByTestId('alerts-verify');
    const by = (id: string) => boxes.find((b) => b.getAttribute('data-channel-id') === id)!;
    expect(by('c-mail')).toHaveTextContent('na ten adres wysłaliśmy link. Alarmy pójdą tu dopiero po kliknięciu.');
    expect(by('c-grace')).toHaveTextContent('Niepotwierdzony – alarmy idą tu jeszcze do 22 października.');
    expect(by('c-lapsed')).toHaveTextContent('Wyłączony – odbiorca nie potwierdził adresu w 14 dni.');
    expect(within(by('c-lapsed')).getByTestId('alerts-verify-code')).toBeInTheDocument(); // SMS: the new code is entered here too
    expect(by('c-unsub')).toHaveTextContent('Odbiorca wypisał się z tych powiadomień.');
    expect(within(by('c-mail')).queryByTestId('alerts-verify-code')).not.toBeInTheDocument(); // e-mail: confirmed by the link only

    await user.click(within(by('c-mail')).getByTestId('alerts-verify-resend'));
    await waitFor(() => expect(resend).toHaveBeenCalledWith('r-b', 'c-mail'));
    await waitFor(() => expect(screen.getAllByText('Wysłaliśmy ponownie.').length).toBeGreaterThan(0)); // toast (and its live-region copy)
    const again = (await screen.findAllByTestId('alerts-verify')).find((b) => b.getAttribute('data-channel-id') === 'c-mail')!;
    await user.click(within(again).getByTestId('alerts-verify-resend'));
    await waitFor(() => expect(within(again).getByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'verification_resend_throttled'));
  });

  it('DE: the same states in German; the test of all channels skips the unconfirmed ones and the history says why', async () => {
    await setupI18n('de');
    const user = userEvent.setup();
    renderApp('/dashboard/alerts', makeApi(withStates));
    const boxes = await screen.findAllByTestId('alerts-verify');
    const by = (id: string) => boxes.find((b) => b.getAttribute('data-channel-id') === id)!;
    expect(by('c-mail')).toHaveTextContent('Wartet auf Bestätigung – an diese Adresse haben wir einen Link geschickt.');
    expect(by('c-grace')).toHaveTextContent('Nicht bestätigt – Alarme gehen noch bis 22. Oktober hierhin.');
    expect(by('c-lapsed')).toHaveTextContent('Ausgeschaltet – die Adresse wurde nicht innerhalb von 14 Tagen bestätigt.');
    expect(within(by('c-lapsed')).getByText('Code aus der SMS')).toBeInTheDocument();
    expect(by('c-unsub')).toHaveTextContent('Die Person hat sich von diesen Benachrichtigungen abgemeldet.');
    expect(within(by('c-mail')).getByTestId('alerts-verify-resend')).toHaveTextContent('Erneut senden');

    await user.click(screen.getByTestId('alerts-test'));
    const hist = screen.getByTestId('alerts-history');
    await user.click(await within(hist).findByTestId('alert-events-toggle'));
    const del = within(hist).getByTestId('alert-deliveries');
    expect(del).toHaveTextContent('Babcia · E-Mail · übersprungen (nicht bestätigt)');
    expect(del.querySelectorAll('[data-status="sent"]')).toHaveLength(2); // only the grace e-mail (alarms still go there) and the owner's e-mail
  });

  it('PL: the 21st test of the day is refused with its own sentence (429 test_daily_limit)', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/alerts', makeApi((db) => {
      seedCustomer(db);
      const sub = db.subscription!.id;
      const t = Date.now() - 2 * 3_600_000;
      db.alerts = { rules: {}, quiet: {}, recipients: [], history: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'test' as const, at: new Date(t + i * 120_000).toISOString(), value: null, status: 'sent' as const, delivered: 'e-mail', ackedAt: null, ackedBy: null, undoneAt: null, undoneBy: null, events: [], telegram: true, email: true })) };
    }));
    await user.click(await screen.findByTestId('alerts-test'));
    const preview = screen.getByTestId('alerts-preview');
    await waitFor(() => expect(within(preview).getByTestId('problem-alert')).toHaveTextContent('Dzisiejszy limit testów jest wyczerpany'));
  });
});

describe('/alerts/confirm and /alerts/unsubscribe – the recipient’s links from the e-mails', () => {
  it('PL: opening the confirmation link saves nothing; the button confirms the address once; a used link says so', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(withStates);
    const confirm = vi.spyOn(api, 'confirmAlertChannel');
    renderApp('/alerts/confirm#token=demo-confirm.c-mail', api);
    const page = await screen.findByTestId('alert-channel');
    expect(page).toHaveTextContent('Ktoś dodał ten adres jako odbiorcę powiadomień GlucareHub');
    expect(page).toHaveTextContent('Samo otwarcie tej strony niczego nie zapisuje.');
    expect(confirm).not.toHaveBeenCalled();
    await user.click(within(page).getByTestId('alert-channel-confirm'));
    expect(await within(page).findByTestId('alert-channel-done')).toHaveTextContent('Dziękujemy – adres potwierdzony.');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith({ token: 'demo-confirm.c-mail' });
    expect((await api.getAlerts()).recipients[0]!.channels.find((c) => c.id === 'c-mail')).toMatchObject({ verified: true, verifyStatus: 'verified' });
  });

  it('PL: a dead or used confirmation link explains itself instead of asking; no token at all is dead at once', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(withStates);
    await api.confirmAlertChannel({ token: 'demo-confirm.c-mail' });
    renderApp('/alerts/confirm#token=demo-confirm.c-mail', api);
    await user.click(await screen.findByTestId('alert-channel-confirm'));
    expect(await screen.findByTestId('alert-channel-dead')).toHaveTextContent('Ten link został już użyty – adres jest potwierdzony.');
    renderApp('/alerts/confirm', makeApi(withStates));
    expect((await screen.findAllByTestId('alert-channel-dead')).at(-1)).toHaveTextContent('Ten link jest nieprawidłowy.');
  });

  it('DE: the unsubscribe link asks first, then switches the e-mail channel off (the family sees “abgemeldet”)', async () => {
    await setupI18n('de');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      withStates(db);
      db.alerts!.recipients[0]!.channels![0] = channel({ id: 'c-mail', kind: 'email', verified: true, verifyStatus: 'verified', verifySentAt: null });
    });
    renderApp('/alerts/unsubscribe#token=demo-unsub.c-mail', api);
    const page = await screen.findByTestId('alert-channel');
    expect(page).toHaveAttribute('data-mode', 'unsubscribe');
    expect(page).toHaveTextContent('Du möchtest diese Benachrichtigungen nicht?');
    expect((await api.getAlerts()).recipients[0]!.channels[0]).toMatchObject({ enabled: true, verifyStatus: 'verified' });
    await user.click(within(page).getByTestId('alert-channel-confirm'));
    expect(await within(page).findByTestId('alert-channel-done')).toHaveTextContent('Abgemeldet. Wir senden keine Benachrichtigungen mehr an diese Adresse.');
    expect((await api.getAlerts()).recipients[0]!.channels[0]).toMatchObject({ enabled: false, verified: false, verifyStatus: 'unsubscribed' });
  });
});
