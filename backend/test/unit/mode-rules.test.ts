import { describe, expect, it } from 'vitest';
import { RULE_DEFS, ALERT_RULES } from '../../src/services/alerts.js';
import {
  DEFAULT_SNOOZE_MIN, MODE_LIMITS, MODE_PRESETS, MODE_TUNABLE_RULES, applyModeToRules, effectiveHigh, effectiveLow, sanitizeMode, snoozeMinFor, snoozeMsFor, validateModeValues,
  type ModeValues,
} from '../../src/services/mode-rules.js';

const mode = (o: Partial<ModeValues> = {}): ModeValues => ({ lowThreshold: null, highThreshold: null, snoozeMin: null, ...o });
const base = () => ALERT_RULES.map((rule) => ({ rule, threshold: RULE_DEFS[rule].threshold, enabled: RULE_DEFS[rule].enabled, telegram: true, email: RULE_DEFS[rule].email }));
const get = <T extends { rule: string }>(rows: T[], rule: string) => rows.find((r) => r.rule === rule)!;

describe('granice trybów (jedno miejsce, do zatwierdzenia przez właściciela)', () => {
  it('trzymają wartości z migracji 033 i z dokumentacji', () => {
    expect(MODE_LIMITS.low).toEqual({ min: 60, max: 120 });
    expect(MODE_LIMITS.high).toEqual({ min: 140, max: 350 });
    expect(MODE_LIMITS.snoozeMin).toEqual({ min: 5, max: 30 });
    expect(MODE_LIMITS.nameMax).toBe(40);
    expect(MODE_LIMITS.maxModesPerPerson).toBe(12);
    expect(MODE_LIMITS.minActiveMs).toBe(5 * 60_000);
    expect(MODE_LIMITS.maxActiveMs).toBe(7 * 86_400_000);
    expect(DEFAULT_SNOOZE_MIN).toBe(15);
  });

  it('tryb dotyka wyłącznie reguł low i high', () => {
    expect([...MODE_TUNABLE_RULES]).toEqual(['low', 'high']);
  });

  it('granice trybu są spójne: próg niski trybu zawsze poniżej progu wysokiego i powyżej domyślnego progu „bardzo niski” (54)', () => {
    expect(MODE_LIMITS.low.max).toBeLessThan(MODE_LIMITS.high.min);
    expect(MODE_LIMITS.low.min).toBeGreaterThan(RULE_DEFS.urgent_low.threshold);
  });

  it('szablony (sport, choroba, noc) są w granicach i przechodzą walidację', () => {
    expect(MODE_PRESETS.map((p) => p.key)).toEqual(['sport', 'illness', 'night']);
    for (const p of MODE_PRESETS) expect(validateModeValues(p), p.key).toEqual([]);
  });

  it('żaden szablon nie zmniejsza czułości alarmów względem ustawień fabrycznych: próg niski nie niższy niż 70, wysoki nie wyższy niż 250, drzemka nie dłuższa niż 15 min', () => {
    for (const p of MODE_PRESETS) {
      expect(p.lowThreshold === null || p.lowThreshold >= RULE_DEFS.low.threshold, `${p.key} niski`).toBe(true);
      expect(p.highThreshold === null || p.highThreshold <= RULE_DEFS.high.threshold, `${p.key} wysoki`).toBe(true);
      expect(p.snoozeMin === null || p.snoozeMin <= DEFAULT_SNOOZE_MIN, `${p.key} drzemka`).toBe(true);
    }
    // wartości z makiety „Dzień choroby”: niski poniżej 80, wysoki powyżej 200
    expect(MODE_PRESETS.find((p) => p.key === 'illness')).toMatchObject({ lowThreshold: 80, highThreshold: 200 });
  });
});

describe('efektywny próg niski: tryb może go tylko podnieść', () => {
  it('bez trybu albo bez wartości trybu zostaje próg osoby', () => {
    expect(effectiveLow(70, null)).toBe(70);
    expect(effectiveLow(70, mode())).toBe(70);
  });
  it('sport podnosi próg niski ponad ustawienie osoby', () => {
    expect(effectiveLow(70, mode({ lowThreshold: 90 }))).toBe(90);
  });
  it('tryb nie obniża progu poniżej ustawienia osoby (60 przy 70 daje 70; 90 przy 100 daje 100)', () => {
    expect(effectiveLow(70, mode({ lowThreshold: 60 }))).toBe(70);
    expect(effectiveLow(100, mode({ lowThreshold: 90 }))).toBe(100);
    expect(effectiveLow(55, mode({ lowThreshold: 60 }))).toBe(60);
  });
  it('wartości spoza granic są przycinane (na granicy i tuż za nią)', () => {
    expect(effectiveLow(70, mode({ lowThreshold: 120 }))).toBe(120);
    expect(effectiveLow(70, mode({ lowThreshold: 121 }))).toBe(120);
    expect(effectiveLow(70, mode({ lowThreshold: 5000 }))).toBe(120);
    expect(effectiveLow(70, mode({ lowThreshold: 59 }))).toBe(70);
    expect(effectiveLow(70, mode({ lowThreshold: -40 }))).toBe(70);
    expect(effectiveLow(55, mode({ lowThreshold: 59 }))).toBe(60);
  });
  it('śmieciowe wartości (NaN, Infinity, tekst) są ignorowane, czyli próg osoby', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '90' as unknown as number, undefined as unknown as number]) {
      expect(effectiveLow(70, mode({ lowThreshold: bad })), String(bad)).toBe(70);
    }
  });
});

