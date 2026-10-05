import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

describe('Journal ↔ Nightscout, person settings, therapy', () => {
  it('People: the journal is saved as text by default; values are blocked while the person uses a loop', async () => {
    await setupI18n('en');
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    const card = await screen.findByTestId('ns-prefs');
    expect(await within(card).findByTestId('ns-journal')).toHaveAttribute('aria-checked', 'true');
    expect(within(card).getByTestId('ns-values')).toHaveAttribute('aria-checked', 'false');
    expect(within(card).getByTestId('ns-values')).toBeDisabled();
    expect(within(card).getByTestId('ns-values-loop')).toHaveTextContent('Not available');
    expect(within(card).getByTestId('ns-therapy')).toHaveAttribute('aria-checked', 'true');
  });

  it('People: values need an explicit confirmation for a person without a loop', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    vi.spyOn(api as unknown as { hasLoop: () => boolean }, 'hasLoop').mockReturnValue(false);
    const update = vi.spyOn(api, 'updateInstancePrefs');
    renderApp('/dashboard/people', api);
    const values = await screen.findByTestId('ns-values');
    expect(values).toBeEnabled();
    await user.click(values);
    const dlg = await screen.findByTestId('ns-values-confirm');
    expect(within(dlg).getByTestId('ns-values-yes')).toBeDisabled();
    await user.click(within(dlg).getByTestId('ns-values-ack'));
    await user.click(within(dlg).getByTestId('ns-values-yes'));
    await waitFor(() => expect(screen.queryByTestId('ns-values-confirm')).not.toBeInTheDocument());
    expect(update).toHaveBeenCalledWith({ valuesToNightscout: true, confirmValues: true }, expect.any(String));
    expect(screen.getByTestId('ns-values')).toHaveAttribute('aria-checked', 'true');
  });

  it('Therapy: with reading the therapy turned off, the section says so', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    await api.updateInstancePrefs({ readTherapy: false }, (await api.getMe()).subscription!.id);
    renderApp('/dashboard/therapy', api);
    expect(await screen.findByTestId('therapy-off')).toHaveTextContent('turned off');
  });

  it('Therapy: insulin per day, the profile and the loop now; with a loop the profile is read-only', async () => {
    await setupI18n('en');
    renderApp('/dashboard/therapy', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    const th = await screen.findByTestId('therapy');
    expect(within(th).getByTestId('therapy-tdd')).toHaveTextContent(/\d U/);
    expect(within(screen.getByTestId('therapy-days')).getAllByRole('listitem').length).toBeGreaterThan(10);
    const prof = screen.getByTestId('therapy-profile');
    expect(prof).toHaveTextContent('Dzień');
    expect(prof).toHaveTextContent('Carb ratio');
    expect(prof).toHaveTextContent('Insulin duration: 5 h');
    expect(within(prof).getByTestId('profile-loop')).toHaveTextContent('This person uses AAPS');
    expect(screen.getByTestId('therapy-loop')).toBeInTheDocument();
    expect(within(screen.getByTestId('account-nav')).getByRole('link', { name: /^Therapy$/ })).toHaveAttribute('aria-current', 'page');
  });

  it('Therapy: without a loop the profile is edited in the panel – validation, mmol-free mg/dL body, saved state', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    vi.spyOn(api as unknown as { hasLoop: () => boolean }, 'hasLoop').mockReturnValue(false);
    const put = vi.spyOn(api, 'updateTherapyProfile');
    renderApp('/dashboard/therapy', api);
    await user.click(await screen.findByTestId('profile-edit'));
    const ed = screen.getByTestId('profile-editor');
    const basal = within(ed).getByTestId('profile-basal');
    expect(within(ed).getByTestId('profile-basal-sum')).toHaveTextContent('Basal total: 16.8 U per day');
    // add a time: copies the last value one hour later
    await user.click(within(basal).getByRole('button', { name: /Add a time/ }));
    const inputs = within(basal).getAllByRole('textbox');
    expect(inputs).toHaveLength(5);
    await user.clear(inputs[4]!);
    await user.type(inputs[4]!, 'abc');
    await user.click(within(ed).getByTestId('profile-save'));
    expect(within(basal).getByRole('alert')).toHaveTextContent('Enter a number');
    expect(put).not.toHaveBeenCalled();
    await user.clear(inputs[4]!);
    await user.type(inputs[4]!, '0,4');
    await user.click(within(ed).getByTestId('profile-save'));
    await waitFor(() => expect(screen.queryByTestId('profile-editor')).not.toBeInTheDocument());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ name: 'Dzień', dia: 5, basal: expect.arrayContaining([{ min: 1380, value: 0.4 }]), targets: [{ min: 0, low: 100, high: 120 }] }), expect.any(String));
    expect(screen.getByTestId('profile-sync')).toHaveTextContent('Saved in Nightscout');
    expect(screen.getByTestId('therapy-profile')).toHaveTextContent('23:00 0.4 U/h');
  });

  it('Therapy: with a loop the profile is edited after a conscious confirmation and saved with confirmLoop', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const put = vi.spyOn(api, 'updateTherapyProfile');
    renderApp('/dashboard/therapy', api);
    await user.click(await screen.findByTestId('profile-edit'));
    const dlg = await screen.findByTestId('profile-loop-confirm');
    expect(dlg).toHaveTextContent('activate it in the app');
    expect(within(dlg).getByTestId('profile-loop-yes')).toBeDisabled();
    await user.click(within(dlg).getByTestId('profile-loop-ack'));
    await user.click(within(dlg).getByTestId('profile-loop-yes'));
    const ed = await screen.findByTestId('profile-editor');
    await user.click(within(ed).getByTestId('profile-save'));
    await waitFor(() => expect(screen.queryByTestId('profile-editor')).not.toBeInTheDocument());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ confirmLoop: true }), expect.any(String));
    // without the confirmation the API refuses
    await expect(api.updateTherapyProfile({ dia: 5, basal: [{ min: 0, value: 1 }], carbRatio: [{ min: 0, value: 10 }], sens: [{ min: 0, value: 50 }], targets: [{ min: 0, low: 100, high: 120 }] })).rejects.toMatchObject({ problem: { code: 'loop_detected' } });
  });

  it('Reports link to the therapy screen', async () => {
    await setupI18n('en');
    renderApp('/dashboard/reports', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    expect(await screen.findByTestId('reports-therapy-link')).toHaveTextContent('Go to Therapy');
  });

  it('Journal: own entries show the Nightscout state; a loop meal can be described without counting the carbs twice', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const create = vi.spyOn(api, 'createJournalEntry');
    renderApp('/dashboard/journal', api);
    expect(await screen.findByTestId('journal-ns-note')).toHaveTextContent('saved as text only');
    const describe = (await screen.findAllByTestId('entry-describe'))[0]!;
    const row = describe.closest('li')!;
    const at = row.querySelector('time')?.getAttribute('datetime');
    await user.click(describe);
    const dlg = await screen.findByTestId('entry-dialog');
    expect(within(dlg).getByTestId('entry-attach')).toHaveTextContent('This meal is already in the loop');
    expect(within(dlg).queryByTestId('entry-carbs')).not.toBeInTheDocument();
    await user.type(within(dlg).getByTestId('entry-title'), 'Lasagne');
    await user.click(within(dlg).getByTestId('entry-save'));
    await waitFor(() => expect(screen.queryByTestId('entry-dialog')).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ kind: 'meal', title: 'Lasagne', attachTo: expect.any(String) }), expect.any(String), expect.any(String));
    const body = create.mock.calls[0]![0];
    expect(body.carbs ?? null).toBeNull();
    if (at) expect(Date.parse(body.attachTo!)).toBe(Date.parse(at));
    const described = (await screen.findByText('Lasagne')).closest('li')!;
    expect(described).toHaveAttribute('data-source', 'nightscout');
    expect(described).toHaveTextContent('described');
    expect(within(described).getByTestId('entry-ns')).toHaveTextContent('In Nightscout');
    expect(within(described).getByRole('button', { name: /Edit: Lasagne/ })).toBeInTheDocument();
  });

  it('Journal: loop microboluses fold into one row with the total; the day header sums insulin and carbs', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const real = api.getJournal.bind(api);
    vi.spyOn(api, 'getJournal').mockImplementation(async (q, o) => {
      const j = await real(q, o);
      // yesterday 03:00–03:25 UTC: away from the mock's Nightscout meals and doses (07:30, 12:30, 18:30 UTC)
      const base = Math.floor(Date.now() / 86_400_000) * 86_400_000 - 86_400_000 + 3 * 3_600_000;
      const micro = Array.from({ length: 6 }, (_, i) => ({ ...j.items.find((x) => x.kind === 'insulin')!, id: `ns:micro:${i}`, at: new Date(base + i * 5 * 60_000).toISOString(), insulin: 0.2, title: null, tags: [] }));
      return { ...j, items: [...micro, ...j.items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) };
    });
    renderApp('/dashboard/journal', api);
    const group = await screen.findByTestId('journal-insulin-group');
    expect(group).toHaveTextContent('Microboluses');
    expect(group).toHaveTextContent('6 doses · 1.2 U in total');
    expect(screen.getAllByTestId('journal-day-sum')[0]).toHaveTextContent(/insulin [\d.]+ U/);
    await user.click(within(group).getByRole('button', { name: 'Show doses' }));
    expect(within(group).getAllByTestId('journal-entry')).toHaveLength(6);
  });
});
