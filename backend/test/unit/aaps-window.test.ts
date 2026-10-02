import { describe, expect, it } from 'vitest';
import { ALL_DAYS, currentWindowEnd, isInWindow, nextAllowedStart, nextWindowOpening, parseWindowEnv, validateWindow, type BuildWindow } from '../../src/services/aaps/window.js';

const W = (o: Partial<BuildWindow> = {}): BuildWindow => ({ enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: ALL_DAYS, ...o });
const at = (iso: string) => new Date(iso);
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe('okno budowania: granice', () => {
  it('start włącznie, koniec wyłącznie (czas ścienny Europe/Warsaw, zima = UTC+1)', () => {
    const w = W();
    expect(isInWindow(w, at('2026-01-15T00:59:59Z'))).toBe(false); // 01:59:59
    expect(isInWindow(w, at('2026-01-15T01:00:00Z'))).toBe(true); // 02:00
    expect(isInWindow(w, at('2026-01-15T03:59:59Z'))).toBe(true); // 04:59:59
    expect(isInWindow(w, at('2026-01-15T04:00:00Z'))).toBe(false); // 05:00
  });
  it('lato (UTC+2): to samo okno ścienne = inne godziny UTC', () => {
    const w = W();
    expect(isInWindow(w, at('2026-07-15T00:00:00Z'))).toBe(true); // 02:00
    expect(isInWindow(w, at('2026-07-14T23:59:00Z'))).toBe(false); // 01:59
    expect(isInWindow(w, at('2026-07-15T03:00:00Z'))).toBe(false); // 05:00
  });
  it('enabled=false = cała doba', () => {
    const w = W({ enabled: false });
    expect(isInWindow(w, at('2026-01-15T12:00:00Z'))).toBe(true);
    expect(nextAllowedStart(w, at('2026-01-15T12:00:00Z'))?.toISOString()).toBe('2026-01-15T12:00:00.000Z');
    expect(nextWindowOpening(w, at('2026-01-15T12:00:00Z'))).toBeNull();
    expect(currentWindowEnd(w, at('2026-01-15T12:00:00Z'))).toBeNull();
  });
});

describe('okno budowania: przez północ', () => {
  const w = W({ start: '22:00', end: '06:00' });
  it('wieczór i poranek w oknie, południe poza', () => {
    expect(isInWindow(w, at('2026-01-15T20:59:59Z'))).toBe(false); // 21:59
    expect(isInWindow(w, at('2026-01-15T21:00:00Z'))).toBe(true); // 22:00
    expect(isInWindow(w, at('2026-01-15T23:30:00Z'))).toBe(true); // 00:30 następnego dnia
    expect(isInWindow(w, at('2026-01-16T04:59:59Z'))).toBe(true); // 05:59:59
    expect(isInWindow(w, at('2026-01-16T05:00:00Z'))).toBe(false); // 06:00
  });
  it('dni liczone wg dnia STARTU okna: poniedziałek 22:00 → wtorek 06:00', () => {
    const mon = W({ start: '22:00', end: '06:00', days: [1] });
    expect(isInWindow(mon, at('2026-01-12T21:30:00Z'))).toBe(true); // pon 22:30
    expect(isInWindow(mon, at('2026-01-12T23:30:00Z'))).toBe(true); // wt 00:30 – dalej okno poniedziałkowe
    expect(isInWindow(mon, at('2026-01-13T04:30:00Z'))).toBe(true); // wt 05:30
    expect(isInWindow(mon, at('2026-01-13T21:30:00Z'))).toBe(false); // wt 22:30 – wtorek nie jest na liście
    expect(isInWindow(mon, at('2026-01-11T21:30:00Z'))).toBe(false); // nd 22:30
  });
  it('currentWindowEnd i nextAllowedStart', () => {
    expect(iso(currentWindowEnd(w, at('2026-01-15T23:30:00Z')))).toBe('2026-01-16T05:00:00.000Z');
    expect(iso(currentWindowEnd(w, at('2026-01-15T21:30:00Z')))).toBe('2026-01-16T05:00:00.000Z');
    expect(iso(nextAllowedStart(w, at('2026-01-15T12:00:00Z')))).toBe('2026-01-15T21:00:00.000Z');
  });
});

