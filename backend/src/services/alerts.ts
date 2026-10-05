import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { toDisplay } from '../domain/glucose-units.js';
import { localClock } from './analysis.js';
import { audit } from './audit.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import type { DeviceState, GlucoseSnapshot, LoopState, Reading } from './glucose.js';
import { enqueueEmail, flushOutbox } from './outbox.js';
import { alertRouting } from './shifts.js';
import { applyModeToRules, closeStaleActivations, DEFAULT_SNOOZE_MIN, loadActiveMode, MODE_TUNABLE_RULES } from './mode-rules.js';
import type { TelegramButton } from '../ports.js';

/*
 * Powiadomienia (Opieka › Powiadomienia). Dodatkowy podgląd dla rodziny – NIE zastępuje alarmów aplikacji CGM
 * (na iPhonie Telegram nie przebija trybu „Nie przeszkadzać”).
 * - Reguły osoby: brak danych i bardzo niski cukier (za darmo, zawsze przebijają godziny ciszy), niski (przebija ciszę,
 *   chyba że rodzic wyciszy go w nocy), wysoki, szybki spadek, pętla nie działa, sensor się kończy, niska bateria telefonu.
 *   Progi w mg/dL niezależnie od jednostek instancji.
 * - Orchestrator co tick (60 s) liczy reguły ze skrótu glukozy (glucose_snapshots), prowadzi epizody (alert_state:
 *   start, ponowienie, drzemka, „zajmuję się”) i kolejkuje wysyłkę (alert_log status `queued`), potem wysyła:
 *   Telegram (bot, long polling – bez publicznego adresu) i e-mail (outbox). API zapisuje ustawienia.
 *   Test z panelu wychodzi od razu po POST (ta sama dzierżawa wiersza co pętla – bez drugiej wysyłki).
 *   Prawdziwe alarmy zostają w kolejce do następnego ticku.
 * - Odbiorcy Telegram: każdy, kto otworzył link z panelu (t.me/<bot>?start=<kod>), dostaje alarmy wszystkich osób konta.
 *   Z włączonymi dyżurami (shifts.ts) alarm idzie najpierw do osoby na dyżurze (`only_recipient`), bez reakcji – do wszystkich.
 */

export const ALERT_RULES = ['no_data', 'urgent_low', 'low', 'high', 'fast_drop', 'loop_stale', 'sensor_ending', 'phone_battery'] as const;
export type AlertRule = (typeof ALERT_RULES)[number];
type Unit = 'min' | 'mgdl' | 'rate' | 'h' | 'pct';

interface RuleDef { free?: true; breaksQuiet?: true; enabled: boolean; threshold: number; min: number; max: number; unit: Unit; email: boolean; repeatMin: number | null; buttons: boolean }
/** domyślne ustawienia; `rate` = mg/dL na minutę × 10 (30 = 3 mg/dL/min) */
export const RULE_DEFS: Record<AlertRule, RuleDef> = {
  no_data: { free: true, breaksQuiet: true, enabled: true, threshold: 20, min: 10, max: 120, unit: 'min', email: true, repeatMin: 60, buttons: true },
  urgent_low: { free: true, breaksQuiet: true, enabled: true, threshold: 54, min: 40, max: 65, unit: 'mgdl', email: false, repeatMin: 15, buttons: true },
  low: { enabled: true, threshold: 70, min: 55, max: 100, unit: 'mgdl', email: false, repeatMin: 30, buttons: true },
  high: { enabled: true, threshold: 250, min: 140, max: 400, unit: 'mgdl', email: false, repeatMin: 120, buttons: true },
  fast_drop: { enabled: false, threshold: 30, min: 15, max: 60, unit: 'rate', email: false, repeatMin: null, buttons: true },
  loop_stale: { enabled: true, threshold: 30, min: 15, max: 180, unit: 'min', email: false, repeatMin: 120, buttons: true },
  sensor_ending: { enabled: true, threshold: 24, min: 2, max: 72, unit: 'h', email: true, repeatMin: null, buttons: false },
  phone_battery: { enabled: true, threshold: 20, min: 5, max: 50, unit: 'pct', email: false, repeatMin: null, buttons: false },
};
const MIN = 60_000;
const DAY = 86_400_000;
const FRESH_MS = 15 * MIN;
const HIGH_FOR_MS = 30 * MIN;
const LINK_TTL_MS = 60 * MIN;
const TEST_GAP_MS = 60_000;
const HISTORY_LIMIT = 40;
const DEFAULT_QUIET: Quiet = { enabled: true, start: 22 * 60, end: 7 * 60, muteLow: false };
/** godziny ciszy osoby; `muteLow` – wyciszają też zwykły „niski cukier” */
export interface Quiet { enabled: boolean; start: number; end: number; muteLow: boolean }

// ------------------------------------------------------------------------------------------------ ocena reguł (czysta)

export type Verdict = { state: 'on'; value: number | null; key?: string } | { state: 'off' } | { state: 'hold' };
export interface EvalInput { readings: Reading[]; loop: LoopState | null; device: DeviceState | null; sensorLifeDays: number }

/**
 * Stan reguły teraz: `on` (warunek spełniony), `off` (minął – epizod się kończy) albo `hold` (strefa histerezy lub
 * brak świeżych danych – bez zmian). Dzięki histerezie wartość krążąca wokół progu nie wysyła serii alarmów.
 */
export function evaluateRule(rule: AlertRule, threshold: number, x: EvalInput, now: number): Verdict {
  const last = x.readings.at(-1);
  const fresh = !!last && now - last[0] <= FRESH_MS;
  switch (rule) {
    case 'no_data': {
      if (!last) return { state: 'off' }; // nigdy nie było odczytu – to sprawa Źródeł danych, nie alarmu
      const age = Math.floor((now - last[0]) / MIN);
      return age >= threshold ? { state: 'on', value: age } : { state: 'off' };
    }
    case 'urgent_low':
    case 'low':
      if (!fresh) return { state: 'hold' };
      return last![1] < threshold ? { state: 'on', value: last![1] } : last![1] >= threshold + 5 ? { state: 'off' } : { state: 'hold' };
    case 'high': {
      if (!fresh) return { state: 'hold' };
      const win = x.readings.filter(([t]) => t >= now - HIGH_FOR_MS);
      const covered = win.length >= 4 && win[0]![0] <= now - HIGH_FOR_MS + 10 * MIN;
      if (covered && win.every(([, v]) => v > threshold)) return { state: 'on', value: last![1] };
      return last![1] <= threshold - 10 ? { state: 'off' } : { state: 'hold' };
    }
    case 'fast_drop': {
      if (!fresh) return { state: 'hold' };
      const win = x.readings.filter(([t]) => t >= now - 15 * MIN);
      if (win.length < 3) return { state: 'hold' };
      const first = win[0]!;
      const minutes = (last![0] - first[0]) / MIN;
      if (minutes < 8) return { state: 'hold' };
      const rate = (last![1] - first[1]) / minutes; // mg/dL na minutę
      if (rate <= -threshold / 10) return { state: 'on', value: Math.round(rate * 5) }; // pokazujemy na 5 min
      return rate > -threshold / 20 ? { state: 'off' } : { state: 'hold' };
    }
    case 'loop_stale': {
      if (!x.loop) return { state: 'off' }; // pętli nigdy nie było
      const age = Math.floor((now - x.loop.at) / MIN);
      return age >= threshold ? { state: 'on', value: age } : { state: 'off' };
    }
    case 'sensor_ending': {
      const start = x.device?.sensorStartedAt ?? null;
      if (start === null) return { state: 'off' };
      const due = start + x.sensorLifeDays * DAY;
      const left = due - now;
      if (left <= threshold * 3_600_000 && left > -DAY) return { state: 'on', value: Math.max(0, Math.round(left / 3_600_000)), key: String(start) };
      return { state: 'off' };
    }
    case 'phone_battery': {
      const b = x.device?.uploaderBattery ?? null;
      if (b === null) return { state: 'hold' };
      return b < threshold ? { state: 'on', value: b } : b >= threshold + 5 ? { state: 'off' } : { state: 'hold' };
    }
  }
}

/** czy `minute` (od północy) wypada w godzinach ciszy (także przez północ: 22:00–07:00) */
export function inQuiet(q: { enabled: boolean; start: number; end: number }, minute: number): boolean {
  if (!q.enabled || q.start === q.end) return false;
  return q.start < q.end ? minute >= q.start && minute < q.end : minute >= q.start || minute < q.end;
}

/** czy reguła dochodzi w godzinach ciszy: brak danych i bardzo niski zawsze, niski – dopóki rodzic nie wyciszy go w nocy */
export function breaksQuiet(rule: AlertRule, q: Pick<Quiet, 'muteLow'>): boolean {
  return !!RULE_DEFS[rule].breaksQuiet || (rule === 'low' && !q.muteLow);
}

// ------------------------------------------------------------------------------------------------ treść wiadomości

const ARROWS: Record<string, string> = { DoubleUp: '⇈', SingleUp: '↑', FortyFiveUp: '↗', Flat: '→', FortyFiveDown: '↘', SingleDown: '↓', DoubleDown: '⇊' };
const fmtG = (mgdl: number, units: 'mg/dl' | 'mmol', loc: 'pl' | 'en') =>
  units === 'mmol' ? `${toDisplay(mgdl, 'mmol').toFixed(1).replace('.', loc === 'pl' ? ',' : '.')} mmol/L` : `${mgdl} mg/dL`;
const T = (loc: 'pl' | 'en', pl: string, en: string) => (loc === 'pl' ? pl : en);

