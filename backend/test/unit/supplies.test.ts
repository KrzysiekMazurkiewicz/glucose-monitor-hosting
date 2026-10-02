import { describe, expect, it } from 'vitest';
import { nextReminder, supplyOutlook } from '../../src/services/supplies.js';
import type { DeviceState } from '../../src/services/glucose.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-02T12:00:00Z');
const device = (o: Partial<DeviceState> = {}): DeviceState => ({ uploaderBattery: null, pumpBattery: null, pumpReservoir: null, sensorStartedAt: null, siteChangedAt: null, insulinChangedAt: null, ...o });

describe('supplyOutlook – na ile wystarczy zapas', () => {
  it('bieżący sensor (dzień 9 z 10) + 2 w domu = do końca bieżącego i jeszcze 2 × 10 dni', () => {
    const o = supplyOutlook('sensor', { count: 2, life_days: 10, model: 'Dexcom G7' }, device({ sensorStartedAt: NOW - 8.5 * DAY }), NOW);
    expect(o.dueAt).toBe(NOW + 1.5 * DAY);
    expect(o.runsOutAt).toBe(NOW + 21.5 * DAY);
    expect(o.daysLeft).toBe(21);
    expect(o.model).toBe('Dexcom G7');
  });
  it('bieżąca sztuka po terminie – zapas liczony od teraz; brak danych z Nightscouta tak samo', () => {
    expect(supplyOutlook('site', { count: 6, life_days: 3, model: null }, device({ siteChangedAt: NOW - 5 * DAY }), NOW).runsOutAt).toBe(NOW + 18 * DAY);
    expect(supplyOutlook('site', { count: 6, life_days: 3, model: null }, null, NOW)).toMatchObject({ changedAt: null, dueAt: null, runsOutAt: NOW + 18 * DAY, daysLeft: 18 });
  });
  it('stan nie podany: czas życia domyślny, bez prognozy', () => {
    expect(supplyOutlook('sensor', undefined, device({ sensorStartedAt: NOW - DAY }), NOW)).toMatchObject({ count: null, lifeDays: 10, runsOutAt: null, daysLeft: null, dueAt: NOW + 9 * DAY });
    expect(supplyOutlook('reservoir', undefined, null, NOW).lifeDays).toBe(3);
  });
});

describe('nextReminder', () => {
  it('najwcześniejszy koniec zapasu minus N dni; wyłączone albo nic nie liczymy = brak', () => {
    const items = [
      supplyOutlook('sensor', { count: 2, life_days: 10, model: null }, null, NOW),
      supplyOutlook('site', { count: 2, life_days: 3, model: null }, null, NOW),
      supplyOutlook('reservoir', undefined, null, NOW),
    ];
    expect(nextReminder(items, { enabled: true, daysBefore: 3 })).toEqual({ at: NOW + 3 * DAY, item: 'site' });
    expect(nextReminder(items, { enabled: false, daysBefore: 3 })).toBeNull();
    expect(nextReminder([items[2]!], { enabled: true, daysBefore: 3 })).toBeNull();
  });
});