describe('okno budowania: dni tygodnia w strefie okna (nie w UTC)', () => {
  it('niedziela 23:30 UTC to już poniedziałek 00:30 w Warszawie – dzień liczony lokalnie', () => {
    const mon = W({ start: '00:00', end: '01:00', days: [1] });
    expect(isInWindow(mon, at('2026-01-11T23:30:00Z'))).toBe(true); // pon 00:30 lokalnie (UTC jeszcze niedziela)
    const sun = W({ start: '00:00', end: '01:00', days: [7] });
    expect(isInWindow(sun, at('2026-01-11T23:30:00Z'))).toBe(false);
    expect(isInWindow(sun, at('2026-01-11T22:30:00Z'))).toBe(false); // nd 23:30 lokalnie, poza godzinami
  });
  it('inna strefa okna (America/New_York) zmienia dzień i godziny', () => {
    const w = W({ timezone: 'America/New_York', start: '02:00', end: '05:00', days: [3] }); // środa
    expect(isInWindow(w, at('2026-01-14T07:30:00Z'))).toBe(true); // śr 02:30 EST
    expect(isInWindow(w, at('2026-01-14T06:59:00Z'))).toBe(false); // 01:59 EST
    expect(isInWindow(w, at('2026-01-15T07:30:00Z'))).toBe(false); // czw
  });
  it('nextWindowOpening pomija dni spoza listy', () => {
    const w = W({ days: [5] }); // piątek
    expect(iso(nextWindowOpening(w, at('2026-01-12T10:00:00Z')))).toBe('2026-01-16T01:00:00.000Z'); // pt 02:00 CET
    expect(nextWindowOpening(W({ days: [] }), at('2026-01-12T10:00:00Z'))).toBeNull();
  });
});

describe('okno budowania: zmiana czasu (DST) w Europe/Warsaw', () => {
  it('marzec 2026 (29.03, 02:00 → 03:00): godzina 02:xx nie istnieje, okno 02–05 trwa od 03:00 lokalnie', () => {
    const w = W();
    expect(isInWindow(w, at('2026-03-29T00:59:00Z'))).toBe(false); // 01:59 CET
    expect(isInWindow(w, at('2026-03-29T01:00:00Z'))).toBe(true); // 03:00 CEST (pierwszy instant po luce)
    expect(isInWindow(w, at('2026-03-29T02:59:00Z'))).toBe(true); // 04:59 CEST
    expect(isInWindow(w, at('2026-03-29T03:00:00Z'))).toBe(false); // 05:00 CEST
    expect(iso(currentWindowEnd(w, at('2026-03-29T01:30:00Z')))).toBe('2026-03-29T03:00:00.000Z');
  });
  it('marzec: otwarcie okna po nocy zmiany czasu wypada o 02:00 czasu lokalnego następnego dnia (CEST)', () => {
    const w = W();
    expect(iso(nextWindowOpening(w, at('2026-03-29T10:00:00Z')))).toBe('2026-03-30T00:00:00.000Z'); // 30.03 02:00 CEST
    expect(iso(nextWindowOpening(w, at('2026-03-28T10:00:00Z')))).toBe('2026-03-29T01:00:00.000Z'); // start w luce → 03:00 CEST
  });
  it('październik 2026 (25.10, 03:00 → 02:00): godzina 02:xx występuje dwa razy, oba w oknie; koniec o 05:00 CET', () => {
    const w = W();
    expect(isInWindow(w, at('2026-10-24T23:59:00Z'))).toBe(false); // 01:59 CEST
    expect(isInWindow(w, at('2026-10-25T00:00:00Z'))).toBe(true); // 02:00 CEST
    expect(isInWindow(w, at('2026-10-25T00:30:00Z'))).toBe(true); // 02:30 CEST
    expect(isInWindow(w, at('2026-10-25T01:30:00Z'))).toBe(true); // 02:30 CET (drugi raz)
    expect(isInWindow(w, at('2026-10-25T03:59:00Z'))).toBe(true); // 04:59 CET
    expect(isInWindow(w, at('2026-10-25T04:00:00Z'))).toBe(false); // 05:00 CET
    expect(iso(currentWindowEnd(w, at('2026-10-25T00:30:00Z')))).toBe('2026-10-25T04:00:00.000Z');
    expect(iso(nextWindowOpening(w, at('2026-10-25T05:00:00Z')))).toBe('2026-10-26T01:00:00.000Z'); // 26.10 02:00 CET
  });
  it('okno przez północ w nocy zmiany czasu (22:00–06:00)', () => {
    const w = W({ start: '22:00', end: '06:00' });
    expect(isInWindow(w, at('2026-10-25T04:59:00Z'))).toBe(true); // 05:59 CET
    expect(isInWindow(w, at('2026-10-25T05:00:00Z'))).toBe(false); // 06:00 CET
    expect(isInWindow(w, at('2026-03-29T03:59:00Z'))).toBe(true); // 05:59 CEST
    expect(isInWindow(w, at('2026-03-29T04:00:00Z'))).toBe(false); // 06:00 CEST
  });
});

