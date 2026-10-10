import { describe, expect, it } from 'vitest';
import { deltaPer5, liveBearerToken, liveItemOf } from '../../src/services/app-live.js';

const MIN = 60_000;
const now = Date.UTC(2026, 9, 10, 20, 0);

describe('deltaPer5 (jak w aplikacji)', () => {
  it('ostatni odczyt względem odczytu sprzed 4–11 min, na 5 min, do 0,1', () => {
    expect(deltaPer5([[now - 5 * MIN, 100, null], [now, 110, null]])).toBe(10);
    expect(deltaPer5([[now - 6 * MIN, 80, null], [now - MIN, 79, null], [now, 66, null]])).toBe(-11.7);
  });
  it('bez odczytu z tego okna albo bez odczytów: null', () => {
    expect(deltaPer5([[now - 12 * MIN, 100, null], [now, 110, null]])).toBeNull();
    expect(deltaPer5([[now - 2 * MIN, 100, null], [now, 110, null]])).toBeNull();
    expect(deltaPer5([[now, 110, null]])).toBeNull();
    expect(deltaPer5([])).toBeNull();
  });
});

describe('liveItemOf', () => {
  const row = { subscriptionId: 's', subdomain: 'zosia', units: 'mmol' as const, unreachable: true };
  it('pomija odczyty z przyszłości i spoza 3 h; current z ostatniego odczytu', () => {
    const item = liveItemOf({ ...row, readings: [[now - 200 * MIN, 140, 'Flat'], [now - 5 * MIN, 100, 'Flat'], [now, 104, null], [now + 5 * MIN, 300, 'DoubleUp']] }, null, now);
    expect(item).toEqual({
      subscriptionId: 's', subdomain: 'zosia', units: 'mmol', unreachable: true,
      current: { value: 104, direction: null, delta5: 4, at: new Date(now).toISOString() },
      spark: [[now - 5 * MIN, 100], [now, 104]],
      alarm: null,
    });
  });
});

describe('liveBearerToken', () => {
  it('tylko `Bearer ghl1.…`', () => {
    expect(liveBearerToken('Bearer ghl1.abc')).toBe('ghl1.abc');
    expect(liveBearerToken('bearer   ghl1.abc  ')).toBe('ghl1.abc');
    expect(liveBearerToken('Bearer gha1.abc')).toBeNull();
    expect(liveBearerToken(undefined)).toBeNull();
    expect(liveBearerToken('ghl1.abc')).toBeNull();
  });
});
