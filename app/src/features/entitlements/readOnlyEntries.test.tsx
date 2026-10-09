import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Db } from '@/api/mock/db';
import { DEMO_SUB_ID, seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * R2B-3 (owner's decision 9.10.2026): deleting a single entry is always allowed. A person whose plan lacks Logbook, Medication & readings or
 * Reports still sees their own entries, read-only, and deletes the one they pick; adding and changing need the plan.
 */

const drop = (db: Db, ...keys: string[]) => {
  db.subscription!.entitlements = db.subscription!.entitlements.filter((e) => !keys.includes(e.key));
};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

describe('R2B-3: a person without the screen keeps their entries read-only and deletes one', () => {
  it('Logbook: the own entries alone, no new entry, no edit and no analysis; a picked entry goes after a second click', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const keep = await api.createJournalEntry({ kind: 'note', at: ago(30), note: 'Walk after school' });
    await api.createJournalEntry({ kind: 'meal', at: ago(90), title: 'Pasta', carbs: 60 });
    drop(api.getDb(), 'screen_journal');
    renderApp('/dashboard/journal', api);

    expect(await screen.findByTestId('plan-readonly')).toHaveAttribute('data-feature', 'screen_journal');
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    const entries = await screen.findAllByTestId('journal-entry');
    expect(entries.map((e) => e.getAttribute('data-source'))).toEqual(['own', 'own']);
    expect(screen.queryByTestId('journal-new')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('journal-analysis')).not.toBeInTheDocument();

    const pasta = entries.find((e) => e.textContent?.includes('Pasta'))!;
    await user.click(within(pasta).getByTestId('journal-entry-delete'));
    expect(screen.getAllByTestId('journal-entry')).toHaveLength(2); // the first click only asks
    await user.click(within(pasta).getByTestId('journal-entry-delete-yes'));
    await waitFor(() => expect(screen.getAllByTestId('journal-entry')).toHaveLength(1));
    expect(screen.getByTestId('journal-entry')).toHaveTextContent('Walk after school');
    expect(api.getDb().journal![DEMO_SUB_ID]!.map((e) => e.id)).toEqual([keep.id]);
  });

  it('Medication & readings: the list and the history read-only, the export stays; an intake, then the medication without history are deleted', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const med = await api.createMedication({ name: 'Metformin', kind: 'oral', unit: 'mg', defaultDose: 500 });
    await api.createIntake({ medicationId: med.id, at: ago(60) });
    await api.createReading({ type: 'weight', value: 41.5, at: ago(120) });
    drop(api.getDb(), 'screen_meds');
    renderApp('/dashboard/meds', api);

    expect(await screen.findByTestId('plan-readonly')).toHaveAttribute('data-feature', 'screen_meds');
    expect(await screen.findByTestId('med-card')).toHaveTextContent('Metformin');
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(2));
    for (const id of ['meds-add-reading', 'meds-add-med', 'med-quick', 'med-other', 'med-edit', 'meds-entry-edit']) expect(screen.queryByTestId(id), id).not.toBeInTheDocument();
    expect(screen.getByTestId('meds-export')).toBeInTheDocument();
    // a medication with intakes is not deleted (the server asks to archive it, which is a change): the intake goes first
    expect(within(screen.getByTestId('med-card')).queryByTestId('med-delete')).not.toBeInTheDocument();
    const intake = screen.getAllByTestId('meds-entry').find((e) => e.getAttribute('data-kind') === 'intake')!;
    await user.click(within(intake).getByTestId('meds-entry-delete'));
    await user.click(within(intake).getByTestId('meds-entry-delete-yes'));
    await waitFor(() => expect(screen.getAllByTestId('meds-entry')).toHaveLength(1));
    const card = screen.getByTestId('med-card');
    await user.click(await within(card).findByTestId('med-delete'));
    await user.click(within(card).getByTestId('med-delete-yes'));
    await waitFor(() => expect(screen.queryByTestId('med-card')).not.toBeInTheDocument());
    expect(screen.getByTestId('meds-entry')).toHaveAttribute('data-kind', 'weight'); // the reading stays
  });

  it('Reports: the upgrade prompt keeps the person’s visit questions, read-only, and deletes the one picked', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    await api.addVisitQuestion('Should we change the basal rate?');
    await api.addVisitQuestion('Is the sensor placement fine?');
    drop(api.getDb(), 'screen_reports');
    renderApp('/dashboard/reports', api);

    expect(await screen.findByTestId('plan-upgrade-prompt')).toHaveAttribute('data-feature', 'screen_reports');
    expect(screen.queryByTestId('reports')).not.toBeInTheDocument();
    const kept = await screen.findByTestId('visit-questions-kept');
    await waitFor(() => expect(within(kept).getAllByRole('listitem')).toHaveLength(2));
    expect(within(kept).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Should we change the basal rate?', 'Is the sensor placement fine?']);
    expect(within(kept).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('visit-q-new')).not.toBeInTheDocument();
    await user.click(within(kept).getByRole('button', { name: 'Delete question: Should we change the basal rate?' }));
    await waitFor(() => expect(within(kept).getAllByRole('listitem')).toHaveLength(1));
    expect(api.getDb().questions![DEMO_SUB_ID]!.map((q) => q.text)).toEqual(['Is the sensor placement fine?']);
  });

  it('two people: the screen opens on the person who has it, the other one is read-only from the picker or ?i=', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      // the older person (ala) is first in the account; the newer one (bartek) keeps every screen
      db.others = [{ subscription: structuredClone(db.subscription!), instance: { ...structuredClone(db.instance!), subdomain: 'ala', url: 'https://ala.example.test' }, backups: [], provisioning: null }];
      db.subscription = { ...structuredClone(db.subscription!), id: 'sub_newer' };
      db.instance = { ...structuredClone(db.instance!), id: 'ins_newer', subdomain: 'bartek', url: 'https://bartek.example.test' };
      db.instanceOrder = [DEMO_SUB_ID, 'sub_newer'];
    });
    await api.createJournalEntry({ kind: 'note', at: ago(20), note: 'Note of Ala' }, undefined, DEMO_SUB_ID);
    // the mock keeps the person of the last call in `db.subscription`: Ala is looked up by id
    const db = api.getDb();
    const ala = [db.subscription!, ...(db.others ?? []).map((o) => o.subscription)].find((s) => s.id === DEMO_SUB_ID)!;
    ala.entitlements = ala.entitlements.filter((e) => e.key !== 'screen_journal');

    renderApp('/dashboard/journal', api);
    // the default is the person whose plan has the Logbook: the full screen
    expect(await screen.findByTestId('journal-new')).toBeInTheDocument();
    const picker = await screen.findByTestId('person-picker');
    expect(within(picker).getByRole('button', { name: 'Bartek' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('plan-readonly')).not.toBeInTheDocument();
    // Ala is listed too: read-only, with her own entry
    await user.click(within(picker).getByRole('button', { name: 'Ala' }));
    expect(await screen.findByTestId('plan-readonly')).toBeInTheDocument();
    expect(await screen.findByTestId('journal-entry')).toHaveTextContent('Note of Ala');
    expect(screen.queryByTestId('journal-new')).not.toBeInTheDocument();
  });
});
