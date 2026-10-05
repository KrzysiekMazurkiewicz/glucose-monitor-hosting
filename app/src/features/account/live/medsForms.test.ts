import { describe, expect, it } from 'vitest';
import { parseWhen, validateIntake, validateMedication, validateReading, type ReadingForm } from './medsForms';
import { medsText } from './medsText';

/* Leki i pomiary: validation of the three forms before the request – field by field, in the language of the UI, on the backend's rules. */

const WAW = 'Europe/Warsaw';
const NOW = Date.parse('2026-10-13T10:00:00Z'); // 12:00 in Warsaw
const pl = medsText('pl');
const en = medsText('en');

describe('medication form', () => {
  const ok = { name: '  Novorapid ', kind: 'insulin_rapid' as const, unit: 'u' as const, defaultDose: '4,5' };

  it('trims the name and reads the default dose with a comma', () => {
    expect(validateMedication(ok, pl.err, 'pl', pl.units)).toEqual({ errors: {}, body: { name: 'Novorapid', kind: 'insulin_rapid', unit: 'u', defaultDose: 4.5 } });
  });

  it('the default dose is optional', () => {
    expect(validateMedication({ ...ok, defaultDose: '' }, pl.err, 'pl', pl.units).body).toMatchObject({ defaultDose: null });
  });

  it('says what is wrong, field by field, with the ceiling of the unit', () => {
    expect(validateMedication({ ...ok, name: '   ' }, pl.err, 'pl', pl.units).errors).toEqual({ name: pl.err.name });
    expect(validateMedication({ ...ok, name: 'x'.repeat(81) }, pl.err, 'pl', pl.units).errors).toEqual({ name: pl.err.name });
    expect(validateMedication({ ...ok, defaultDose: 'abc' }, pl.err, 'pl', pl.units).errors).toEqual({ defaultDose: pl.err.number });
    expect(validateMedication({ ...ok, defaultDose: '0' }, pl.err, 'pl', pl.units).errors.defaultDose).toBe('Dawka musi być większa od 0 i nie większa niż 300 j.');
    expect(validateMedication({ ...ok, defaultDose: '301' }, pl.err, 'pl', pl.units).errors.defaultDose).toContain('300 j.');
    expect(validateMedication({ ...ok, unit: 'tab', defaultDose: '101' }, en.err, 'en', en.units).errors.defaultDose).toBe('The dose must be above 0 and at most 100 tab.');
    expect(validateMedication({ ...ok, defaultDose: '1,005' }, pl.err, 'pl', pl.units).errors.defaultDose).toBe(pl.err.doseDecimals);
    expect(validateMedication({ ...ok, name: '', defaultDose: '0' }, pl.err, 'pl', pl.units).body).toBeNull();
  });
});

describe('time of an entry', () => {
  it('is typed on the person\'s clock: 12:00 in Warsaw is 10:00 UTC', () => {
    expect(parseWhen('2026-10-13T12:00', WAW, NOW, pl.err).at?.toISOString()).toBe('2026-10-13T10:00:00.000Z');
  });
  it('may be at most 5 minutes ahead and not older than 3 years', () => {
    expect(parseWhen('2026-10-13T12:04', WAW, NOW, pl.err).at).toBeDefined();
    expect(parseWhen('2026-10-13T12:06', WAW, NOW, pl.err).error).toBe(pl.err.future);
    expect(parseWhen('2023-10-14T12:00', WAW, NOW, pl.err).at).toBeDefined();
    expect(parseWhen('2023-10-12T12:00', WAW, NOW, pl.err).error).toBe(pl.err.past);
    expect(parseWhen('2026-02-30T12:00', WAW, NOW, pl.err).error).toBe(pl.err.when);
    expect(parseWhen('', WAW, NOW, pl.err).error).toBe(pl.err.when);
  });
});

describe('intake form', () => {
  const form = { dose: '4', when: '2026-10-13T11:30', note: '  po obiedzie ' };
  const run = (f = form, unit: 'u' | 'tab' = 'u') => validateIntake(f, unit, WAW, NOW, pl.err, 'pl', pl.units);

  it('turns a valid form into the body to send (UTC time, trimmed note)', () => {
    expect(run()).toEqual({ errors: {}, body: { at: '2026-10-13T09:30:00.000Z', dose: 4, note: 'po obiedzie' } });
    expect(run({ ...form, note: '' }).body?.note).toBeNull();
  });

  it('the dose is required, a number, above zero, within the ceiling of the unit and with at most 2 decimals', () => {
    expect(run({ ...form, dose: '' }).errors).toEqual({ dose: pl.err.required });
    expect(run({ ...form, dose: 'x' }).errors).toEqual({ dose: pl.err.number });
    expect(run({ ...form, dose: '0' }).errors.dose).toContain('większa od 0');
    expect(run({ ...form, dose: '-1' }).errors.dose).toContain('większa od 0');
    expect(run({ ...form, dose: '300' }).errors).toEqual({});
    expect(run({ ...form, dose: '300,5' }).errors.dose).toContain('300 j.');
    expect(run({ ...form, dose: '100,5' }, 'tab').errors.dose).toContain('100 tabl.');
    expect(run({ ...form, dose: '1,255' }).errors.dose).toBe(pl.err.doseDecimals);
  });

  it('collects all the problems at once and sends nothing', () => {
    const r = run({ dose: '0', when: '2026-10-13T13:00', note: 'x'.repeat(201) });
    expect(Object.keys(r.errors).sort()).toEqual(['dose', 'note', 'when']);
    expect(r.errors.when).toBe(pl.err.future);
    expect(r.errors.note).toBe(pl.err.note);
    expect(r.body).toBeNull();
  });
});