/** tytuł i szczegóły (Telegram i e-mail); dane z chwili wysyłki */
export function alertMessage(rule: AlertRule | 'test', o: { person: string; value: number | null; units: 'mg/dl' | 'mmol'; locale: string; last?: Reading | null; delta5?: number | null }): { title: string; detail: string } {
  const loc: 'pl' | 'en' = o.locale?.startsWith('pl') ? 'pl' : 'en';
  const v = o.value ?? 0;
  const g = (x: number) => fmtG(x, o.units, loc);
  const arrow = o.last?.[2] ? ` ${ARROWS[o.last[2]] ?? ''}` : '';
  const delta = o.delta5 !== null && o.delta5 !== undefined ? `${o.delta5 > 0 ? '+' : ''}${o.units === 'mmol' ? toDisplay(o.delta5, 'mmol').toFixed(1) : o.delta5} ${o.units === 'mmol' ? 'mmol/L' : 'mg/dL'} / 5 min` : '';
  const P = o.person;
  switch (rule) {
    // test = przykładowy alarm „niski cukier” jak podgląd w panelu (64 mg/dL ↘, −4 / 5 min) z tymi samymi przyciskami
    case 'test': {
      const d5 = o.units === 'mmol' ? `-${toDisplay(4, 'mmol').toFixed(1)} mmol/L / 5 min` : '-4 mg/dL / 5 min';
      return {
        title: T(loc, `🧪 TEST · 🟠 ${P}: ${g(64)} ↘ – niski cukier`, `🧪 TEST · 🟠 ${P}: ${g(64)} ↘ – low glucose`),
        detail: T(loc, `${d5}\nTo tylko test – tak wygląda alarm. Przyciski poniżej działają.`, `${d5}\nJust a test – this is how an alarm looks. The buttons below work.`),
      };
    }
    case 'no_data': return { title: T(loc, `⚠️ ${P}: brak odczytów od ${v} min`, `⚠️ ${P}: no readings for ${v} min`), detail: T(loc, 'Sprawdź telefon i sensor (zasięg, bateria, aplikacja).', 'Check the phone and the sensor (signal, battery, app).') };
    case 'urgent_low': return { title: T(loc, `🔴 ${P}: ${g(v)}${arrow} – bardzo niski cukier`, `🔴 ${P}: ${g(v)}${arrow} – very low glucose`), detail: delta };
    case 'low': return { title: T(loc, `🟠 ${P}: ${g(v)}${arrow} – niski cukier`, `🟠 ${P}: ${g(v)}${arrow} – low glucose`), detail: delta };
    case 'high': return { title: T(loc, `🟡 ${P}: ${g(v)}${arrow} – wysoki od 30 min`, `🟡 ${P}: ${g(v)}${arrow} – high for 30 min`), detail: delta };
    case 'fast_drop': return { title: T(loc, `↘ ${P}: szybki spadek ${delta}`, `↘ ${P}: fast drop ${delta}`), detail: o.last ? T(loc, `Teraz ${g(o.last[1])}`, `Now ${g(o.last[1])}`) : '' };
    case 'loop_stale': return { title: T(loc, `⚙️ ${P}: pętla nie wysłała statusu od ${v} min`, `⚙️ ${P}: the loop has not reported for ${v} min`), detail: T(loc, 'Sprawdź telefon z AAPS / Loopem i pompę.', 'Check the phone with AAPS / Loop and the pump.') };
    case 'sensor_ending': return { title: T(loc, `📅 ${P}: sensor kończy się za ok. ${v} h`, `📅 ${P}: the sensor ends in about ${v} h`), detail: T(loc, 'Przygotuj nowy sensor.', 'Have a new sensor ready.') };
    case 'phone_battery': return { title: T(loc, `🔋 ${P}: telefon wysyłający dane ma ${v}%`, `🔋 ${P}: the uploader phone is at ${v}%`), detail: T(loc, 'Podłącz ładowarkę, żeby odczyty nie przestały płynąć.', 'Plug in the charger so readings keep coming.') };
  }
}

const LABELS: Record<AlertRule, [string, string]> = {
  no_data: ['brak odczytów', 'no readings'], urgent_low: ['bardzo niski cukier', 'very low glucose'], low: ['niski cukier', 'low glucose'],
  high: ['wysoki cukier', 'high glucose'], fast_drop: ['szybki spadek', 'fast drop'], loop_stale: ['pętla nie działa', 'loop not running'],
  sensor_ending: ['sensor się kończy', 'sensor ending'], phone_battery: ['niska bateria telefonu', 'phone battery low'],
};
const EMOJI: Record<AlertRule, string> = { no_data: '⚠️', urgent_low: '🔴', low: '🟠', high: '🟡', fast_drop: '↘️', loop_stale: '⚙️', sensor_ending: '📅', phone_battery: '🔋' };
/** alarmy, po których wysyłamy „koniec alarmu”, gdy warunek minie (tylko jeśli coś wysłano) */
export const RESOLVES = new Set<AlertRule>(['no_data', 'urgent_low', 'low', 'high', 'loop_stale']);
const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const ruleLabel = (rule: AlertRule, locale: string) => LABELS[rule][locale?.startsWith('pl') ? 0 : 1];

/**
 * „Tryb: Sport do 18:00” (czysty tekst): dopisek do alarmu cukru, gdy w chwili zakolejkowania działał tryb. Koniec z datą (dd.mm),
 * gdy nie wypada dziś w strefie osoby. Nazwa trybu to tekst klienta: w HTML trzeba ją zescapować (robi to wołający).
 */
export function modeNote(loc: 'pl' | 'en', name: string, until: Date | null, timeZone: string, nowMs: number): string {
  const head = T(loc, `Tryb: ${name}`, `Mode: ${name}`);
  if (!until) return head;
  const ymd = (d: Date, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  let zone = timeZone;
  try { ymd(until, zone); } catch { zone = 'UTC'; }
  const day = ymd(until, zone);
  const hm = formatHm(until, zone);
  const when = day === ymd(new Date(nowMs), zone) ? hm : `${day.slice(8, 10)}.${day.slice(5, 7)} ${hm}`;
  return `${head} ${T(loc, 'do', 'until')} ${when}`;
}
/** alarmy cukru, przy których pokazujemy aktywny tryb (reszta reguł nie ma z nim związku) */
const MODE_NOTE_RULES = new Set<string>(['urgent_low', 'low', 'high', 'fast_drop']);

/**
 * Treść w Telegramie (HTML): kto i co (pogrubione), wartość ze strzałką i zmianą, kiedy był odczyt, ewentualnie co sprawdzić.
 * `test` = przykładowy alarm „niski cukier” z panelu; `resolved` = koniec alarmu `ofRule`.
 */
export function telegramAlert(rule: AlertRule | 'test' | 'resolved', o: {
  person: string; value: number | null; units: 'mg/dl' | 'mmol'; locale: string; last?: Reading | null; delta5?: number | null;
  now: number; timeZone: string; ofRule?: AlertRule | null; threshold?: number | null; mode?: { name: string; until: Date | null } | null;
}): string {
  const loc: 'pl' | 'en' = o.locale?.startsWith('pl') ? 'pl' : 'en';
  const g = (x: number) => fmtG(x, o.units, loc);
  const P = esc(o.person);
  let time: Intl.DateTimeFormat;
  try { time = new Intl.DateTimeFormat(loc === 'pl' ? 'pl-PL' : 'en-GB', { hour: '2-digit', minute: '2-digit', timeZone: o.timeZone }); } catch { time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }); }
  const change = (d: number | null | undefined) => (d === null || d === undefined ? '' : ` (${d > 0 ? '+' : d < 0 ? '−' : '±'}${o.units === 'mmol' ? toDisplay(Math.abs(d), 'mmol').toFixed(1).replace('.', loc === 'pl' ? ',' : '.') : Math.abs(d)} ${T(loc, 'w 5 min', 'in 5 min')})`);
  const arrow = (r?: Reading | null) => (r?.[2] ? ` ${ARROWS[r[2]] ?? ''}` : '');
  const when = (r: Reading) => {
    const m = Math.max(0, Math.round((o.now - r[0]) / MIN));
    return T(loc, `Odczyt ${m < 1 ? 'przed chwilą' : `${m} min temu`}, ${time.format(r[0])}`, `Reading ${m < 1 ? 'just now' : `${m} min ago`}, ${time.format(r[0])}`);
  };
  const head = (emoji: string, label: string) => `<b>${emoji} ${P} · ${esc(label)}</b>`;
  if (rule === 'test') {
    return [
      T(loc, '🧪 <i>Test – tak wygląda alarm. Przyciski poniżej działają.</i>', '🧪 <i>Test – this is how an alarm looks. The buttons below work.</i>'),
      head('🟠', LABELS.low[loc === 'pl' ? 0 : 1]),
      `<b>${g(64)} ↘</b>${change(-4)}`,
      when([o.now - 2 * MIN, 64, 'FortyFiveDown']),
    ].join('\n');
  }
  if (rule === 'resolved') {
    const of = o.ofRule ?? 'low';
    const lines = [`<b>✅ ${P} · ${T(loc, 'koniec alarmu', 'alarm over')}: ${esc(LABELS[of][loc === 'pl' ? 0 : 1])}</b>`];
    if (of === 'no_data') lines.push(T(loc, 'Odczyty znowu płyną.', 'Readings are coming in again.'));
    if (of === 'loop_stale') lines.push(T(loc, 'Pętla znowu wysyła status.', 'The loop is reporting again.'));
    if (o.last) lines.push(`${T(loc, 'Teraz', 'Now')} <b>${g(o.last[1])}${arrow(o.last)}</b>`);
    return lines.join('\n');
  }
  const v = o.value ?? 0;
  const label = LABELS[rule][loc === 'pl' ? 0 : 1];
  const modeLine = o.mode && MODE_NOTE_RULES.has(rule) ? [`🏷 ${esc(modeNote(loc, o.mode.name, o.mode.until, o.timeZone, o.now))}`] : [];
  switch (rule) {
    case 'urgent_low':
    case 'low':
      return [head(EMOJI[rule], label), `<b>${g(v)}${arrow(o.last)}</b>${change(o.delta5)}`, ...(o.last ? [when(o.last)] : []), ...modeLine].join('\n');
    case 'high':
      return [head(EMOJI.high, label), `<b>${g(v)}${arrow(o.last)}</b>${change(o.delta5)}`, T(loc, 'Powyżej progu od co najmniej 30 min.', 'Above the threshold for at least 30 min.'), ...(o.last ? [when(o.last)] : []), ...modeLine].join('\n');
    case 'fast_drop':
      return [head(EMOJI.fast_drop, label), o.last ? `<b>${g(o.last[1])}${arrow(o.last)}</b>${change(v)}` : '', ...(o.last ? [when(o.last)] : []), ...modeLine].filter(Boolean).join('\n');
    case 'no_data':
      return [head(EMOJI.no_data, T(loc, `brak odczytów od ${v} min`, `no readings for ${v} min`)), ...(o.last ? [T(loc, `Ostatni: ${g(o.last[1])} o ${time.format(o.last[0])}`, `Last: ${g(o.last[1])} at ${time.format(o.last[0])}`)] : []), T(loc, 'Sprawdź telefon i sensor (zasięg, bateria, aplikacja).', 'Check the phone and the sensor (signal, battery, app).')].join('\n');
    case 'loop_stale':
      return [head(EMOJI.loop_stale, label), T(loc, `AAPS / Loop nie wysłał statusu od ${v} min.`, `AAPS / Loop has not reported for ${v} min.`), T(loc, 'Sprawdź telefon z pętlą i pompę.', 'Check the loop phone and the pump.')].join('\n');
    case 'sensor_ending':
      return [head(EMOJI.sensor_ending, label), T(loc, `Koniec za ok. ${v} h – przygotuj nowy sensor.`, `Ends in about ${v} h – have a new sensor ready.`)].join('\n');
    case 'phone_battery':
      return [head(EMOJI.phone_battery, label), T(loc, `Telefon wysyłający dane ma <b>${v}%</b>. Podłącz ładowarkę, żeby odczyty nie przestały płynąć.`, `The uploader phone is at <b>${v}%</b>. Plug in the charger so readings keep coming.`)].join('\n');
  }
}

// ------------------------------------------------------------------------------------------------ ustawienia (API)

