/*
 * Okno budowania APK (stanowisko budowania działa tylko w wybranych godzinach, np. w nocy). Czysta logika czasu, bez bazy.
 *  - start/end to czas ścienny w strefie IANA okna; start włączony, koniec wyłączony ([start, end)); start > end = okno przez północ;
 *  - `days` (1 = poniedziałek … 7 = niedziela) to dzień, w którym okno SIĘ ZACZYNA (okno 22:00–06:00 w poniedziałek trwa do wtorku 06:00),
 *    liczony w strefie okna, nie w UTC;
 *  - zmiana czasu (DST) działa na czasie ściennym: przy przestawieniu wiosną godzina 02:xx nie istnieje (okno jest krótsze), jesienią godzina 02:xx
 *    występuje dwa razy (oba wystąpienia są w oknie);
 *  - enabled=false = budowanie całą dobę.
 */
export interface BuildWindow { enabled: boolean; start: string; end: string; timezone: string; days: number[] }

export const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
export const DEFAULT_WINDOW: BuildWindow = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: ALL_DAYS };

export interface WindowIssue { field: 'enabled' | 'start' | 'end' | 'timezone' | 'days'; code: 'required' | 'format' | 'same' | 'invalid' | 'empty'; message: string }

let zones: Set<string> | null = null;
export function isIanaZone(tz: string): boolean {
  zones ??= new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);
  return zones.has(tz);
}

export function validateWindow(w: unknown): WindowIssue[] {
  const issues: WindowIssue[] = [];
  const o = (w && typeof w === 'object' ? w : {}) as Record<string, unknown>;
  if (typeof o.enabled !== 'boolean') issues.push({ field: 'enabled', code: o.enabled === undefined ? 'required' : 'invalid', message: 'enabled must be a boolean' });
  const timeIssue = (field: 'start' | 'end') => {
    const v = o[field];
    if (v === undefined || v === null || v === '') issues.push({ field, code: 'required', message: `${field} is required (HH:MM)` });
    else if (typeof v !== 'string' || !HHMM.test(v)) issues.push({ field, code: 'format', message: `${field} must be HH:MM (24 h)` });
  };
  timeIssue('start'); timeIssue('end');
  if (!issues.some((i) => i.field === 'start' || i.field === 'end') && o.start === o.end)
    issues.push({ field: 'end', code: 'same', message: 'start and end must differ (a window crossing midnight is allowed)' });
  if (o.timezone === undefined || o.timezone === null || o.timezone === '') issues.push({ field: 'timezone', code: 'required', message: 'timezone is required' });
  else if (typeof o.timezone !== 'string' || !isIanaZone(o.timezone)) issues.push({ field: 'timezone', code: 'invalid', message: 'timezone must be an IANA zone, e.g. Europe/Warsaw' });
  if (o.days === undefined || o.days === null) issues.push({ field: 'days', code: 'required', message: 'days is required' });
  else if (!Array.isArray(o.days) || o.days.length === 0) issues.push({ field: 'days', code: Array.isArray(o.days) ? 'empty' : 'invalid', message: 'days must be a non-empty list of numbers 1 (Mon) … 7 (Sun)' });
  else if (o.days.length > 7 || !o.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7) || new Set(o.days).size !== o.days.length)
    issues.push({ field: 'days', code: 'invalid', message: 'days must be unique numbers 1 (Mon) … 7 (Sun)' });
  return issues;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
    fmtCache.set(tz, f);
  }
  return f;
}
const WD: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export interface LocalParts { y: number; m: number; d: number; h: number; mi: number; wd: number }
export function localParts(at: Date | number, tz: string): LocalParts {
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(new Date(at))) p[x.type] = x.value;
  return { y: +p.year!, m: +p.month!, d: +p.day!, h: +p.hour!, mi: +p.minute!, wd: WD[p.weekday!]! };
}
const offsetMs = (tz: string, utc: number) => { const l = localParts(utc, tz); return Date.UTC(l.y, l.m - 1, l.d, l.h, l.mi) - Math.floor(utc / 60000) * 60000; };

/**
 * czas ścienny (y-m-d h:mi w strefie) → instant.
 * Godzina niejednoznaczna (jesienne cofnięcie zegara, np. 02:00 w Europe/Warsaw 25.10.2026 zdarza się dwa razy) → WCZEŚNIEJSZY instant (czas letni),
 * czyli moment, w którym okno rzeczywiście się otwiera. Godzina nieistniejąca (wiosenna luka) → pierwszy instant po luce.
 */
