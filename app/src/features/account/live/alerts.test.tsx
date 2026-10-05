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
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ rules: [{ rule: 'low', enabled: true, threshold: 80, telegram: true, email: false, sms: true, push: true }] }, expect.any(String)));
    await waitFor(() => expect(screen.getByTestId('alert-rule-low')).toHaveTextContent('Poniżej 80 mg/dL'));

    // e-mail for "Missing data" off, then "High" off
    await user.click(within(screen.getByTestId('alert-rule-no_data')).getByRole('button', { name: /E-mail dla „Brak danych”/ }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ rules: [expect.objectContaining({ rule: 'no_data', email: false })] }, expect.any(String)));
    await user.click(within(screen.getByTestId('alert-rule-high')).getByRole('switch'));
    await waitFor(() => expect(within(screen.getByTestId('alert-rule-high')).getByRole('switch')).toHaveAttribute('aria-checked', 'false'));
    expect(within(screen.getByTestId('alert-rule-high')).queryByTestId('alert-threshold')).not.toBeInTheDocument();

    // quiet hours 23:00
    await user.selectOptions(screen.getByTestId('alerts-quiet-start'), '23:00');
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ quiet: { enabled: true, start: '23:00', end: '07:00', muteLow: false } }, expect.any(String)));
    expect(screen.getByTestId('alerts-history')).toHaveTextContent('Jeszcze nic nie wysłaliśmy.');
  });

  it('quiet hours: low comes through by default; "silence low at night" is the parent’s choice and saves at once', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'updateAlerts');
    renderApp('/dashboard/alerts', api);

    const quiet = await screen.findByTestId('alerts-quiet');
    const mute = within(quiet).getByTestId('alerts-quiet-mute-low');
    expect(mute).toHaveAttribute('aria-checked', 'false');
    expect(mute).toHaveAccessibleName('Wyciszaj niski cukier w godzinach ciszy');
    expect(within(quiet).getByTestId('alerts-quiet-low')).toHaveTextContent('Wyłączone: alarm „Niski cukier” dochodzi też w godzinach ciszy.');
    expect(within(quiet).getByTestId('alerts-quiet-text')).toHaveTextContent('dochodzą tylko brak danych, bardzo niski i niski cukier');
    expect(screen.getByTestId('alert-rule-low')).toHaveTextContent('Przebija godziny ciszy');
    expect(screen.getByTestId('alert-rule-high')).not.toHaveTextContent('Przebija godziny ciszy');

    await user.click(mute);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ quiet: { enabled: true, start: '22:00', end: '07:00', muteLow: true } }, expect.any(String)));
    await waitFor(() => expect(within(screen.getByTestId('alerts-quiet')).getByTestId('alerts-quiet-mute-low')).toHaveAttribute('aria-checked', 'true'));
    expect(within(screen.getByTestId('alerts-quiet')).getByTestId('alerts-quiet-low')).toHaveTextContent('Bardzo niski cukier i brak danych dochodzą zawsze.');
    expect(screen.getByTestId('alerts-quiet-text')).toHaveTextContent('dochodzą tylko brak danych i bardzo niski cukier');
    expect(screen.getByTestId('alert-rule-low')).not.toHaveTextContent('Przebija godziny ciszy');
    expect(screen.getByTestId('alert-rule-urgent_low')).toHaveTextContent('Przebija godziny ciszy');
    expect((await api.getAlerts()).items[0]!.quiet.muteLow).toBe(true);

    // quiet hours off: the option does not apply, so it is not shown
    await user.click(within(screen.getByTestId('alerts-quiet')).getByTestId('alerts-quiet-switch'));
    await waitFor(() => expect(within(screen.getByTestId('alerts-quiet')).queryByTestId('alerts-quiet-mute-low')).not.toBeInTheDocument());
    expect(save).toHaveBeenLastCalledWith({ quiet: { enabled: false, start: '22:00', end: '07:00', muteLow: true } }, expect.any(String));
  });

  it('quiet hours saved before the option existed read as "do not silence low"; translated (de)', async () => {
    await setupI18n('de');
    renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); db.alerts = { rules: {}, quiet: { [db.subscription!.id]: { enabled: true, start: '21:00', end: '06:00' } }, recipients: [], history: [] }; }));
    const quiet = await screen.findByTestId('alerts-quiet');
    expect(within(quiet).getByTestId('alerts-quiet-mute-low')).toHaveAttribute('aria-checked', 'false');
    expect(within(quiet).getByTestId('alerts-quiet-low')).toHaveTextContent('Niedrigen Zucker nachts auch stummschalten');
    expect(within(quiet).getByTestId('alerts-quiet-text')).toHaveTextContent('sehr niedriger und niedriger Zucker');
  });

  it('Telegram: a one-off link with QR, the person who pressed Start joins; mute, test, history', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/alerts', api);
    const ch = await screen.findByTestId('alerts-channels');
    expect(ch).toHaveTextContent('Nikt jeszcze nie odbiera alarmów');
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
        history: [{ id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'urgent_low', at: new Date().toISOString(), value: 52, status: 'sent', delivered: 'Ola · Telegram', ackedAt: new Date().toISOString(), ackedBy: 'Ola', undoneAt: null, undoneBy: null, events: [{ action: 'ack', by: 'Ola', at: new Date().toISOString() }], telegram: true, email: false }],
      };
    });
    renderApp('/dashboard/alerts', api);
    expect(within(await screen.findByTestId('alert-rule-low')).getByTestId('alert-active')).toHaveTextContent('Trwa teraz');
    expect(screen.getByTestId('alerts-history')).toHaveTextContent(/Bardzo niski cukier 52 mg\/dL/);
    expect(screen.getByTestId('alerts-history')).toHaveTextContent('Ola · Telegram · dostarczone · potwierdził(a): Ola');
  });

  it('undone acknowledgement is not shown as confirmed', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db);
      const sub = db.subscription!.id;
      db.alerts = {
        rules: {}, quiet: {}, active: {},
        recipients: [],
        history: [{ id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'urgent_low', at: new Date().toISOString(), value: 52, status: 'sent', delivered: 'Telegram', ackedAt: null, ackedBy: null, undoneAt: new Date().toISOString(), undoneBy: 'Ola', events: [{ action: 'undo', by: 'Ola', at: new Date().toISOString() }], telegram: true, email: false }],
      };
    });
    renderApp('/dashboard/alerts', api);
    const hist = await screen.findByTestId('alerts-history');
    expect(hist).toHaveTextContent(/Bardzo niski cukier 52 mg\/dL/);
    expect(hist).not.toHaveTextContent('potwierdził');
    expect(hist).not.toHaveTextContent('Ola');
  });

  it('event timeline: ack, undo, ack again – header follows the last event; the list is a button with aria-expanded', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const at = (hm: string) => `2026-10-04T${hm}:00.000Z`;
    const api = makeApi((db) => {
      seedCustomer(db);
      const sub = db.subscription!.id;
      db.alerts = {
        rules: {}, quiet: {}, recipients: [],
        history: [{
          id: 'h1', subscriptionId: sub, subdomain: db.instance!.subdomain, rule: 'urgent_low', at: at('14:07'), value: 52, status: 'sent', delivered: 'Telegram',
          ackedAt: at('14:10'), ackedBy: 'Krzychu', undoneAt: at('14:09'), undoneBy: 'Krzychu', telegram: true, email: false,
          events: [
            { action: 'delivered', by: 'Ola', channel: 'telegram', at: at('14:07') },
            { action: 'delivered', by: 'kamil@example.com', channel: 'email', at: at('14:07') },
            { action: 'ack', by: 'Krzychu', at: at('14:08') },
            { action: 'undo', by: 'Krzychu', at: at('14:09') },
            { action: 'ack', by: 'Krzychu', at: at('14:10') },
            { action: 'delivered', by: 'Basia', channel: 'telegram', at: at('14:11') },
          ],
        }],
      };
    });
    renderApp('/dashboard/alerts', api);
    const hist = await screen.findByTestId('alerts-history');
    expect(hist).toHaveTextContent('potwierdził(a): Krzychu');
    expect(hist).not.toHaveTextContent('cofnął');
    expect(hist).not.toHaveTextContent('Basia');
    expect(hist).not.toHaveTextContent('kamil@example.com');
    const toggle = within(hist).getByTestId('alert-events-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAccessibleName('Oś zdarzeń');
    expect(toggle.className).toMatch(/focus-visible:outline/);
    expect(toggle.className).toMatch(/min-h-11/);
    expect(toggle.className).toMatch(/w-full/);
    expect(within(hist).queryByTestId('alert-events')).not.toBeInTheDocument();

    toggle.focus();
    expect(toggle).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = within(hist).getByTestId('alert-events');
    expect(within(panel).getByRole('heading', { name: 'Dostali' })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Co kto kliknął' })).toBeInTheDocument();
    const got = within(panel).getByTestId('alert-delivered');
    const clicks = within(panel).getByTestId('alert-clicks');
    expect(got.tagName).toBe('UL');
    expect(clicks.tagName).toBe('UL');
    expect(within(got).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Ola - Telegram - 14:07',
      'kamil@example.com - E-mail - 14:07',
      'Basia - Telegram - 14:11',
    ]);
    expect(within(clicks).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Krzychu: zajmuje się - 14:08',
      'Krzychu: cofnął - 14:09',
      'Krzychu: zajmuje się - 14:10',
    ]);

    document.documentElement.dataset['theme'] = 'dark';
    expect(clicks).toHaveTextContent('Krzychu: cofnął - 14:09');
    expect(clicks.className).toMatch(/bg-surface2/);
    expect(clicks.className).toMatch(/text-foreground/);
    expect(got.className).toMatch(/bg-surface2/);
    document.documentElement.dataset['theme'] = 'light';

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(hist).queryByTestId('alert-events')).not.toBeInTheDocument();
    expect(hist).toHaveTextContent('potwierdził(a): Krzychu');
  });

  it('Telegram not enabled on the server: says so, e-mail stays; translated (en)', async () => {
    await setupI18n('en');
    renderApp('/dashboard/alerts', makeApi((db) => { seedCustomer(db); db.alerts = { rules: {}, quiet: {}, recipients: [], history: [], telegram: false }; }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Notifications' })).toBeInTheDocument();
    expect(await screen.findByTestId('alerts-telegram-off')).toHaveTextContent('has not enabled Telegram yet');
  });
});
