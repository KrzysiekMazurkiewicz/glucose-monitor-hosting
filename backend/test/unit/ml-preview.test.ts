import { describe, expect, it } from 'vitest';
import { ML_WINDOWS, mergeDocs, mlPreviewUrl, mlRequestPaths, profileNotes, sanitizePreview } from '../../src/services/ml-preview.js';

/* Podgląd prognozy AI (services/ml-preview.ts): adres serwisu, okna zapytań uzgodnione z ml/ghml/serve.py (limit_docs), filtr odpowiedzi. */

const HOUR = 3_600_000;

describe('mlPreviewUrl', () => {
  it('domyślnie kontener `ml` w sieci stosu; pusty albo „off” wyłącza; bez końcowego ukośnika', () => {
    expect(mlPreviewUrl({})).toBe('http://ml:8000');
    expect(mlPreviewUrl({ ML_PREVIEW_URL: '' })).toBeNull();
    expect(mlPreviewUrl({ ML_PREVIEW_URL: ' OFF ' })).toBeNull();
    expect(mlPreviewUrl({ ML_PREVIEW_URL: 'http://ghml:8000//' })).toBe('http://ghml:8000');
  });
});

describe('mlRequestPaths', () => {
  it('okna jak serve.limit_docs: odczyty i wpisy z 26 h, devicestatus z 3 h, notatki z 30 dni, ostatnie wpisy sprzętu bez limitu wieku', () => {
    const now = Date.parse('2026-10-11T12:00:00.000Z');
    expect(ML_WINDOWS).toEqual({ entries: 26 * HOUR, treatments: 26 * HOUR, devicestatus: 3 * HOUR });
    const p = mlRequestPaths(now);
    expect(p.entries).toBe(`/api/v1/entries/sgv.json?count=1000&find[date][$gte]=${now - 26 * HOUR}`);
    expect(p.devicestatus).toBe('/api/v1/devicestatus.json?count=300&find[created_at][$gte]=2026-10-11T09%3A00%3A00.000Z');
    expect(p.notes).toBe('/api/v1/treatments.json?count=200&find[eventType]=Note&find[created_at][$gte]=2026-09-11T12%3A00%3A00.000Z');
    expect(p.treatments).toEqual([
      '/api/v1/treatments.json?count=3000&find[created_at][$gte]=2026-10-10T10%3A00%3A00.000Z',
      ...['Site%20Change', 'Sensor%20Change', 'Sensor%20Start', 'Insulin%20Change', 'Profile%20Switch'].map(
        (e) => `/api/v1/treatments.json?count=1&find[eventType]=${e}&find[created_at][$gte]=2000-01-01T00%3A00%3A00.000Z`,
      ),
    ]);
  });
});

describe('mergeDocs i profileNotes', () => {
  it('bez powtórek po `_id`, dokument bez `_id` zostaje, nie-dokumenty i nie-listy odpadają', () => {
    const a = { _id: 'a', eventType: 'Site Change' };
    const out = mergeDocs([[a, { _id: 'b' }, null, 7, [1]], 'zła odpowiedź', [{ _id: 'a', eventType: 'inny' }, { eventType: 'bez id' }, { eventType: 'bez id' }]]);
    expect(out).toEqual([a, { _id: 'b' }, { eventType: 'bez id' }, { eventType: 'bez id' }]);
  });
  it('do serwisu idą tylko notatki z niepustym `profileJson`', () => {
    const withProfile = { _id: 'n1', eventType: 'Note', profileJson: '{"dia":5}' };
    expect(profileNotes([withProfile, { _id: 'n2', eventType: 'Note', notes: 'tekst' }, { _id: 'n3', eventType: 'Note', profileJson: '  ' }, null])).toEqual([withProfile]);
    expect(profileNotes({ error: 'x' })).toEqual([]);
  });
});

describe('sanitizePreview', () => {
  const good = {
    ok: true, t: 1, cgm: 104, noc: true, prog: 62, ponizej_progu: true, model: 'A-x',
    prognoza: { '30': { p10: 80, p50: 95, p90: 110 }, '60': { p10: 70, p50: 92, p90: 120 } },
  };
  it('przepisuje tylko znane pola i liczby', () => {
    expect(sanitizePreview({ ...good, extra: 'x', prognoza: { ...good.prognoza, '30': { ...good.prognoza['30'], p25: 1 } } })).toEqual(good);
    expect(sanitizePreview({ ...good, noc: 'tak', ponizej_progu: 1, model: 'M'.repeat(200) })).toEqual({ ...good, noc: false, ponizej_progu: false, model: 'M'.repeat(80) });
  });
  it('brak prognozy albo zła odpowiedź: `ok` = false z powodem, bez liczb', () => {
    expect(sanitizePreview({ ok: false, t: 5, powod: 'brak świeżego odczytu CGM', cgm: 40 })).toEqual({ ok: false, t: 5, powod: 'brak świeżego odczytu CGM' });
    expect(sanitizePreview({ ok: false, powod: 'p'.repeat(500) }).powod).toHaveLength(120);
    expect(sanitizePreview({ ok: false })).toEqual({ ok: false, powod: 'brak prognozy' });
    for (const bad of [null, [], 'ok', { ...good, cgm: Number.NaN }, { ...good, t: '1' }, { ...good, prog: null }, { ...good, prognoza: { '30': good.prognoza['30'] } },
      { ...good, prognoza: { ...good.prognoza, '60': { p10: 1, p50: 2 } } }]) {
      expect(sanitizePreview(bad), JSON.stringify(bad)).toEqual({ ok: false, powod: 'zła odpowiedź serwisu modelu' });
    }
  });
});
