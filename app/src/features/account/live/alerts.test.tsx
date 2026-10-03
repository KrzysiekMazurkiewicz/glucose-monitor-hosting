import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Opieka › Powiadomienia: rules with thresholds and channels, quiet hours, Telegram recipients by link, test, history */

describe('Notifications (/dashboard/alerts)', () => {
  it('default rules: safety ones free and on; switching a rule off and changing a threshold saves at once', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'updateAlerts');
    renderApp('/dashboard/alerts', api);

    const urgent = await screen.findByTestId('alert-rule-urgent_low');
    expect(urgent).toHaveTextContent('Bardzo niski cukier');
    expect(urgent).toHaveTextContent('Za darmo');
    expect(urgent).toHaveTextContent('Poniżej 54 mg/dL');
    expect(urgent).toHaveTextContent('Przebija godziny ciszy');
    expect(screen.getByTestId('alerts-disclaimer')).toHaveTextContent('Alarmy z aplikacji CGM zostaw włączone');
    expect(within(screen.getByTestId('alert-rule-fast_drop')).getByRole('switch')).toHaveAttribute('aria-checked', 'false');

    // low: threshold 70 → 80
    const low = screen.getByTestId('alert-rule-low');
    await user.selectOptions(within(low).getByTestId('alert-threshold'), '80');
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ rules: [{ rule: 'low', enabled: true, threshold: 80, telegram: true, email: false }] }, expect.any(String)));
    await waitFor(() => expect(screen.getByTestId('alert-rule-low')).toHaveTextContent('Poniżej 80 mg/dL'));

    // e-mail for "Missing data" off, then "High" off
    await user.click(within(screen.getByTestId('alert-rule-no_data')).getByRole('button', { name: /E-mail dla „Brak danych”/ }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ rules: [expect.objectContaining({ rule: 'no_data', email: false })] }, expect.any(String)));
    await user.click(within(screen.getByTestId('alert-rule-high')).getByRole('switch'));
    await waitFor(() => expect(within(screen.getByTestId('alert-rule-high')).getByRole('switch')).toHaveAttribute('aria-checked', 'false'));
    expect(within(screen.getByTestId('alert-rule-high')).queryByTestId('alert-threshold')).not.toBeInTheDocument();

    // quiet hours 23:00
    await user.selectOptions(screen.getByTestId('alerts-quiet-start'), '23:00');
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ quiet: { enabled: true, start: '23:00', end: '07:00' } }, expect.any(String)));
    expect(screen.getByTestId('alerts-history')).toHaveTextContent('Jeszcze nic nie wysłaliśmy.');
  });

  it('Telegram: a one-off link with QR, the person who pressed Start joins; mute, test, history', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/alerts', api);
    const ch = await screen.findByTestId('alerts-channels');
    expect(ch).toHaveTextContent('Nikt jeszcze nie dołączył na Telegramie.');
    await user.click(within(ch).getByTestId('alerts-add-telegram'));
    const link = await within(ch).findByTestId('alerts-link');
    expect(within(link).getByRole('link', { name: /Otwórz Telegram/ })).toHaveAttribute('href', expect.stringContaining('https://t.me/GlucoHostBot?start='));
    expect(within(link).getByTestId('alerts-qr')).toBeInTheDocument();
    // the demo: someone pressed Start – the list refreshes by itself
    await waitFor(() => expect(within(ch).getByTestId('alerts-recipients')).toHaveTextContent('Kamil'), { timeout: 7000 });
    expect(within(ch).queryByTestId('alerts-link')).not.toBeInTheDocument();

    await user.click(within(ch).getByRole('button', { name: /Wycisz\s?: Kamil/ }));
    await waitFor(() => expect(within(ch).getByTestId('alerts-recipients')).toHaveTextContent('Kamil · wyciszony'));

    await user.click(screen.getByTestId('alerts-test'));
    await waitFor(() => expect(screen.getByTestId('alerts-history')).toHaveTextContent(/Test.*e-mail · dostarczone/));
    await user.click(screen.getByTestId('alerts-test'));
    expect(await within(screen.getByTestId('alerts-preview')).findByText(/Test poszedł przed chwilą/)).toBeInTheDocument();
  }, 15_000);

  it('alerts scenario: a low going on now, history with who answered', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db);
      const sub = db.subscription!.id;
      db.alerts = {
        rules: {}, quiet: {}, active: { [sub]: ['low'] },
        recipients: [{ id: 'r1', name: 'Ola', enabled: true, createdAt: new Date().toISOString() }],
        history: [{ id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'urgent_low', at: new Date().toISOString(), value: 52, status: 'sent', delivered: 'Ola · Telegram', ackedAt: new Date().toISOString(), ackedBy: 'Ola', telegram: true, email: false }],
      };
    });
    renderApp('/dashboard/alerts', api);
    expect(within(await screen.findByTestId('alert-rule-low')).getByTestId('alert-active')).toHaveTextContent('Trwa teraz');
    expect(screen.getByTestId('alerts-history')).toHaveTextContent(/Bardzo niski cukier 52 mg\/dL/);
    expect(screen.getByTestId('alerts-history')).toHaveTextContent('Ola · Telegram · dostarczone · potwierdził(a): Ola');
  });

  it('Telegram not enabled on the server: says so, e-mail stays; translated (en)', async () => {
    await setupI18n('en');
    renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); db.alerts = { rules: {}, quiet: {}, recipients: [], history: [], telegram: false }; }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Notifications' })).toBeInTheDocument();
    expect(await screen.findByTestId('alerts-telegram-off')).toHaveTextContent('has not enabled Telegram yet');
  });
});
