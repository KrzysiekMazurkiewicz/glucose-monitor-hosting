import { describe, expect, it } from 'vitest';
import { doseIssues, intakeBody, medicationBody, medicationPatch, readingBody, readingIssues, type ReadingType } from '../../src/services/meds.js';

/* Reguły ekranu Leki i pomiary: zakresy, jednostki, dawki, brak cichego zaokrąglania. Czyste funkcje, bez bazy. */

const r = (type: ReadingType, value: number, unit: string, value2?: number | null) => readingIssues({ type, value, value2, unit });
const fields = (x: { path: string }[]) => x.map((i) => i.path);

describe('pomiary: glukoza z palca', () => {
  it('mg/dL: liczba całkowita 20–800', () => {
    expect(r('glucose', 100, 'mg/dl')).toEqual([]);
    expect(r('glucose', 20, 'mg/dl')).toEqual([]);
    expect(r('glucose', 800, 'mg/dl')).toEqual([]);
    expect(fields(r('glucose', 19, 'mg/dl'))).toEqual(['value']);
    expect(fields(r('glucose', 801, 'mg/dl'))).toEqual(['value']);
    expect(fields(r('glucose', 100.5, 'mg/dl'))).toEqual(['value']); // bez cichego zaokrąglania
  });
  it('mmol/L: 1,1–44,4 z jednym miejscem po przecinku, a typowe wartości mierników nie wpadają w błąd zmiennoprzecinkowy', () => {
    for (const v of [1.1, 3.9, 5.6, 6.7, 7.7, 10, 13.3, 22.2, 44.4]) expect(r('glucose', v, 'mmol'), String(v)).toEqual([]);
    expect(fields(r('glucose', 1, 'mmol'))).toEqual(['value']);
    expect(fields(r('glucose', 44.5, 'mmol'))).toEqual(['value']);
    expect(fields(r('glucose', 5.65, 'mmol'))).toEqual(['value']);
  });
  it('jednostka glukozy: tylko mg/dl albo mmol', () => {
    expect(fields(r('glucose', 100, 'mg/dL'))).toEqual(['unit']);
    expect(fields(r('glucose', 100, 'kg'))).toEqual(['unit']);
  });
});

describe('pomiary: masa, ketony, temperatura', () => {
  it('masa 1–500 kg, jedno miejsce po przecinku, jednostka kg', () => {
    expect(r('weight', 72.4, 'kg')).toEqual([]);
    expect(fields(r('weight', 72.45, 'kg'))).toEqual(['value']);
    expect(fields(r('weight', 0.5, 'kg'))).toEqual(['value']);
    expect(fields(r('weight', 501, 'kg'))).toEqual(['value']);
    expect(fields(r('weight', 72, 'lb'))).toEqual(['unit']);
  });
  it('ketony 0–20 mmol/L (zero jest poprawnym wynikiem)', () => {
    expect(r('ketones', 0, 'mmol/l')).toEqual([]);
    expect(r('ketones', 0.6, 'mmol/l')).toEqual([]);
    expect(fields(r('ketones', 20.1, 'mmol/l'))).toEqual(['value']);
    expect(fields(r('ketones', -0.1, 'mmol/l'))).toEqual(['value']);
  });
  it('temperatura 30–45 °C', () => {
    expect(r('temperature', 36.6, 'c')).toEqual([]);
    expect(fields(r('temperature', 29.9, 'c'))).toEqual(['value']);
    expect(fields(r('temperature', 45.1, 'c'))).toEqual(['value']);
    expect(fields(r('temperature', 36.6, 'f'))).toEqual(['unit']);
  });
});

describe('pomiary: ciśnienie', () => {
  it('skurczowe 50–300 i rozkurczowe 30–200 (całkowite), skurczowe wyższe', () => {
    expect(r('blood_pressure', 120, 'mmhg', 80)).toEqual([]);
    expect(fields(r('blood_pressure', 120, 'mmhg'))).toEqual(['value2']);
    expect(fields(r('blood_pressure', 120, 'mmhg', null))).toEqual(['value2']);
    expect(fields(r('blood_pressure', 80, 'mmhg', 120))).toEqual(['value2']);
    expect(fields(r('blood_pressure', 80, 'mmhg', 80))).toEqual(['value2']);
    expect(fields(r('blood_pressure', 301, 'mmhg', 80))).toEqual(['value']);
    expect(fields(r('blood_pressure', 120, 'mmhg', 29))).toEqual(['value2']);
    expect(fields(r('blood_pressure', 120, 'mmhg', 80.5))).toEqual(['value2']);
    expect(fields(r('blood_pressure', 120.5, 'mmhg', 80))).toEqual(['value']);
  });
  it('value2 tylko dla ciśnienia', () => {
    expect(fields(r('weight', 70, 'kg', 5))).toEqual(['value2']);
    expect(fields(r('glucose', 100, 'mg/dl', 5))).toEqual(['value2']);
  });
});

