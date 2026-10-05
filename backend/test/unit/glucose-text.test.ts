import { describe, expect, it } from 'vitest';
import { buildProfile, buildTreatments, clipText, jsonbText } from '../../src/services/glucose.js';

const T0 = Date.parse('2026-03-10T12:00:00Z');
/** a lone UTF-16 surrogate anywhere in the string (what Postgres rejects in jsonb once JSON.stringify escapes it) */
const broken = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe('text from Nightscout in the glucose snapshot (jsonb)', () => {
  it('clipText never cuts a character in two and keeps the old limit in UTF-16 units', () => {
    expect(clipText(`${'x'.repeat(119)}🍕 pizza`, 120)).toBe('x'.repeat(119)); // the emoji would straddle the cut: dropped whole
    expect(clipText(`${'x'.repeat(118)}🍕 pizza`, 120)).toBe(`${'x'.repeat(118)}🍕`); // fits exactly: kept
    expect(clipText('szkoła', 120)).toBe('szkoła');
    expect(clipText('a'.repeat(200), 120)).toBe('a'.repeat(120)); // plain text: exactly as slice(0, 120)
    expect(clipText('ok \uD83C end', 120)).toBe('ok \uFFFD end'); // a lone surrogate from a broken uploader
    expect(clipText('\uDF55', 10)).toBe('\uFFFD');
    expect(clipText('a\u0000b', 10)).toBe('a\uFFFDb'); // U+0000: Postgres refuses it in text and in jsonb
  });

  it('jsonbText is JSON.stringify for well-formed data and replaces only lone surrogates', () => {
    const data = { readings: [[T0, 120, 'Flat']], treatments: [{ at: T0, kind: 'note', text: 'pizza 🍕 i „cudzysłów”' }], loop: null };
    expect(jsonbText(data)).toBe(JSON.stringify(data));
    const bad = { treatments: [{ text: `x\uD83C` }], device: { name: '\uDF55y' } };
    expect(JSON.stringify(bad)).toContain('\\ud83c'); // what Postgres refuses
    expect(JSON.parse(jsonbText(bad))).toEqual({ treatments: [{ text: 'x\uFFFD' }], device: { name: '\uFFFDy' } });
    expect(jsonbText(bad)).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
    expect(jsonbText({ device: { name: 'x\u0000y' } })).toBe(JSON.stringify({ device: { name: 'x\uFFFDy' } }));
    expect(jsonbText({ device: { name: 'x\u0000y' } })).not.toContain('\\u0000');
  });

  it('buildTreatments: a note longer than 120 units with an emoji at the cut stays well-formed', () => {
    const t = buildTreatments([{ eventType: 'Note', notes: `${'x'.repeat(119)}🍕 pizza`, created_at: new Date(T0).toISOString() }]);
    expect(t).toEqual([{ at: T0, kind: 'note', text: 'x'.repeat(119) }]);
    expect(broken(JSON.stringify(t))).toBe(false);
  });

  it('buildProfile: a time zone the runtime does not know is dropped (Intl.DateTimeFormat would throw on the chart)', () => {
    const doc = (timezone: unknown) => [{ defaultProfile: 'D', startDate: new Date(T0).toISOString(), store: { D: { units: 'mg/dl', timezone, basal: [{ time: '00:00', value: 0.5, timeAsSeconds: 0 }] } } }];
    expect(buildProfile(doc('Europe/Warsaw'))?.timezone).toBe('Europe/Warsaw');
    expect(buildProfile(doc('Mars/Phobos'))?.timezone).toBeNull();
    expect(buildProfile(doc('Europe/War\u0000saw'))?.timezone).toBeNull();
    expect(buildProfile(doc(42))?.timezone).toBeNull();
  });

  it('buildProfile: a profile name with an emoji at the 60th unit stays well-formed', () => {
    const name = `${'P'.repeat(59)}🌙 noc`;
    const p = buildProfile([{ defaultProfile: name, startDate: new Date(T0).toISOString(), store: { [name]: { units: 'mg/dl', basal: [{ time: '00:00', value: 0.5, timeAsSeconds: 0 }] } } }]);
    expect(p?.name).toBe('P'.repeat(59));
    expect(broken(JSON.stringify(p))).toBe(false);
  });
});
