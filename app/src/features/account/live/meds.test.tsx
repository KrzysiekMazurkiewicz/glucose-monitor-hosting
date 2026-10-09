import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@/api/mock/db';
import { seedCustomer } from '@/api/mock/seed';
import { ApiError, makeProblem } from '@/api/problem';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { dayBounds, dayKey, utcToZonedInput, zonedToUtc } from './medsModel';

/* Zdrowie › Leki i pomiary (/dashboard/meds): medication, the one-click intake and its undo, readings, the history, edit and delete */

const WAW = 'Europe/Warsaw';
const MIN = 60_000;
const DAY = 86_400_000;
const ago = (min: number) => new Date(Date.now() - min * MIN).toISOString();
const input = (minAgo: number) => utcToZonedInput(Date.now() - minAgo * MIN, WAW);
const seed = (db: Db) => { seedCustomer(db, { menu: 'all' }); };

function twoPeople(db: Db) {
  seedCustomer(db, { menu: 'all' });
  db.others = [{ subscription: structuredClone(db.subscription!), instance: { ...structuredClone(db.instance!), id: 'ins_second', subdomain: 'second-kid', url: 'https://second-kid.example.test' }, backups: [], provisioning: null }];
  db.others[0]!.subscription.id = 'sub_second';
  db.instanceOrder = [db.subscription!.id, 'sub_second'];
}

const NOVO = { name: 'Novorapid', kind: 'insulin_rapid', unit: 'u', defaultDose: 4 } as const;

/** the list is read again after every save, and the older entries stay on the screen meanwhile: wait for the entry itself, not for "some entry" */
const entry = (match: (row: HTMLElement) => boolean) => waitFor(() => {
  const row = screen.getAllByTestId('meds-entry').find(match);
  expect(row).toBeDefined();
  return row!;
});

