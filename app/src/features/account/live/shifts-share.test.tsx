import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Opieka › Dyżury and Opieka › Udostępnianie, with the read-only view /v/:token */

const recipients = [
  { id: 'r-kamil', name: 'Kamil', enabled: true, createdAt: '2026-09-01T10:00:00.000Z' },
  { id: 'r-ola', name: 'Ola', enabled: true, createdAt: '2026-09-02T10:00:00.000Z' },
];

describe('On-call (/dashboard/shifts)', () => {
  it('without recipients it sends you to Notifications first (any channel, not only Telegram)', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/shifts', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    const need = await screen.findByTestId('shifts-need-telegram');
    expect(screen.getByTestId('medical-notice')).toHaveTextContent('To nie wyrób medyczny.');
    expect(need).toHaveTextContent('Najpierw dodaj odbiorców alarmów');
    expect(need).toHaveTextContent('push, SMS, Telegram albo e-mail');
    expect(within(need).getByRole('link', { name: 'Przejdź do Powiadomień' })).toHaveAttribute('href', '/dashboard/alerts');
  });

  it('turns on-call on, fills in the week, swaps the current shift and sets the escalation and the night report', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.alerts = { rules: {}, quiet: {}, history: [], recipients };
    });
    const update = vi.spyOn(api, 'updateShifts');
    const swap = vi.spyOn(api, 'setShiftOverride');
    renderApp('/dashboard/shifts', api);

    const now = await screen.findByTestId('shifts-now');
    expect(now).toHaveTextContent(/Teraz dyżur nieobsadzony – alarm idzie do wszystkich/);
    expect(screen.getByTestId('shifts-enabled')).toHaveTextContent('Dyżury wyłączone');
    await user.click(screen.getByTestId('shifts-switch'));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ enabled: true }));
    expect(await screen.findByText('Alarm idzie najpierw do osoby na dyżurze.')).toBeInTheDocument();

    // the whole week: Kamil by day, Ola at night
    for (let i = 0; i < 7; i++) {
      await user.selectOptions(screen.getByTestId(`shifts-cell-day-${i}`), 'r-kamil');
      await user.selectOptions(screen.getByTestId(`shifts-cell-night-${i}`), 'r-ola');
    }
    await user.click(screen.getByTestId('shifts-save-week'));
    await waitFor(() => expect(update).toHaveBeenLastCalledWith({ week: Array.from({ length: 7 }, () => ({ day: 'r-kamil', night: 'r-ola' })) }));
    await waitFor(() => expect(screen.getByTestId('shifts-now')).toHaveTextContent(/Teraz na dyżurze: (Kamil|Ola), do/));
    const first = /Teraz na dyżurze: (Kamil|Ola)/.exec(screen.getByTestId('shifts-now').textContent ?? '')![1]!;
    const other = first === 'Kamil' ? 'r-ola' : 'r-kamil';

    // swap this shift
    await user.click(screen.getByTestId('shifts-swap'));
    await user.selectOptions(screen.getByTestId('shifts-swap-who'), other);
    await user.click(screen.getByTestId('shifts-swap-save'));
    await waitFor(() => expect(swap).toHaveBeenCalledWith(expect.objectContaining({ recipientId: other })));
    await waitFor(() => expect(screen.getByTestId('shifts-now')).toHaveTextContent(new RegExp(`Teraz na dyżurze: ${first === 'Kamil' ? 'Ola' : 'Kamil'}.*zamiana`)));

    await user.selectOptions(screen.getByTestId('shifts-escalate'), '15');
    await waitFor(() => expect(update).toHaveBeenLastCalledWith({ escalateMin: 15 }));
    await user.click(screen.getByTestId('shifts-report-switch'));
    await waitFor(() => expect(update).toHaveBeenLastCalledWith({ nightReport: true }));
    expect(await screen.findByTestId('shifts-report')).toHaveTextContent('Jeszcze nie było raportu');
  });

  it('demo scenario: the night report from this morning is shown', async () => {
    await setupI18n('en');
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.alerts = { rules: {}, quiet: {}, history: [], recipients };
      db.shifts = {
        enabled: true, dayStart: '07:00', nightStart: '22:00', escalateMin: 10, urgentAll: true, nightReport: true, overrides: [],
        week: Array.from({ length: 7 }, () => ({ day: 'r-kamil', night: 'r-ola' })),
        lastReport: { at: new Date().toISOString(), items: [{ person: 'Zosia', lines: ['A calm night.', 'Minimum 74 mg/dL at 03:12.'] }] },
      };
    });
    renderApp('/dashboard/shifts', api);
    expect(await screen.findByTestId('shifts-last-report')).toHaveTextContent(/Zosia.*A calm night\..*Minimum 74 mg\/dL/);
    expect(screen.getByTestId('shifts-now')).toHaveTextContent(/On call now: (Kamil|Ola), until .*Then (Kamil|Ola)\./);
  });
});

