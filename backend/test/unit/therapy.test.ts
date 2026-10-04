import { describe, expect, it } from 'vitest';
import { basalByDay, rateAt } from '../../src/services/analysis.js';
import { buildProfile, buildTempBasals, buildTreatments } from '../../src/services/glucose.js';
import { noteText, profileDoc, treatmentDoc, valuesAllowed, type SyncEntry } from '../../src/services/ns-sync.js';
import { profileBody } from '../../src/services/therapy.js';

const DAY = 86_400_000;
const entry = (o: Partial<SyncEntry>): SyncEntry => ({
  id: '11111111-1111-1111-1111-111111111111', at: '2026-03-10T11:30:00.000Z', kind: 'meal', title: null, carbs: null, insulin: null, minutes: null,
  intensity: null, value: null, tags: [], note: null, attached_to: null, ...o,
});

describe('Nightscout profile and temp basals', () => {
  it('buildProfile: newest document, default profile, blocks from seconds or HH:MM, mmol sensitivity and targets in mg/dL', () => {
    const p = buildProfile([
      { startDate: '2026-01-01T00:00:00Z', defaultProfile: 'Old', store: { Old: { basal: [{ time: '00:00', value: 9 }] } } },
      {
        startDate: '2026-03-01T00:00:00Z', defaultProfile: 'Szkoła', units: 'mmol',
        store: { 'Szkoła': { dia: 4.5, units: 'mmol', timezone: 'Europe/Warsaw', basal: [{ time: '06:30', value: '0.8' }, { timeAsSeconds: 0, value: 0.6 }], carbratio: [{ time: '00:00', value: 10 }], sens: [{ time: '00:00', value: 2.5 }], target_low: [{ time: '00:00', value: 5.5 }], target_high: [{ time: '00:00', value: 6.5 }] } },
      },
    ])!;
    expect(p).toMatchObject({ name: 'Szkoła', units: 'mmol', dia: 4.5, timezone: 'Europe/Warsaw' });
    expect(p.basal).toEqual([{ min: 0, value: 0.6 }, { min: 390, value: 0.8 }]);
    expect(p.sens[0]!.value).toBeCloseTo(45.04, 1);
    expect(p.targetLow[0]!.value).toBeCloseTo(99.09, 1);
    expect(buildProfile([])).toBeNull();
    expect(buildProfile([{ store: { X: { basal: [] } } }])).toBeNull();
  });

  it('buildTempBasals: absolute or rate, duration in minutes or ms; percent-only skipped; own entries (GlucareHub and the former GlucoHost) never archived', () => {
    const t = buildTempBasals([
      { eventType: 'Temp Basal', created_at: '2026-03-10T02:00:00Z', absolute: 0.3, duration: 30 },
      { eventType: 'Temp Basal', created_at: '2026-03-10T01:00:00Z', rate: 1.2, durationInMilliseconds: 1_800_000 },
      { eventType: 'Temp Basal', created_at: '2026-03-10T03:00:00Z', percent: -50, duration: 30 },
      { eventType: 'Meal Bolus', created_at: '2026-03-10T04:00:00Z', carbs: 20 },
    ]);
    expect(t.map((x) => [x.rate, x.minutes])).toEqual([[1.2, 30], [0.3, 30]]);
    expect(buildTreatments([
      { eventType: 'Note', created_at: '2026-03-10T04:00:00Z', notes: 'x', enteredBy: 'GlucareHub' },
      { eventType: 'Note', created_at: '2026-03-10T04:00:00Z', notes: 'w', enteredBy: 'GlucoHost' }, // wpis zapisany przed zmianą marki: nadal własny, nie wraca do archiwum jako duble
      { eventType: 'Note', created_at: '2026-03-10T04:00:00Z', notes: 'y' },
    ])).toHaveLength(1);
  });

  it('basal by day: the schedule, temp basals override it until they end or the next one starts (UTC day)', () => {
    const blocks = [{ min: 0, value: 1 }, { min: 720, value: 2 }];
    expect(rateAt(blocks, 0)).toBe(1);
    expect(rateAt(blocks, 719)).toBe(1);
    expect(rateAt(blocks, 720)).toBe(2);
    const from = Date.parse('2026-03-10T00:00:00Z');
    // bez baz tymczasowych: 12 h × 1 + 12 h × 2 = 36 j
    expect(basalByDay(blocks, [], from, from + DAY, 'UTC')).toEqual([{ date: '2026-03-10', units: 36 }]);
    // 0 j/h przez 2 h od 01:00 (−2 j), potem 4 j/h od 13:00 przez 60 min, przerwana po 30 min przez 0 j/h na 30 min
    const temps = [
      { at: from + 1 * 3_600_000, rate: 0, minutes: 120 },
      { at: from + 13 * 3_600_000, rate: 4, minutes: 60 },
      { at: from + 13.5 * 3_600_000, rate: 0, minutes: 30 },
    ];
    // 36 − 2 (0 zamiast 1 przez 2 h) + 1 (4 zamiast 2 przez 30 min) − 1 (0 zamiast 2 przez 30 min)
    expect(basalByDay(blocks, temps, from, from + DAY, 'UTC')[0]!.units).toBeCloseTo(34, 5);
  });
});

