import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { formatGlucoseShort } from '../domain/glucose-units.js';
import { alertLang, alertLocaleTag, decimalComma, T, type AlertLang } from '../i18n/alert-lang.js';
import { localClock } from './analysis.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { notifyRecipients } from './alerts.js';
import { pushCanSend, smsAvailable } from './alert-channels.js';

/*
 * Dyżury (Opieka › Dyżury). Tygodniowy grafik odbiorców alarmów konta (osoby z dowolnym kanałem: Telegram, SMS, push, e-mail –
 * alert-channels.ts): dyżur dzienny i nocny na każdy dzień
 * tygodnia, zamiana na konkretny dzień („Zamień się dziś”). Gdy dyżury są włączone, alarm idzie najpierw tylko
 * do osoby na dyżurze, o ile ma pilny kanał dla reguły (push, SMS albo Telegram; sam e-mail nie jest kanałem pilnym, więc osoba tylko z e-mailem
 * alarmu nie przejmuje: alerts.ts `dutyFor`); bez „Zajmuję się” po `escalateMin` minutach (albo gdy nie dało się jej dostarczyć) – do
 * wszystkich (alerts.ts). Bardzo niski cukier i brak danych domyślnie od razu do wszystkich. Pusty dyżur = wszyscy.
 * Grafik działa tylko dla alarmów osób z ekranem Dyżurów (`screen_shifts`); alarm osoby bez niego idzie od razu do wszystkich (alerts.ts `screenSql`).
 * Raport z nocy: rano (początek dyżuru dziennego) krótkie podsumowanie nocy każdej osoby w Telegramie i push (kanały bezpłatne).
 * Godziny w strefie konta; dyżur nocny należy do dnia, w którym się zaczyna (pon 22:00 → wt 7:00 = noc poniedziałku).
 */

export type Slot = 'day' | 'night';
const MIN = 60_000;
const DAY = 86_400_000;
export interface ShiftConfig { dayStart: number; nightStart: number }
interface SettingsRow {
  account_id: string; enabled: boolean; day_start: number; night_start: number; escalate_min: number; urgent_all: boolean; night_report: boolean;
  last_report_day: string | Date | null; last_report: { at: string; items: { person: string; lines: string[] }[] } | null;
}
const DEFAULTS = { enabled: false, day_start: 420, night_start: 1320, escalate_min: 10, urgent_all: true, night_report: false, last_report: null, last_report_day: null };

// ------------------------------------------------------------------------------------------------ czas (czyste)

const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromHHMM = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
export const shiftTz = (accountTz: string | null | undefined) => (accountTz && accountTz !== 'UTC' ? accountTz : 'Europe/Warsaw');
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/**
 * `YYYY-MM-DD`, który istnieje w kalendarzu. `Date.parse('2026-02-31')` nie daje NaN – przelewa się na marzec,
 * a Postgres odrzuca taką datę (500 zamiast 422).
 */
export function isCalendarDay(day: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
/** 0 = poniedziałek … 6 = niedziela */
export const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

/** chwila (UTC) odpowiadająca godzinie `minute` dnia `day` w strefie `tz` (także przy zmianie czasu) */
export function zonedTime(day: string, minute: number, tz: string): Date {
  const clock = localClock(tz);
  const key = (d: string, m: number) => Date.parse(`${d}T00:00:00Z`) + m * MIN;
  const want = key(day, minute);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const c = clock(t);
    const got = key(c.day, c.hour * 60 + c.minute);
    if (got === want) return new Date(t);
    t += want - got;
  }
  // Luka przy zmianie na czas letni (w PL 02:00–03:00 nie istnieje). Pętla zostawia `t` przed skokiem,
  // więc `shiftAt.until` bywa równe „teraz”. Bierzemy pierwszą istniejącą chwilę tego dnia po żądanej godzinie (skok na 03:00).
  // Niejednoznaczna godzina przy zmianie na czas zimowy schodzi się w pętli wyżej (późniejsze wystąpienie).
  for (let cand = want - 2 * 60 * MIN; cand <= want + 3 * 60 * MIN; cand += MIN) {
    const c = clock(cand);
    if (c.day !== day) continue;
    if (key(c.day, c.hour * 60 + c.minute) >= want) return new Date(cand);
  }
  return new Date(t);
}