describe('walidacja i env', () => {
  const ok = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3] };
  it('poprawne okno, w tym przez północ', () => {
    expect(validateWindow(ok)).toEqual([]);
    expect(validateWindow({ ...ok, start: '22:00', end: '06:00' })).toEqual([]);
    expect(validateWindow({ ...ok, timezone: 'UTC' })).toEqual([]);
  });
  it.each([
    [{ start: '2:00' }, 'start'], [{ start: '24:00' }, 'start'], [{ end: '05:60' }, 'end'], [{ end: 5 }, 'end'],
    [{ start: '05:00', end: '05:00' }, 'end'], [{ timezone: 'Mars/Olympus' }, 'timezone'], [{ timezone: '+01:00' }, 'timezone'], [{ timezone: 'CET-1' }, 'timezone'],
    [{ days: [] }, 'days'], [{ days: [0] }, 'days'], [{ days: [8] }, 'days'], [{ days: [1, 1] }, 'days'], [{ days: ['1'] }, 'days'], [{ enabled: 'yes' }, 'enabled'],
  ])('odrzuca %j (pole %s)', (patch, field) => {
    expect(validateWindow({ ...ok, ...patch }).map((i) => i.field)).toContain(field);
  });
  it('parseWindowEnv: domyślne 02:00-05:00, off, błędy składni', () => {
    expect(parseWindowEnv('02:00-05:00', 'Europe/Warsaw', '1,2,3,4,5,6,7')).toEqual(W());
    expect(parseWindowEnv('off', 'Europe/Warsaw', '1,2,3,4,5,6,7').enabled).toBe(false);
    expect(parseWindowEnv('', 'Europe/Warsaw', '').enabled).toBe(false);
    expect(() => parseWindowEnv('2-5', 'Europe/Warsaw', '1')).toThrow(/HH:MM-HH:MM/);
    expect(() => parseWindowEnv('05:00-05:00', 'Europe/Warsaw', '1')).toThrow();
    expect(() => parseWindowEnv('02:00-05:00', 'Nope/Zone', '1')).toThrow(/timezone/);
  });
});

describe('isoWithOffset / nextWindowOpening (kontrakt UI)', () => {
  const W = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] };
  it('ISO z offsetem strefy (CET/CEST, strefa spoza Europy, ułamkowy offset)', async () => {
    const { isoWithOffset } = await import('../../src/services/aaps/window.js');
    expect(isoWithOffset(new Date('2026-10-03T00:00:00Z'), 'Europe/Warsaw')).toBe('2026-10-03T02:00:00+02:00');
    expect(isoWithOffset(new Date('2026-01-15T01:00:00Z'), 'Europe/Warsaw')).toBe('2026-01-15T02:00:00+01:00');
    expect(isoWithOffset(new Date('2026-01-15T01:00:00Z'), 'UTC')).toMatch(/^2026-01-15T01:00:00(Z|\+00:00)$/);
    expect(isoWithOffset(new Date('2026-01-15T01:00:00Z'), 'Asia/Kolkata')).toBe('2026-01-15T06:30:00+05:30');
  });
  it('nextWindowOpening zawsze zwraca NASTĘPNE otwarcie, także gdy jesteśmy w oknie; null przy enabled=false', async () => {
    const { nextWindowOpening } = await import('../../src/services/aaps/window.js');
    expect(nextWindowOpening(W, new Date('2026-01-15T01:30:00Z'))?.toISOString()).toBe('2026-01-16T01:00:00.000Z');
    expect(nextWindowOpening(W, new Date('2026-01-15T00:59:00Z'))?.toISOString()).toBe('2026-01-15T01:00:00.000Z');
    expect(nextWindowOpening({ ...W, enabled: false }, new Date('2026-01-15T01:30:00Z'))).toBeNull();
  });
});
