import { describe, expect, it } from 'vitest';
import { buildDevice, buildLoop, buildReadings, buildStats, buildTreatments, type Reading } from '../../src/services/glucose.js';

const T0 = Date.parse('2026-03-10T12:00:00Z');

describe('glucose builders', () => {
  it('buildReadings: sorts, drops duplicates, non-sgv and out-of-range values', () => {
    const r = buildReadings([
      { type: 'sgv', sgv: 120, date: T0 + 300_000, direction: 'Flat' },
      { type: 'sgv', sgv: 110, date: T0, direction: 'SingleUp' },
      { type: 'sgv', sgv: 111, date: T0 }, // duplicate time – the later one wins
      { type: 'mbg', sgv: 99, date: T0 + 600_000 },
      { type: 'sgv', sgv: 5, date: T0 + 900_000 },
      { sgv: '140.4', dateString: new Date(T0 + 1_200_000).toISOString(), direction: 'Bogus' },
      null,
    ]);
    expect(r).toEqual([[T0, 111, null], [T0 + 300_000, 120, 'Flat'], [T0 + 1_200_000, 140, null]]);
    expect(buildReadings('nope')).toEqual([]);
  });

  it('buildTreatments: meals, insulin, activity and notes, skipping technical entries', () => {
    const iso = (m: number) => new Date(T0 + m * 60_000).toISOString();
    const t = buildTreatments([
      { eventType: 'Meal Bolus', carbs: 45, insulin: 4.25, created_at: iso(10) },
      { eventType: 'Exercise', duration: 30, created_at: iso(0) },
      { eventType: 'Note', notes: '  szkoła  ', created_at: iso(20) },
      { eventType: 'Temp Basal', rate: 0.5, created_at: iso(30) },
      { eventType: 'Site Change', created_at: iso(40) },
    ]);
    expect(t).toEqual([
      { at: T0, kind: 'activity', minutes: 30 },
      { at: T0 + 600_000, kind: 'meal', carbs: 45 },
      { at: T0 + 600_000, kind: 'insulin', insulin: 4.3 },
      { at: T0 + 1_200_000, kind: 'note', text: 'szkoła' },
    ]);
  });

  it('buildLoop: AAPS (openaps) with temp basal and forecast', () => {
    const at = new Date(T0 - 120_000).toISOString();
    const loop = buildLoop([
      { created_at: new Date(T0 - 3_600_000).toISOString(), openaps: { iob: { iob: 9 } } },
      {
        device: 'openaps://AndroidAPS', created_at: at,
        openaps: { iob: [{ iob: 1.234 }], suggested: { COB: 19.6, predBGs: { IOB: [120, 125, 130, 135, 140, 145, 150, 155] } }, enacted: { rate: 0.4, duration: 30, timestamp: new Date(T0 - 600_000).toISOString() } },
      },
    ], T0);
    expect(loop).toEqual({ app: 'AAPS', at: T0 - 120_000, iob: 1.2, cob: 20, basalRate: 0.4, basalMinutesLeft: 20, forecast: [120, 125, 130, 135, 140, 145, 150] });
  });

  it('buildLoop: Loop app and no loop at all', () => {
    const loop = buildLoop([{ created_at: new Date(T0).toISOString(), loop: { iob: { iob: 0.5 }, cob: { cob: 0 }, predicted: { values: [100, 101] } } }], T0);
    expect(loop).toMatchObject({ app: 'Loop', iob: 0.5, cob: 0, basalRate: null, forecast: [100, 101] });
    expect(buildLoop([{ created_at: new Date(T0).toISOString(), uploader: { battery: 50 } }], T0)).toBeNull();
  });

  it('buildDevice: batteries from the newest status that has them, ages kept between refreshes', () => {
    const ds = [
      { created_at: new Date(T0).toISOString(), uploader: { battery: 64 } },
      { created_at: new Date(T0 - 60_000).toISOString(), pump: { battery: { percent: 140 }, reservoir: 87.25 }, uploader: { battery: 10 } },
    ];
    const sensorAt = new Date(T0 - 3 * 86_400_000).toISOString();
    const d = buildDevice(ds, { sensor: [{ created_at: sensorAt }], site: [], insulin: [] });
    expect(d).toEqual({ uploaderBattery: 64, pumpBattery: 100, pumpReservoir: 87.3, sensorStartedAt: Date.parse(sensorAt), siteChangedAt: null, insulinChangedAt: null });
    const later = buildDevice([], {}, d);
    expect(later).toMatchObject({ uploaderBattery: null, sensorStartedAt: Date.parse(sensorAt) });
  });

  it('buildStats: ranges, mean, GMI, CV and calm nights in the instance time zone', () => {
    const from = Date.parse('2026-03-01T00:00:00Z');
    const to = from + 2 * 86_400_000;
    const readings: Reading[] = [];
    const vals = [50, 60, 100, 150, 200, 300];
    // 2026-03-01 02:00 local Warsaw = 01:00Z → night of 03-01 with a low; 03-02 02:00 local → calm night
    readings.push([Date.parse('2026-03-01T01:00:00Z'), 60, null]);
    readings.push([Date.parse('2026-03-02T01:00:00Z'), 120, null]);
    vals.forEach((v, i) => readings.push([Date.parse('2026-03-01T10:00:00Z') + i * 300_000, v, null]));
    readings.push([to + 1, 400, null]); // outside the window
    const s = buildStats(readings, from, to, 'Europe/Warsaw');
    expect(s.readings).toBe(8);
    expect(s.expected).toBe(576);
    expect(s.bands).toEqual([12.5, 25, 37.5, 12.5, 12.5]);
    expect(s.mean).toBe(130);
    expect(s.gmi).toBe(Math.round((3.31 + 0.02392 * 130) * 10) / 10);
    expect(s.cv).toBeGreaterThan(0);
    expect(s.nights).toEqual({ total: 2, calm: 1 });
    const empty = buildStats([], from, to, 'Not/AZone');
    expect(empty).toMatchObject({ readings: 0, mean: null, gmi: null, cv: null, bands: [0, 0, 0, 0, 0], nights: { total: 0, calm: 0 } });
  });
});
