import { describe, expect, it } from 'vitest';
import type { Db } from '@/api/mock/db';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi } from '@/test/render';

/*
 * The mock answers like backend/src/api/screen-gate.ts (backend/test/integration/screen-gate.test.ts, AUD-027): a person without the plan screen
 * gets 403 `screen_not_entitled` with the key of the screen, and the same exceptions hold – switching alarms, quiet hours, on-call and the supply
 * reminder off, the free alarm rules, recipients, CSV exports and revoking links never depend on the plan. Public views of a person without the
 * screen are 404 `not_found`, before any PIN.
 */

const caught = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
const denied = (feature: string) => ({ problem: { status: 403, code: 'screen_not_entitled', feature } });
const dropScreens = (db: Db) => {
  db.subscription!.entitlements = db.subscription!.entitlements.filter((e) => !e.key.startsWith('screen_'));
};
const bare = () => makeApi((db) => { seedCustomer(db, { menu: 'all' }); dropScreens(db); });

describe('mock API: plan screens are checked like the backend', () => {
  it('a person without the screens: every gated call is 403 screen_not_entitled with the key of the screen', async () => {
    const api = bare();
    const now = new Date().toISOString();
    const calls: [string, () => Promise<unknown>][] = [
      ['screen_journal', () => api.createJournalEntry({ kind: 'note', at: now, note: 'x' })],
      ['screen_meals', () => api.listMealCards({})],
      ['screen_reports', () => api.getReport({})],
      ['screen_reports', () => api.addVisitQuestion('Czy zmienić bazę?')],
      ['screen_therapy', () => api.getTherapy({})],
      ['screen_gear', () => api.listGear()],
      ['screen_gear', () => api.setSupplyReminder({ enabled: true, daysBefore: 5 })],
      ['screen_school', () => api.listSchool()],
      ['screen_school', () => api.createSchoolLink()],
      ['screen_shifts', () => api.getShifts()],
      ['screen_shifts', () => api.updateShifts({ enabled: true })],
      ['screen_share', () => api.createShare({ label: 'Babcia', scope: 'now', days: 1, pin: false })],
      ['screen_alerts', () => api.updateAlerts({ rules: [{ rule: 'low', enabled: true, telegram: true, email: false }] })],
      ['screen_alerts', () => api.updateAlerts({ quiet: { enabled: true, start: '22:00', end: '07:00' } })],
    ];
    for (const [feature, call] of calls) expect(await caught(call()), feature).toMatchObject(denied(feature));
  });

  it('without the screens: switching off, the free rules, recipients, exports and revoking links still work', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const link = await api.createShare({ label: 'Lekarz', scope: 'report', days: 30, pin: false });
    await api.createSchoolLink();
    dropScreens(api.getDb());
    await expect(api.updateAlerts({ rules: [{ rule: 'low', enabled: false, telegram: true, email: false }] })).resolves.toBeTruthy();
    await expect(api.updateAlerts({ rules: [{ rule: 'no_data', enabled: true, threshold: 30, telegram: true, email: true }, { rule: 'urgent_low', enabled: true, telegram: true, email: false }] })).resolves.toBeTruthy();
    await expect(api.updateAlerts({ quiet: { enabled: false, start: '22:00', end: '07:00' } })).resolves.toBeTruthy();
    await expect(api.updateShifts({ enabled: false })).resolves.toBeTruthy();
    await expect(api.updateShifts({ nightReport: false })).resolves.toBeTruthy();
    await expect(api.setSupplyReminder({ enabled: false, daysBefore: 5 })).resolves.toBeTruthy();
    expect(await caught(api.updateShifts({ enabled: false, escalateMin: 5 }))).toMatchObject(denied('screen_shifts'));
    await expect(api.getAlerts()).resolves.toBeTruthy();
    const recipient = await api.addAlertRecipient({ name: 'Babcia' });
    await expect(api.deleteAlertRecipient(recipient.id)).resolves.toBeUndefined();
    await expect(api.exportReportCsv({})).resolves.toContain('time');
    await expect(api.exportMedsCsv({})).resolves.toContain('time_utc');
    expect((await api.listShare()).links.map((l) => l.id)).toEqual([link.link.id]);
    await expect(api.revokeShare(link.link.id)).resolves.toBeUndefined();
    await expect(api.revokeSchoolLink()).resolves.toMatchObject({ link: null });
  });

  it('R2B-3: without the screens the own entries are read-only and any one is deleted; adding and changing stay 403; Data sources are outside the plan', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const at = new Date(Date.now() - 30 * 60_000).toISOString();
    const note = await api.createJournalEntry({ kind: 'note', at, note: 'spacer' });
    const question = await api.addVisitQuestion('Czy zmienić bazę?');
    const med = await api.createMedication({ name: 'Lek', kind: 'oral', unit: 'mg' });
    const reading = await api.createReading({ type: 'weight', value: 40, at });
    dropScreens(api.getDb());

    // Logbook: the own entries alone (no Nightscout ones, no response), deleting works, changing does not
    const journal = await api.getJournal({ days: 7 });
    expect(journal.items.map((e) => [e.id, e.source, e.response])).toEqual([[note.id, 'own', undefined]]);
    expect(await caught(api.updateJournalEntry(note.id, { note: 'x' }))).toMatchObject(denied('screen_journal'));
    await expect(api.deleteJournalEntry(note.id)).resolves.toBeUndefined();
    // visit questions: the narrow read, deleting works, marking does not
    expect((await api.listVisitQuestions()).items.map((q) => q.id)).toEqual([question.id]);
    expect(await caught(api.setVisitQuestionDone(question.id, true))).toMatchObject(denied('screen_reports'));
    await expect(api.deleteVisitQuestion(question.id)).resolves.toBeUndefined();
    expect((await api.listVisitQuestions()).items).toEqual([]);
    // Medication & readings: the view, deleting works, adding and changing do not
    const view = await api.getMeds({});
    expect([view.medications.map((m) => m.id), view.items.map((i) => i.id)]).toEqual([[med.id], [reading.id]]);
    expect(await caught(api.createReading({ type: 'weight', value: 41 }))).toMatchObject(denied('screen_meds'));
    expect(await caught(api.updateReading(reading.id, { value: 42 }))).toMatchObject(denied('screen_meds'));
    await expect(api.deleteReading(reading.id)).resolves.toBeUndefined();
    await expect(api.deleteMedication(med.id)).resolves.toBeUndefined();
    // Data sources: every call, whatever the plan
    expect((await api.listDataSources()).items).toHaveLength(1);
    await expect(api.getUploaderConfig()).resolves.toMatchObject({ apiSecret: expect.any(String) });
    await expect(api.checkDataSource()).resolves.toBeTruthy();
  });

  it('a public link of a person who lost the screen is 404 not_found, whatever the PIN; back with the screen', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const plain = await api.createShare({ label: 'Lekarz', scope: 'now', days: 30, pin: false });
    const pinned = await api.createShare({ label: 'Babcia', scope: 'now', days: 30, pin: true });
    const school = await api.createSchoolLink();
    const token = (url: string, at: string) => url.split(at)[1]!;
    await expect(api.getSharedView(token(plain.link.url, '/v/'), null)).resolves.toBeTruthy();
    const keep = structuredClone(api.getDb().subscription!.entitlements);
    dropScreens(api.getDb());
    expect(await caught(api.getSharedView(token(plain.link.url, '/v/'), null))).toMatchObject({ problem: { status: 404, code: 'not_found' } });
    for (const pin of [null, '000000', pinned.pin]) expect(await caught(api.getSharedView(token(pinned.link.url, '/v/'), pin))).toMatchObject({ problem: { status: 404, code: 'not_found' } });
    expect((await api.listShare()).links.find((l) => l.id === pinned.link.id)).toMatchObject({ pinFailed: 0, pinLocks: 0 });
    expect(await caught(api.getTeacherView(token(school.link!.url, '/s/')))).toMatchObject({ problem: { status: 404, code: 'not_found' } });
    api.getDb().subscription!.entitlements = keep;
    await expect(api.getSharedView(token(pinned.link.url, '/v/'), pinned.pin)).resolves.toBeTruthy();
    await expect(api.getTeacherView(token(school.link!.url, '/s/'))).resolves.toBeTruthy();
  });
});
