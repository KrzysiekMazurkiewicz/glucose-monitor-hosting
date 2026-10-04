import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { ApiError } from '@/api/problem';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

describe('Dziennik (/dashboard/journal)', () => {
  it('lists Nightscout entries read-only with the glucose response and an analysis column; filters by kind', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/journal', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    const list = await screen.findByTestId('journal-list');
    const entries = within(list).getAllByTestId('journal-entry');
    expect(entries.length).toBeGreaterThan(5);
    expect(entries.every((e) => e.getAttribute('data-source') === 'nightscout')).toBe(true);
    expect(within(list).getAllByText('Nightscout · tylko do odczytu').length).toBe(entries.length);
    expect(within(list).getAllByTestId('entry-response').some((r) => /szczyt po \d+ min|bez skoku/.test(r.textContent ?? ''))).toBe(true);
    const analysis = screen.getByTestId('journal-analysis');
    expect(analysis).toHaveTextContent('Analiza · 7 dni');
    expect(within(analysis).getByTestId('journal-avg-rise')).toHaveTextContent(/mg\/dL/);
    await user.click(within(screen.getByTestId('journal-filters')).getByRole('button', { name: /Ruch/ }));
    expect(within(screen.getByTestId('journal-list')).getAllByTestId('journal-entry').every((e) => e.getAttribute('data-kind') === 'activity')).toBe(true);
    // menu: Dziennik is a real screen
    expect(within(screen.getByTestId('account-nav')).getByRole('link', { name: /^Dziennik$/ })).toHaveAttribute('aria-current', 'page');
  });

  it('adds a meal with tags, edits it and deletes it – the list and the tag analysis follow', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const create = vi.spyOn(api, 'createJournalEntry');
    renderApp('/dashboard/journal', api);
    await user.click(await screen.findByTestId('journal-new'));
    const dlg = await screen.findByTestId('entry-dialog');
    expect(within(dlg).getByTestId('entry-kind-meal')).toHaveAttribute('aria-pressed', 'true');
    await user.type(within(dlg).getByTestId('entry-title'), 'Porridge');
    // near a loop meal the dialog offers to attach to it – this test adds a meal of its own
    if (within(dlg).queryByTestId('entry-attach')) await user.click(within(dlg).getByTestId('entry-attach-check'));
    await user.type(within(dlg).getByTestId('entry-carbs'), '35,5');
    await user.type(within(dlg).getByTestId('entry-tag'), 'School{Enter}Breakfast ');
    expect(within(dlg).getByText('#school')).toBeInTheDocument();
    await user.click(within(dlg).getByTestId('entry-save'));
    await waitFor(() => expect(screen.queryByTestId('entry-dialog')).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ kind: 'meal', title: 'Porridge', carbs: 35.5, tags: ['school', 'breakfast'] }), expect.any(String), expect.any(String));
    const own = await screen.findByText('Porridge');
    const row = own.closest('li')!;
    expect(row).toHaveAttribute('data-source', 'own');
    expect(within(row).getByTestId('entry-response')).toHaveTextContent('response after 3 h');
    expect(screen.getByTestId('journal-tags')).toHaveTextContent('#school');

    await user.click(within(row).getByRole('button', { name: /Edit: Porridge/ }));
    const edit = await screen.findByTestId('entry-dialog');
    const carbs = within(edit).getByTestId('entry-carbs');
    await user.clear(carbs);
    await user.type(carbs, '50');
    await user.click(within(edit).getByTestId('entry-save'));
    await waitFor(() => expect(screen.getByText('Porridge').closest('li')).toHaveTextContent('50 g carbs'));

    await user.click(within(screen.getByText('Porridge').closest('li')!).getByRole('button', { name: /Edit/ }));
    await user.click(await screen.findByTestId('entry-delete'));
    await user.click(screen.getByTestId('entry-delete-yes'));
    await waitFor(() => expect(screen.queryByText('Porridge')).not.toBeInTheDocument());
  });

  it('the mock API applies the backend rules: fields per kind, time range, unknown ids', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const now = new Date().toISOString();
    await expect(api.createJournalEntry({ kind: 'insulin', at: now })).rejects.toMatchObject({ problem: { code: 'validation_error', status: 422 } });
    await expect(api.createJournalEntry({ kind: 'note', at: new Date(Date.now() - 2 * 365 * 86_400_000).toISOString(), note: 'x' })).rejects.toMatchObject({ problem: { code: 'journal_at_out_of_range' } });
    await expect(api.deleteJournalEntry('ns:meal:1')).rejects.toBeInstanceOf(ApiError);
    const e = await api.createJournalEntry({ kind: 'hba1c', at: now, value: 6.9 });
    expect((await api.getReport({ days: 14 })).hba1c).toMatchObject({ value: 6.9 });
    await api.deleteJournalEntry(e.id);
  });
});