export function localToUtc(y: number, m: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const day = 86_400_000;
  const same = (t: number) => { const l = localParts(t, tz); return l.y === y && l.m === m && l.d === d && l.h === h && l.mi === mi; };
  const exact = [...new Set([offsetMs(tz, guess - day), offsetMs(tz, guess), offsetMs(tz, guess + day)])].map((o) => guess - o).filter(same);
  if (exact.length) return new Date(Math.min(...exact));
  const off = offsetMs(tz, guess);
  let t = guess - off;
  const off2 = offsetMs(tz, t);
  if (off2 !== off) t = guess - off2;
  return new Date(t);
}

const minutes = (hhmm: string) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3);

export function isInWindow(w: BuildWindow, at: Date): boolean {
  if (!w.enabled) return true;
  const l = localParts(at, w.timezone);
  const mod = l.h * 60 + l.mi, s = minutes(w.start), e = minutes(w.end);
  if (s < e) return w.days.includes(l.wd) && mod >= s && mod < e;
  // przez północ: wieczorna część należy do dnia startu, poranna do dnia poprzedniego
  const prevWd = l.wd === 1 ? 7 : l.wd - 1;
  return (mod >= s && w.days.includes(l.wd)) || (mod < e && w.days.includes(prevWd));
}

/** najwcześniejszy instant >= `at`, w którym budowanie jest dozwolone (at, gdy już jesteśmy w oknie); null tylko gdy okno nigdy się nie otwiera */
export function nextAllowedStart(w: BuildWindow, at: Date): Date | null {
  if (isInWindow(w, at)) return at;
  return nextWindowOpening(w, at);
}

/** następny moment OTWARCIA okna (> at); null gdy brak (np. puste dni) */
export function nextWindowOpening(w: BuildWindow, at: Date): Date | null {
  if (!w.enabled) return null;
  const base = localParts(at, w.timezone);
  const s = minutes(w.start);
  for (let add = 0; add <= 8; add++) {
    const day = new Date(Date.UTC(base.y, base.m - 1, base.d + add));
    const wd = ((day.getUTCDay() + 6) % 7) + 1;
    if (!w.days.includes(wd)) continue;
    const cand = localToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(s / 60), s % 60, w.timezone);
    if (cand.getTime() > at.getTime() && isInWindow(w, cand)) return cand;
  }
  return null;
}

/** koniec okna, które trwa w chwili `at` (null, gdy nie jesteśmy w oknie albo okno wyłączone) */
export function currentWindowEnd(w: BuildWindow, at: Date): Date | null {
  if (!w.enabled || !isInWindow(w, at)) return null;
  const e = minutes(w.end);
  const base = localParts(at, w.timezone);
  for (let add = 0; add <= 2; add++) {
    const day = new Date(Date.UTC(base.y, base.m - 1, base.d + add));
    const cand = localToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(e / 60), e % 60, w.timezone);
    if (cand.getTime() > at.getTime()) return cand;
  }
  return null;
}

/** AAPS_BUILD_WINDOW: `HH:MM-HH:MM`, `off`/`none`/puste = bez ograniczeń. Błąd składni = wyjątek (start procesu się nie uda). */
export function parseWindowEnv(spec: string, timezone: string, days: string): BuildWindow {
  const s = spec.trim().toLowerCase();
  const dayList = days.split(',').map((x) => x.trim()).filter(Boolean).map(Number);
  if (s === '' || s === 'off' || s === 'none') return { ...DEFAULT_WINDOW, enabled: false, timezone, days: dayList.length ? dayList : ALL_DAYS };
  const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(s);
  if (!m) throw new Error('AAPS_BUILD_WINDOW must be "HH:MM-HH:MM" or "off"');
  const w: BuildWindow = { enabled: true, start: m[1]!, end: m[2]!, timezone, days: dayList };
  const issues = validateWindow(w);
  if (issues.length) throw new Error(`AAPS_BUILD_WINDOW*: ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`);
  return w;
}

/** ISO 8601 z offsetem strefy okna, np. `2026-10-03T02:00:00+02:00` (UI pokazuje tę wartość bez własnych obliczeń) */
export function isoWithOffset(at: Date, tz: string): string {
  const l = localParts(at, tz);
  const off = Math.round(offsetMs(tz, at.getTime()) / 60_000);
  const sign = off < 0 ? '-' : '+';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${l.y}-${p(l.m)}-${p(l.d)}T${p(l.h)}:${p(l.mi)}:00${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}