const ruleBody = z.object({
  rule: z.enum(ALERT_RULES),
  enabled: z.boolean(),
  threshold: z.number().int().optional(),
  telegram: z.boolean(),
  email: z.boolean(),
}).strict();
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const alertsBody = z.object({
  rules: z.array(ruleBody).max(ALERT_RULES.length).optional(),
  quiet: z.object({ enabled: z.boolean(), start: hhmm, end: hhmm, muteLow: z.boolean().optional() }).strict().optional(),
}).strict();
export const recipientPatch = z.object({ enabled: z.boolean().optional(), name: z.string().trim().min(1).max(60).optional() }).strict();

const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromHHMM = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const personOf = (subdomain: string) => subdomain.charAt(0).toUpperCase() + subdomain.slice(1);
export const tzOf = (settings: Record<string, any> | null, accountTz: string | null) =>
  [settings?.timezone, accountTz].find((x) => typeof x === 'string' && x && x !== 'UTC') ?? 'Europe/Warsaw';
/** HH:MM w strefie klienta (jak reszta alarmów), nie w UTC. Godzina 24 z części formattera → 00. */
function formatHm(at: Date, timeZone: string): string {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  } catch {
    fmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
  }
  const parts = fmt.formatToParts(at);
  let h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  if (h === '24') h = '00';
  return `${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
}
export const unitsOf = (settings: Record<string, any> | null): 'mg/dl' | 'mmol' => ((settings?.instanceSettings?.units ?? settings?.units) === 'mmol' ? 'mmol' : 'mg/dl');

interface RuleRow { instance_id: string; rule: AlertRule; enabled: boolean; threshold: number | null; telegram: boolean; email: boolean }
interface SettingsRow { instance_id: string; quiet_on: boolean; quiet_start: number; quiet_end: number; quiet_mute_low: boolean }

export function mergeRules(rows: RuleRow[]) {
  return ALERT_RULES.map((rule) => {
    const d = RULE_DEFS[rule];
    const r = rows.find((x) => x.rule === rule);
    const threshold = r?.threshold ?? d.threshold;
    return { rule, enabled: r?.enabled ?? d.enabled, threshold: Math.min(d.max, Math.max(d.min, threshold)), telegram: r?.telegram ?? true, email: r?.email ?? d.email };
  });
}
const quietOf = (s: SettingsRow | undefined): Quiet => (s ? { enabled: s.quiet_on, start: s.quiet_start, end: s.quiet_end, muteLow: s.quiet_mute_low } : DEFAULT_QUIET);

export interface PersonRow { sub_id: string; instance_id: string; subdomain: string; settings: Record<string, any> | null; account_tz: string | null; istatus: string }

async function people(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow[]> {
  return (await ctx.db.query(
    `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain, i.settings, i.status AS istatus, a.timezone AS account_tz
       FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted' JOIN accounts a ON a.id = s.account_id
      WHERE s.account_id = $1 AND s.status <> 'deleted' AND NOT (s.status = 'scheduled_deletion' AND s.deletion_reason = 'gdpr')
        AND ($2::uuid IS NULL OR s.id = $2) ORDER BY s.created_at, s.id`,
    [accountId, subscriptionId ?? null],
  )).rows as PersonRow[];
}

async function personView(ctx: Ctx, p: PersonRow) {
  const rules = (await ctx.db.query('SELECT * FROM alert_rules WHERE instance_id=$1', [p.instance_id])).rows as RuleRow[];
  const st = (await ctx.db.query('SELECT * FROM alert_settings WHERE instance_id=$1', [p.instance_id])).rows[0] as SettingsRow | undefined;
  const active = new Set(((await ctx.db.query('SELECT rule FROM alert_state WHERE instance_id=$1', [p.instance_id])).rows as { rule: string }[]).map((r) => r.rule));
  const q = quietOf(st);
  return {
    subscriptionId: p.sub_id,
    instanceId: p.instance_id,
    subdomain: p.subdomain,
    running: p.istatus === 'running',
    timeZone: tzOf(p.settings, p.account_tz),
    units: unitsOf(p.settings),
    quiet: { enabled: q.enabled, start: toHHMM(q.start), end: toHHMM(q.end), muteLow: q.muteLow },
    rules: mergeRules(rules).map((r) => {
      const d = RULE_DEFS[r.rule];
      return { ...r, free: !!d.free, breaksQuiet: breaksQuiet(r.rule, q), unit: d.unit, min: d.min, max: d.max, active: active.has(r.rule) };
    }),
  };
}

type AlertEventAction = 'ack' | 'undo' | 'snooze' | 'delivered';
type AlertChannel = 'telegram' | 'email';
interface HistoryEvent { action: AlertEventAction; by: string; at: Date; channel?: AlertChannel }

const eventRank = (a: AlertEventAction) => (a === 'delivered' ? 0 : a === 'ack' ? 1 : a === 'snooze' ? 2 : 3);

function sortEvents(ev: HistoryEvent[]): HistoryEvent[] {
  return ev.sort((a, b) => a.at.getTime() - b.at.getTime() || eventRank(a.action) - eventRank(b.action));
}

/** Wiersz sprzed tabeli zdarzeń: oś z kolumn, które jeszcze zostały (ack i undo wg czasów). */
function derivedClicks(h: { acked_at: Date | null; acked_by: string | null; undone_at: Date | null; undone_by: string | null }): HistoryEvent[] {
  const ev: HistoryEvent[] = [];
  if (h.acked_at && h.acked_by) ev.push({ action: 'ack', by: h.acked_by, at: h.acked_at });
  if (h.undone_at && h.undone_by) ev.push({ action: 'undo', by: h.undone_by, at: h.undone_at });
  return ev;
}

/**
 * Tekst `alert_log.delivered`: „Kamil, Ola · Telegram; e-mail”.
 * Fragment, który nie pasuje do tego wzorca, jest pomijany (nic nie wymyślamy).
 * E-mail nie ma imienia w kolumnie – odbiorcą jest adres konta, jeśli go znamy.
 */
function derivedDeliveries(delivered: string | null, at: Date, emailBy: string | null): HistoryEvent[] {
  if (!delivered?.trim()) return [];
  const ev: HistoryEvent[] = [];
  for (const raw of delivered.split(';')) {
    const part = raw.trim();
    const tg = /^(.*) · Telegram$/.exec(part);
    if (tg) {
      for (const name of tg[1].split(',').map((s) => s.trim()).filter(Boolean)) {
        ev.push({ action: 'delivered', by: name, channel: 'telegram', at });
      }
      continue;
    }
    if (part === 'e-mail' && emailBy) ev.push({ action: 'delivered', by: emailBy, channel: 'email', at });
  }
  return ev;
}

function eventsFor(
  h: { at: Date; sent_at: Date | null; delivered: string | null; acked_at: Date | null; acked_by: string | null; undone_at: Date | null; undone_by: string | null },
  stored: HistoryEvent[] | undefined,
  emailBy: string | null,
): HistoryEvent[] {
  const when = h.sent_at ?? h.at;
  const deliveries = derivedDeliveries(h.delivered, when, emailBy);
  if (!stored?.length) return sortEvents([...deliveries, ...derivedClicks(h)]);
  if (stored.some((e) => e.action === 'delivered')) return stored;
  return sortEvents([...deliveries, ...stored]);
}

/** W tej samej transakcji co zmiana alert_log / alert_state przyciskiem. */
async function recordAlertEvent(tx: Queryable, alertId: string | number, action: AlertEventAction, actor: string, at: Date) {
  await tx.query(
    `INSERT INTO alert_events(alert_id, action, actor_name, at) VALUES ($1,$2,$3,$4)`,
    [alertId, action, actor, at],
  );
}

/** GET /v1/me/alerts – reguły każdej osoby, odbiorcy, kanały i historia */
export async function getAlerts(ctx: Ctx, accountId: string) {
  const list = await people(ctx, accountId);
  const recipients = (await ctx.db.query('SELECT id, name, enabled, created_at FROM alert_recipients WHERE account_id=$1 ORDER BY created_at', [accountId])).rows;
  const acc = (await ctx.db.query('SELECT email FROM accounts WHERE id=$1', [accountId])).rows[0] as { email: string } | undefined;
  const history = list.length ? (await ctx.db.query(
    `SELECT l.id, l.instance_id, i.subdomain, l.rule, l.of_rule, l.at, l.sent_at, l.value, l.status, l.delivered, l.acked_at, l.acked_by, l.undone_at, l.undone_by, l.telegram, l.email
       FROM alert_log l JOIN instances i ON i.id = l.instance_id WHERE l.instance_id = ANY($1::uuid[]) ORDER BY l.at DESC, l.id DESC LIMIT ${HISTORY_LIMIT}`,
    [list.map((p) => p.instance_id)],
  )).rows : [];
  const ids = history.map((h) => h.id);
  const stored = ids.length ? (await ctx.db.query(
    `SELECT alert_id, action, actor_name, channel, at FROM alert_events WHERE alert_id = ANY($1::bigint[]) ORDER BY at ASC, id ASC`,
    [ids],
  )).rows as { alert_id: number; action: AlertEventAction; actor_name: string; channel: string | null; at: Date }[] : [];
  const byAlert = new Map<string, HistoryEvent[]>();
  for (const e of stored) {
    const k = String(e.alert_id);
    const listEv = byAlert.get(k) ?? [];
    const ev: HistoryEvent = { action: e.action, by: e.actor_name, at: e.at };
    if (e.channel === 'telegram' || e.channel === 'email') ev.channel = e.channel;
    listEv.push(ev);
    byAlert.set(k, listEv);
  }
  return {
    channels: {
      telegram: { available: !!ctx.config.telegram.bot, bot: ctx.config.telegram.bot },
      email: acc?.email ?? null,
    },
    recipients: recipients.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled, createdAt: r.created_at })),
    items: await Promise.all(list.map((p) => personView(ctx, p))),
    history: history.map((h) => ({
      id: String(h.id), subscriptionId: list.find((p) => p.instance_id === h.instance_id)!.sub_id, subdomain: h.subdomain, rule: h.rule, ofRule: h.of_rule ?? null, at: h.at, value: h.value,
      status: h.status, delivered: h.delivered, ackedAt: h.acked_at, ackedBy: h.acked_by, undoneAt: h.undone_at, undoneBy: h.undone_by, telegram: h.telegram, email: h.email,
      events: eventsFor(h, byAlert.get(String(h.id)), acc?.email ?? null),
    })),
  };
}

export async function onePerson(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow> {
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  const p = (await people(ctx, accountId, sub.id))[0];
  if (!p) throw new ProblemError(404, 'instance_not_found', 'No Nightscout instance for this subscription');
  return p;
}

/** PUT /v1/me/alerts – reguły i godziny ciszy osoby (próg spoza zakresu reguły = 422); pominięte `quiet.muteLow` bez zmian */
export async function updateAlerts(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof alertsBody>) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const errors = (b.rules ?? []).flatMap((r, i) => {
    const d = RULE_DEFS[r.rule];
    return r.threshold !== undefined && (r.threshold < d.min || r.threshold > d.max) ? [{ field: `rules.${i}.threshold`, code: 'out_of_range', message: `${d.min}–${d.max}` }] : [];
  });
  if (errors.length) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors });
  for (const r of b.rules ?? []) {
    await ctx.db.query(
      `INSERT INTO alert_rules(instance_id, rule, enabled, threshold, telegram, email, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (instance_id, rule) DO UPDATE SET enabled=EXCLUDED.enabled, threshold=COALESCE(EXCLUDED.threshold, alert_rules.threshold),
         telegram=EXCLUDED.telegram, email=EXCLUDED.email, updated_at=EXCLUDED.updated_at`,
      [p.instance_id, r.rule, r.enabled, r.threshold ?? null, r.telegram, r.email, now],
    );
    // wyłączona reguła albo nowy próg: trwający epizod się kończy (nowy warunek zacznie od zera)
    await ctx.db.query('DELETE FROM alert_state WHERE instance_id=$1 AND rule=$2', [p.instance_id, r.rule]);
  }
  if (b.quiet) {
    await ctx.db.query(
      `INSERT INTO alert_settings(instance_id, quiet_on, quiet_start, quiet_end, quiet_mute_low, updated_at) VALUES ($1,$2,$3,$4,COALESCE($6::boolean, false),$5)
       ON CONFLICT (instance_id) DO UPDATE SET quiet_on=EXCLUDED.quiet_on, quiet_start=EXCLUDED.quiet_start, quiet_end=EXCLUDED.quiet_end,
         quiet_mute_low=COALESCE($6::boolean, alert_settings.quiet_mute_low), updated_at=EXCLUDED.updated_at`,
      [p.instance_id, b.quiet.enabled, fromHHMM(b.quiet.start), fromHHMM(b.quiet.end), now, b.quiet.muteLow ?? null],
    );
  }
  await audit(ctx.db, now, {
    actorType: 'customer', actorId: accountId, action: 'alerts.updated', entityType: 'instance', entityId: p.instance_id,
    meta: { rules: (b.rules ?? []).map((r) => r.rule), quiet: !!b.quiet, ...(b.quiet?.muteLow !== undefined ? { muteLow: b.quiet.muteLow } : {}) },
  });
  return personView(ctx, p);
}

/** POST /v1/me/alerts/telegram/link – jednorazowy link do bota (ważny 1 h); otwarcie go dodaje czat do odbiorców konta */
export async function createTelegramLink(ctx: Ctx, accountId: string) {
  const bot = ctx.config.telegram.bot;
  if (!bot) throw new ProblemError(503, 'telegram_unavailable', 'Telegram notifications are not configured on this server');
  const now = ctx.clock.now();
  const code = randomBytes(12).toString('base64url');
  const expiresAt = new Date(now.getTime() + LINK_TTL_MS);
  await ctx.db.query('DELETE FROM telegram_link_codes WHERE account_id=$1 AND (expires_at < $2 OR used_at IS NOT NULL)', [accountId, now]);
  await ctx.db.query('INSERT INTO telegram_link_codes(code, account_id, expires_at) VALUES ($1,$2,$3)', [code, accountId, expiresAt]);
  return { url: `https://t.me/${bot}?start=${code}`, expiresAt };
}