describe('journal → Nightscout documents (safety)', () => {
  it('a meal is a text note by default – no carbs field the loop could use', () => {
    const d = treatmentDoc(entry({ kind: 'meal', title: 'Obiad', carbs: '45', tags: ['szkoła'], note: 'pizza' }), { values: false, locale: 'pl' });
    expect(d).toMatchObject({ eventType: 'Note', enteredBy: 'GlucareHub', created_at: '2026-03-10T11:30:00.000Z', glucohost_id: '11111111-1111-1111-1111-111111111111', identifier: '11111111-1111-1111-1111-111111111111' });
    expect(d).not.toHaveProperty('carbs');
    expect(d.notes).toBe('Posiłek: Obiad · 45 g węglowodanów #szkoła – pizza');
    const ins = treatmentDoc(entry({ kind: 'insulin', insulin: 3.5 }), { values: false, locale: 'en' });
    expect(ins).toMatchObject({ eventType: 'Note', notes: 'Insulin · 3.5 U' });
    expect(ins).not.toHaveProperty('insulin');
  });

  it('values only when allowed; activity is Exercise; a description of a loop meal is always a note', () => {
    expect(treatmentDoc(entry({ kind: 'meal', carbs: 45 }), { values: true, locale: 'pl' })).toMatchObject({ eventType: 'Carb Correction', carbs: 45 });
    expect(treatmentDoc(entry({ kind: 'insulin', insulin: 2 }), { values: true, locale: 'de' })).toMatchObject({ eventType: 'Correction Bolus', insulin: 2, notes: 'Insulin · 2 IE' });
    expect(treatmentDoc(entry({ kind: 'activity', minutes: 45, intensity: 'hard', title: 'Basen' }), { values: false, locale: 'pl' })).toMatchObject({ eventType: 'Exercise', duration: 45, notes: 'Ruch: Basen · 45 min · intensywny' });
    const desc = treatmentDoc(entry({ kind: 'meal', title: 'Owsianka', attached_to: '2026-03-10T07:30:00Z', tags: ['śniadanie'] }), { values: true, locale: 'pl' });
    expect(desc).toMatchObject({ eventType: 'Note', notes: 'Posiłek (opis posiłku): Owsianka #śniadanie' });
    expect(desc).not.toHaveProperty('carbs');
    expect(noteText(entry({ kind: 'hba1c', value: 6.9 }), 'pl')).toBe('HbA1c · 6,9%');
  });

  it('values are blocked without the confirmation and while a loop was seen in the last 7 days', () => {
    const now = Date.parse('2026-03-10T12:00:00Z');
    expect(valuesAllowed({ ns_values: true, ns_values_confirmed_at: new Date(now), loop_seen_at: null }, now)).toBe(true);
    expect(valuesAllowed({ ns_values: true, ns_values_confirmed_at: null, loop_seen_at: null }, now)).toBe(false);
    expect(valuesAllowed({ ns_values: true, ns_values_confirmed_at: new Date(now), loop_seen_at: new Date(now - 3 * DAY) }, now)).toBe(false);
    expect(valuesAllowed({ ns_values: true, ns_values_confirmed_at: new Date(now), loop_seen_at: new Date(now - 8 * DAY) }, now)).toBe(true);
    expect(valuesAllowed({ ns_values: false, ns_values_confirmed_at: new Date(now), loop_seen_at: null }, now)).toBe(false);
  });
});

describe('profile editor', () => {
  const body = {
    name: 'Szkoła', dia: 5,
    basal: [{ min: 0, value: 0.6 }, { min: 390, value: 0.8 }],
    carbRatio: [{ min: 0, value: 10 }],
    sens: [{ min: 0, value: 45 }],
    targets: [{ min: 0, low: 100, high: 120 }],
  };
  it('profileBody: first block at 00:00, ascending, every 30 min, low ≤ high', () => {
    expect(profileBody.safeParse(body).success).toBe(true);
    expect(profileBody.safeParse({ ...body, basal: [{ min: 60, value: 1 }] }).success).toBe(false);
    expect(profileBody.safeParse({ ...body, basal: [{ min: 0, value: 1 }, { min: 0, value: 2 }] }).success).toBe(false);
    expect(profileBody.safeParse({ ...body, basal: [{ min: 0, value: 1 }, { min: 45, value: 2 }] }).success).toBe(false);
    expect(profileBody.safeParse({ ...body, targets: [{ min: 0, low: 140, high: 120 }] }).success).toBe(false);
    expect(profileBody.safeParse({ ...body, basal: [{ min: 0, value: 20 }] }).success).toBe(false);
  });
  it('profileDoc: Nightscout document in the instance units, readable back by buildProfile', () => {
    const at = new Date('2026-03-10T10:00:00Z');
    const prof = { name: 'Szkoła', units: 'mmol' as const, timezone: 'Europe/Warsaw', dia: 5, basal: body.basal, carbRatio: body.carbRatio, sens: [{ min: 0, value: 45 }], targetLow: [{ min: 0, value: 100 }], targetHigh: [{ min: 0, value: 120 }], startDate: null };
    const doc = profileDoc(prof, at) as any;
    expect(doc).toMatchObject({ defaultProfile: 'Szkoła', startDate: at.toISOString(), units: 'mmol', enteredBy: 'GlucareHub' });
    expect(doc.store['Szkoła'].basal[1]).toEqual({ time: '06:30', value: 0.8, timeAsSeconds: 23400 });
    expect(doc.store['Szkoła'].sens[0].value).toBe(2.5);
    const back = buildProfile([doc])!;
    expect(back.basal).toEqual(body.basal);
    expect(back.sens[0]!.value).toBeCloseTo(45, 0);
    expect(back.targetHigh[0]!.value).toBeCloseTo(120, -1);
  });
});