describe('reading form', () => {
  const base: ReadingForm = { type: 'glucose', value: '5,6', value2: '', unit: 'mmol', when: '2026-10-13T11:30', note: '' };
  const run = (over: Partial<ReadingForm> = {}) => validateReading({ ...base, ...over }, WAW, NOW, pl.err, 'pl');

  it('glucose: the body carries the unit it was typed in, and the value exactly as typed', () => {
    expect(run().body).toEqual({ type: 'glucose', at: '2026-10-13T09:30:00.000Z', value: 5.6, value2: null, unit: 'mmol', note: null });
    expect(run({ value: '100', unit: 'mg/dl' }).body).toMatchObject({ value: 100, unit: 'mg/dl' });
    expect(run({ value: '100,5', unit: 'mg/dl' }).errors.value).toBe(pl.err.wholeNumber);
    expect(run({ value: '5,65' }).errors.value).toBe('Za dużo miejsc po przecinku. Dozwolone: 1.');
    expect(run({ value: '50' }).errors.value).toBe('Wpisz wartość od 1,1 do 44,4.');
    expect(run({ value: '15', unit: 'mg/dl' }).errors.value).toBe('Wpisz wartość od 20 do 800.');
    expect(run({ value: '' }).errors.value).toBe(pl.err.required);
    expect(run({ value: '5,6,1' }).errors.value).toBe(pl.err.number);
  });

  it('the other types have one fixed unit and send none', () => {
    expect(run({ type: 'weight', value: '72,4' }).body).toMatchObject({ type: 'weight', value: 72.4, unit: undefined });
    expect(run({ type: 'weight', value: '0,5' }).errors.value).toBe('Wpisz wartość od 1 do 500.');
    expect(run({ type: 'weight', value: '72,45' }).errors.value).toContain('Dozwolone: 1');
    expect(run({ type: 'ketones', value: '0' }).errors).toEqual({});
    expect(run({ type: 'ketones', value: '21' }).errors.value).toBe('Wpisz wartość od 0 do 20.');
    expect(run({ type: 'temperature', value: '36,6' }).body).toMatchObject({ value: 36.6 });
    expect(run({ type: 'temperature', value: '46' }).errors.value).toBe('Wpisz wartość od 30 do 45.');
  });

  it('blood pressure needs both values, whole numbers, the systolic one higher', () => {
    expect(run({ type: 'blood_pressure', value: '120', value2: '80' }).body).toMatchObject({ type: 'blood_pressure', value: 120, value2: 80, unit: undefined });
    expect(run({ type: 'blood_pressure', value: '120', value2: '' }).errors).toEqual({ value2: pl.err.required });
    expect(run({ type: 'blood_pressure', value: '', value2: '80' }).errors).toEqual({ value: pl.err.required });
    expect(run({ type: 'blood_pressure', value: '80', value2: '120' }).errors).toEqual({ value2: pl.err.order });
    expect(run({ type: 'blood_pressure', value: '120', value2: '80,5' }).errors.value2).toBe(pl.err.wholeNumber);
    expect(run({ type: 'blood_pressure', value: '301', value2: '80' }).errors.value).toBe('Wpisz wartość od 50 do 300.');
    expect(run({ type: 'blood_pressure', value: '120', value2: '29' }).errors.value2).toBe('Wpisz wartość od 30 do 200.');
  });

  it('time and note are checked with the value', () => {
    const r = run({ value: '', when: '2026-10-13T13:00', note: 'x'.repeat(201) });
    expect(Object.keys(r.errors).sort()).toEqual(['note', 'value', 'when']);
    expect(r.body).toBeNull();
    expect(run({ note: '  rano ' }).body?.note).toBe('rano');
  });

  it('speaks English and German too', () => {
    const e = validateReading({ ...base, value: '50' }, WAW, NOW, en.err, 'en');
    expect(e.errors.value).toBe('Enter a value from 1.1 to 44.4.');
    const d = validateReading({ ...base, value: '50' }, WAW, NOW, medsText('de').err, 'de');
    expect(d.errors.value).toBe('Gib einen Wert von 1,1 bis 44,4 ein.');
  });
});