describe('Medication and one-click intake (/dashboard/meds)', () => {
  it('adds a medication, saves an intake with one click, offers Undo; a double click is one entry', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => { seed(db); db.flags.latencyMs = 40; }); // the second click of a double click arrives while the first request is still on its way
    const create = vi.spyOn(api, 'createIntake');
    renderApp('/dashboard/meds', api);
    expect(await screen.findByTestId('meds-empty')).toHaveTextContent('Nie masz jeszcze żadnych leków');
    expect(screen.getByTestId('medical-notice')).toHaveTextContent('To nie wyrób medyczny.');
    expect(screen.getByTestId('meds-privacy')).toHaveTextContent('Nie trafiają do Nightscouta');

    await user.click(screen.getByTestId('meds-add-med'));
    const dlg = await screen.findByTestId('med-dialog');
    expect(within(dlg).getByLabelText('Nazwa')).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Nazwa'), 'Novorapid');
    await user.type(within(dlg).getByLabelText(/Dawka domyślna/), '4');
    await user.click(within(dlg).getByTestId('meds-save'));
    const card = await screen.findByTestId('med-card');
    expect(await screen.findByTestId('toast')).toHaveTextContent('Zapisano lek.');
    expect(card).toHaveTextContent('Novorapid');
    expect(card).toHaveTextContent('Insulina szybka');
    expect(card).toHaveTextContent('Dawka domyślna: 4 j.');
    expect(within(card).getByTestId('med-last')).toHaveTextContent('Jeszcze nie zapisano przyjęcia');
    expect(within(card).getByTestId('med-quick')).toHaveAccessibleName('Zapisz przyjęcie: Novorapid, 4 j.');

    await user.dblClick(within(card).getByTestId('med-quick'));
    const undo = await screen.findByTestId('meds-undo');
    expect(undo).toHaveTextContent(/Zapisano przyjęcie: Novorapid, 4 j., \d{2}:\d{2}\./);
    expect(create).toHaveBeenCalledTimes(1);
    const rows = await screen.findAllByTestId('meds-entry');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveAttribute('data-kind', 'intake');
    expect(rows[0]).toHaveTextContent('Novorapid');
    expect(within(rows[0]!).getByTestId('meds-entry-value')).toHaveTextContent('4 j.');
    await waitFor(() => expect(within(screen.getByTestId('med-card')).getByTestId('med-last')).toHaveTextContent(/^Ostatnio: /));

    await user.click(within(undo).getByTestId('meds-undo-btn'));
    await waitFor(() => expect(screen.queryByTestId('meds-entry')).not.toBeInTheDocument());
    expect(screen.queryByTestId('meds-undo')).not.toBeInTheDocument();
    expect(screen.getByTestId('meds-history-empty')).toHaveTextContent('Brak wpisów w tym zakresie.');
    expect(within(screen.getByTestId('med-card')).getByTestId('med-last')).toHaveTextContent('Jeszcze nie zapisano przyjęcia');
  });

  it('a medication without a default dose asks for the dose; another time and dose are checked before the request and saved on the person\'s clock', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(seed);
    await api.createMedication({ name: 'Metformina', kind: 'oral', unit: 'tab' });
    const nova = await api.createMedication(NOVO);
    const create = vi.spyOn(api, 'createIntake');
    renderApp('/dashboard/meds', api);
    const cards = await screen.findAllByTestId('med-card');
    expect(cards.map((c) => within(c).getByTestId('med-name-text').textContent)).toEqual(['Metformina', 'Novorapid']);
    expect(cards[0]).toHaveTextContent('Bez dawki domyślnej');
    expect(within(cards[0]!).getByTestId('med-quick')).toHaveTextContent('Zapisz przyjęcie…'); // opens the dialog instead of saving blindly
    expect(within(cards[0]!).queryByTestId('med-other')).not.toBeInTheDocument();

    await user.click(within(cards[1]!).getByTestId('med-other'));
    const dlg = await screen.findByTestId('intake-dialog');
    expect(dlg).toHaveTextContent('Czas jest w strefie osoby: Europe/Warsaw.');
    const dose = within(dlg).getByTestId('intake-dose');
    expect(dose).toHaveValue('4');

    await user.clear(dose);
    await user.type(dose, '0');
    await user.click(within(dlg).getByTestId('meds-save'));
    expect(await within(dlg).findByText('Dawka musi być większa od 0 i nie większa niż 300 j.')).toBeInTheDocument();
    expect(dose).toHaveAttribute('aria-invalid', 'true');
    expect(create).not.toHaveBeenCalled();

    await user.clear(dose);
    await user.type(dose, '5,5');
    fireEvent.change(within(dlg).getByTestId('intake-when'), { target: { value: utcToZonedInput(Date.now() + 30 * MIN, WAW) } });
    await user.click(within(dlg).getByTestId('meds-save'));
    expect(await within(dlg).findByText('Czas nie może być późniejszy niż za 5 minut.')).toBeInTheDocument();
    expect(within(dlg).queryByText(/Dawka musi być/)).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();

    const typed = input(120);
    fireEvent.change(within(dlg).getByTestId('intake-when'), { target: { value: typed } });
    await user.type(within(dlg).getByTestId('intake-note'), 'po obiedzie');
    await user.click(within(dlg).getByTestId('meds-save'));
    await waitFor(() => expect(screen.queryByTestId('intake-dialog')).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ medicationId: nova.id, dose: 5.5, at: zonedToUtc(typed, WAW)!.toISOString(), note: 'po obiedzie' }), expect.any(String));
    const row = (await screen.findAllByTestId('meds-entry'))[0]!;
    expect(row).toHaveTextContent('Novorapid');
    expect(within(row).getByTestId('meds-entry-value')).toHaveTextContent('5,5 j.');
    expect(within(row).getByTestId('meds-entry-note')).toHaveTextContent('po obiedzie');
  });

  it('the server\'s problem is said in words (here: an archived medication) and nothing is shown as saved', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(seed);
    await api.createMedication(NOVO);
    vi.spyOn(api, 'createIntake').mockRejectedValueOnce(new ApiError(makeProblem('medication_archived', 409, 'archived')));
    renderApp('/dashboard/meds', api);
    await user.click(await screen.findByTestId('med-quick'));
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'medication_archived');
    expect(alert).toHaveTextContent('Ten lek jest zarchiwizowany. Przywróć go, żeby zapisać przyjęcie.');
    expect(screen.queryByTestId('meds-undo')).not.toBeInTheDocument();
    expect(screen.queryByTestId('meds-entry')).not.toBeInTheDocument();
  });
});

