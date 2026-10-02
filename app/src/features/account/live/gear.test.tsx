import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Konfiguracja › Sprzęt i zapasy: devices from Nightscout, supplies at home, delivery, correction, reminder, history */

const DAY = 86_400_000;

describe('Devices & supplies (/dashboard/gear)', () => {
  it('nothing counted yet: devices from Nightscout, "Not counted" with "Enter stock", the reminder asks for the stock', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/gear', makeApi((db) => seedCustomer(db)));
    const dev = await screen.findByTestId('gear-devices');
    expect(within(dev).getByTestId('gear-dev-sensor')).toHaveTextContent(/Dzień (9|10) z 10/);
    expect(within(dev).getByTestId('gear-dev-site')).toHaveTextContent(/Dzień 2 z 3/);
    expect(within(dev).getByTestId('gear-dev-phone')).toHaveTextContent(/18%.*Naładuj przed nocą/);
    const sensor = screen.getByTestId('gear-supply-sensor');
    expect(sensor).toHaveTextContent('Nie liczymy');
    expect(within(sensor).getByRole('button', { name: /Podaj stan/ })).toBeInTheDocument();
    expect(screen.getByTestId('gear-reminder-text')).toHaveTextContent('Podaj stan zapasów');
    expect(screen.queryByTestId('gear-history')).not.toBeInTheDocument();
  });

  it('counted (gear scenario): how long the stock lasts, a delivery adds to it, a correction with a sensor type, the reminder', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db);
      db.supplies = { [db.subscription!.id]: { items: { sensor: { count: 2, lifeDays: 10, model: 'Dexcom G7' }, site: { count: 6, lifeDays: 3, model: null } }, reminder: { enabled: true, daysBefore: 10 }, log: [{ at: new Date(Date.now() - 9 * DAY).toISOString(), item: 'sensor', delta: -1, countAfter: 2, reason: 'used' }] } };
    });
    const delivery = vi.spyOn(api, 'addSupplyDelivery');
    const setItem = vi.spyOn(api, 'setSupplyItem');
    const reminder = vi.spyOn(api, 'setSupplyReminder');
    renderApp('/dashboard/gear', api);

    const sensor = await screen.findByTestId('gear-supply-sensor');
    expect(sensor).toHaveTextContent('Dexcom G7');
    expect(sensor).toHaveTextContent('2 szt.');
    // the sensor in use ends in ~1 day + 2 × 10 days
    expect(within(sensor).getByTestId('gear-supply-note')).toHaveTextContent(/Wystarczy na ok\. 2\d dni · do /);
    expect(screen.getByTestId('gear-supply-site')).toHaveTextContent('6 szt.');
    expect(screen.getByTestId('gear-dev-sensor')).toHaveTextContent('Sensor · Dexcom G7');
    expect(screen.getByTestId('gear-reminder-text')).toHaveTextContent(/E-mail 10 dni przed końcem zapasu wkłuć\./);
    expect(within(screen.getByTestId('gear-history')).getByText(/Wymiana zapisana w Nightscoucie/)).toBeInTheDocument();

    // a delivery: 3 sensors + 10 reservoirs (reservoirs start counting)
    await user.click(screen.getByTestId('gear-add-delivery'));
    const dd = await screen.findByTestId('gear-delivery-dialog');
    await user.type(within(dd).getByLabelText('Sensory'), '3');
    await user.type(within(dd).getByLabelText('Zbiorniki na insulinę'), '10');
    await user.click(within(dd).getByTestId('gear-delivery-save'));
    await waitFor(() => expect(screen.queryByTestId('gear-delivery-dialog')).not.toBeInTheDocument());
    expect(delivery).toHaveBeenCalledWith({ sensor: 3, reservoir: 10 }, expect.any(String), expect.any(String));
    expect(screen.getByTestId('gear-supply-sensor')).toHaveTextContent('5 szt.');
    expect(screen.getByTestId('gear-supply-reservoir')).toHaveTextContent('10 szt.');
    expect(screen.getByTestId('live-region')).toHaveTextContent('Dostawa dopisana');

    // a correction: switch to Libre 3 Plus (15 days), 4 at home
    await user.click(within(screen.getByTestId('gear-supply-sensor')).getByTestId('gear-supply-edit'));
    const di = await screen.findByTestId('gear-item-dialog');
    await user.selectOptions(within(di).getByLabelText('Rodzaj sensora'), 'FreeStyle Libre 3 Plus');
    expect(within(di).getByLabelText('Jedna sztuka wystarcza na (dni)')).toHaveValue(15);
    await user.clear(within(di).getByLabelText('Ile sztuk jest teraz w domu'));
    await user.type(within(di).getByLabelText('Ile sztuk jest teraz w domu'), '4');
    await user.click(within(di).getByTestId('gear-item-save'));
    await waitFor(() => expect(screen.queryByTestId('gear-item-dialog')).not.toBeInTheDocument());
    expect(setItem).toHaveBeenLastCalledWith({ item: 'sensor', count: 4, lifeDays: 15, model: 'FreeStyle Libre 3 Plus' }, expect.any(String));
    expect(screen.getByTestId('gear-supply-sensor')).toHaveTextContent('FreeStyle Libre 3 Plus');
    expect(within(screen.getByTestId('gear-history')).getAllByText(/Korekta stanu/)).toHaveLength(1);

    // the reminder: 14 days, then off
    await user.selectOptions(screen.getByTestId('gear-reminder-days'), '14');
    await waitFor(() => expect(reminder).toHaveBeenLastCalledWith({ enabled: true, daysBefore: 14 }, expect.any(String)));
    await user.click(screen.getByRole('switch', { name: /Przypomnienie e-mailem/ }));
    await waitFor(() => expect(screen.getByTestId('gear-reminder-text')).toHaveTextContent('Przypomnienie wyłączone.'));
    expect(reminder).toHaveBeenLastCalledWith({ enabled: false, daysBefore: 14 }, expect.any(String));
  });

  it('is translated (en)', async () => {
    await setupI18n('en');
    renderApp('/dashboard/gear', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByRole('heading', { level: 1, name: 'Devices & supplies' })).toBeInTheDocument();
    expect(await screen.findByTestId('gear-supply-site')).toHaveTextContent('Not counted');
  });
});
