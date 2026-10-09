import { describe, expect, it } from 'vitest';
import type { Db } from '@/api/mock/db';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi } from '@/test/render';

/* The mock API of Leki i pomiary answers like the backend (backend/test/integration/meds.test.ts): the same rules, codes and shapes. */

const MIN = 60_000;
const DAY = 86_400_000;
const ago = (min: number) => new Date(Date.now() - min * MIN).toISOString();
const ahead = (min: number) => new Date(Date.now() + min * MIN).toISOString();
const fields = (e: unknown) => (e as { problem: { errors: { field: string }[] } }).problem.errors.map((x) => x.field);
const code = (c: string, status?: number) => ({ problem: { code: c, ...(status ? { status } : {}) } });
const fresh = () => makeApi((db) => seedCustomer(db, { menu: 'all' }));
const caught = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

/** the account with a second person (a second Nightscout), like `?mock=second-person` */
function twoPeople(db: Db) {
  seedCustomer(db, { menu: 'all' });
  db.others = [{ subscription: structuredClone(db.subscription!), instance: { ...structuredClone(db.instance!), id: 'ins_second', subdomain: 'second-kid', url: 'https://second-kid.example.test' }, backups: [], provisioning: null }];
  db.others[0]!.subscription.id = 'sub_second';
  db.instanceOrder = [db.subscription!.id, 'sub_second'];
}

describe('mock API: medication and intakes', () => {
  it('a medication, the quick save with the default dose, an intake with its own time and dose, a change, the undo', async () => {
    const api = fresh();
    const nova = await api.createMedication({ name: ' Novorapid ', kind: 'insulin_rapid', unit: 'u', defaultDose: 4 });
    expect(nova).toMatchObject({ name: 'Novorapid', kind: 'insulin_rapid', unit: 'u', defaultDose: 4, archived: false });
    const q = await api.createIntake({ medicationId: nova.id });
    expect(q).toMatchObject({ source: 'meds', kind: 'intake', medicationId: nova.id, dose: 4, unit: 'u', medication: { name: 'Novorapid', kind: 'insulin_rapid', unit: 'u' } });

    const tab = await api.createMedication({ name: 'Metformina', kind: 'oral', unit: 'tab' });
    const noDose = await caught(api.createIntake({ medicationId: tab.id }));
    expect(noDose).toMatchObject(code('validation_error', 422));
    expect(fields(noDose)).toEqual(['dose']);
    const own = await api.createIntake({ medicationId: tab.id, dose: 1.5, at: ago(90), note: ' po obiedzie ' });
    expect(own).toMatchObject({ dose: 1.5, unit: 'tab', note: 'po obiedzie', at: new Date(Date.parse(own.at)).toISOString() });

    const v = await api.getMeds({});
    expect(v.medications.map((m) => m.name)).toEqual(['Metformina', 'Novorapid']);
    expect(v.items.map((i) => i.id)).toEqual([q.id, own.id]);
    expect(v.lastIntakes).toEqual({ [nova.id]: q.at, [tab.id]: own.at });
    expect(v).toMatchObject({ units: 'mg/dl', timeZone: 'Europe/Warsaw', truncated: false });

    expect(await api.updateIntake(own.id, { dose: 2, note: null })).toMatchObject({ dose: 2, note: null });
    expect(fields(await caught(api.updateIntake(own.id, { dose: 101 })))).toEqual(['dose']);

    await api.deleteIntake(q.id);
    expect((await api.getMeds({})).items.map((i) => i.id)).toEqual([own.id]);
    expect(await caught(api.deleteIntake(q.id))).toMatchObject(code('intake_not_found', 404));
  });

  it('a medication with history is archived, not deleted; an archived one takes no new intake; 60 at most', async () => {
    const api = fresh();
    const m = await api.createMedication({ name: 'Lek', kind: 'other', unit: 'mg', defaultDose: 200 });
    await api.createIntake({ medicationId: m.id });
    expect(await caught(api.deleteMedication(m.id))).toMatchObject(code('medication_in_use', 409));
    expect(await api.updateMedication(m.id, { archived: true })).toMatchObject({ archived: true });
    expect(await caught(api.createIntake({ medicationId: m.id, at: ago(1) }))).toMatchObject(code('medication_archived', 409));
    const v = await api.getMeds({});
    expect(v.medications[0]).toMatchObject({ name: 'Lek', archived: true });
    expect(v.items).toHaveLength(1);
    expect(await api.updateMedication(m.id, { archived: false })).toMatchObject({ archived: false });
    // a change of the unit needs a default dose that fits the new unit
    expect(fields(await caught(api.updateMedication(m.id, { unit: 'tab' })))).toEqual(['defaultDose']);
    expect(await api.updateMedication(m.id, { unit: 'tab', defaultDose: 2 })).toMatchObject({ unit: 'tab', defaultDose: 2 });

    const empty = await api.createMedication({ name: 'Bez historii', kind: 'other', unit: 'ml' });
    await api.deleteMedication(empty.id);
    expect(await caught(api.deleteMedication(empty.id))).toMatchObject(code('medication_not_found', 404));

    for (let i = 0; i < 59; i++) await api.createMedication({ name: `Lek ${i}`, kind: 'other', unit: 'mg' }); // 1 + 59 = 60
    expect(await caught(api.createMedication({ name: 'Za dużo', kind: 'other', unit: 'mg' }))).toMatchObject(code('too_many_medications', 409));
  });

  it('validates a medication: name, kind, unit, the ceiling of the default dose, the note', async () => {
    const api = fresh();
    const post = (b: Record<string, unknown>) => caught(api.createMedication({ name: 'x', kind: 'oral', unit: 'mg', ...b } as never));
    expect(fields(await post({ name: '  ' }))).toEqual(['name']);
    expect(fields(await post({ kind: 'syrop' }))).toEqual(['kind']);
    expect(fields(await post({ unit: 'g' }))).toEqual(['unit']);
    expect(fields(await post({ kind: 'insulin_rapid', unit: 'u', defaultDose: 301 }))).toEqual(['defaultDose']);
    expect(fields(await post({ defaultDose: 0 }))).toEqual(['defaultDose']);
    const m = await api.createMedication({ name: 'x', kind: 'oral', unit: 'mg', defaultDose: 5 });
    expect(fields(await caught(api.createIntake({ medicationId: m.id, note: 'x'.repeat(201) })))).toEqual(['note']);
  });
});