/** PATCH /v1/me/alerts/recipients/:id – wycisz / nazwij odbiorcę */
export async function updateRecipient(ctx: Ctx, accountId: string, id: string, b: z.infer<typeof recipientPatch>) {
  const r = (await ctx.db.query(
    `UPDATE alert_recipients SET enabled=COALESCE($3, enabled), name=COALESCE($4, name) WHERE id=$1 AND account_id=$2 RETURNING id, name, enabled, created_at`,
    [id, accountId, b.enabled ?? null, b.name ?? null],
  )).rows[0];
  if (!r) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
  return { id: r.id, name: r.name, enabled: r.enabled, createdAt: r.created_at };
}

/** DELETE /v1/me/alerts/recipients/:id */
export async function deleteRecipient(ctx: Ctx, accountId: string, id: string) {
  const r = await ctx.db.query('DELETE FROM alert_recipients WHERE id=$1 AND account_id=$2', [id, accountId]);
  if (!r.rowCount) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
}

/** POST /v1/me/alerts/test – test do wszystkich kanałów osoby, wysłany od razu (nie czeka na tick); raz na minutę */
export async function sendTest(ctx: Ctx, accountId: string, subscriptionId: string | undefined) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const recent = (await ctx.db.query(`SELECT 1 FROM alert_log WHERE instance_id=$1 AND rule='test' AND at > $2 LIMIT 1`, [p.instance_id, new Date(now.getTime() - TEST_GAP_MS)])).rowCount;
  if (recent) throw new ProblemError(429, 'test_throttled', 'A test was sent a moment ago – try again in a minute', { retryAfterSeconds: 60 });
  const r = (await ctx.db.query(
    `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status) VALUES ($1,'test',$2,NULL,true,true,'queued') RETURNING id`,
    [p.instance_id, now],
  )).rows[0];
  await deliverTestNow(ctx, String(r.id));
  return { id: String(r.id), queued: true };
}

// ------------------------------------------------------------------------------------------------ orchestrator

interface InstRow { account_id: string; instance_id: string; subdomain: string; settings: Record<string, any> | null; account_tz: string | null; data: GlucoseSnapshot | null; sensor_life: number | null }
interface StateRow { rule: AlertRule; since: Date; last_sent_at: Date | null; last_queued_at: Date | null; snooze_until: Date | null; acked_by: string | null; key: string | null; routed_to: string | null; escalated_at: Date | null }
/** reguły, które przy dyżurach (domyślnie) od razu idą do wszystkich */
const URGENT = new Set<AlertRule>(['urgent_low', 'no_data']);

/** Scheduler: reguły każdej działającej instancji → epizody → wiersze `queued` w alert_log */
export async function evaluateAlerts(ctx: Ctx): Promise<{ queued: number }> {
  const now = ctx.clock.now();
  const nowMs = now.getTime();
  // tryby, które przestały obowiązywać (koniec czasu, utrata funkcji): porządek w historii; silnik i tak ich nie stosuje (loadActiveMode)
  await closeStaleActivations(ctx.db, now);
  const rows = (await ctx.db.query(
    `SELECT i.account_id, i.id AS instance_id, i.subdomain, i.settings, a.timezone AS account_tz, g.data,
            (SELECT life_days FROM instance_supplies s WHERE s.instance_id = i.id AND s.item = 'sensor') AS sensor_life
       FROM instances i JOIN accounts a ON a.id = i.account_id JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE i.status = 'running' AND g.fetched_at IS NOT NULL`,
  )).rows as InstRow[];
  let queued = 0;
  const routes = new Map<string, Awaited<ReturnType<typeof alertRouting>>>();
  for (const r of rows) {
    if (!routes.has(r.account_id)) routes.set(r.account_id, await alertRouting(ctx, r.account_id, nowMs));
    const route = routes.get(r.account_id)!;
    // JEDNO miejsce, w którym ustawienia osoby łączą się z trybem: tylko progi low i high (services/mode-rules.ts), reszta bez zmian
    const mode = await loadActiveMode(ctx.db, r.instance_id, now);
    const rules = applyModeToRules(mergeRules((await ctx.db.query('SELECT * FROM alert_rules WHERE instance_id=$1', [r.instance_id])).rows as RuleRow[]), mode);
    /** migawka trybu do wiersza alarmu: nazwa i koniec do treści, drzemka (tylko low i high) do przycisku */
    const snap = (rule: AlertRule) => [mode?.name ?? null, mode?.endsAt ?? null, mode && MODE_TUNABLE_RULES.includes(rule) ? mode.snoozeMin : null] as const;
    const quiet = quietOf((await ctx.db.query('SELECT * FROM alert_settings WHERE instance_id=$1', [r.instance_id])).rows[0] as SettingsRow | undefined);
    const states = (await ctx.db.query('SELECT * FROM alert_state WHERE instance_id=$1', [r.instance_id])).rows as StateRow[];
    const lc = localClock(tzOf(r.settings, r.account_tz))(nowMs);
    const quietNow = inQuiet(quiet, lc.hour * 60 + lc.minute);
    const input: EvalInput = { readings: r.data?.readings ?? [], loop: r.data?.loop ?? null, device: r.data?.device ?? null, sensorLifeDays: r.sensor_life ?? 10 };
    for (const rule of rules) {
      const st = states.find((s) => s.rule === rule.rule);
      if (!rule.enabled) {
        if (st) await ctx.db.query('DELETE FROM alert_state WHERE instance_id=$1 AND rule=$2', [r.instance_id, rule.rule]);
        continue;
      }
      const v = evaluateRule(rule.rule, rule.threshold, input, nowMs);
      if (v.state === 'off') {
        if (st) {
          await ctx.db.query('DELETE FROM alert_state WHERE instance_id=$1 AND rule=$2', [r.instance_id, rule.rule]);
          // alarm dotarł do rodziny → dostaje też „koniec alarmu” (inaczej nie wie, czy dalej trzeba działać)
          if (st.last_sent_at && rule.telegram && RESOLVES.has(rule.rule)) {
            // „koniec alarmu” tam, gdzie szedł alarm: do osoby na dyżurze, a po eskalacji do wszystkich
            await ctx.db.query(
              `INSERT INTO alert_log(instance_id, rule, of_rule, at, value, telegram, email, status, only_recipient) VALUES ($1,'resolved',$2,$3,$4,true,false,'queued',$5)`,
              [r.instance_id, rule.rule, now, input.readings.at(-1)?.[1] ?? null, st.escalated_at ? null : st.routed_to],
            );
            queued++;
          }
        }
        continue;
      }
      // dyżur: bez „Zajmuję się” po escalateMin (albo alarm do niej nie doszedł) – ten sam alarm do wszystkich
      if (st && st.routed_to && !st.escalated_at && !st.acked_by && !(st.snooze_until && new Date(st.snooze_until).getTime() > nowMs)) {
        const lastRow = (await ctx.db.query(
          `SELECT id, status, value FROM alert_log WHERE instance_id=$1 AND rule=$2 AND at >= $3 AND only_recipient IS NOT NULL ORDER BY id DESC LIMIT 1`,
          [r.instance_id, rule.rule, st.since],
        )).rows[0] as { id: string; status: string; value: number | null } | undefined;
        // cisza liczona od PIERWSZEGO dostarczenia osobie na dyżurze – ponowienia (np. niski co 30 min) nie przesuwają eskalacji
        const firstSent = (await ctx.db.query(
          `SELECT min(sent_at) AS at FROM alert_log WHERE instance_id=$1 AND rule=$2 AND at >= $3 AND only_recipient IS NOT NULL AND status IN ('sent','partial')`,
          [r.instance_id, rule.rule, st.since],
        )).rows[0]?.at as Date | null | undefined;
        const waitMs = (route?.escalateMin ?? 0) * MIN;
        const undelivered = lastRow && (lastRow.status === 'failed' || lastRow.status === 'skipped');
        const noAnswer = !!firstSent && nowMs - new Date(firstSent).getTime() >= waitMs;
        if (undelivered || noAnswer || (!route && lastRow)) {
          // „Zajmuję się” / drzemka mogą wejść między odczytem stanu a zapisem. Jedna transakcja: eskalacja
          // tylko gdy nikt jeszcze nie zajął się alarmem i drzemka nie trwa. Inaczej wiersz eskalacji nie powstaje.
          const value = v.state === 'on' ? v.value : lastRow?.value ?? null;
          const won = await withTx(ctx.db, async (tx) => {
            const upd = await tx.query(
              `UPDATE alert_state SET escalated_at=$3, last_queued_at=$3
                WHERE instance_id=$1 AND rule=$2 AND escalated_at IS NULL AND acked_by IS NULL
                  AND (snooze_until IS NULL OR snooze_until <= $3)
                RETURNING instance_id`,
              [r.instance_id, rule.rule, now],
            );
            if (!upd.rowCount) return false;
            await tx.query(
              `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, escalated, mode_name, mode_until, mode_snooze_min) VALUES ($1,$2,$3,$4,true,false,'queued',true,$5,$6,$7)`,
              [r.instance_id, rule.rule, now, value, ...snap(rule.rule)],
            );
            return true;
          });
          if (won) queued++;
          continue;
        }
      }
      if (v.state === 'hold') continue;
      const d = RULE_DEFS[rule.rule];
      const fresh = !st || (v.key !== undefined && st.key !== v.key);
      if (fresh) {
        const routedTo = route?.recipientId && !(route.urgentAll && URGENT.has(rule.rule)) && rule.telegram ? route.recipientId : null;
        await ctx.db.query(
          `INSERT INTO alert_state(instance_id, rule, since, key, routed_to) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (instance_id, rule) DO UPDATE SET since=EXCLUDED.since, key=EXCLUDED.key, last_sent_at=NULL, last_queued_at=NULL, snooze_until=NULL, acked_by=NULL,
             routed_to=EXCLUDED.routed_to, escalated_at=NULL`,
          [r.instance_id, rule.rule, now, v.key ?? null, routedTo],
        );
      }
      // rytm ponowień od późniejszego z: zakolejkowania, dostarczenia (ponowiona wysyłka nie skraca przerwy do następnego alarmu)
      const lastQueued = fresh ? null : [st!.last_queued_at, st!.last_sent_at].reduce<Date | null>((m, x) => (x && (!m || new Date(x) > new Date(m)) ? x : m), null);
      const snoozed = !fresh && st!.snooze_until && new Date(st!.snooze_until).getTime() > nowMs;
      const acked = !fresh && !!st!.acked_by;
      const due = !lastQueued || (d.repeatMin !== null && !acked && nowMs - new Date(lastQueued).getTime() >= d.repeatMin * MIN);
      if (!due || snoozed || (quietNow && !breaksQuiet(rule.rule, quiet)) || (!rule.telegram && !rule.email)) continue;
      // poprzedni alarm tego epizodu jeszcze się ponawia – drugi tylko by go zdublował
      if (!fresh && (await ctx.db.query(`SELECT 1 FROM alert_log WHERE instance_id=$1 AND rule=$2 AND status='queued' AND at >= $3 LIMIT 1`, [r.instance_id, rule.rule, st!.since])).rowCount) continue;
      // epizod zostaje przy osobie z dyżuru, w którym się zaczął (do eskalacji); nowy epizod – nowy routing
      const only = fresh
        ? (route?.recipientId && !(route.urgentAll && URGENT.has(rule.rule)) && rule.telegram ? route.recipientId : null)
        : (st!.escalated_at ? null : st!.routed_to);
      await ctx.db.query(
        `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, only_recipient, mode_name, mode_until, mode_snooze_min) VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$8,$9,$10)`,
        [r.instance_id, rule.rule, now, v.value, rule.telegram, rule.email, only, ...snap(rule.rule)],
      );
      await ctx.db.query('UPDATE alert_state SET last_queued_at=$3 WHERE instance_id=$1 AND rule=$2', [r.instance_id, rule.rule, now]);
      queued++;
    }
  }
  return { queued };
}