describe('dawki leków', () => {
  it('dodatnia, najwyżej 2 miejsca po przecinku, sufit per jednostka', () => {
    expect(doseIssues(4, 'u', 'dose')).toEqual([]);
    expect(doseIssues(0.5, 'u', 'dose')).toEqual([]);
    expect(doseIssues(1.25, 'tab', 'dose')).toEqual([]);
    expect(doseIssues(300, 'u', 'dose')).toEqual([]);
    expect(doseIssues(10_000, 'mg', 'dose')).toEqual([]);
    expect(doseIssues(0, 'u', 'dose')).toHaveLength(1);
    expect(doseIssues(-1, 'mg', 'dose')).toHaveLength(1);
    expect(doseIssues(300.01, 'u', 'dose')).toHaveLength(1);
    expect(doseIssues(10_000.5, 'mg', 'dose')).toHaveLength(1);
    expect(doseIssues(100.5, 'tab', 'dose')).toHaveLength(1);
    expect(doseIssues(0.005, 'mg', 'dose')).toHaveLength(1); // trzy miejsca po przecinku
  });
});

describe('schematy wejścia', () => {
  it('lek: nazwa przycięta i niepusta, rodzaj i jednostka z list, dawka domyślna zgodna z jednostką', () => {
    expect(medicationBody.parse({ name: '  Novorapid  ', kind: 'insulin_rapid', unit: 'u', defaultDose: 4 })).toMatchObject({ name: 'Novorapid', defaultDose: 4 });
    expect(medicationBody.safeParse({ name: '   ', kind: 'oral', unit: 'mg' }).success).toBe(false);
    expect(medicationBody.safeParse({ name: 'x'.repeat(81), kind: 'oral', unit: 'mg' }).success).toBe(false);
    expect(medicationBody.safeParse({ name: 'Lek', kind: 'syrop', unit: 'mg' }).success).toBe(false);
    expect(medicationBody.safeParse({ name: 'Lek', kind: 'oral', unit: 'g' }).success).toBe(false);
    expect(medicationBody.safeParse({ name: 'Lek', kind: 'oral', unit: 'tab', defaultDose: 101 }).success).toBe(false);
    expect(medicationBody.safeParse({ name: 'Lek', kind: 'oral', unit: 'mg', extra: 1 }).success).toBe(false); // strict
  });
  it('zmiana leku: wszystko opcjonalne, plus archived', () => {
    expect(medicationPatch.parse({ archived: true })).toEqual({ archived: true });
    expect(medicationPatch.safeParse({ unknown: 1 }).success).toBe(false);
  });
  it('przyjęcie: sam medicationId wystarcza (szybki zapis), reszta opcjonalna; czas z przesunięciem', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(intakeBody.parse({ medicationId: id })).toEqual({ medicationId: id });
    expect(intakeBody.safeParse({ medicationId: 'nie-uuid' }).success).toBe(false);
    expect(intakeBody.safeParse({ medicationId: id, at: '2026-01-15 10:00' }).success).toBe(false);
    expect(intakeBody.safeParse({ medicationId: id, at: '2026-01-15T10:00:00+01:00', dose: 2, note: 'x'.repeat(200) }).success).toBe(true);
    expect(intakeBody.safeParse({ medicationId: id, note: 'x'.repeat(201) }).success).toBe(false);
    expect(intakeBody.safeParse({ medicationId: id, dose: Number.POSITIVE_INFINITY }).success).toBe(false);
  });
  it('pomiar: typ z listy, wartość skończona, notatka do 200 znaków, brak nieznanych pól', () => {
    expect(readingBody.parse({ type: 'weight', value: 70 })).toEqual({ type: 'weight', value: 70 });
    expect(readingBody.safeParse({ type: 'hba1c', value: 7 }).success).toBe(false); // HbA1c idzie przez Dziennik
    expect(readingBody.safeParse({ type: 'weight', value: Number.NaN }).success).toBe(false);
    expect(readingBody.safeParse({ type: 'weight', value: 70, note: 'x'.repeat(201) }).success).toBe(false);
    expect(readingBody.safeParse({ type: 'weight', value: 70, foo: 1 }).success).toBe(false);
  });
});
