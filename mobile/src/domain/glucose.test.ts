import {
  ARROW,
  MGDL_PER_MMOL,
  arrowOf,
  chartGeometry,
  deltaPer5,
  fmtDelta,
  fmtValue,
  freshnessOf,
  levelOf,
  minutesSince,
  todayStats,
  type Reading,
} from './glucose';

const MIN = 60_000;
const now = Date.UTC(2026, 9, 10, 19, 48);

describe('levelOf', () => {
  it('uses the time-in-range band limits', () => {
    expect(levelOf(53)).toBe('veryLow');
    expect(levelOf(54)).toBe('low');
    expect(levelOf(69)).toBe('low');
    expect(levelOf(70)).toBe('inRange');
    expect(levelOf(180)).toBe('inRange');
    expect(levelOf(181)).toBe('high');
    expect(levelOf(250)).toBe('high');
    expect(levelOf(251)).toBe('veryHigh');
  });
});

describe('freshnessOf', () => {
  it('is fresh up to 10 min, aging up to 20 min, then stale', () => {
    expect(freshnessOf(null, now)).toBe('none');
    expect(freshnessOf(now - 10 * MIN, now)).toBe('fresh');
    expect(freshnessOf(now - 11 * MIN, now)).toBe('aging');
    expect(freshnessOf(now - 20 * MIN, now)).toBe('aging');
    expect(freshnessOf(now - 21 * MIN, now)).toBe('stale');
  });
});

describe('deltaPer5', () => {
  it('compares with the reading ~5 min earlier and scales to 5 min', () => {
    const r: Reading[] = [
      [now - 10 * MIN, 70, null],
      [now - 5 * MIN, 60, null],
      [now, 53, 'SingleDown'],
    ];
    expect(deltaPer5(r)).toBe(-7);
  });

  it('skips readings closer than 4 min and gives up after 11 min', () => {
    expect(deltaPer5([[now - 8 * MIN, 100, null], [now - 2 * MIN, 102, null], [now, 104, null]])).toBeCloseTo(2.5);
    expect(deltaPer5([[now - 12 * MIN, 100, null], [now, 110, null]])).toBeNull();
    expect(deltaPer5([])).toBeNull();
  });
});

describe('arrowOf', () => {
  it('prefers the Nightscout direction', () => {
    expect(arrowOf([[now, 120, 'Flat']])).toBe(ARROW.Flat);
  });
  it('falls back to the 5-minute change', () => {
    expect(arrowOf([[now - 5 * MIN, 100, null], [now, 93, null]])).toBe(ARROW.SingleDown);
    expect(arrowOf([[now - 5 * MIN, 100, null], [now, 101, null]])).toBe(ARROW.Flat);
  });
});

describe('formatting', () => {
  it('shows mg/dl as whole numbers and mmol/l with one decimal in the locale', () => {
    expect(fmtValue(53.4, 'mg/dl', 'pl-PL')).toBe('53');
    expect(fmtValue(5.5 * MGDL_PER_MMOL, 'mmol', 'pl-PL')).toBe('5,5');
    expect(fmtValue(5.5 * MGDL_PER_MMOL, 'mmol', 'en-GB')).toBe('5.5');
  });

  it('signs the change with a real minus and leaves zero unsigned', () => {
    expect(fmtDelta(-7, 'mg/dl', 'pl-PL')).toBe('−7');
    expect(fmtDelta(2, 'mg/dl', 'pl-PL')).toBe('+2');
    expect(fmtDelta(0.2, 'mg/dl', 'pl-PL')).toBe('0');
    expect(fmtDelta(-7, 'mmol', 'pl-PL')).toBe('−0,4');
  });

  it('counts whole minutes and never goes negative', () => {
    expect(minutesSince(now - 90_000, now)).toBe(1);
    expect(minutesSince(now + 60_000, now)).toBe(0);
  });
});

describe('chartGeometry', () => {
  it('breaks the line on gaps longer than 15 min and maps the reference lines', () => {
    const r: Reading[] = [
      [now - 60 * MIN, 100, null],
      [now - 55 * MIN, 105, null],
      [now - 20 * MIN, 120, null],
      [now - 15 * MIN, 118, null],
    ];
    const g = chartGeometry(r, now, 3, 300, 200);
    expect(g.segments).toHaveLength(2);
    expect(g.y70).toBeCloseTo(200 - (30 / 260) * 200);
    expect(g.y180).toBeCloseTo(200 - (140 / 260) * 200);
    expect(g.last?.x).toBeCloseTo(300 - (15 / 180) * 300);
  });

  it('keeps only the chosen window', () => {
    const r: Reading[] = [
      [now - 5 * 60 * MIN, 100, null],
      [now - 10 * MIN, 110, null],
      [now - 5 * MIN, 115, null],
    ];
    expect(chartGeometry(r, now, 3, 300, 200).segments).toHaveLength(1);
  });
});

describe('todayStats', () => {
  const day = new Date(2026, 9, 10, 0, 0).getTime();
  const at = (h: number, m = 0) => day + h * 3_600_000 + m * 60_000;
  it('time in range, lowest and highest since midnight; yesterday does not count', () => {
    const readings: Reading[] = [[at(-1), 40, null], ...Array.from({ length: 20 }, (_, i): Reading => [at(6, i * 5), i < 5 ? 200 : 120, null])];
    readings.push([at(8), 65, null]);
    expect(todayStats(readings, at(9))).toEqual({ tir: 71, min: 65, max: 200, n: 21 });
  });
  it('under an hour of readings after midnight – nothing to show yet', () => {
    expect(todayStats(Array.from({ length: 11 }, (_, i): Reading => [at(0, i * 5), 100, null]), at(1))).toBeNull();
  });
});