/** ponowienia chwilowo nieudanej wysyłki: po 30 s, 1, 2 i 4 min (co najmniej co przebieg pętli) – potem status końcowy */
export const DELIVERY_ATTEMPTS = 5;
const RETRY_BASE_MS = 30_000;
/** dzierżawa zajętego wiersza: dłuższa niż wysyłka do wszystkich odbiorców (timeout Telegrama 10 s na wiadomość) */
const CLAIM_MS = 2 * MIN;
const FLUSH_BUDGET_MS = 30_000;
const FLUSH_MAX = 100;

type TgOutcome = 'ok' | 'blocked' | 'failed';
/** `messages` = oryginalna treść per message_id, `chats` = czat tej wiadomości (cofnięcie przywraca każdą kopię). Wartość glukozy i tak jest w alert_log.value. */
interface Delivery { tg?: Record<string, TgOutcome>; names?: string[]; email?: 'ok'; messages?: Record<string, string>; chats?: Record<string, string> }
interface ClaimedRow { id: string; instance_id: string; rule: AlertRule | 'test' | 'resolved'; of_rule: AlertRule | null; at: Date; value: number | null; telegram: boolean; email: boolean; attempts: number; delivery: Delivery | null; acked_at: Date | null; only_recipient: string | null; escalated: boolean; mode_name: string | null; mode_until: Date | null; mode_snooze_min: number | null }
interface TargetRow { subdomain: string; settings: Record<string, any> | null; account_id: string; account_email: string; locale: string; account_tz: string | null; data: GlucoseSnapshot | null; since: Date | null }
type FlushOutcome = 'sent' | 'partial' | 'failed' | 'skipped' | 'retry';

/** Treść alarmu w Telegramie (HTML), łącznie z dopiskiem dyżuru – ta sama, którą wysyłamy i którą cofnięcie przywraca. */
async function telegramBody(ctx: Ctx, r: { rule: ClaimedRow['rule']; of_rule: AlertRule | null; value: number | null; only_recipient: string | null; escalated: boolean; instance_id: string; mode_name?: string | null; mode_until?: Date | null }, x: { subdomain: string; settings: Record<string, any> | null; account_id: string; locale: string; account_tz: string | null; data: GlucoseSnapshot | null }, now: Date): Promise<string> {
  const loc: 'pl' | 'en' = x.locale?.startsWith('pl') ? 'pl' : 'en';
  const base = messageBase(x, r.value);
  let tgText = telegramAlert(r.rule, { ...base, now: now.getTime(), timeZone: tzOf(x.settings, x.account_tz), ofRule: r.of_rule, mode: r.mode_name ? { name: r.mode_name, until: r.mode_until ? new Date(r.mode_until) : null } : null });
  const isAlarm = r.rule !== 'test' && r.rule !== 'resolved';
  if (isAlarm && (r.only_recipient || r.escalated)) {
    const sh = (await ctx.db.query(
      `SELECT s.escalate_min, (SELECT name FROM alert_recipients WHERE id = st.routed_to) AS routed_name
         FROM shift_settings s LEFT JOIN alert_state st ON st.instance_id = $2 AND st.rule = $3 WHERE s.account_id = $1`,
      [x.account_id, r.instance_id, r.rule],
    )).rows[0] as { escalate_min: number; routed_name: string | null } | undefined;
    if (r.escalated) tgText = `${T(loc, `⏫ <i>Bez reakcji${sh?.routed_name ? ` od ${esc(sh.routed_name)}` : ''} – alarm idzie do wszystkich.</i>`, `⏫ <i>No answer${sh?.routed_name ? ` from ${esc(sh.routed_name)}` : ''} – the alarm goes to everyone.</i>`)}\n${tgText}`;
    else tgText = `${tgText}\n${T(loc, `🩺 <i>Masz dyżur. Bez „Zajmuję się” po ${sh?.escalate_min ?? 10} min alarm dostanie reszta rodziny.</i>`, `🩺 <i>You are on call. Without “On it” the rest of the family gets it after ${sh?.escalate_min ?? 10} min.</i>`)}`;
  }
  return tgText;
}

function alarmButtons(ctx: Ctx, r: { id: string | number; rule: ClaimedRow['rule']; mode_snooze_min?: number | null }, loc: 'pl' | 'en'): TelegramButton[] {
  const snz = r.mode_snooze_min ?? DEFAULT_SNOOZE_MIN;
  const panel = panelLink(ctx.config.appUrl);
  const hasButtons = r.rule === 'test' || (r.rule !== 'resolved' && RULE_DEFS[r.rule].buttons);
  return [
    ...(hasButtons
      ? [{ text: T(loc, '✋ Zajmuję się', '✋ On it'), data: `a:${r.id}` }, { text: T(loc, `😴 Drzemka ${snz} min`, `😴 Snooze ${snz} min`), data: `s:${r.id}` }]
      : []),
    ...(panel && r.rule !== 'resolved' ? [{ text: T(loc, '📈 Otwórz wykres', '📈 Open the chart'), url: `${panel}/dashboard/today` }] : []),
  ];
}

/**
 * Zajmuje najstarszy gotowy wiersz kolejki na CLAIM_MS. SKIP LOCKED + warunek na claimed_until: drugi orchestrator (albo
 * równoległy przebieg) nigdy nie dostanie tego samego wiersza, a po awarii procesu wiersz wraca do kolejki po dzierżawie.
 */
async function claimNext(ctx: Ctx, now: Date): Promise<ClaimedRow | undefined> {
  return (await ctx.db.query(
    `UPDATE alert_log SET claimed_until = $2
      WHERE id = (SELECT id FROM alert_log WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
                    AND (claimed_until IS NULL OR claimed_until <= $1) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, instance_id, rule, of_rule, at, value, telegram, email, attempts, delivery, acked_at, only_recipient, escalated, mode_name, mode_until, mode_snooze_min`,
    [now, new Date(now.getTime() + CLAIM_MS)],
  )).rows[0] as ClaimedRow | undefined;
}

/**
 * Test z POST: ta sama dzierżawa co `claimNext`, tylko ten wiersz i tylko `rule=test`.
 * Pętla nie weźmie go drugi raz (status przestaje być `queued`, a w trakcie wysyłki `claimed_until` jest w przyszłości).
 * Prawdziwy alarm zostaje w kolejce do ticku.
 */
async function deliverTestNow(ctx: Ctx, id: string): Promise<void> {
  const now = ctx.clock.now();
  const r = (await ctx.db.query(
    `UPDATE alert_log SET claimed_until = $2
      WHERE id = $1 AND rule = 'test' AND status = 'queued'
        AND (next_attempt_at IS NULL OR next_attempt_at <= $3)
        AND (claimed_until IS NULL OR claimed_until <= $3)
      RETURNING id, instance_id, rule, of_rule, at, value, telegram, email, attempts, delivery, acked_at, only_recipient, escalated, mode_name, mode_until, mode_snooze_min`,
    [id, new Date(now.getTime() + CLAIM_MS), now],
  )).rows[0] as ClaimedRow | undefined;
  if (!r) return;
  const out = await deliverOne(ctx, r, now);
  if (out.email) await flushOutbox(ctx, 5, { dedupeKey: `alert:${id}` });
}