describe('Readings next to glucose', () => {
  it('glucose is shown as it was typed, with one conversion beside it; blood pressure; every field is checked first', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => { seed(db); db.instance!.settings = { ...db.instance!.settings, units: 'mmol' }; });
    const create = vi.spyOn(api, 'createReading');
    renderApp('/dashboard/meds', api);
    await user.click(await screen.findByTestId('meds-add-reading'));
    let dlg = await screen.findByTestId('reading-dialog');
    expect(within(dlg).getByTestId('reading-unit-mmol')).toHaveAttribute('aria-pressed', 'true'); // the units of the instance
    expect(within(dlg).getByTestId('reading-hba1c-hint')).toHaveTextContent('HbA1c zapisujesz w Dzienniku');
    expect(within(dlg).getByRole('link', { name: 'Edytuj w Dzienniku' })).toHaveAttribute('href', expect.stringContaining('/dashboard/journal'));

    const value = within(dlg).getByTestId('reading-value');
    await user.type(value, '5,65');
    await user.click(within(dlg).getByTestId('meds-save'));
    expect(await within(dlg).findByText('Za dużo miejsc po przecinku. Dozwolone: 1.')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    await user.clear(value);
    await user.type(value, '50');
    await user.click(within(dlg).getByTestId('meds-save'));
    expect(await within(dlg).findByText('Wpisz wartość od 1,1 do 44,4.')).toBeInTheDocument();
    await user.clear(value);
    await user.type(value, '5,6');
    await user.click(within(dlg).getByTestId('meds-save'));
    await waitFor(() => expect(screen.queryByTestId('reading-dialog')).not.toBeInTheDocument());
    const rows = await screen.findAllByTestId('meds-entry');
    expect(within(rows[0]!).getByTestId('meds-entry-value')).toHaveTextContent(/^5,6 mmol\/L$/); // as typed, no second figure when the units match
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: 'glucose', value: 5.6, unit: 'mmol' }), expect.any(String), expect.any(String));

    // the other unit: the exact value first, one conversion beside it
    await user.click(screen.getByTestId('meds-add-reading'));
    dlg = await screen.findByTestId('reading-dialog');
    await user.click(within(dlg).getByTestId('reading-unit-mg/dl'));
    fireEvent.change(within(dlg).getByTestId('reading-when'), { target: { value: input(30) } });
    await user.type(within(dlg).getByTestId('reading-value'), '100');
    await user.click(within(dlg).getByTestId('meds-save'));
    await waitFor(() => expect(screen.queryByTestId('reading-dialog')).not.toBeInTheDocument());
    const mg = await entry((r) => !!r.textContent?.includes('100 mg/dL'));
    expect(within(mg).getByTestId('meds-entry-converted')).toHaveTextContent('≈ 5,6 mmol/L');

    // blood pressure: two values, the systolic one higher
    await user.click(screen.getByTestId('meds-add-reading'));
    dlg = await screen.findByTestId('reading-dialog');
    await user.click(within(dlg).getByTestId('reading-type-blood_pressure'));
    expect(within(dlg).queryByTestId('reading-unit-mmol')).not.toBeInTheDocument();
    await user.type(within(dlg).getByTestId('reading-value'), '80');
    await user.type(within(dlg).getByTestId('reading-value2'), '120');
    await user.click(within(dlg).getByTestId('meds-save'));
    expect(await within(dlg).findByText('Skurczowe musi być wyższe od rozkurczowego.')).toBeInTheDocument();
    await user.clear(within(dlg).getByTestId('reading-value'));
    await user.type(within(dlg).getByTestId('reading-value'), '120');
    await user.clear(within(dlg).getByTestId('reading-value2'));
    await user.type(within(dlg).getByTestId('reading-value2'), '80');
    fireEvent.change(within(dlg).getByTestId('reading-when'), { target: { value: input(10) } });
    await user.click(within(dlg).getByTestId('meds-save'));
    await waitFor(() => expect(screen.queryByTestId('reading-dialog')).not.toBeInTheDocument());
    const bp = await entry((r) => r.getAttribute('data-kind') === 'blood_pressure');
    expect(within(bp).getByTestId('meds-entry-value')).toHaveTextContent('120/80 mmHg');
  });

  it('weight, ketones and temperature have a fixed unit and their own ranges', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/meds', makeApi(seed));
    await user.click(await screen.findByTestId('meds-add-reading'));
    const dlg = await screen.findByTestId('reading-dialog');
    const save = () => user.click(within(dlg).getByTestId('meds-save'));
    await user.click(within(dlg).getByTestId('reading-type-weight'));
    expect(within(dlg).getByLabelText('Wartość (kg)')).toBeInTheDocument();
    await user.type(within(dlg).getByTestId('reading-value'), '0,5');
    await save();
    expect(await within(dlg).findByText('Wpisz wartość od 1 do 500.')).toBeInTheDocument();
    await user.click(within(dlg).getByTestId('reading-type-ketones'));
    expect(within(dlg).getByLabelText('Wartość (mmol/L)')).toBeInTheDocument();
    expect(within(dlg).queryByText('Wpisz wartość od 1 do 500.')).not.toBeInTheDocument(); // the errors of the other type are gone
    await user.clear(within(dlg).getByTestId('reading-value'));
    await user.type(within(dlg).getByTestId('reading-value'), '21');
    await save();
    expect(await within(dlg).findByText('Wpisz wartość od 0 do 20.')).toBeInTheDocument();
    await user.click(within(dlg).getByTestId('reading-type-temperature'));
    expect(within(dlg).getByLabelText('Wartość (°C)')).toBeInTheDocument();
    await user.clear(within(dlg).getByTestId('reading-value'));
    await user.type(within(dlg).getByTestId('reading-value'), '36,6');
    await save();
    await waitFor(() => expect(screen.queryByTestId('reading-dialog')).not.toBeInTheDocument());
    expect(within((await screen.findAllByTestId('meds-entry'))[0]!).getByTestId('meds-entry-value')).toHaveTextContent('36,6 °C');
  });
});