/** który dyżur trwa w chwili `now`: dzień / noc, dzień, do którego należy, i do kiedy trwa */
export function shiftAt(c: ShiftConfig, now: number, tz: string): { slot: Slot; day: string; until: Date } {
  const lc = localClock(tz)(now);
  const m = lc.hour * 60 + lc.minute;
  if (m >= c.dayStart && m < c.nightStart) return { slot: 'day', day: lc.day, until: zonedTime(lc.day, c.nightStart, tz) };
  const day = m >= c.nightStart ? lc.day : addDays(lc.day, -1);
  return { slot: 'night', day, until: zonedTime(addDays(day, 1), c.dayStart, tz) };
}

export function nextShift(c: ShiftConfig, cur: { slot: Slot; day: string }, tz: string): { slot: Slot; day: string; until: Date } {
  return cur.slot === 'day'
    ? { slot: 'night', day: cur.day, until: zonedTime(addDays(cur.day, 1), c.dayStart, tz) }
    : { slot: 'day', day: addDays(cur.day, 1), until: zonedTime(addDays(cur.day, 1), c.nightStart, tz) };
}

export interface Roster { week: { day: string | null; night: string | null }[]; overrides: { day: string; slot: Slot; recipientId: string }[] }
/** kto ma dyżur: zamiana na ten dzień, inaczej grafik tygodnia; null = wszyscy */
export function whoOn(r: Roster, day: string, slot: Slot): { recipientId: string | null; overridden: boolean } {
  const o = r.overrides.find((x) => x.day === day && x.slot === slot);
  if (o) return { recipientId: o.recipientId, overridden: true };
  return { recipientId: r.week[weekdayOf(day)]?.[slot] ?? null, overridden: false };
}

// ------------------------------------------------------------------------------------------------ dane

async function settingsOf(ctx: Ctx, accountId: string): Promise<SettingsRow> {
  const r = (await ctx.db.query('SELECT * FROM shift_settings WHERE account_id=$1', [accountId])).rows[0] as SettingsRow | undefined;
  return r ?? { account_id: accountId, ...DEFAULTS };
}