describe('Sharing (/dashboard/share) and the read-only view (/v/:token)', () => {
  it('"who else sees the data" names the alarm recipients of any channel neutrally, lists only the enabled ones, and says so when nobody gets alarms (P15)', async () => {
    await setupI18n('pl');
    const some = renderApp('/dashboard/share', makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.alerts = { rules: {}, quiet: {}, history: [], recipients: [{ id: 'r-ola', name: 'Ola', enabled: true, createdAt: '2026-09-02T10:00:00.000Z' }, { id: 'r-babcia', name: 'Babcia', enabled: false, createdAt: '2026-09-03T10:00:00.000Z' }] };
    }));
    const others = await screen.findByTestId('share-others');
    expect(others).toHaveTextContent('Odbiorcy alarmów (Powiadomienia): Ola');
    expect(others).not.toHaveTextContent('Babcia');
    expect(others).not.toHaveTextContent(/Telegram/);
    some.unmount();

    renderApp('/dashboard/share', makeApi((db) => { seedCustomer(db, { menu: 'all' }); db.alerts = { rules: {}, quiet: {}, history: [], recipients: [] }; }));
    expect(await screen.findByTestId('share-others')).toHaveTextContent('Nikt nie dostaje alarmów (Powiadomienia).');
  });

  it('creates a link with a PIN (shown once), lists it, opens the view with the PIN and revokes it', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.alerts = { rules: {}, quiet: {}, history: [], recipients };
    });
    const create = vi.spyOn(api, 'createShare');
    renderApp('/dashboard/share', api);

    const form = await screen.findByTestId('share-new');
    expect(screen.getByTestId('share-others')).toHaveTextContent('Odbiorcy alarmów (Powiadomienia): Kamil, Ola'); // any channel, not only Telegram (P15)
    await user.type(within(form).getByTestId('share-label'), 'dr Nowak');
    await user.click(within(form).getByTestId('share-scope-report'));
    await user.click(within(form).getByTestId('share-pin'));
    await user.click(within(form).getByTestId('share-create'));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ label: 'dr Nowak', scope: 'report', days: 30, pin: true }, expect.any(String)));
    const created = await screen.findByTestId('share-created');
    const pin = /PIN: (\d{4})/.exec(within(created).getByTestId('share-created-pin').textContent ?? '')![1]!;
    const url = within(created).getByTestId('share-created-url').textContent!;
    expect(url).toMatch(/\/v\/[A-Za-z0-9_-]{24}$/);
    await user.click(within(created).getByTestId('share-created-close'));
    const row = await screen.findByTestId('share-link');
    expect(row).toHaveTextContent(/dr Nowak.*PIN.*Raport dla lekarza.*do/);
    expect(row).toHaveTextContent('Jeszcze nie otwarty');

    // the view: PIN first, a wrong one is refused, the right one shows the report
    const token = url.split('/v/')[1]!;
    await expect(api.getSharedView(token, null)).rejects.toMatchObject({ problem: { code: 'pin_required' } });
    await expect(api.getSharedView(token, pin === '0000' ? '1111' : '0000')).rejects.toMatchObject({ problem: { code: 'pin_invalid' } });
    const view = await api.getSharedView(token, pin);
    expect(view.scope).toBe('report');
    expect(view.report!.agp).toHaveLength(48);

    await user.click(within(row).getByTestId('share-revoke'));
    await user.click(within(row).getByTestId('share-revoke-yes'));
    expect(await screen.findByText('Nie ma jeszcze żadnych linków.')).toBeInTheDocument();
    await expect(api.getSharedView(token, pin)).rejects.toMatchObject({ problem: { status: 404 } });
  });

  it('/v/:token asks for the PIN, then shows the 14-day report; a link without a PIN shows the current glucose and chart', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const withPin = await api.createShare({ label: 'dr Nowak', scope: 'report', days: 7, pin: true });
    renderApp(`/v/${withPin.link.url.split('/v/')[1]}`, api);
    const ask = await screen.findByTestId('shared-pin');
    await user.type(within(ask).getByTestId('shared-pin-input'), withPin.pin === '0000' ? '1111' : '0000');
    await user.click(within(ask).getByTestId('shared-pin-go'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Zły PIN. Zostało prób: 4.');
    // the same wrong PIN again is a new attempt (not a dead button)
    await user.type(screen.getByTestId('shared-pin-input'), withPin.pin === '0000' ? '1111' : '0000');
    await user.click(screen.getByTestId('shared-pin-go'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Zostało prób: 3.'));
    await user.clear(screen.getByTestId('shared-pin-input'));
    await user.type(screen.getByTestId('shared-pin-input'), withPin.pin!);
    await user.click(screen.getByTestId('shared-pin-go'));
    const report = await screen.findByTestId('shared-report');
    expect(report).toHaveTextContent('Raport z 14 dni');
    expect(within(report).getByTestId('shared-tir')).toHaveTextContent('W zakresie (70–180)');
    expect(within(report).getByTestId('shared-agp')).toBeInTheDocument();
  });

  it('a link without a PIN shows the current glucose; an unknown link says it does not work', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const open = await api.createShare({ label: 'Babcia', scope: 'now', days: null, pin: false });
    const { unmount } = renderApp(`/v/${open.link.url.split('/v/')[1]}`, api);
    const now = await screen.findByTestId('shared-now');
    expect(now).toHaveTextContent(/mg\/dL/);
    expect(screen.getByTestId('shared-chart')).toBeInTheDocument();
    expect(screen.getByTestId('shared-page')).not.toHaveTextContent('Link ważny do');
    unmount();
    renderApp('/v/nopeNopeNopeNopeNopeNope', api);
    expect(await screen.findByTestId('shared-gone')).toHaveTextContent('Ten link nie działa');
  });
});