describe('mock API: readings', () => {
  it('glucose in the units of the instance and in the other unit, the conversion from one constant, the value as stored', async () => {
    const api = fresh();
    const d = await api.createReading({ type: 'glucose', value: 142 });
    expect(d).toMatchObject({ source: 'meds', kind: 'reading', type: 'glucose', value: 142, unit: 'mg/dl', valueMgdl: 142 });
    const m = await api.createReading({ type: 'glucose', value: 5.6, unit: 'mmol', at: ago(10) });
    expect(m).toMatchObject({ value: 5.6, unit: 'mmol', valueMgdl: 100.9 });
    expect((await api.getMeds({ kinds: ['glucose'] })).items[1]).toMatchObject({ value: 5.6, unit: 'mmol' });
    expect(await api.updateReading(m.id, { value: 6.1, note: 'rano' })).toMatchObject({ value: 6.1, valueMgdl: 109.9, note: 'rano' });
  });

  it('ranges and units per type: too low, too high, decimals, blood pressure, wrong unit, unknown field values', async () => {
    const api = fresh();
    const post = (b: Record<string, unknown>) => caught(api.createReading(b as never));
    expect(fields(await post({ type: 'glucose', value: 19 }))).toEqual(['value']);
    expect(fields(await post({ type: 'glucose', value: 801 }))).toEqual(['value']);
    expect(fields(await post({ type: 'glucose', value: 100.5 }))).toEqual(['value']);
    expect(fields(await post({ type: 'glucose', value: 5.65, unit: 'mmol' }))).toEqual(['value']);
    expect(fields(await post({ type: 'weight', value: 72.45 }))).toEqual(['value']);
    expect(fields(await post({ type: 'ketones', value: 20.1 }))).toEqual(['value']);
    expect(fields(await post({ type: 'temperature', value: 46 }))).toEqual(['value']);
    expect(fields(await post({ type: 'blood_pressure', value: 120 }))).toEqual(['value2']);
    expect(fields(await post({ type: 'blood_pressure', value: 80, value2: 120 }))).toEqual(['value2']);
    expect(fields(await post({ type: 'weight', value: 70, value2: 5 }))).toEqual(['value2']);
    expect(fields(await post({ type: 'weight', value: 70, unit: 'lb' }))).toEqual(['unit']);
    expect((await caught(api.createReading({ type: 'weight', value: 70, note: 'x'.repeat(201) })))).toMatchObject(code('validation_error', 422));

    const bp = await api.createReading({ type: 'blood_pressure', value: 120, value2: 80, at: ago(5) });
    expect(bp).toMatchObject({ value: 120, value2: 80, unit: 'mmhg', valueMgdl: null });
    expect(await caught(api.updateReading(bp.id, { value: 70 }))).toMatchObject(code('validation_error', 422));
    expect(await api.updateReading(bp.id, { value: 130, value2: 85 })).toMatchObject({ value: 130, value2: 85 });
    expect(await caught(api.updateReading(bp.id, { value2: null }))).toMatchObject(code('validation_error', 422));
    await api.deleteReading(bp.id);
    expect(await caught(api.deleteReading(bp.id))).toMatchObject(code('measurement_not_found', 404));
  });
});