async function rosterOf(ctx: Ctx, accountId: string, fromDay?: string): Promise<Roster> {
  const slots = (await ctx.db.query('SELECT weekday, slot, recipient_id FROM shift_slots WHERE account_id=$1', [accountId])).rows as { weekday: number; slot: Slot; recipient_id: string | null }[];
  const week = Array.from({ length: 7 }, (_, i) => ({
    day: slots.find((s) => s.weekday === i && s.slot === 'day')?.recipient_id ?? null,
    night: slots.find((s) => s.weekday === i && s.slot === 'night')?.recipient_id ?? null,
  }));
  const ov = (await ctx.db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, slot, recipient_id FROM shift_overrides WHERE account_id=$1 AND ($2::date IS NULL OR day >= $2) ORDER BY day, slot`,
    [accountId, fromDay ?? null],
  )).rows as { day: string; slot: Slot; recipient_id: string }[];
  return { week, overrides: ov.map((o) => ({ day: o.day, slot: o.slot, recipientId: o.recipient_id })) };
}

const accountTz = async (ctx: Ctx, accountId: string) => shiftTz(((await ctx.db.query('SELECT timezone FROM accounts WHERE id=$1', [accountId])).rows[0] as { timezone: string } | undefined)?.timezone);

/**
 * Routing alarmów konta teraz (alerts.ts): `null` = dyżury wyłączone (do wszystkich). `recipientId` null = dyżur
 * nieobsadzony albo osoba wyciszona / zablokowała bota – też do wszystkich.
 */
export async function alertRouting(ctx: Ctx, accountId: string, now: number): Promise<{ recipientId: string | null; escalateMin: number; urgentAll: boolean } | null> {
  const s = (await ctx.db.query('SELECT s.*, a.timezone FROM shift_settings s JOIN accounts a ON a.id = s.account_id WHERE s.account_id=$1', [accountId])).rows[0] as (SettingsRow & { timezone: string }) | undefined;
  if (!s?.enabled) return null;
  const tz = shiftTz(s.timezone);
  const cur = shiftAt({ dayStart: s.day_start, nightStart: s.night_start }, now, tz);
  const { recipientId } = whoOn(await rosterOf(ctx, accountId, addDays(cur.day, -1)), cur.day, cur.slot);
  const ok = recipientId ? (await ctx.db.query('SELECT 1 FROM alert_recipients WHERE id=$1 AND account_id=$2 AND enabled', [recipientId, accountId])).rowCount : 0;
  return { recipientId: ok ? recipientId : null, escalateMin: s.escalate_min, urgentAll: s.urgent_all };
}

// ------------------------------------------------------------------------------------------------ API

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const rid = z.string().uuid().nullable();
export const shiftsBody = z.object({
  enabled: z.boolean().optional(),
  dayStart: hhmm.optional(),
  nightStart: hhmm.optional(),
  escalateMin: z.number().int().min(3).max(60).optional(),
  urgentAll: z.boolean().optional(),
  nightReport: z.boolean().optional(),
  week: z.array(z.object({ day: rid, night: rid }).strict()).length(7).optional(),
}).strict();
export const overrideBody = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slot: z.enum(['day', 'night']),
  /** null = usuń zamianę (wraca grafik) */
  recipientId: rid,
}).strict();

/** GET /v1/me/shifts */
export async function getShifts(ctx: Ctx, accountId: string) {
  const s = await settingsOf(ctx, accountId);
  const tz = await accountTz(ctx, accountId);
  const now = ctx.clock.now().getTime();
  const c = { dayStart: s.day_start, nightStart: s.night_start };
  const cur = shiftAt(c, now, tz);
  const next = nextShift(c, cur, tz);
  const roster = await rosterOf(ctx, accountId, addDays(cur.day, -1));
  const recipients = (await ctx.db.query('SELECT id, name, enabled FROM alert_recipients WHERE account_id=$1 ORDER BY created_at', [accountId])).rows as { id: string; name: string; enabled: boolean }[];
  return {
    enabled: s.enabled,
    dayStart: toHHMM(s.day_start),
    nightStart: toHHMM(s.night_start),
    escalateMin: s.escalate_min,
    urgentAll: s.urgent_all,
    nightReport: s.night_report,
    timeZone: tz,
    telegramAvailable: !!ctx.config.telegram.bot,
    /** odbiorców da się dodać (dowolny kanał: Telegram, SMS, push albo e-mail – e-mail jest zawsze) */
    channelsAvailable: true,
    channels: { telegram: !!ctx.config.telegram.bot, sms: smsAvailable(ctx.config), push: pushCanSend(ctx.config), email: true },
    recipients,
    week: roster.week,
    overrides: roster.overrides,
    now: { slot: cur.slot, day: cur.day, until: cur.until, ...whoOn(roster, cur.day, cur.slot) },
    next: { slot: next.slot, day: next.day, until: next.until, ...whoOn(roster, next.day, next.slot) },
    lastReport: s.last_report ?? null,
  };
}

async function checkRecipients(ctx: Ctx, accountId: string, ids: { field: string; id: string | null }[]) {
  const want = [...new Set(ids.map((x) => x.id).filter((x): x is string => !!x))];
  if (!want.length) return;
  const have = new Set(((await ctx.db.query('SELECT id FROM alert_recipients WHERE account_id=$1 AND id = ANY($2::uuid[])', [accountId, want])).rows as { id: string }[]).map((r) => r.id));
  const errors = ids.filter((x) => x.id && !have.has(x.id)).map((x) => ({ field: x.field, code: 'unknown_recipient', message: 'Not an alarm recipient of this account' }));
  if (errors.length) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors });
}

/** PUT /v1/me/shifts – ustawienia i grafik tygodnia (pominięte pola bez zmian) */
export async function updateShifts(ctx: Ctx, accountId: string, b: z.infer<typeof shiftsBody>) {
  const s = await settingsOf(ctx, accountId);
  const dayStart = b.dayStart !== undefined ? fromHHMM(b.dayStart) : s.day_start;
  const nightStart = b.nightStart !== undefined ? fromHHMM(b.nightStart) : s.night_start;
  if (dayStart >= nightStart) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'nightStart', code: 'order', message: 'The night shift must start after the day shift' }] });
  if (b.week) await checkRecipients(ctx, accountId, b.week.flatMap((w, i) => [{ field: `week.${i}.day`, id: w.day }, { field: `week.${i}.night`, id: w.night }]));
  const now = ctx.clock.now();
  await ctx.db.query(
    `INSERT INTO shift_settings(account_id, enabled, day_start, night_start, escalate_min, urgent_all, night_report, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (account_id) DO UPDATE SET enabled=EXCLUDED.enabled, day_start=EXCLUDED.day_start, night_start=EXCLUDED.night_start,
       escalate_min=EXCLUDED.escalate_min, urgent_all=EXCLUDED.urgent_all, night_report=EXCLUDED.night_report, updated_at=EXCLUDED.updated_at`,
    [accountId, b.enabled ?? s.enabled, dayStart, nightStart, b.escalateMin ?? s.escalate_min, b.urgentAll ?? s.urgent_all, b.nightReport ?? s.night_report, now],
  );
  if (b.week) {
    for (const [i, w] of b.week.entries()) {
      for (const slot of ['day', 'night'] as const) {
        await ctx.db.query(
          `INSERT INTO shift_slots(account_id, weekday, slot, recipient_id) VALUES ($1,$2,$3,$4)
           ON CONFLICT (account_id, weekday, slot) DO UPDATE SET recipient_id=EXCLUDED.recipient_id`,
          [accountId, i, slot, w[slot]],
        );
      }
    }
  }
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'shifts.updated', entityType: 'account', entityId: accountId, meta: { enabled: b.enabled ?? s.enabled, week: !!b.week } });
  return getShifts(ctx, accountId);
}

/** PUT /v1/me/shifts/override – zamiana na jeden dzień (od wczoraj do 2 tygodni naprzód); recipientId null = usuń */
export async function setOverride(ctx: Ctx, accountId: string, b: z.infer<typeof overrideBody>) {
  const tz = await accountTz(ctx, accountId);
  const today = localClock(tz)(ctx.clock.now().getTime()).day;
  if (!isCalendarDay(b.day)) {
    throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'day', code: 'invalid_date', message: 'Not a calendar date' }] });
  }
  if (b.day < addDays(today, -1) || b.day > addDays(today, 14)) {
    throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'day', code: 'out_of_range', message: 'From yesterday to 14 days ahead' }] });
  }
  if (b.recipientId) {
    await checkRecipients(ctx, accountId, [{ field: 'recipientId', id: b.recipientId }]);
    await ctx.db.query(
      `INSERT INTO shift_overrides(account_id, day, slot, recipient_id, created_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (account_id, day, slot) DO UPDATE SET recipient_id=EXCLUDED.recipient_id, created_at=EXCLUDED.created_at`,
      [accountId, b.day, b.slot, b.recipientId, ctx.clock.now()],
    );
  } else {
    await ctx.db.query('DELETE FROM shift_overrides WHERE account_id=$1 AND day=$2 AND slot=$3', [accountId, b.day, b.slot]);
  }
  // stare zamiany nie są już potrzebne
  await ctx.db.query('DELETE FROM shift_overrides WHERE account_id=$1 AND day < $2', [accountId, addDays(today, -7)]);
  return getShifts(ctx, accountId);
}

// ------------------------------------------------------------------------------------------------ raport z nocy

export interface NightSummary { readings: number; min: [number, number] | null; max: number | null; mean: number | null; tir: number | null; lowMin: number; alarms: number; ackedBy: string[] }

/** podsumowanie nocy z odczytów (czysta); `lowMin` = minuty poniżej 70 mg/dL (odczyty co ~5 min) */
export function summarizeNight(pts: [number, number][], alarms: { acked_by: string | null }[]): NightSummary {
  let min: [number, number] | null = null;
  let max: number | null = null;
  let sum = 0;
  let inRange = 0;
  let low = 0;
  for (const [t, v] of pts) {
    if (!min || v < min[1]) min = [t, v];
    if (max === null || v > max) max = v;
    sum += v;
    if (v >= 70 && v <= 180) inRange++;
    if (v < 70) low++;
  }
  const n = pts.length;
  return {
    readings: n, min, max, mean: n ? Math.round(sum / n) : null, tir: n ? Math.round((inRange / n) * 100) : null, lowMin: low * 5,
    alarms: alarms.length, ackedBy: [...new Set(alarms.map((a) => a.acked_by).filter((x): x is string => !!x))],
  };
}

const fmtG = formatGlucoseShort;

/** linie raportu jednej osoby (bez imienia), w języku odbiorcy (polski, angielski, niemiecki – i18n/alert-lang.ts) */
export function nightLines(s: NightSummary, o: { units: 'mg/dl' | 'mmol'; locale: string; timeZone: string }): string[] {
  const loc = alertLang(o.locale);
  if (!s.readings) return [T(loc, 'Brak odczytów z nocy.', 'No readings from the night.', 'Keine Messwerte aus der Nacht.')];
  const time = new Intl.DateTimeFormat(alertLocaleTag(loc), { hour: '2-digit', minute: '2-digit', timeZone: o.timeZone });
  const g = (x: number) => fmtG(x, o.units, decimalComma(loc));
  const calm = s.alarms === 0 && s.lowMin === 0 && (s.max ?? 0) <= 250;
  const lines = [
    calm ? T(loc, 'Noc spokojna.', 'A calm night.', 'Eine ruhige Nacht.') : T(loc, 'Noc z alarmami albo poza zakresem.', 'A night with alarms or out of range.', 'Eine Nacht mit Alarmen oder außerhalb des Zielbereichs.'),
    T(loc,
      `Minimum ${g(s.min![1])} o ${time.format(s.min![0])}, maksimum ${g(s.max!)}, średnio ${g(s.mean!)}.`,
      `Minimum ${g(s.min![1])} at ${time.format(s.min![0])}, maximum ${g(s.max!)}, average ${g(s.mean!)}.`,
      `Minimum ${g(s.min![1])} um ${time.format(s.min![0])}, Maximum ${g(s.max!)}, Mittelwert ${g(s.mean!)}.`),
    T(loc,
      `W zakresie 70–180: ${s.tir}%${s.lowMin ? ` · poniżej 70: ok. ${s.lowMin} min` : ''}.`,
      `In range 70–180: ${s.tir}%${s.lowMin ? ` · below 70: about ${s.lowMin} min` : ''}.`,
      `Im Zielbereich 70–180: ${s.tir} %${s.lowMin ? ` · unter 70: etwa ${s.lowMin} Minuten` : ''}.`),
  ];
  if (s.alarms) {
    const who = s.ackedBy.join(', ');
    lines.push(T(loc,
      `Alarmy: ${s.alarms}${who ? `, potwierdził(a): ${who}` : ', bez potwierdzenia'}.`,
      `Alarms: ${s.alarms}${who ? `, acknowledged by ${who}` : ', not acknowledged'}.`,
      `Alarme: ${s.alarms}${who ? `, bestätigt von: ${who}` : ', ohne Bestätigung'}.`));
  }
  return lines;
}

const escHtml = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const personOf = (subdomain: string) => subdomain.charAt(0).toUpperCase() + subdomain.slice(1);
const unitsOf = (settings: Record<string, any> | null): 'mg/dl' | 'mmol' => ((settings?.instanceSettings?.units ?? settings?.units) === 'mmol' ? 'mmol' : 'mg/dl');
/** raport najpóźniej 3 h po początku dyżuru dziennego (włączony w południe – pierwszy raport następnego ranka) */
const REPORT_WINDOW_MIN = 180;
/** raporty w jednym ticku opieki: najwyżej tyle kont i tyle czasu (reszta w kolejnych tickach 3-godzinnego okna) */
const REPORTS_PER_TICK = 20;
const REPORTS_BUDGET_MS = 10_000;

/**
 * Scheduler (pętla opieki): raport z nocy kont z włączonym raportem – raz na dobę, po początku dyżuru dziennego.
 * Dzień zajmowany przed wysyłką (co najwyżej raz). Do osób z dyżuru nocnego i dziennego, a bez dyżurów – do wszystkich.
 * Najwyżej `maxAccounts` kont i `budgetMs` na przebieg (co najmniej jedno konto): przy setkach kont o 7:00 jeden tick nie opóźnia
 * ocen alarmów o minuty; pozostałe konta dostają raport w kolejnych tickach okna (AUD-046).
 */
export async function sendNightReports(ctx: Ctx, opts: { maxAccounts?: number; budgetMs?: number } = {}): Promise<{ reports: number }> {
  const maxAccounts = opts.maxAccounts ?? REPORTS_PER_TICK;
  const budget = opts.budgetMs ?? REPORTS_BUDGET_MS;
  const started = Date.now();
  let handled = 0;
  const now = ctx.clock.now();
  const rows = (await ctx.db.query(
    `SELECT s.*, a.timezone, a.locale FROM shift_settings s JOIN accounts a ON a.id = s.account_id WHERE s.night_report`,
  )).rows as (SettingsRow & { timezone: string; locale: string })[];
  let reports = 0;
  for (const s of rows) {
    const tz = shiftTz(s.timezone);
    const lc = localClock(tz)(now.getTime());
    const m = lc.hour * 60 + lc.minute;
    if (m < s.day_start || m >= s.day_start + REPORT_WINDOW_MIN) continue;
    if (handled > 0 && (handled >= maxAccounts || Date.now() - started >= budget)) break;
    const claimed = (await ctx.db.query(
      `UPDATE shift_settings SET last_report_day=$2 WHERE account_id=$1 AND last_report_day IS DISTINCT FROM $2::date RETURNING account_id`,
      [s.account_id, lc.day],
    )).rowCount;
    if (!claimed) continue;
    handled++;
    const night = addDays(lc.day, -1);
    const from = zonedTime(night, s.night_start, tz);
    const to = zonedTime(lc.day, s.day_start, tz);
    const insts = (await ctx.db.query(
      `SELECT i.id, i.subdomain, i.settings,
              EXISTS (SELECT 1 FROM subscription_entitlements e WHERE e.subscription_id = i.subscription_id AND e.feature_key = 'screen_shifts' AND (e.valid_until IS NULL OR e.valid_until > $2)) AS shifts_on
         FROM instances i JOIN subscriptions sub ON sub.id = i.subscription_id
        WHERE i.account_id=$1 AND i.status = 'running' AND sub.status <> 'deleted' ORDER BY i.created_at`,
      [s.account_id, now],
    )).rows as { id: string; subdomain: string; settings: Record<string, any> | null; shifts_on: boolean }[];
    // podsumowania raz; linie w języku konta (zapis do panelu) i w języku każdego odbiorcy (wysyłka)
    const nights: { person: string; units: 'mg/dl' | 'mmol'; summary: NightSummary }[] = [];
    for (const i of insts) {
      const pts = ((await ctx.db.query(
        `SELECT (extract(epoch FROM at) * 1000)::bigint AS t, mgdl FROM glucose_readings WHERE instance_id=$1 AND at >= $2 AND at < $3 ORDER BY at`,
        [i.id, from, to],
      )).rows as { t: string; mgdl: number }[]).map((r) => [Number(r.t), r.mgdl] as [number, number]);
      const alarms = (await ctx.db.query(
        `SELECT acked_by FROM alert_log WHERE instance_id=$1 AND at >= $2 AND at < $3 AND rule NOT IN ('test','resolved') AND status IN ('sent','partial')`,
        [i.id, from, to],
      )).rows as { acked_by: string | null }[];
      nights.push({ person: personOf(i.subdomain), units: unitsOf(i.settings), summary: summarizeNight(pts, alarms) });
    }
    if (!nights.length) continue;
    const items = nights.map((x) => ({ person: x.person, lines: nightLines(x.summary, { units: x.units, locale: s.locale ?? 'pl', timeZone: tz }) }));
    await ctx.db.query('UPDATE shift_settings SET last_report=$2::jsonb WHERE account_id=$1', [s.account_id, JSON.stringify({ at: now.toISOString(), items })]);
    reports++;
    // adresaci: dyżur tej nocy i dzisiejszy dzienny; bez dyżurów (albo nieobsadzone) – wszyscy. Kanałami bezpłatnymi (Telegram, push).
    // Grafik tylko wtedy, gdy każda osoba z raportu ma ekran Dyżurów: raport jest wspólny dla osób konta, a osoba bez ekranu nie ma dyżurów, więc
    // idzie wtedy do wszystkich – raport wychodzi dalej, raczej za często niż wcale (decyzja właściciela 9.10.2026)
    let ids: string[] | null = null;
    if (s.enabled && insts.every((i) => i.shifts_on)) {
      const roster = await rosterOf(ctx, s.account_id, addDays(night, -1));
      const on = [whoOn(roster, night, 'night').recipientId, whoOn(roster, lc.day, 'day').recipientId].filter((x): x is string => !!x);
      if (on.length) ids = [...new Set(on)];
    }
    const build = (loc: AlertLang) => {
      const title = `🌙 ${T(loc, 'Raport z nocy', 'Night report', 'Nachtbericht')}`;
      const lines = nights.flatMap((x) => ['', `<b>${escHtml(x.person)}</b>`, ...nightLines(x.summary, { units: x.units, locale: loc, timeZone: tz }).map(escHtml)]);
      return { html: [`<b>${title}</b>`, ...lines].join('\n'), title };
    };
    await notifyRecipients(ctx, s.account_id, ids, { build, url: `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/shifts` });
  }
  return { reports };
}
