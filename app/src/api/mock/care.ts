import type { GlucoseItemDto, ShareLinkDto, SharedViewDto, ShiftCellDto, ShiftsDto, ShiftSlot } from '../types';

/* Dyżury and Udostępnianie for the mock – the same rules as backend/src/services/shifts.ts and share.ts. */

export interface MockShifts {
  enabled: boolean;
  dayStart: string;
  nightStart: string;
  escalateMin: number;
  urgentAll: boolean;
  nightReport: boolean;
  week: { day: string | null; night: string | null }[];
  overrides: { day: string; slot: ShiftSlot; recipientId: string }[];
  lastReport: ShiftsDto['lastReport'];
}
export const emptyShifts = (): MockShifts => ({
  enabled: false, dayStart: '07:00', nightStart: '22:00', escalateMin: 10, urgentAll: true, nightReport: false,
  week: Array.from({ length: 7 }, () => ({ day: null, night: null })), overrides: [], lastReport: null,
});

/**
 * The mock keeps the PIN rules of backend/src/services/share.ts (AUD-078): wrong PINs count for a day from the first one, every 5th locks the link for 15 min,
 * the third lock switches it off until `unlockShare`; a good PIN clears nothing. `pinLocks` and `pinBlocked` are DTO fields kept in the row, `pinFailed` is computed.
 */
export type MockShareLink = ShareLinkDto & { token: string; pin: string | null; instanceId: string; pinFails: number; lockedUntil: number | null; failSince?: number | null };

const TZ = 'Europe/Warsaw';
const MIN = 60_000;
const DAY = 86_400_000;
const fromHHMM = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function local(t: number) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
function zoned(day: string, minute: number): string {
  const want = Date.parse(`${day}T00:00:00Z`) + minute * MIN;
  let t = want;
  for (let i = 0; i < 3; i++) {
    const c = local(t);
    const got = Date.parse(`${c.day}T00:00:00Z`) + c.minute * MIN;
    if (got === want) break;
    t += want - got;
  }
  return new Date(t).toISOString();
}

function cell(s: MockShifts, slot: ShiftSlot, day: string): ShiftCellDto {
  const ds = fromHHMM(s.dayStart);
  const ns = fromHHMM(s.nightStart);
  const until = slot === 'day' ? zoned(day, ns) : zoned(addDays(day, 1), ds);
  const o = s.overrides.find((x) => x.day === day && x.slot === slot);
  return { slot, day, until, recipientId: o ? o.recipientId : s.week[weekdayOf(day)]?.[slot] ?? null, overridden: !!o };
}

export function shiftsView(s: MockShifts, recipients: ShiftsDto['recipients'], telegramAvailable: boolean, now = Date.now()): ShiftsDto {
  const lc = local(now);
  const ds = fromHHMM(s.dayStart);
  const ns = fromHHMM(s.nightStart);
  const cur = lc.minute >= ds && lc.minute < ns ? cell(s, 'day', lc.day) : cell(s, 'night', lc.minute >= ns ? lc.day : addDays(lc.day, -1));
  const next = cur.slot === 'day' ? cell(s, 'night', cur.day) : cell(s, 'day', addDays(cur.day, 1));
  return {
    enabled: s.enabled, dayStart: s.dayStart, nightStart: s.nightStart, escalateMin: s.escalateMin, urgentAll: s.urgentAll, nightReport: s.nightReport,
    timeZone: TZ, telegramAvailable, recipients, week: s.week,
    overrides: s.overrides.filter((o) => o.day >= addDays(cur.day, -1)),
    now: cur, next, lastReport: s.lastReport,
  };
}
export const todayLocal = (now = Date.now()) => local(now).day;

/** GET /v1/share/:token from the mock glucose of that person */
export function sharedViewOf(l: MockShareLink, g: GlucoseItemDto | undefined, person: string, now = Date.now()): SharedViewDto {
  const readings = g?.readings ?? [];
  const last = readings.at(-1);
  const prev = last ? [...readings].reverse().find(([t]) => t <= last[0] - 4 * MIN && t >= last[0] - 6 * MIN) : undefined;
  const status: SharedViewDto['current']['status'] = !last ? 'none' : now - last[0] > 20 * MIN ? 'stale' : last[1] < 70 ? 'low' : last[1] > 180 ? 'high' : 'ok';
  const base = {
    person, label: l.label, scope: l.scope, units: g?.units === 'mmol' ? 'mmol' as const : 'mg/dl' as const, expiresAt: l.expiresAt,
    current: { status, value: last && status !== 'none' ? last[1] : null, direction: last?.[2] ?? null, delta5: last && prev ? last[1] - prev[1] : null, at: last ? new Date(last[0]).toISOString() : null },
  };
  if (l.scope === 'now') return { ...base, chart: readings.filter(([t]) => t >= now - 3 * 60 * MIN).map(([t, v]) => [t, v] as [number, number]), report: null };
  // AGP of the mock: the 24 h curve as the median, with a spread around it
  const slots: number[][] = Array.from({ length: 48 }, () => []);
  for (const [t, v] of readings) {
    const m = local(t).minute;
    slots[Math.floor(m / 30)]!.push(v);
  }
  const agp = slots.map((s) => {
    if (!s.length) return null;
    const m = Math.round(s.reduce((a, b) => a + b, 0) / s.length);
    return [Math.max(40, m - 45), Math.max(45, m - 20), m, m + 25, m + 60] as [number, number, number, number, number];
  });
  const st = g?.stats14;
  return {
    ...base, chart: null,
    report: {
      days: 14, from: new Date(now - 14 * DAY).toISOString(), to: new Date(now).toISOString(), timeZone: TZ,
      readings: st?.readings ?? 0, activePct: st ? Math.min(100, Math.round((st.readings / st.expected) * 1000) / 10) : 0,
      bands: (st?.bands ?? [0, 0, 0, 0, 0]) as [number, number, number, number, number], mean: st?.mean ?? null, gmi: st?.gmi ?? null, cv: st?.cv ?? null,
      hypos: st && (st.bands[0] ?? 0) + (st.bands[1] ?? 0) > 0 ? { count: 3, night: 1, severe: (st.bands[0] ?? 0) > 0 ? 1 : 0 } : { count: 0, night: 0, severe: 0 }, agp,
    },
  };
}
