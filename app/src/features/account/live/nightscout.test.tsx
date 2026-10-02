import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

describe('Journal ↔ Nightscout, person settings, therapy', () => {
  it('People: the journal is saved as text by default; values are blocked while the person uses a loop', async () => {
    await setupI18n('en');
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db)));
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
    const api = makeApi((db) => seedCustomer(db));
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

  it('Reports: with reading the therapy turned off, the section says so', async () => {
    await setupI18n('en');
    const api = makeApi((db) => seedCustomer(db));
    await api.updateInstancePrefs({ readTherapy: false }, (await api.getMe()).subscription!.id);
    renderApp('/dashboard/reports', api);
    expect(await screen.findByTestId('therapy-off')).toHaveTextContent('turned off');
  });

  it('Reports: the therapy from Nightscout – TDD, basal profile, ratios and the loop now', async () => {
    await setupI18n('en');
    renderApp('/dashboard/reports', makeApi((db) => seedCustomer(db)));
    const th = await screen.findByTestId('therapy');
    expect(th).toHaveTextContent('Profile “Dzień”');
    expect(within(th).getByTestId('therapy-tdd')).toHaveTextContent(/\d U/);
    expect(th).toHaveTextContent('Carb ratio');
    expect(th).toHaveTextContent('Insulin duration: 5 h');
    expect(within(th).getByRole('img', { name: /Basal profile/ })).toBeInTheDocument();
  });

  it('Journal: own entries show the Nightscout state; a loop meal can be described without counting the carbs twice', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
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
});
