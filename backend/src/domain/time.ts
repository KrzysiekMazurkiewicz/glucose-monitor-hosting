/** Wstrzykiwany zegar – cała logika biznesowa pyta Clock, nigdy Date.now() / now() z bazy. */
export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class FakeClock implements Clock {
  private t: number;
  constructor(start: Date | string | number) {
    this.t = new Date(start).getTime();
  }
  now(): Date {
    return new Date(this.t);
  }
  set(d: Date | string | number): void {
    this.t = new Date(d).getTime();
  }
  advance(ms: number): void {
    this.t += ms;
  }
  advanceDays(days: number): void {
    this.t += days * DAY_MS;
  }
}

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

export type Interval = 'day' | 'week' | 'month' | 'year';

export function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

export function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * DAY_MS);
}

/**
 * Dodaje okres planu. Cała arytmetyka w UTC (niezależna od TZ procesu i od DST).
 * Miesiące/lata: dzień miesiąca przycinany do długości miesiąca docelowego, ale z zachowaniem
 * `anchorDay` (31 sty + 1 mies = 28/29 lut; 28 lut + 1 mies przy anchor=31 = 31 mar).
 */
export function addInterval(from: Date, interval: Interval, count: number, anchorDay?: number | null): Date {
  if (!Number.isInteger(count) || count < 1) throw new Error('interval count must be a positive integer');
  switch (interval) {
    case 'day':
      return addDays(from, count);
    case 'week':
      return addDays(from, 7 * count);
    case 'month':
    case 'year': {
      const months = interval === 'year' ? 12 * count : count;
      const total = from.getUTCFullYear() * 12 + from.getUTCMonth() + months;
      const y = Math.floor(total / 12);
      const m = total % 12;
      const wanted = anchorDay ?? from.getUTCDate();
      const day = Math.min(wanted, daysInMonth(y, m));
      return new Date(
        Date.UTC(y, m, day, from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds(), from.getUTCMilliseconds()),
      );
    }
  }
}