describe('efektywny próg wysoki: wartość trybu w granicach', () => {
  it('bez trybu zostaje próg osoby, tryb ustawia własny', () => {
    expect(effectiveHigh(250, null)).toBe(250);
    expect(effectiveHigh(250, mode())).toBe(250);
    expect(effectiveHigh(250, mode({ highThreshold: 300 }))).toBe(300);
    expect(effectiveHigh(250, mode({ highThreshold: 180 }))).toBe(180);
  });
  it('górna granica 350 i dolna 140 (na granicy i tuż za nią)', () => {
    expect(effectiveHigh(250, mode({ highThreshold: 350 }))).toBe(350);
    expect(effectiveHigh(250, mode({ highThreshold: 351 }))).toBe(350);
    expect(effectiveHigh(250, mode({ highThreshold: 9999 }))).toBe(350);
    expect(effectiveHigh(250, mode({ highThreshold: 140 }))).toBe(140);
    expect(effectiveHigh(250, mode({ highThreshold: 139 }))).toBe(140);
    expect(effectiveHigh(250, mode({ highThreshold: 1 }))).toBe(140);
  });
  it('osoba z progiem 400 (górna granica reguły) dostaje od trybu nie więcej niż 350', () => {
    expect(effectiveHigh(400, mode({ highThreshold: 350 }))).toBe(350);
  });
});