describe('Raporty (/dashboard/reports)', () => {
  it('tiles, ranges, AGP, daily profiles, insights and therapy from the report; the period switch reloads', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const get = vi.spyOn(api, 'getReport');
    renderApp('/dashboard/reports', api);
    const tiles = await screen.findByTestId('reports-tiles');
    expect(tiles).toHaveTextContent('Aktywność sensora');
    expect(tiles).toHaveTextContent(/pkt vs poprzednie 14 dni/);
    expect(screen.getByTestId('reports-agp').querySelectorAll('path').length).toBe(3);
    expect(screen.getAllByTestId('reports-day')).toHaveLength(14);
    expect(screen.getByTestId('reports-insights').querySelectorAll('li').length).toBeGreaterThan(0);
    expect(screen.getByTestId('reports-therapy')).toHaveTextContent('Węglowodany');
    expect(screen.getByTestId('reports-export')).toHaveTextContent('Link dla lekarza (wkrótce)');
    await user.click(screen.getByRole('button', { name: '30 dni' }));
    await waitFor(() => expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ days: 30 }), expect.anything()));
    expect(within(screen.getByTestId('account-nav')).getByRole('link', { name: /^Raporty/ })).toHaveAttribute('aria-current', 'page');
  });

  it('CSV export downloads a file; questions for the doctor are added, ticked and removed', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const created = vi.fn(() => 'blob:csv');
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderApp('/dashboard/reports', api);
    await user.click(await screen.findByTestId('reports-csv'));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const blob = (created.mock.calls[0] as unknown as [Blob])[0];
    const text = await new Promise<string>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.readAsText(blob);
    });
    expect(text).toContain('time_utc');
    expect(text).toContain(',glucose,');

    await user.click(screen.getByTestId('visit-q-new'));
    await user.type(screen.getByTestId('visit-q-input'), 'Change the breakfast ratio?');
    await user.click(screen.getByTestId('visit-q-add'));
    const list = await screen.findByTestId('visit-questions');
    expect(list).toHaveTextContent('Change the breakfast ratio?');
    await user.click(within(list).getByRole('checkbox', { name: /Discussed: Change the breakfast ratio\?/ }));
    await waitFor(() => expect(within(list).getByRole('checkbox')).toBeChecked());
    expect((await api.getReport({ days: 14 })).questions[0]).toMatchObject({ done: true });
    await user.click(within(list).getByRole('button', { name: /Delete question/ }));
    await waitFor(() => expect(screen.queryByTestId('visit-questions')).not.toBeInTheDocument());
  });
});

describe('Dziś: quick add', () => {
  it('"+ Activity" opens the entry dialog on the activity kind and saves into the journal', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    renderApp('/dashboard/today', api);
    await user.click(await screen.findByTestId('today-add-activity'));
    const dlg = await screen.findByTestId('entry-dialog');
    await user.type(within(dlg).getByTestId('entry-minutes'), '45');
    await user.type(within(dlg).getByTestId('entry-title'), 'Swimming');
    await user.click(within(dlg).getByTestId('entry-save'));
    await waitFor(() => expect(screen.queryByTestId('entry-dialog')).not.toBeInTheDocument());
    const j = await api.getJournal({ days: 1, kind: 'activity' });
    expect(j.items.find((i) => i.source === 'own')).toMatchObject({ kind: 'activity', title: 'Swimming', minutes: 45 });
  });
});