describe('History: day by day, a date range and a filter', () => {
  async function history() {
    const api = makeApi(seed);
    const m = await api.createMedication(NOVO);
    await api.createIntake({ medicationId: m.id, at: ago(60) });
    await api.createReading({ type: 'weight', value: 70, at: ago(3 * 24 * 60) });
    await api.createReading({ type: 'weight', value: 71, at: ago(10 * 24 * 60) });
    return api;
  }

  it('shows the last 7 days by default, grouped by the person\'s day; 30 days adds the older entry', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = await history();
    const get = vi.spyOn(api, 'getMeds');
    renderApp('/dashboard/meds', api);
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(2));
    expect(screen.getAllByTestId('meds-day')).toHaveLength(2);
    expect(screen.getByTestId('meds-range')).toHaveTextContent('Własny zakres');
    await user.click(within(screen.getByTestId('meds-range')).getByRole('button', { name: '30 dni' }));
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(3));
    expect(screen.getAllByTestId('meds-day')).toHaveLength(3);
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ from: expect.any(String), to: expect.any(String) }), expect.anything());
    // the newest day is first
    const times = screen.getAllByTestId('meds-day').map((d) => d.querySelector('time')!.getAttribute('datetime')!);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it('"today" starts at the person\'s midnight; the filter asks the server for one kind and "everything" brings all back', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = await history();
    const get = vi.spyOn(api, 'getMeds');
    renderApp('/dashboard/meds', api);
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(2));
    await user.click(within(screen.getByTestId('meds-range')).getByRole('button', { name: 'Dziś' }));
    await waitFor(() => expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ from: dayBounds(dayKey(Date.now(), WAW), WAW).from.toISOString() }), expect.anything()));
    await user.click(within(screen.getByTestId('meds-range')).getByRole('button', { name: '7 dni' }));
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(2));

    await user.click(screen.getByTestId('meds-filter-weight'));
    await waitFor(() => expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ kinds: ['weight'] }), expect.anything()));
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(1));
    expect(screen.getByTestId('meds-filter-weight')).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByTestId('meds-entry')).getByTestId('meds-entry-value')).toHaveTextContent('70 kg');
    await user.click(screen.getByTestId('meds-filter-glucose'));
    expect(await screen.findByTestId('meds-history-empty')).toHaveTextContent('Brak wpisów tego rodzaju w tym zakresie.');
    await user.click(screen.getByTestId('meds-filter-all'));
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(2));
  });

  it('a custom range: checked before the request (order, 366 days), then sent in the person\'s zone', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = await history();
    const get = vi.spyOn(api, 'getMeds');
    renderApp('/dashboard/meds', api);
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(2));
    await user.click(within(screen.getByTestId('meds-range')).getByRole('button', { name: 'Własny zakres' }));
    const custom = await screen.findByTestId('meds-custom');
    const today = dayKey(Date.now(), WAW);
    expect(within(custom).getByTestId('meds-from')).toHaveValue(dayKey(Date.now() - 6 * DAY, WAW));
    expect(within(custom).getByTestId('meds-to')).toHaveValue(today);

    const calls = get.mock.calls.length;
    fireEvent.change(within(custom).getByTestId('meds-from'), { target: { value: dayKey(Date.now() + 2 * DAY, WAW) } });
    expect(await screen.findByTestId('meds-range-error')).toHaveTextContent('Data „Od” nie może być późniejsza niż „Do”.');
    expect(get.mock.calls.length).toBe(calls); // nothing is asked for an impossible range
    fireEvent.change(within(custom).getByTestId('meds-from'), { target: { value: dayKey(Date.now() - 400 * DAY, WAW) } });
    expect(await screen.findByTestId('meds-range-error')).toHaveTextContent('Zakres może mieć najwyżej 366 dni.');

    const from = dayKey(Date.now() - 11 * DAY, WAW);
    const to = dayKey(Date.now() - 9 * DAY, WAW);
    fireEvent.change(within(custom).getByTestId('meds-from'), { target: { value: from } });
    fireEvent.change(within(custom).getByTestId('meds-to'), { target: { value: to } });
    await waitFor(() => expect(screen.queryByTestId('meds-range-error')).not.toBeInTheDocument());
    await waitFor(() => expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ from: dayBounds(from, WAW).from.toISOString(), to: new Date(dayBounds(to, WAW).to.getTime() - 1).toISOString() }), expect.anything()));
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(1));
    expect(within(screen.getByTestId('meds-entry')).getByTestId('meds-entry-value')).toHaveTextContent('71 kg');
  });

  it('HbA1c comes from the Journal: read-only here, with a way to edit it there', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seed(db);
      db.journal = { [db.subscription!.id]: [{ id: 'h1', source: 'own', editable: true, at: ago(2 * 24 * 60), kind: 'hba1c', title: null, carbs: null, insulin: null, minutes: null, intensity: null, value: 7.2, tags: [], note: 'z laboratorium' }] };
    });
    renderApp('/dashboard/meds', api);
    const row = await screen.findByTestId('meds-entry');
    expect(row).toHaveAttribute('data-kind', 'hba1c');
    expect(within(row).getByTestId('meds-entry-value')).toHaveTextContent('7,2 % (55 mmol/mol)');
    expect(row).toHaveTextContent('z Dziennika');
    expect(within(row).queryByTestId('meds-entry-edit')).not.toBeInTheDocument();
    expect(within(row).getByRole('link', { name: /Edytuj w Dzienniku/ })).toHaveAttribute('href', expect.stringContaining('/dashboard/journal'));
    await user.click(screen.getByTestId('meds-filter-hba1c'));
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(1));
    await user.click(screen.getByTestId('meds-filter-intake'));
    expect(await screen.findByTestId('meds-history-empty')).toBeInTheDocument();
  });
});