/**
 * Scheduler: wysyłka kolejki – Telegram do odbiorców konta, e-mail do właściciela (outbox); chwilowe błędy Telegrama ponawiane.
 * `emails` = e-maile alarmów dodane do outboxu w tym przebiegu (także przy ponowieniu Telegrama).
 */
export async function flushAlerts(ctx: Ctx, opts: { budgetMs?: number } = {}): Promise<{ sent: number; failed: number; retrying: number; emails: number }> {
  const started = Date.now();
  const budget = opts.budgetMs ?? FLUSH_BUDGET_MS;
  let sent = 0;
  let failed = 0;
  let retrying = 0;
  let emails = 0;
  for (let n = 0; n < FLUSH_MAX && Date.now() - started < budget; n++) {
    const now = ctx.clock.now();
    const r = await claimNext(ctx, now);
    if (!r) break;
    const out = await deliverOne(ctx, r, now);
    if (out.email) emails++;
    if (out.outcome === 'sent' || out.outcome === 'partial') sent++;
    else if (out.outcome === 'failed') failed++;
    else if (out.outcome === 'retry') retrying++;
  }
  return { sent, failed, retrying, emails };
}

async function deliverOne(ctx: Ctx, r: ClaimedRow, now: Date): Promise<{ outcome: FlushOutcome; email: boolean }> {
  const x = (await ctx.db.query(
    `SELECT i.subdomain, i.settings, i.account_id, a.email AS account_email, a.locale, a.timezone AS account_tz, g.data,
            (SELECT s.since FROM alert_state s WHERE s.instance_id = i.id AND s.rule = $2) AS since
       FROM instances i JOIN accounts a ON a.id = i.account_id LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE i.id = $1`,
    [r.instance_id, r.rule],
  )).rows[0] as TargetRow | undefined;
  const attempt = r.attempts + 1;
  const d = {
    tg: { ...r.delivery?.tg } as Record<string, TgOutcome>,
    names: [...(r.delivery?.names ?? [])],
    ...(r.delivery?.email ? { email: r.delivery.email } : {}),
    ...(r.delivery?.messages ? { messages: { ...r.delivery.messages } } : {}),
    ...(r.delivery?.chats ? { chats: { ...r.delivery.chats } } : {}),
  };
  const isAlarm = r.rule !== 'test' && r.rule !== 'resolved';
  // epizod minął (albo trwa już nowy) lub ktoś się tym zajmuje – spóźniony alarm tylko by mylił
  const ended = (ackedAt: Date | null, since: Date | null) => isAlarm && (!!ackedAt || !since || new Date(since).getTime() > new Date(r.at).getTime());
  // „Zajmuję się” obsługuje równolegle pętla Telegrama – w trakcie wysyłki stan czytany ponownie przed każdym kolejnym kanałem
  const endedNow = async () => {
    if (!isAlarm) return false;
    const s = (await ctx.db.query(
      'SELECT l.acked_at, s.since FROM alert_log l LEFT JOIN alert_state s ON s.instance_id = l.instance_id AND s.rule = l.rule WHERE l.id = $1',
      [r.id],
    )).rows[0] as { acked_at: Date | null; since: Date | null } | undefined;
    return !s || ended(s.acked_at, s.since);
  };
  let over = !x || ended(r.acked_at, x.since);
  const okBefore = d.names.length + (d.email ? 1 : 0);
  let emailQueued = false;
  const freshTg: string[] = [];
  let pending = false;
  let lastError: string | null = null;
  let sends = 0;
  if (x && !over) {
    const loc: 'pl' | 'en' = x.locale?.startsWith('pl') ? 'pl' : 'en';
    if (r.telegram && ctx.telegram) {
      const tgText = await telegramBody(ctx, r, x, now);
      const rec = (await ctx.db.query(
        'SELECT id, chat_id, name FROM alert_recipients WHERE account_id=$1 AND enabled AND ($2::uuid IS NULL OR id = $2) ORDER BY created_at',
        [x.account_id, r.only_recipient],
      )).rows as { id: string; chat_id: string; name: string }[];
      const buttons = alarmButtons(ctx, r, loc);
      for (const p of rec) {
        if (d.tg[p.id] === 'ok' || d.tg[p.id] === 'blocked') continue;
        if (sends > 0 && (await endedNow())) {
          over = true;
          break;
        }
        sends++;
        const res = await ctx.telegram.send(p.chat_id, tgText, buttons, { html: true });
        if (res.ok) {
          d.tg[p.id] = 'ok';
          d.names.push(p.name);
          freshTg.push(p.name);
          d.messages = { ...d.messages, [String(res.messageId)]: tgText };
          d.chats = { ...d.chats, [String(res.messageId)]: p.chat_id };
        } else if (res.error === 'blocked') {
          // czat zablokował bota – przestajemy do niego pisać (klient widzi to na liście odbiorców); bez ponowień
          d.tg[p.id] = 'blocked';
          await ctx.db.query('UPDATE alert_recipients SET enabled=false WHERE id=$1', [p.id]);
        } else {
          d.tg[p.id] = 'failed';
          pending = true;
          lastError = 'telegram_send_failed';
        }
      }
    }
    const wantEmail = r.email && r.rule !== 'resolved' && !d.email;
    if (wantEmail && !over && sends > 0 && (await endedNow())) over = true;
    if (wantEmail && !over) {
      const link = `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/alerts`;
      // w outboxie tylko id alarmu – treść (osoba, wartość) składa alertMailPayload przy wysyłce;
      // dedupe po id: po ponowieniu (albo awarii między zapisami) ten sam mail nie trafi do kolejki drugi raz
      await enqueueEmail(ctx.db, now, { to: x.account_email, template: 'glucose_alert', payload: { locale: x.locale, alertId: String(r.id), link }, dedupeKey: `alert:${r.id}` });
      d.email = 'ok';
      emailQueued = true;
    }
  }
  const okNow = d.names.length + (d.email ? 1 : 0);
  if (isAlarm && okNow > okBefore) {
    await ctx.db.query(
      'UPDATE alert_state SET last_sent_at=$3 WHERE instance_id=$1 AND rule=$2 AND since <= $4 AND (last_sent_at IS NULL OR last_sent_at < $3)',
      [r.instance_id, r.rule, now, r.at],
    );
  }
  const loc: 'pl' | 'en' = x?.locale?.startsWith('pl') ? 'pl' : 'en';
  const delivered = [...(d.names.length ? [`${d.names.join(', ')} · Telegram`] : []), ...(d.email ? [T(loc, 'e-mail', 'e-mail')] : [])].join('; ') || null;
  // Tylko nowi odbiorcy tej próby – ponowienie nie dubluje zdarzeń osób już zapisanych w delivery.
  const recordFresh = async (tx: Queryable) => {
    for (const name of freshTg) {
      await tx.query(
        `INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered',$2,'telegram',$3)`,
        [r.id, name, now],
      );
    }
    if (emailQueued && x) {
      await tx.query(
        `INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered',$2,'email',$3)`,
        [r.id, x.account_email, now],
      );
    }
  };
  if (pending && !over && attempt < DELIVERY_ATTEMPTS) {
    await withTx(ctx.db, async (tx) => {
      await tx.query(
        `UPDATE alert_log SET attempts=$2, next_attempt_at=$3, claimed_until=NULL, delivery=$4::jsonb, delivered=$5, last_error=$6 WHERE id=$1`,
        [r.id, attempt, new Date(now.getTime() + RETRY_BASE_MS * 2 ** (attempt - 1)), JSON.stringify(d), delivered, lastError],
      );
      await recordFresh(tx);
    });
    return { outcome: 'retry', email: emailQueued };
  }
  const notOk = Object.values(d.tg).filter((s) => s !== 'ok').length;
  const status: Exclude<FlushOutcome, 'retry'> = okNow === 0 ? (notOk === 0 ? 'skipped' : 'failed') : notOk > 0 ? 'partial' : 'sent';
  await withTx(ctx.db, async (tx) => {
    await tx.query(
      `UPDATE alert_log SET status=$2, attempts=$3, next_attempt_at=NULL, claimed_until=NULL, delivery=$4::jsonb, delivered=$5, last_error=$6, sent_at=$7 WHERE id=$1`,
      [r.id, status, attempt, JSON.stringify(d), delivered, over ? 'episode_over' : lastError, now],
    );
    await recordFresh(tx);
  });
  return { outcome: status, email: emailQueued };
}

/** osoba, wartość alarmu i bieżący odczyt ze skrótu glukozy (strzałka, zmiana w 5 min) */
function messageBase(x: { subdomain: string; settings: Record<string, any> | null; locale: string; data: GlucoseSnapshot | null }, value: number | null) {
  const readings = x.data?.readings ?? [];
  const last = readings.at(-1) ?? null;
  const prev = last ? [...readings].reverse().find(([t]) => t <= last[0] - 4 * MIN && t >= last[0] - 6 * MIN) : undefined;
  return { person: personOf(x.subdomain), value, units: unitsOf(x.settings), locale: x.locale, last, delta5: last && prev ? last[1] - prev[1] : null };
}

/**
 * Outbox: treść e-maila alarmu w chwili wysyłki. email_outbox trzyma tylko { locale, alertId, link } – bez wartości
 * cukru i imienia (dane zdrowotne są w alert_log i skrócie glukozy, usuwanych z instancją). Alarm już usunięty →
 * ogólna wiadomość „zajrzyj do panelu” bez treści.
 */
export async function alertMailPayload(ctx: Ctx, p: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = typeof p.alertId === 'string' && /^\d{1,18}$/.test(p.alertId) ? p.alertId : null;
  const x = id ? (await ctx.db.query(
    `SELECT l.rule, l.value, l.mode_name, l.mode_until, i.subdomain, i.settings, a.locale, a.timezone AS account_tz, g.data
       FROM alert_log l JOIN instances i ON i.id = l.instance_id JOIN accounts a ON a.id = i.account_id
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE l.id = $1`,
    [id],
  )).rows[0] as { rule: AlertRule | 'test' | 'resolved'; value: number | null; mode_name: string | null; mode_until: Date | null; subdomain: string; settings: Record<string, any> | null; locale: string; account_tz: string | null; data: GlucoseSnapshot | null } | undefined : undefined;
  const { title: _t, detail: _d, alertId: _a, ...rest } = p;
  if (!x || x.rule === 'resolved') return rest;
  const msg = alertMessage(x.rule, messageBase(x, x.value));
  const noteLoc: 'pl' | 'en' = x.locale?.startsWith('pl') ? 'pl' : 'en';
  const note = x.mode_name && MODE_NOTE_RULES.has(x.rule) ? modeNote(noteLoc, x.mode_name, x.mode_until ? new Date(x.mode_until) : null, tzOf(x.settings, x.account_tz), ctx.clock.now().getTime()) : null;
  return { ...rest, locale: x.locale, title: msg.title, detail: [msg.detail, note].filter(Boolean).join('\n') };
}