describe('applyModeToRules: tylko low i high, nic więcej', () => {
  it('bez trybu zwraca kopie bez zmian', () => {
    const rules = base();
    const out = applyModeToRules(rules, null);
    expect(out).toEqual(rules);
    expect(out[0]).not.toBe(rules[0]);
  });

  it('zmienia wyłącznie próg low i high; każda inna reguła (w tym urgent_low i no_data) jest identyczna', () => {
    const rules = base();
    const out = applyModeToRules(rules, mode({ lowThreshold: 100, highThreshold: 300, snoozeMin: 5 }));
    expect(get(out, 'low').threshold).toBe(100);
    expect(get(out, 'high').threshold).toBe(300);
    for (const r of rules.filter((x) => x.rule !== 'low' && x.rule !== 'high')) expect(get(out, r.rule), r.rule).toEqual(r);
    expect(get(out, 'urgent_low').threshold).toBe(54);
    expect(get(out, 'no_data').threshold).toBe(20);
  });

  it('nie włącza ani nie wyłącza żadnego alarmu i nie rusza kanałów: wyłączony niski cukier zostaje wyłączony', () => {
    const rules = base().map((r) => (r.rule === 'low' ? { ...r, enabled: false, telegram: false } : r));
    const out = applyModeToRules(rules, mode({ lowThreshold: 110, highThreshold: 200 }));
    expect(get(out, 'low')).toMatchObject({ enabled: false, telegram: false, threshold: 110 });
    for (const r of rules) {
      expect(get(out, r.rule).enabled, r.rule).toBe(r.enabled);
      expect(get(out, r.rule).telegram, r.rule).toBe(r.telegram);
      expect(get(out, r.rule).email, r.rule).toBe(r.email);
    }
  });

  it('nie mutuje wejścia', () => {
    const rules = base();
    const snapshot = JSON.stringify(rules);
    applyModeToRules(rules, mode({ lowThreshold: 120, highThreshold: 350 }));
    expect(JSON.stringify(rules)).toBe(snapshot);
  });

  it('NIEZMIENNIK dla dowolnych (także śmieciowych) wartości: urgent_low i no_data bez zmian, low nigdy poniżej osoby ani poniżej 60, high w 140–350 gdy tryb go ustawia', () => {
    const values: (number | null)[] = [null, -1_000, -1, 0, 1, 39, 53, 54, 55, 59, 60, 61, 69, 70, 71, 90, 119, 120, 121, 139, 140, 141, 250, 349, 350, 351, 400, 100_000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    const bases = [55, 60, 70, 85, 100];
    for (const lo of values) for (const hi of values) for (const sn of values) for (const b of bases) {
      const rules = base().map((r) => (r.rule === 'low' ? { ...r, threshold: b } : r));
      const out = applyModeToRules(rules, mode({ lowThreshold: lo, highThreshold: hi, snoozeMin: sn }));
      const ctx = JSON.stringify({ lo, hi, sn, b });
      expect(get(out, 'urgent_low').threshold, ctx).toBe(54);
      expect(get(out, 'no_data').threshold, ctx).toBe(20);
      expect(get(out, 'low').threshold, ctx).toBeGreaterThanOrEqual(b);
      expect(get(out, 'low').threshold, ctx).toBeLessThanOrEqual(Math.max(b, MODE_LIMITS.low.max));
      const h = get(out, 'high').threshold;
      if (typeof hi === 'number' && Number.isFinite(hi)) {
        expect(h, ctx).toBeGreaterThanOrEqual(MODE_LIMITS.high.min);
        expect(h, ctx).toBeLessThanOrEqual(MODE_LIMITS.high.max);
      } else {
        expect(h, ctx).toBe(250);
      }
      for (const r of rules) expect(get(out, r.rule).enabled, ctx).toBe(r.enabled);
    }
  });
});

describe('drzemka: tryb działa tylko dla low i high, alarmy pilne zawsze 15 min', () => {
  it('bez trybu i bez wartości trybu 15 min', () => {
    for (const rule of ALERT_RULES) {
      expect(snoozeMinFor(rule, null), rule).toBe(15);
      expect(snoozeMinFor(rule, mode()), rule).toBe(15);
    }
  });
  it('low i high biorą wartość trybu, reszta (urgent_low, no_data, fast_drop, loop_stale…) zostaje 15', () => {
    const m = mode({ snoozeMin: 10 });
    expect(snoozeMinFor('low', m)).toBe(10);
    expect(snoozeMinFor('high', m)).toBe(10);
    for (const rule of ALERT_RULES.filter((r) => r !== 'low' && r !== 'high')) expect(snoozeMinFor(rule, m), rule).toBe(15);
    expect(snoozeMinFor('urgent_low', mode({ snoozeMin: 30 }))).toBe(15);
    expect(snoozeMinFor('no_data', mode({ snoozeMin: 5 }))).toBe(15);
  });
  it('granice 5 i 30 (na granicy i tuż za nią), milisekundy zgodne z minutami', () => {
    expect(snoozeMinFor('low', mode({ snoozeMin: 5 }))).toBe(5);
    expect(snoozeMinFor('low', mode({ snoozeMin: 4 }))).toBe(5);
    expect(snoozeMinFor('low', mode({ snoozeMin: 30 }))).toBe(30);
    expect(snoozeMinFor('low', mode({ snoozeMin: 31 }))).toBe(30);
    expect(snoozeMinFor('low', mode({ snoozeMin: 600 }))).toBe(30);
    expect(snoozeMsFor('high', mode({ snoozeMin: 20 }))).toBe(20 * 60_000);
    expect(snoozeMsFor('urgent_low', mode({ snoozeMin: 20 }))).toBe(15 * 60_000);
  });
});

describe('walidacja API jest ścisła (poza granicami to błąd, nie przycięcie)', () => {
  it('przyjmuje wartości na granicach i null', () => {
    expect(validateModeValues(mode({ lowThreshold: 60, highThreshold: 140, snoozeMin: 5 }))).toEqual([]);
    expect(validateModeValues(mode({ lowThreshold: 120, highThreshold: 350, snoozeMin: 30 }))).toEqual([]);
    expect(validateModeValues(mode())).toEqual([]);
  });
  it('odrzuca tuż za granicami i nie-liczby całkowite z nazwą pola i zakresem', () => {
    expect(validateModeValues(mode({ lowThreshold: 59 }))).toEqual([{ field: 'lowThreshold', code: 'out_of_range', message: '60–120' }]);
    expect(validateModeValues(mode({ lowThreshold: 121 }))).toEqual([{ field: 'lowThreshold', code: 'out_of_range', message: '60–120' }]);
    expect(validateModeValues(mode({ highThreshold: 139 }))).toEqual([{ field: 'highThreshold', code: 'out_of_range', message: '140–350' }]);
    expect(validateModeValues(mode({ highThreshold: 351 }))).toEqual([{ field: 'highThreshold', code: 'out_of_range', message: '140–350' }]);
    expect(validateModeValues(mode({ snoozeMin: 4 }))).toEqual([{ field: 'snoozeMin', code: 'out_of_range', message: '5–30' }]);
    expect(validateModeValues(mode({ snoozeMin: 31 }))).toEqual([{ field: 'snoozeMin', code: 'out_of_range', message: '5–30' }]);
    expect(validateModeValues(mode({ lowThreshold: 90.5 })).map((e) => e.field)).toEqual(['lowThreshold']);
    expect(validateModeValues(mode({ lowThreshold: 10, highThreshold: 999, snoozeMin: 99 })).map((e) => e.field)).toEqual(['lowThreshold', 'highThreshold', 'snoozeMin']);
  });
  it('sanitizeMode: null zostaje null, wartości są zaokrąglane i przycinane', () => {
    expect(sanitizeMode(mode())).toEqual(mode());
    expect(sanitizeMode(mode({ lowThreshold: 90.4, highThreshold: 299.6, snoozeMin: 12.2 }))).toEqual({ lowThreshold: 90, highThreshold: 300, snoozeMin: 12 });
    expect(sanitizeMode(mode({ lowThreshold: 1, highThreshold: 1, snoozeMin: 1 }))).toEqual({ lowThreshold: 60, highThreshold: 140, snoozeMin: 5 });
  });
});
