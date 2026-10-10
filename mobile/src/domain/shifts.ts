/* On-call ("Dyżury") maths: day shift 07:00–19:00, night shift 19:00–07:00, a week grid Monday first. */

export const DAY_START = 7;
export const NIGHT_START = 19;

/** Monday = 0 … Sunday = 6 */
export const weekdayIndex = (d: Date) => (d.getDay() + 6) % 7;

export interface ShiftSlot {
  /** grid row (Monday = 0) the slot belongs to; a night after midnight belongs to the previous day */
  day: number;
  kind: 'day' | 'night';
  start: number;
  end: number;
  who: string;
}

function at(base: Date, dayOffset: number, hour: number): number {
  const d = new Date(base);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

/** the slot running at `now` and the next one */
export function currentShifts(now: number, week: readonly (readonly [string, string])[]): { current: ShiftSlot; next: ShiftSlot } {
  const d = new Date(now);
  const h = d.getHours();
  const today = weekdayIndex(d);
  const row = (i: number) => week[((i % 7) + 7) % 7] ?? ['', ''];
  let current: ShiftSlot;
  if (h >= DAY_START && h < NIGHT_START) {
    current = { day: today, kind: 'day', start: at(d, 0, DAY_START), end: at(d, 0, NIGHT_START), who: row(today)[0] };
  } else if (h >= NIGHT_START) {
    current = { day: today, kind: 'night', start: at(d, 0, NIGHT_START), end: at(d, 1, DAY_START), who: row(today)[1] };
  } else {
    const yesterday = (today + 6) % 7;
    current = { day: yesterday, kind: 'night', start: at(d, -1, NIGHT_START), end: at(d, 0, DAY_START), who: row(yesterday)[1] };
  }
  const next: ShiftSlot =
    current.kind === 'day'
      ? { day: current.day, kind: 'night', start: current.end, end: current.end + 12 * 3_600_000, who: row(current.day)[1] }
      : { day: (current.day + 1) % 7, kind: 'day', start: current.end, end: current.end + 12 * 3_600_000, who: row(current.day + 1)[0] };
  return { current, next };
}

/** the next slot (from now on) where `name` is on call, looking one week ahead */
export function nextShiftOf(name: string, now: number, week: readonly (readonly [string, string])[]): ShiftSlot | null {
  let slot = currentShifts(now, week).current;
  for (let i = 0; i < 15; i += 1) {
    if (slot.who === name && slot.end > now) return slot;
    const day = slot.kind === 'day' ? slot.day : (slot.day + 1) % 7;
    const kind = slot.kind === 'day' ? 'night' : 'day';
    const row = week[day] ?? ['', ''];
    slot = { day, kind, start: slot.end, end: slot.end + 12 * 3_600_000, who: kind === 'day' ? row[0] : row[1] };
  }
  return null;
}