/** przycisk „Otwórz wykres” tylko dla publicznego https (Telegram odrzuca localhost i adresy prywatne) */
function panelLink(appUrl: string): string | null {
  try {
    const u = new URL(appUrl);
    if (u.protocol !== 'https:' || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname)) return null;
    return appUrl.replace(/\/$/, '');
  } catch {
    return null;
  }
}

const OFFSET_KEY = 'telegram_offset';

/** Scheduler: wiadomości do bota – /start <kod> (dołączenie odbiorcy), /stop, przyciski „Zajmuję się” / „Drzemka 15 min” */
export async function pollTelegram(ctx: Ctx, opts: { timeoutSec?: number; signal?: AbortSignal } = {}): Promise<{ updates: number; linked: number }> {
  if (!ctx.telegram) return { updates: 0, linked: 0 };
  const row = (await ctx.db.query(`SELECT value FROM admin_settings WHERE key=$1`, [OFFSET_KEY])).rows[0] as { value?: { offset?: number } } | undefined;
  const offset = Number(row?.value?.offset ?? 0);
  const updates = await ctx.telegram.updates(offset, opts);
  if (!updates.length) return { updates: 0, linked: 0 };
  const now = ctx.clock.now();
  let linked = 0;
  for (const u of updates) {
    if (u.callback) {
      await handleButton(ctx, u.chatId, u.name, u.callback, now);
      continue;
    }
    const text = (u.text ?? '').trim();
    const start = /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{8,64})$/.exec(text);
    if (start) {
      const code = (await ctx.db.query(
        `UPDATE telegram_link_codes SET used_at=$2 WHERE code=$1 AND used_at IS NULL AND expires_at > $2 RETURNING account_id`,
        [start[1], now],
      )).rows[0] as { account_id: string } | undefined;
      if (!code) {
        await ctx.telegram.send(u.chatId, `Ten link wygasł albo był już użyty. Wygeneruj nowy w panelu ${ctx.config.brand} (Powiadomienia › Kanały).\nThis link has expired or was already used – create a new one in the ${ctx.config.brand} panel.`);
        continue;
      }
      await ctx.db.query(
        `INSERT INTO alert_recipients(account_id, chat_id, name) VALUES ($1,$2,$3)
         ON CONFLICT (account_id, chat_id) DO UPDATE SET enabled=true`,
        [code.account_id, u.chatId, u.name.slice(0, 60)],
      );
      await audit(ctx.db, now, { actorType: 'system', action: 'alerts.telegram_linked', entityType: 'account', entityId: code.account_id });
      const loc = ((await ctx.db.query('SELECT locale FROM accounts WHERE id=$1', [code.account_id])).rows[0]?.locale ?? 'pl') as string;
      const who = ((await ctx.db.query(`SELECT subdomain FROM instances WHERE account_id=$1 AND status <> 'deleted' ORDER BY created_at`, [code.account_id])).rows as { subdomain: string }[]).map((x) => esc(personOf(x.subdomain))).join(', ');
      const first = esc(u.name.split(' ')[0] ?? '');
      await ctx.telegram.send(u.chatId, loc.startsWith('pl')
        ? [`👋 <b>Cześć${first ? ` ${first}` : ''}! Połączono z ${ctx.config.brand}.</b>`, who ? `Będziesz dostawać powiadomienia o: <b>${who}</b>.` : '', '', 'Pod alarmem są przyciski:', '✋ <b>Zajmuję się</b> – reszta rodziny zobaczy, że działasz, i alarm przestanie się powtarzać,', '😴 <b>Drzemka 15 min</b> – cisza na kwadrans.', 'Gdy wszystko wróci do normy, przyjdzie ✅ „koniec alarmu”.', '', '<i>To dodatek – alarmy aplikacji CGM zostaw włączone.</i> /stop – wyłącz powiadomienia.'].filter((x, i) => x !== '' || i > 1).join('\n')
        : [`👋 <b>Hi${first ? ` ${first}` : ''}! Connected to ${ctx.config.brand}.</b>`, who ? `You will get notifications about: <b>${who}</b>.` : '', '', 'Under an alarm there are buttons:', '✋ <b>On it</b> – the rest of the family sees you are on it and the alarm stops repeating,', '😴 <b>Snooze 15 min</b> – quiet for a quarter of an hour.', 'When everything is back to normal, ✅ “alarm over” arrives.', '', '<i>This is an extra – keep your CGM app alarms on.</i> /stop – turn notifications off.'].filter((x, i) => x !== '' || i > 1).join('\n'), [], { html: true });
      linked++;
    } else if (/^\/stop(?:@\w+)?$/.test(text)) {
      await ctx.db.query('DELETE FROM alert_recipients WHERE chat_id=$1', [u.chatId]);
      await ctx.telegram.send(u.chatId, `Nie będziesz już dostawać powiadomień ${ctx.config.brand}. / You will no longer get ${ctx.config.brand} notifications.`);
    } else if (/^\/start/.test(text)) {
      await ctx.telegram.send(u.chatId, `Otwórz link z panelu ${ctx.config.brand} (Powiadomienia › Kanały), żeby się połączyć. / Open the link from the ${ctx.config.brand} panel to connect.`);
    }
  }
  const next = Math.max(...updates.map((u) => u.updateId)) + 1;
  await ctx.db.query(
    `INSERT INTO admin_settings(key, value, updated_at) VALUES ($1, $2::jsonb, $3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at`,
    [OFFSET_KEY, JSON.stringify({ offset: next }), now],
  );
  return { updates: updates.length, linked };
}

interface ButtonLog {
  id: string; instance_id: string; rule: AlertRule | 'test' | 'resolved'; of_rule: AlertRule | null; at: Date; value: number | null;
  only_recipient: string | null; escalated: boolean; delivery: Delivery | null; acked_at: Date | null; account_id: string; subdomain: string;
  settings: Record<string, any> | null; locale: string; account_tz: string | null; data: GlucoseSnapshot | null;
  mode_name: string | null; mode_until: Date | null; mode_snooze_min: number | null;
}

/** Edycja nie cofa zapisu stanu. Błąd (niezmieniona, usunięta, starsza niż 48 h, sieć) tylko do logu – bez tokenu i bez treści alarmu. */
async function safeEdit(ctx: Ctx, chatId: string, messageId: number | undefined, text: string, buttons: TelegramButton[]) {
  if (messageId == null || !ctx.telegram) return;
  try {
    const res = await ctx.telegram.edit(chatId, messageId, text, buttons, { html: true });
    if (!res.ok) ctx.log.warn({ chatId, messageId, error: res.error }, 'telegram message edit failed');
  } catch {
    ctx.log.warn({ chatId, messageId, error: 'failed' }, 'telegram message edit failed');
  }
}

type ButtonAction = 'ack' | 'snooze' | 'undo' | 'invalid';
type PressResult = 'ok' | 'rejected';

/** Każde naciśnięcie: kto, który alarm, akcja, wynik. Bez tokenu, bez callback id i bez treści wiadomości. */
function logPress(ctx: Ctx, e: { user: string; chatId: string; alertId: string | null; action: ButtonAction; result: PressResult; reason: string }) {
  ctx.log.info({ user: e.user, chatId: e.chatId, alertId: e.alertId, action: e.action, result: e.result, reason: e.reason }, 'telegram button');
}

interface PressOut { result: PressResult; reason: string; notify?: boolean }

/**
 * Krótka notka do włączonych odbiorców, którzy NIE dostali kopii alarmu (nie ma czego edytować).
 * Kto ma kopię w `delivery.chats`, widzi edycję oryginału – druga wiadomość tylko by ją dublowała.
 * Przy dyżurze (`only_recipient`) nikt jej nie dostaje – reszta rodziny alarmu nie widziała.
 */
async function tellFamily(ctx: Ctx, log: ButtonLog, chatId: string, text: string) {
  const edited = new Set(Object.values(log.delivery?.chats ?? {}));
  const others = (await ctx.db.query(
    'SELECT chat_id FROM alert_recipients WHERE account_id=$1 AND enabled AND chat_id <> $2',
    [log.account_id, chatId],
  )).rows as { chat_id: string }[];
  for (const o of others) {
    if (edited.has(o.chat_id)) continue;
    await ctx.telegram!.send(o.chat_id, text, [], { html: true });
  }
}

function familyLabel(log: ButtonLog): string {
  return log.rule === 'test' || log.rule === 'resolved' ? log.rule : ruleLabel(log.rule as AlertRule, log.locale);
}