describe('Edit and delete: a second click confirms', () => {
  it('an intake and a reading: the entry is changed in the dialog and removed only after "Tak, usuń"', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(seed);
    const m = await api.createMedication(NOVO);
    await api.createIntake({ medicationId: m.id, at: ago(30), dose: 4 });
    await api.createReading({ type: 'weight', value: 70, at: ago(20) });
    const delIntake = vi.spyOn(api, 'deleteIntake');
    const delReading = vi.spyOn(api, 'deleteReading');
    renderApp('/dashboard/meds', api);

    // a reading: change the value
    const weight = (await screen.findAllByTestId('meds-entry')).find((r) => r.getAttribute('data-kind') === 'weight')!;
    await user.click(within(weight).getByTestId('meds-entry-edit'));
    let dlg = await screen.findByTestId('reading-dialog');
    expect(dlg).toHaveTextContent('Edytuj pomiar: Masa ciała');
    expect(within(dlg).queryByTestId('reading-type-weight')).not.toBeInTheDocument(); // the type of a saved entry does not change
    const value = within(dlg).getByTestId('reading-value');
    expect(value).toHaveValue('70');
    await user.clear(value);
    await user.type(value, '71,5');
    await user.click(within(dlg).getByTestId('meds-save'));
    await waitFor(() => expect(screen.queryByTestId('reading-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByTestId('meds-entry').some((r) => r.textContent?.includes('71,5 kg'))).toBe(true));

    // delete it: the first click only asks
    await user.click(within(screen.getAllByTestId('meds-entry').find((r) => r.getAttribute('data-kind') === 'weight')!).getByTestId('meds-entry-edit'));
    dlg = await screen.findByTestId('reading-dialog');
    await user.click(within(dlg).getByTestId('meds-delete'));
    expect(within(dlg).getByText('Na pewno usunąć?')).toBeInTheDocument();
    expect(delReading).not.toHaveBeenCalled();
    await user.click(within(dlg).getByTestId('meds-delete-yes'));
    await waitFor(() => expect(delReading).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByTestId('meds-entry').every((r) => r.getAttribute('data-kind') !== 'weight')).toBe(true));

    // an intake: change the dose, then delete
    await user.click(within(screen.getByTestId('meds-entry')).getByTestId('meds-entry-edit'));
    dlg = await screen.findByTestId('intake-dialog');
    expect(dlg).toHaveTextContent('Edytuj przyjęcie: Novorapid');
    await user.clear(within(dlg).getByTestId('intake-dose'));
    await user.type(within(dlg).getByTestId('intake-dose'), '6');
    await user.click(within(dlg).getByTestId('meds-save'));
    await waitFor(() => expect(within(screen.getByTestId('meds-entry')).getByTestId('meds-entry-value')).toHaveTextContent('6 j.'));
    await user.click(within(screen.getByTestId('meds-entry')).getByTestId('meds-entry-edit'));
    dlg = await screen.findByTestId('intake-dialog');
    await user.click(within(dlg).getByTestId('meds-delete'));
    expect(delIntake).not.toHaveBeenCalled();
    await user.click(within(dlg).getByTestId('meds-delete-yes'));
    await waitFor(() => expect(screen.queryByTestId('meds-entry')).not.toBeInTheDocument());
    expect(delIntake).toHaveBeenCalledTimes(1);
  });

  it('a medication: renamed, archived (history stays), restored; deleted only without history', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(seed);
    const used = await api.createMedication(NOVO);
    await api.createMedication({ name: 'Stary lek', kind: 'other', unit: 'mg' });
    await api.createIntake({ medicationId: used.id, at: ago(30) });
    renderApp('/dashboard/meds', api);
    let cards = await screen.findAllByTestId('med-card');
    expect(cards.map((c) => within(c).getByTestId('med-name-text').textContent)).toEqual(['Novorapid', 'Stary lek']);

    // the one with a history: the dialog explains why it cannot be deleted
    await user.click(within(cards[0]!).getByTestId('med-edit'));
    let dlg = await screen.findByTestId('med-dialog');
    expect(within(dlg).getByTestId('med-in-use')).toHaveTextContent('Zarchiwizuj go, a historia zostanie.');
    expect(within(dlg).queryByTestId('meds-delete')).not.toBeInTheDocument();
    const name = within(dlg).getByTestId('med-name');
    await user.clear(name);
    await user.type(name, 'Novorapid FlexPen');
    await user.click(within(dlg).getByTestId('meds-save'));
    await waitFor(() => expect(screen.getAllByTestId('med-card').map((c) => within(c).getByTestId('med-name-text').textContent)).toContain('Novorapid FlexPen'));

    // archive it: it leaves the list, the history stays, and it can come back
    cards = screen.getAllByTestId('med-card');
    await user.click(within(cards.find((c) => c.textContent?.includes('FlexPen'))!).getByTestId('med-edit'));
    dlg = await screen.findByTestId('med-dialog');
    await user.click(within(dlg).getByTestId('med-archive'));
    await waitFor(() => expect(screen.getAllByTestId('med-card')).toHaveLength(1));
    const archived = screen.getByTestId('meds-archived');
    expect(archived).toHaveTextContent('Zarchiwizowane (1)');
    expect(screen.getAllByTestId('meds-entry')).toHaveLength(1); // the history of an archived medication stays
    await user.click(within(archived).getByText('Zarchiwizowane (1)'));
    await user.click(within(archived).getByTestId('med-restore'));
    await waitFor(() => expect(screen.getAllByTestId('med-card')).toHaveLength(2));
    expect(screen.queryByTestId('meds-archived')).not.toBeInTheDocument();

    // the one without a history can be deleted, after a second click
    const old = screen.getAllByTestId('med-card').find((c) => c.textContent?.includes('Stary lek'))!;
    await user.click(within(old).getByTestId('med-edit'));
    dlg = await screen.findByTestId('med-dialog');
    expect(within(dlg).queryByTestId('med-in-use')).not.toBeInTheDocument();
    await user.click(within(dlg).getByTestId('meds-delete'));
    expect(screen.getAllByTestId('med-card')).toHaveLength(2);
    await user.click(within(dlg).getByTestId('meds-delete-yes'));
    await waitFor(() => expect(screen.getAllByTestId('med-card')).toHaveLength(1));
  });
});