describe('mock API: duplicates, time limits and idempotency', () => {
  it('the same key returns the same entry; the same time and value without a key is a 409', async () => {
    const api = fresh();
    const m = await api.createMedication({ name: 'Novorapid', kind: 'insulin_rapid', unit: 'u', defaultDose: 4 });
    const a = await api.createIntake({ medicationId: m.id }, 'key-intake-0001');
    const b = await api.createIntake({ medicationId: m.id }, 'key-intake-0001');
    expect(b.id).toBe(a.id);
    expect((await api.getMeds({})).items).toHaveLength(1);

    const at = ago(30);
    await api.createIntake({ medicationId: m.id, at });
    expect(await caught(api.createIntake({ medicationId: m.id, at }))).toMatchObject(code('intake_duplicate', 409));
    expect(await api.createIntake({ medicationId: m.id, at, dose: 5 })).toMatchObject({ dose: 5 }); // another dose is another intake

    const body = { type: 'weight' as const, value: 70, at: ago(5) };
    const r1 = await api.createReading(body, 'key-reading-01');
    expect((await api.createReading(body, 'key-reading-01')).id).toBe(r1.id);
    expect(await caught(api.createReading(body))).toMatchObject(code('measurement_duplicate', 409));
    const other = await api.createReading({ ...body, value: 71 });
    expect(await caught(api.updateReading(other.id, { value: 70 }))).toMatchObject(code('measurement_duplicate', 409));
  });

  it('an entry may be 5 minutes ahead at most and 3 years old at most', async () => {
    const api = fresh();
    const m = await api.createMedication({ name: 'x', kind: 'oral', unit: 'mg', defaultDose: 5 });
    await api.createIntake({ medicationId: m.id, at: ahead(4) });
    expect(await caught(api.createIntake({ medicationId: m.id, at: ahead(6) }))).toMatchObject(code('meds_at_out_of_range', 422));
    expect(await caught(api.createIntake({ medicationId: m.id, at: new Date(Date.now() - 1100 * DAY).toISOString() }))).toMatchObject(code('meds_at_out_of_range', 422));
    expect(await caught(api.createReading({ type: 'weight', value: 70, at: ahead(6) }))).toMatchObject(code('meds_at_out_of_range', 422));
    const e = await api.createIntake({ medicationId: m.id, at: ago(30), dose: 6 });
    expect(await caught(api.updateIntake(e.id, { at: ahead(10) }))).toMatchObject(code('meds_at_out_of_range', 422));
  });
});

describe('mock API: the view', () => {
  it('range, kinds, HbA1c from the Journal (read-only), and the errors of the query', async () => {
    const api = fresh();
    const m = await api.createMedication({ name: 'Novorapid', kind: 'insulin_rapid', unit: 'u', defaultDose: 4 });
    const intake = await api.createIntake({ medicationId: m.id, at: ago(60) });
    const gl = await api.createReading({ type: 'glucose', value: 120, at: ago(26 * 60) });
    const wt = await api.createReading({ type: 'weight', value: 70, at: ago(3 * 24 * 60) });
    const old = await api.createReading({ type: 'weight', value: 71, at: ago(10 * 24 * 60) });
    const jr = await api.createJournalEntry({ kind: 'hba1c', at: ago(2 * 24 * 60), value: 7.2 });

    const def = await api.getMeds({});
    expect(def.items.map((i) => i.id)).toEqual([intake.id, gl.id, jr.id, wt.id]); // no entry from 10 days ago
    expect(def.items.find((i) => i.id === jr.id)).toMatchObject({ source: 'journal', kind: 'hba1c', value: 7.2 });
    const wide = await api.getMeds({ from: ago(12 * 24 * 60), to: ago(0) });
    expect(wide.items[wide.items.length - 1]!.id).toBe(old.id);
    expect((await api.getMeds({ days: 30 })).items).toHaveLength(5);
    expect((await api.getMeds({ kinds: ['intake', 'weight'] })).items.map((i) => i.id)).toEqual([intake.id, wt.id]);
    expect((await api.getMeds({ kinds: ['hba1c'] })).items.map((i) => i.source)).toEqual(['journal']);

    const bad = await caught(api.getMeds({ kinds: ['intake', 'bogus' as never] }));
    expect(bad).toMatchObject(code('validation_error', 422));
    expect(fields(bad)).toEqual(['kinds']);
    expect(await caught(api.getMeds({ from: ago(400 * 24 * 60), to: ago(0) }))).toMatchObject(code('meds_range_too_long', 422));
    expect(fields(await caught(api.getMeds({ from: ago(0), to: ago(60) })))).toEqual(['from']);
    expect((await caught(api.getMeds({ days: 367 })))).toMatchObject(code('validation_error', 422));
  });

  it('each person has their own medication and entries', async () => {
    const api = makeApi(twoPeople);
    // the screen always names the person (the mock keeps the last one in focus when none is named)
    const first = (await api.getSubscription()).id;
    const second = 'sub_second';
    const mine = await api.createMedication({ name: 'Moj lek', kind: 'oral', unit: 'mg' }, undefined, first);
    const theirs = await api.createMedication({ name: 'Cudzy lek', kind: 'oral', unit: 'mg' }, undefined, second);
    expect((await api.getMeds({ subscriptionId: first })).medications.map((x) => x.id)).toEqual([mine.id]);
    expect((await api.getMeds({ subscriptionId: second })).medications.map((x) => x.id)).toEqual([theirs.id]);
    await api.createReading({ type: 'weight', value: 70 }, undefined, second);
    expect((await api.getMeds({ subscriptionId: first })).items).toEqual([]);
    expect((await api.getMeds({ subscriptionId: second })).items).toHaveLength(1);
  });
});