async function handleButton(ctx: Ctx, chatId: string, name: string, cb: { id: string; data: string; messageId?: number }, now: Date) {
  // callback_data: akcja + id alarmu, bez danych wrażliwych, max 64 bajty (limit Bot API)
  if (Buffer.byteLength(cb.data) > 64) {
    logPress(ctx, { user: name, chatId, alertId: null, action: 'invalid', result: 'rejected', reason: 'too_long' });
    await ctx.telegram!.answer(cb.id, '—');
    return;
  }
  const m = /^([asu]):(\d{1,18})$/.exec(cb.data);
  if (!m) {
    logPress(ctx, { user: name, chatId, alertId: null, action: 'invalid', result: 'rejected', reason: 'unknown' });
    await ctx.telegram!.answer(cb.id, '—');
    return;
  }
  const action = m[1] === 'a' ? 'ack' : m[1] === 's' ? 'snooze' : 'undo';
  const log = (await ctx.db.query(
    `SELECT l.id, l.instance_id, l.rule, l.of_rule, l.at, l.value, l.only_recipient, l.escalated, l.delivery, l.acked_at, l.mode_name, l.mode_until, l.mode_snooze_min,
            i.account_id, i.subdomain, i.settings, a.locale, a.timezone AS account_tz, g.data
       FROM alert_log l JOIN instances i ON i.id = l.instance_id JOIN accounts a ON a.id = i.account_id
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE l.id=$1 AND EXISTS (SELECT 1 FROM alert_recipients r WHERE r.account_id = i.account_id AND r.chat_id = $2)`,
    [m[2], chatId],
  )).rows[0] as ButtonLog | undefined;
  if (!log) {
    const known = (await ctx.db.query('SELECT 1 FROM alert_log WHERE id=$1', [m[2]])).rowCount;
    logPress(ctx, { user: name, chatId, alertId: m[2], action, result: 'rejected', reason: known ? 'not_recipient' : 'not_found' });
    await ctx.telegram!.answer(cb.id, '—');
    return;
  }
  const pl = !!log.locale?.startsWith('pl');
  const loc: 'pl' | 'en' = pl ? 'pl' : 'en';
  const who = name.slice(0, 60);
  const already = pl ? 'To już zapisane' : 'Already saved';
  const cannot = pl ? 'Nie da się już cofnąć.' : 'This can no longer be undone.';
  const zone = tzOf(log.settings, log.account_tz);
  /** długość drzemki z migawki alarmu: bez trybu (i dla alarmów pilnych) zawsze 15 min, jak dotąd */
  const snoozeMin = log.mode_snooze_min ?? DEFAULT_SNOOZE_MIN;
  const undoButton = (): TelegramButton[] => [{ text: pl ? 'Cofnij' : 'Undo', data: `u:${log.id}` }];
  const storedText = (messageId: number | undefined) => (messageId != null ? log.delivery?.messages?.[String(messageId)] : undefined);
  const originalText = async (messageId: number | undefined) => storedText(messageId) ?? telegramBody(ctx, log, log, new Date(log.at));
  const person = personOf(log.subdomain);
  const label = familyLabel(log);
  const claimNote = pl
    ? `✋ <b>${esc(name)}</b> zajmuje się: ${esc(person)} · ${esc(label)}`
    : `✋ <b>${esc(name)}</b> is on it: ${esc(person)} · ${esc(label)}`;
  const undoNote = pl
    ? `↩️ <b>${esc(name)}</b> cofa potwierdzenie: ${esc(person)} · ${esc(label)}`
    : `↩️ <b>${esc(name)}</b> undid the acknowledgement: ${esc(person)} · ${esc(label)}`;
  const finish = async (out: PressOut, text: string) => {
    logPress(ctx, { user: name, chatId, alertId: String(log.id), action, result: out.result, reason: out.reason });
    // Powiadomienie dopiero po commicie i tylko gdy zapis nadal taki, jaki dał ten przycisk (wyścig z Cofnij / ponownym „Zajmuję się”).
    if (out.result === 'ok' && out.notify && !log.only_recipient) {
      const still = (await ctx.db.query('SELECT acked_at FROM alert_log WHERE id=$1', [log.id])).rows[0] as { acked_at: Date | null } | undefined;
      const acked = !!still?.acked_at;
      if ((out.reason === 'acked' && acked) || (out.reason === 'undone' && !acked)) await tellFamily(ctx, log, chatId, out.reason === 'undone' ? undoNote : claimNote);
    }
    await ctx.telegram!.answer(cb.id, text);
  };
  // Edycja wewnątrz transakcji (po zapisie, przed commitem): równoległe Cofnij czeka na blokadzie i nie nadpisze świeższego stanu.
  // Każda kopia z delivery.messages/chats. „Cofnij” tylko u osoby, która potwierdziła; reszta bez przycisków albo z samym „Otwórz wykres”.
  const editClaimAll = async () => {
    const hm = formatHm(now, zone);
    const line = pl ? `✋ ${esc(who)} zajmuje się od ${hm}` : `✋ ${esc(who)} is on it since ${hm}`;
    const chart = alarmButtons(ctx, log, loc).filter((b) => b.url);
    const ids = new Set<string>([...Object.keys(log.delivery?.messages ?? {}), ...(cb.messageId != null ? [String(cb.messageId)] : [])]);
    for (const id of ids) {
      const mid = Number(id);
      const dest = log.delivery?.chats?.[id] ?? (mid === cb.messageId ? chatId : undefined);
      if (!dest) continue;
      await safeEdit(ctx, dest, mid, `${await originalText(mid)}\n${line}`, dest === chatId ? undoButton() : chart);
    }
  };
  const editSnooze = async (messageId: number | undefined, until: Date) => {
    const hm = formatHm(until, zone);
    await safeEdit(ctx, chatId, messageId, `${await originalText(messageId)}\n${pl ? `😴 Drzemka do ${hm}` : `😴 Snooze until ${hm}`}`, undoButton());
  };
  const editRestored = async () => {
    const buttons = alarmButtons(ctx, log, loc);
    const ids = new Set<string>([...Object.keys(log.delivery?.messages ?? {}), ...(cb.messageId != null ? [String(cb.messageId)] : [])]);
    for (const id of ids) {
      const mid = Number(id);
      const dest = log.delivery?.chats?.[id] ?? (mid === cb.messageId ? chatId : undefined);
      if (!dest) continue;
      await safeEdit(ctx, dest, mid, await originalText(mid), buttons);
    }
  };

  if (log.rule === 'test') {
    // Test nie tworzy alert_state (żadnej reguły). Potwierdzenie i drzemka żyją tylko na tym wierszu alert_log.
    const out = await withTx(ctx.db, async (tx) => {
      const row = (await tx.query(
        `SELECT acked_at, only_recipient, snooze_until FROM alert_log WHERE id=$1 FOR UPDATE`,
        [log.id],
      )).rows[0] as { acked_at: Date | null; only_recipient: string | null; snooze_until: Date | null };
      await ctx.hooks?.afterAlertButtonLock?.({ action, alertId: String(log.id) });
      const snoozeOn = !!row.snooze_until && new Date(row.snooze_until).getTime() > now.getTime();
      if (action === 'undo') {
        if (!row.acked_at && !snoozeOn) return { result: 'rejected', reason: 'already' } satisfies PressOut;
        const cleared = await tx.query(
          `UPDATE alert_log SET
             undone_at = CASE WHEN acked_at IS NOT NULL THEN $2 ELSE undone_at END,
             undone_by = CASE WHEN acked_at IS NOT NULL THEN $3 ELSE undone_by END,
             acked_at = NULL, acked_by = NULL, snooze_until = NULL
           WHERE id=$1 AND (acked_at IS NOT NULL OR (snooze_until IS NOT NULL AND snooze_until > $4))
           RETURNING id`,
          [log.id, now, who, now],
        );
        if (!cleared.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
        await recordAlertEvent(tx, log.id, 'undo', who, now);
        await editRestored();
        return { result: 'ok', reason: 'undone', notify: !!row.acked_at && !row.only_recipient } satisfies PressOut;
      }
      if (action === 'ack') {
        if (row.acked_at) return { result: 'rejected', reason: 'already' } satisfies PressOut;
        const first = await tx.query(
          `UPDATE alert_log SET acked_at=$2, acked_by=$3 WHERE id=$1 AND acked_at IS NULL RETURNING id`,
          [log.id, now, who],
        );
        if (!first.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
        await recordAlertEvent(tx, log.id, 'ack', who, now);
        await editClaimAll();
        return { result: 'ok', reason: 'acked', notify: !row.only_recipient } satisfies PressOut;
      }
      if (snoozeOn) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      const until = new Date(now.getTime() + snoozeMin * 60_000);
      const won = await tx.query(
        `UPDATE alert_log SET snooze_until=$2 WHERE id=$1 AND (snooze_until IS NULL OR snooze_until <= $3) RETURNING snooze_until`,
        [log.id, until, now],
      );
      if (!won.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      await recordAlertEvent(tx, log.id, 'snooze', who, now);
      await editSnooze(cb.messageId, until);
      return { result: 'ok', reason: 'snoozed' } satisfies PressOut;
    });
    const toast = out.result === 'rejected'
      ? (out.reason === 'cannot' ? cannot : already)
      : out.reason === 'acked' ? (pl ? 'Zapisano: zajmujesz się tym.' : 'Saved: you are on it.')
        : out.reason === 'undone' ? (pl ? 'Cofnięto.' : 'Undone.')
          : (pl ? `Drzemka ${snoozeMin} min.` : `Snoozed for ${snoozeMin} min.`);
    await finish(out, toast);
    return;
  }

  const out = await withTx(ctx.db, async (tx) => {
    const row = (await tx.query(
      `SELECT acked_at, only_recipient FROM alert_log WHERE id=$1 FOR UPDATE`,
      [log.id],
    )).rows[0] as { acked_at: Date | null; only_recipient: string | null };
    const st = (await tx.query(
      `SELECT since, escalated_at, acked_by, snooze_until FROM alert_state WHERE instance_id=$1 AND rule=$2 FOR UPDATE`,
      [log.instance_id, log.rule],
    )).rows[0] as { since: Date; escalated_at: Date | null; acked_by: string | null; snooze_until: Date | null } | undefined;
    await ctx.hooks?.afterAlertButtonLock?.({ action, alertId: String(log.id) });
    if (action === 'undo') {
      const cleared = await tx.query(
        `UPDATE alert_state SET acked_by=NULL, snooze_until=NULL
          WHERE instance_id=$1 AND rule=$2 AND escalated_at IS NULL AND since <= $3
            AND (acked_by IS NOT NULL OR (snooze_until IS NOT NULL AND snooze_until > $4))
          RETURNING instance_id`,
        [log.instance_id, log.rule, log.at, now],
      );
      if (!cleared.rowCount) {
        const same = !!st && !st.escalated_at && new Date(st.since).getTime() <= new Date(log.at).getTime();
        return { result: 'rejected', reason: same ? 'already' : 'cannot' } satisfies PressOut;
      }
      const undid = await tx.query(
        `UPDATE alert_log SET acked_at=NULL, acked_by=NULL, undone_at=$2, undone_by=$3 WHERE id=$1 AND acked_at IS NOT NULL RETURNING id`,
        [log.id, now, who],
      );
      await recordAlertEvent(tx, log.id, 'undo', who, now);
      await editRestored();
      return { result: 'ok', reason: 'undone', notify: !!undid.rowCount && !row.only_recipient } satisfies PressOut;
    }
    if (action === 'ack') {
      if (st?.acked_by || (!st && row.acked_at)) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      if (st) {
        const won = await tx.query(
          `UPDATE alert_state SET acked_by=$3 WHERE instance_id=$1 AND rule=$2 AND acked_by IS NULL RETURNING acked_by`,
          [log.instance_id, log.rule, who],
        );
        if (!won.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      }
      const first = await tx.query(
        `UPDATE alert_log SET acked_at=$2, acked_by=$3 WHERE id=$1 AND acked_at IS NULL RETURNING id`,
        [log.id, now, who],
      );
      await recordAlertEvent(tx, log.id, 'ack', who, now);
      await editClaimAll();
      return { result: 'ok', reason: 'acked', notify: !!first.rowCount && !row.only_recipient } satisfies PressOut;
    }
    if (st?.snooze_until && new Date(st.snooze_until).getTime() > now.getTime()) return { result: 'rejected', reason: 'already' } satisfies PressOut;
    if (!st) return { result: 'rejected', reason: 'cannot' } satisfies PressOut;
    const until = new Date(now.getTime() + snoozeMin * 60_000);
    const won = await tx.query(
      `UPDATE alert_state SET snooze_until=$3 WHERE instance_id=$1 AND rule=$2 AND (snooze_until IS NULL OR snooze_until <= $4) RETURNING snooze_until`,
      [log.instance_id, log.rule, until, now],
    );
    if (!won.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
    await recordAlertEvent(tx, log.id, 'snooze', who, now);
    await editSnooze(cb.messageId, until);
    return { result: 'ok', reason: 'snoozed' } satisfies PressOut;
  });
  const toast = out.result === 'rejected'
    ? (out.reason === 'cannot' ? cannot : already)
    : out.reason === 'acked' ? (pl ? 'Zapisano: zajmujesz się tym.' : 'Saved: you are on it.')
      : out.reason === 'undone' ? (pl ? 'Cofnięto.' : 'Undone.')
        : (pl ? `Drzemka ${snoozeMin} min.` : `Snoozed for ${snoozeMin} min.`);
  await finish(out, toast);
}