describe('People, the plan, the export and the languages', () => {
  it('each person has their own list; a person without the screen in the plan sees their own list read-only (R2B-3)', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      twoPeople(db);
      db.others![0]!.subscription.entitlements = (db.others![0]!.subscription.entitlements ?? []).filter((e) => e.key !== 'screen_meds');
    });
    const first = (await api.getSubscription()).id;
    await api.createMedication({ name: 'Lek pierwszej osoby', kind: 'oral', unit: 'mg' }, undefined, first);
    // the person named in the address has no screen in the plan: their own (empty) list, read-only with the plan – never somebody else's (AUD-025)
    const page = renderApp(`/dashboard/meds?i=sub_second`, api);
    expect(await screen.findByTestId('plan-readonly')).toHaveAttribute('data-feature', 'screen_meds');
    expect(await screen.findByTestId('meds-empty')).toBeInTheDocument();
    expect(screen.queryByText('Lek pierwszej osoby')).not.toBeInTheDocument();
    expect(screen.queryByTestId('meds-add-med')).not.toBeInTheDocument();
    page.unmount();

    // without ?i= the screen opens on the person who has it; the other one is in the picker
    renderApp('/dashboard/meds', api);
    expect(await screen.findByTestId('med-card')).toHaveTextContent('Lek pierwszej osoby');
    expect(within(await screen.findByTestId('person-picker')).getAllByRole('button')).toHaveLength(2);
    expect(screen.queryByTestId('plan-readonly')).not.toBeInTheDocument();
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
  });

  it('exports a CSV file of the last 90 days', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi(seed);
    const m = await api.createMedication(NOVO);
    await api.createIntake({ medicationId: m.id, at: ago(30) });
    const exportCsv = vi.spyOn(api, 'exportMedsCsv');
    const created = vi.fn(() => 'blob:csv');
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderApp('/dashboard/meds', api);
    await user.click(await screen.findByTestId('meds-export'));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(exportCsv).toHaveBeenCalledWith(expect.objectContaining({ days: 90 }));
    const blob = (created.mock.calls[0] as unknown as [Blob])[0];
    const text = await new Promise<string>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.readAsText(blob);
    });
    expect(text).toContain('time_utc,time_local (Europe/Warsaw),kind,medication,value,value2,unit,note');
    expect(text).toContain(',intake,Novorapid,4,,u,');
    expect(await screen.findByTestId('toast')).toHaveTextContent('Plik CSV pobrany.');
    click.mockRestore();
  });

  it('is a real screen in the menu (no "soon" badge), translated to English and German', async () => {
    await setupI18n('en');
    renderApp('/dashboard/meds', makeApi(seed));
    expect(await screen.findByRole('heading', { level: 1, name: 'Medication & readings' })).toBeInTheDocument();
    const nav = screen.getByTestId('account-nav');
    const link = within(nav).getByRole('link', { name: /Medication & readings/ });
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(link).not.toHaveTextContent(/Soon/);
    expect(await screen.findByTestId('meds-empty')).toHaveTextContent('You have no medication yet');
    expect(screen.getByTestId('meds-add-reading')).toHaveTextContent('Add reading');

    await setupI18n('de');
    renderApp('/dashboard/meds', makeApi(seed));
    expect((await screen.findAllByRole('heading', { level: 1, name: 'Medikamente & Werte' })).length).toBeGreaterThan(0);
    expect((await screen.findAllByTestId('meds-empty'))[0]).toHaveTextContent('Du hast noch keine Medikamente');
  });

  it('a person without a Nightscout yet is sent to Start instead of an empty screen', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/meds', makeApi((db) => { seed(db); db.instance = null; }));
    const none = await screen.findByTestId('meds-no-person');
    expect(none).toHaveTextContent('Najpierw potrzebna jest osoba z Nightscoutem');
    expect(within(none).getByRole('link', { name: 'Przejdź do Startu' })).toHaveAttribute('href', '/dashboard');
    expect(screen.queryByTestId('meds-add-reading')).not.toBeInTheDocument();
  });
});