describe('mock API: the screen entitlement and the export', () => {
  it('without screen_meds every addition and change is a 403 screen_not_entitled, also by id; the view stays read-only (R2B-3)', async () => {
    const api = fresh();
    const m = await api.createMedication({ name: 'Novorapid', kind: 'insulin_rapid', unit: 'u', defaultDose: 4 });
    const intake = await api.createIntake({ medicationId: m.id, at: ago(5) });
    const reading = await api.createReading({ type: 'weight', value: 70, at: ago(6) });
    const sub = (await api.getSubscription()) ;
    expect(sub.entitlements?.some((e) => e.key === 'screen_meds')).toBe(true);

    // take the screen away from this person (what a plan edit with "end of the period" does after the period)
    (api as unknown as { db: Db }).db.subscription!.entitlements = (sub.entitlements ?? []).filter((e) => e.key !== 'screen_meds');
    const denied = [
      api.createMedication({ name: 'x', kind: 'oral', unit: 'mg' }), api.updateMedication(m.id, { name: 'y' }),
      api.createIntake({ medicationId: m.id }), api.updateIntake(intake.id, { dose: 5 }),
      api.createReading({ type: 'weight', value: 71 }), api.updateReading(reading.id, { value: 72 }),
    ];
    for (const p of denied) expect(await caught(p)).toMatchObject(code('screen_not_entitled', 403));
    // the view of one's own entries and deleting one stay (owner's decision 9.10.2026; screenGate.mock.test.ts), and the CSV like the backend (AUD-027)
    expect((await api.getMeds({})).items.map((i) => i.id)).toEqual([intake.id, reading.id]);
    await expect(api.exportMedsCsv({ days: 30 })).resolves.toContain('time_utc');
  });

  it('the CSV has a BOM, the header, the rows of intakes, readings and HbA1c, and blocks spreadsheet formulas', async () => {
    const api = fresh();
    const m = await api.createMedication({ name: '=HYPERLINK("http://zlosliwy.example","kliknij")', kind: 'oral', unit: 'mg' });
    await api.createIntake({ medicationId: m.id, at: ago(30), dose: 4, note: '+cmd|calc' });
    await api.createReading({ type: 'glucose', value: 5.6, unit: 'mmol', at: ago(20) });
    await api.createReading({ type: 'blood_pressure', value: 120, value2: 80, at: ago(10) });
    await api.createJournalEntry({ kind: 'hba1c', at: ago(40), value: 7.2 });
    const csv = await api.exportMedsCsv({ days: 30 });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe('time_utc,time_local (Europe/Warsaw),kind,medication,value,value2,unit,note');
    expect(lines).toHaveLength(5);
    const body = lines.slice(1).join('\n');
    expect(body).toContain(',hba1c,,7.2,,%,');
    expect(body).toContain(',glucose,,5.6,,mmol,');
    expect(body).toContain(',blood_pressure,,120,80,mmhg,');
    expect(body).toContain('"\'=HYPERLINK(""http://zlosliwy.example"",""kliknij"")"');
    expect(body).toContain(",'+cmd|calc");
    expect(await caught(api.exportMedsCsv({ days: 0 }))).toMatchObject(code('validation_error', 422));
    expect(await caught(api.exportMedsCsv({ days: 1096 }))).toMatchObject(code('validation_error', 422));
  });
});
