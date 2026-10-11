import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { formatGlucoseShort, toDisplay } from '../domain/glucose-units.js';
import { alertLang, alertLocaleTag, decimalComma, T, type AlertLang } from '../i18n/alert-lang.js';
import { localClock } from './analysis.js';
import { extendPhoneSession } from './app-auth.js';
import { audit } from './audit.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import type { DeviceState, GlucoseSnapshot, LoopState, Reading } from './glucose.js';
import { enqueueEmail, flushOutbox } from './outbox.js';
import { alertRouting } from './shifts.js';
import { applyModeToRules, closeStaleActivations, DEFAULT_SNOOZE_MIN, loadActiveMode, MODE_TUNABLE_RULES } from './mode-rules.js';
import { TelegramApiError, type TelegramButton, type TelegramUpdate } from '../ports.js';
import {
  actBody, actionToken, CHANNEL_KINDS, channelBody, channelPatch, confirmDelivery, countAlarmPhones, dropPushDevice, ensurePushChannel, loadRecipients, monthStart, nextCreatedAt,
  normalizeAddress, ownerRecipient, parseActionToken, pushCanSend, PUSH_DEVICES_ADDRESS, ringingPhoneSql, recipientBody, recordDelivery, SMS_OUTSIDE_LIMIT, smsAvailable, smsRepliesWork, smsSenderFor, smsSenderTakesReplies,
  smsUsage, targetsOf, unsubscribeToken, updateDeliveryByProvider, liveChannelSql,
  type AppPhone, type ChannelKind, type ChannelRow, type RecipientRow, type Target, type Units,
} from './alert-channels.js';
import { requestNewChannelVerification } from './alert-verify.js';
import { countPushDevices } from './push.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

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
 * - Odbiorcy (alert-channels.ts): osoby z listą kanałów – Telegram (link t.me/<bot>?start=<kod>), SMS (Twilio), push (Web Push
 *   z PWA) i e-mail. Każdy odbiorca dostaje alarmy wszystkich osób konta na każdym swoim włączonym kanale, w swoim locale i
 *   jednostce. „Zajmuję się” / „Drzemka”: przyciski w Telegramie i push, odpowiedź „1” / „2” na SMS, link w e-mailu – jedno
 *   potwierdzenie zatrzymuje ponowienia na wszystkich kanałach. E-mail właściciela konta zostaje osobnym, dotychczasowym kanałem.
 *   Z włączonymi dyżurami (shifts.ts) alarm idzie najpierw do osoby na dyżurze (`only_recipient`), bez reakcji – do wszystkich.
 *   Dyżury i godziny ciszy działają tylko dla osoby z ekranem planu, który je ustawia (`screen_shifts`, `screen_alerts`): bez niego alarm idzie od razu
 *   do wszystkich i także w nocy (decyzja właściciela 9.10.2026, `screenSql`).
 * - SMS: koszt per konto w alert_deliveries; limit miesięczny z planu (SMS_MONTHLY_LIMITS) – po wyczerpaniu alarm idzie kanałami
 *   bezpłatnymi, panel pokazuje komunikat, a właściciel konta dostaje jedno powiadomienie; bardzo niski cukier idzie SMS-em zawsze, poza limitem
 *   (SMS_OUTSIDE_LIMIT). SMS nie niesie wartości glikemii (treść nieszyfrowana) – tylko osobę i rodzaj alarmu.
 */

export const ALERT_RULES = ['no_data', 'urgent_low', 'low', 'high', 'fast_drop', 'loop_stale', 'sensor_ending', 'phone_battery'] as const;
export type AlertRule = (typeof ALERT_RULES)[number];
type Unit = 'min' | 'mgdl' | 'rate' | 'h' | 'pct';

interface RuleDef { free?: true; breaksQuiet?: true; enabled: boolean; threshold: number; min: number; max: number; unit: Unit; email: boolean; sms: boolean; push: boolean; repeatMin: number | null; buttons: boolean; ackMin: number }
/**
 * domyślne ustawienia; `rate` = mg/dL na minutę × 10 (30 = 3 mg/dL/min). `sms` domyślnie tylko dla alarmów bezpieczeństwa (SMS kosztuje), `push` dla wszystkich.
 * `ackMin` – jak długo „Zajmuję się” wstrzymuje ponowienia i eskalację dyżuru, gdy warunek trwa (AUD-007; decyzja właściciela D2: bardzo niski
 * i brak danych 30 min, reszta 60 min).
 */
export const RULE_DEFS: Record<AlertRule, RuleDef> = {
  no_data: { free: true, breaksQuiet: true, enabled: true, threshold: 20, min: 10, max: 120, unit: 'min', email: true, sms: true, push: true, repeatMin: 60, buttons: true, ackMin: 30 },
  urgent_low: { free: true, breaksQuiet: true, enabled: true, threshold: 54, min: 40, max: 65, unit: 'mgdl', email: false, sms: true, push: true, repeatMin: 15, buttons: true, ackMin: 30 },
  low: { enabled: true, threshold: 70, min: 55, max: 100, unit: 'mgdl', email: false, sms: true, push: true, repeatMin: 30, buttons: true, ackMin: 60 },
  high: { enabled: true, threshold: 250, min: 140, max: 400, unit: 'mgdl', email: false, sms: false, push: true, repeatMin: 120, buttons: true, ackMin: 60 },
  fast_drop: { enabled: false, threshold: 30, min: 15, max: 60, unit: 'rate', email: false, sms: false, push: true, repeatMin: null, buttons: true, ackMin: 60 },
  loop_stale: { enabled: true, threshold: 30, min: 15, max: 180, unit: 'min', email: false, sms: false, push: true, repeatMin: 120, buttons: true, ackMin: 60 },
  sensor_ending: { enabled: true, threshold: 24, min: 2, max: 72, unit: 'h', email: true, sms: false, push: true, repeatMin: null, buttons: false, ackMin: 60 },
  phone_battery: { enabled: true, threshold: 20, min: 5, max: 50, unit: 'pct', email: false, sms: false, push: true, repeatMin: null, buttons: false, ackMin: 60 },
};
/**
 * „Wycisz ten alarm” (polecenie właściciela 10.10.2026): drzemka do końca epizodu – `snooze_until` daleko w przyszłości. Ta sama ścieżka co drzemka:
 * bez ponowień i bez eskalacji dyżuru; koniec epizodu kasuje wiersz alert_state, więc kolejny spadek (nowy epizod) dzwoni od nowa. „Cofnij” zdejmuje.
 * Bez bardzo niskiego cukru i braku danych: tam „Zajmuję się” celowo wygasa po 30 min (AUD-007, decyzja D2) – wyciszony do końca bardzo niski w nocy
 * to zero alarmów dla całej rodziny. Wyciszony „niski” nie wycisza „bardzo niskiego” (osobna reguła, osobny epizod).
 */
export const MUTE_UNTIL = new Date('9999-12-31T00:00:00.000Z');
export const isMuted = (snoozeUntil: Date | string | null | undefined) => !!snoozeUntil && new Date(snoozeUntil).getTime() >= Date.UTC(9000, 0, 1);
const NOT_MUTABLE: ReadonlySet<string> = new Set<AlertRule>(['urgent_low', 'no_data']);
export const muteAllowed = (rule: AlertRule | 'test' | 'resolved') => rule === 'test' || (rule !== 'resolved' && RULE_DEFS[rule].buttons && !NOT_MUTABLE.has(rule));

/** zakres ważności „Zajmuję się” reguł z przyciskami, np. „30–60” (powitanie bota) */
const ACK_RANGE = (() => {
  const v = ALERT_RULES.filter((r) => RULE_DEFS[r].buttons).map((r) => RULE_DEFS[r].ackMin);
  return Math.min(...v) === Math.max(...v) ? String(v[0]) : `${Math.min(...v)}–${Math.max(...v)}`;
})();
/** ważność „Zajmuję się” reguły; alarm testowy pokazuje ją jak niski cukier, którego jest przykładem */
export const ackMinOf = (rule: AlertRule | 'test' | 'resolved') => (rule === 'test' || rule === 'resolved' ? RULE_DEFS.low.ackMin : RULE_DEFS[rule].ackMin);
/**
 * „Zajmuję się” jeszcze obowiązuje (AUD-007): wstrzymuje ponowienia i eskalację dyżuru tylko przez ackMin od potwierdzenia. Potwierdzenie bez
 * czasu (acked_at NULL) liczy się jako wygasłe.
 */
export function ackActive(rule: AlertRule, st: { acked_by: string | null; acked_at: Date | null }, nowMs: number): boolean {
  return !!st.acked_by && !!st.acked_at && nowMs - new Date(st.acked_at).getTime() < RULE_DEFS[rule].ackMin * MIN;
}
/** reguła ma jakikolwiek kanał (odbiorców albo e-mail): inaczej nie ma czego kolejkować */
export const toFamily = (r: { telegram: boolean; email: boolean; sms?: boolean; push?: boolean }) => r.telegram || !!r.sms || !!r.push || r.email;
/**
 * reguła ma kanał odbiorców (Telegram, SMS, push). Tylko wtedy ma sens kierować alarm do osoby na dyżurze: sam e-mail (właściciela i adresy odbiorców)
 * idzie do wszystkich jak dotąd. Dawniej `toFamily` liczyło też e-mail, więc reguła z samym e-mailem przy włączonych dyżurach dostawała `only_recipient` (QA Q8).
 */
export const toRecipients = (r: { telegram: boolean; sms?: boolean; push?: boolean }) => r.telegram || !!r.sms || !!r.push;
/**
 * kanały, którymi reguła wychodzi teraz: włączone w regule i dostępne na serwerze (bot, Twilio z numerem, push: Web Push z kompletem kluczy albo
 * Firebase dla telefonów z aplikacją); „koniec alarmu” nie idzie e-mailem
 */
function kindsFor(ctx: Ctx, r: { rule: string; telegram: boolean; email: boolean; sms: boolean; push: boolean }): ChannelKind[] {
  return [
    ...(r.telegram && ctx.telegram ? ['telegram' as const] : []),
    ...(r.sms && ctx.sms && smsAvailable(ctx.config) ? ['sms' as const] : []),
    ...(r.push && (webPushHere(ctx) || ctx.appPush) ? ['push' as const] : []),
    ...(r.email && r.rule !== 'resolved' ? ['email' as const] : []),
  ];
}
/** ten proces wysyła Web Push (orchestrator z kompletem kluczy VAPID) */
const webPushHere = (ctx: Ctx) => !!ctx.push && pushCanSend(ctx.config);
/** cel push ma tu nadawcę: telefon – Firebase (ctx.appPush), przeglądarka – Web Push; bez nadawcy cel znika z wysyłki (jak kanał bez rodzaju w regule) */
const pushReachable = (ctx: Ctx, t: Target) => t.channel.kind !== 'push' || (t.phone ? !!ctx.appPush : webPushHere(ctx));
const MIN = 60_000;
const DAY = 86_400_000;
const FRESH_MS = 15 * MIN;
/** odczyt z datą dalej w przyszłości (zły zegar telefonu, błąd strefy w nightscout-connect) nie liczy się do alarmów; dryf zegara do 5 min tak (AUD-002) */
export const FUTURE_TOLERANCE_MS = 5 * MIN;
const FUTURE_WARN_EVERY_MS = 60 * MIN;
export const HIGH_FOR_MS = 30 * MIN;
const LINK_TTL_MS = 60 * MIN;
const TEST_GAP_MS = 60_000;
const HISTORY_LIMIT = 40;
const DEFAULT_QUIET: Quiet = { enabled: true, start: 22 * 60, end: 7 * 60, muteLow: false };
/** godziny ciszy osoby; `muteLow` – wyciszają też zwykły „niski cukier” */
export interface Quiet { enabled: boolean; start: number; end: number; muteLow: boolean }

// ------------------------------------------------------------------------------------------------ ocena reguł (czysta)

export type Verdict = { state: 'on'; value: number | null; key?: string } | { state: 'off' } | { state: 'hold' };
export interface EvalInput {
  readings: Reading[]; loop: LoopState | null; device: DeviceState | null; sensorLifeDays: number;
  /** czas ostatniego odczytu z archiwum (glucose_readings, 90 dni), gdy migawka (24 h) nie ma żadnego – tylko dla `no_data` */
  lastReadingAt?: number | null;
}

/** odczyty, które liczą się do alarmów: bez dat dalej niż FUTURE_TOLERANCE_MS w przyszłości (migawka trzyma je bez zmian) */
export const pastReadings = (readings: Reading[], now: number): Reading[] => readings.filter(([t]) => t <= now + FUTURE_TOLERANCE_MS);

/**
 * Stan reguły teraz: `on` (warunek spełniony), `off` (minął – epizod się kończy) albo `hold` (strefa histerezy lub
 * brak świeżych danych – bez zmian). Dzięki histerezie wartość krążąca wokół progu nie wysyła serii alarmów.
 * Odczyty z przyszłości są pomijane we wszystkich regułach: inaczej jeden taki odczyt byłby „ostatnim” i wyłączał niski, bardzo niski
 * i „brak danych” (wiek ujemny), a wysoki i szybki spadek liczyłyby się na nim.
 */
export function evaluateRule(rule: AlertRule, threshold: number, input: EvalInput, now: number): Verdict {
  const x: EvalInput = { ...input, readings: pastReadings(input.readings, now) };
  const last = x.readings.at(-1);
  const fresh = !!last && now - last[0] <= FRESH_MS;
  switch (rule) {
    case 'no_data': {
      // po dobie ciszy migawka (okno 24 h) jest pusta, ale sensor nadal milczy: wiek liczony od ostatniego odczytu z archiwum, inaczej epizod
      // kończył się fałszywym „koniec alarmu: odczyty znowu płyną”
      const lastAt = last?.[0] ?? x.lastReadingAt ?? null;
      if (lastAt === null) return { state: 'off' }; // nigdy nie było odczytu – to sprawa Źródeł danych, nie alarmu
      const age = Math.floor((now - lastAt) / MIN);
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
// teksty w języku odbiorcy: polski, angielski albo niemiecki (i18n/alert-lang.ts – tam też, czemu niemiecki i jak go wycofać)
const fmtG = (mgdl: number, units: 'mg/dl' | 'mmol', loc: AlertLang) => formatGlucoseShort(mgdl, units, decimalComma(loc));

/**
 * Co zrobić przy „brak odczytów”. `fetchFailed` (AUD-030): ostatnie pobranie z Nightscouta skończyło się błędem (error_at > fetched_at) –
 * odczyty mogą płynąć, to awaria po stronie serwisu, więc bez rady o telefonie i sensorze.
 */
function noDataAdvice(loc: AlertLang, fetchFailed?: boolean): string {
  return fetchFailed
    ? T(loc, 'Nie możemy pobrać danych z Nightscouta (problem po stronie serwisu). Sprawdź cukier w aplikacji CGM.', "We can't fetch data from Nightscout (a problem on the service side). Check glucose in the CGM app.", 'Wir können keine Daten von Nightscout abrufen (ein Problem auf Seiten des Dienstes). Prüfe den Zucker in der CGM-App.')
    : T(loc, 'Sprawdź telefon i sensor (zasięg, bateria, aplikacja).', 'Check the phone and the sensor (signal, battery, app).', 'Prüfe Handy und Sensor (Empfang, Akku, App).');
}

/** tytuł i szczegóły (Telegram i e-mail); dane z chwili wysyłki */
export function alertMessage(rule: AlertRule | 'test', o: { person: string; value: number | null; units: 'mg/dl' | 'mmol'; locale: string; last?: Reading | null; delta5?: number | null; fetchFailed?: boolean }): { title: string; detail: string } {
  const loc = alertLang(o.locale);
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
        title: T(loc, `🧪 TEST · 🟠 ${P}: ${g(64)} ↘ – niski cukier`, `🧪 TEST · 🟠 ${P}: ${g(64)} ↘ – low glucose`, `🧪 TEST · 🟠 ${P}: ${g(64)} ↘ – niedriger Zucker`),
        detail: T(loc, `${d5}\nTo tylko test – tak wygląda alarm. Przyciski poniżej działają.`, `${d5}\nJust a test – this is how an alarm looks. The buttons below work.`, `${d5}\nNur ein Test – so sieht ein Alarm aus. Die Tasten unten funktionieren.`),
      };
    }
    case 'no_data': return { title: T(loc, `⚠️ ${P}: brak odczytów od ${v} min`, `⚠️ ${P}: no readings for ${v} min`, `⚠️ ${P}: seit ${v} Min. keine Messwerte`), detail: noDataAdvice(loc, o.fetchFailed) };
    case 'urgent_low': return { title: T(loc, `🔴 ${P}: ${g(v)}${arrow} – bardzo niski cukier`, `🔴 ${P}: ${g(v)}${arrow} – very low glucose`, `🔴 ${P}: ${g(v)}${arrow} – sehr niedriger Zucker`), detail: delta };
    case 'low': return { title: T(loc, `🟠 ${P}: ${g(v)}${arrow} – niski cukier`, `🟠 ${P}: ${g(v)}${arrow} – low glucose`, `🟠 ${P}: ${g(v)}${arrow} – niedriger Zucker`), detail: delta };
    case 'high': return { title: T(loc, `🟡 ${P}: ${g(v)}${arrow} – wysoki od 30 min`, `🟡 ${P}: ${g(v)}${arrow} – high for 30 min`, `🟡 ${P}: ${g(v)}${arrow} – seit 30 Min. hoch`), detail: delta };
    case 'fast_drop': return { title: T(loc, `↘ ${P}: szybki spadek ${delta}`, `↘ ${P}: fast drop ${delta}`, `↘ ${P}: schneller Abfall ${delta}`), detail: o.last ? T(loc, `Teraz ${g(o.last[1])}`, `Now ${g(o.last[1])}`, `Jetzt ${g(o.last[1])}`) : '' };
    case 'loop_stale': return { title: T(loc, `⚙️ ${P}: pętla nie wysłała statusu od ${v} min`, `⚙️ ${P}: the loop has not reported for ${v} min`, `⚙️ ${P}: der Loop meldet sich seit ${v} Min. nicht`), detail: T(loc, 'Sprawdź telefon z AAPS / Loopem i pompę.', 'Check the phone with AAPS / Loop and the pump.', 'Prüfe das Handy mit AAPS / Loop und die Pumpe.') };
    case 'sensor_ending': return { title: T(loc, `📅 ${P}: sensor kończy się za ok. ${v} h`, `📅 ${P}: the sensor ends in about ${v} h`, `📅 ${P}: der Sensor läuft in etwa ${v} Std. ab`), detail: T(loc, 'Przygotuj nowy sensor.', 'Have a new sensor ready.', 'Leg einen neuen Sensor bereit.') };
    case 'phone_battery': return { title: T(loc, `🔋 ${P}: telefon wysyłający dane ma ${v}%`, `🔋 ${P}: the uploader phone is at ${v}%`, `🔋 ${P}: das Uploader-Handy hat noch ${v} %`), detail: T(loc, 'Podłącz ładowarkę, żeby odczyty nie przestały płynąć.', 'Plug in the charger so readings keep coming.', 'Schließ das Ladegerät an, damit weiter Messwerte kommen.') };
  }
}

/** nazwa reguły w środku zdania („Ola · niski cukier”); po niemiecku rzeczowniki zostają wielką literą */
const LABELS: Record<AlertRule, Record<AlertLang, string>> = {
  no_data: { pl: 'brak odczytów', en: 'no readings', de: 'keine Messwerte' },
  urgent_low: { pl: 'bardzo niski cukier', en: 'very low glucose', de: 'sehr niedriger Zucker' },
  low: { pl: 'niski cukier', en: 'low glucose', de: 'niedriger Zucker' },
  high: { pl: 'wysoki cukier', en: 'high glucose', de: 'hoher Zucker' },
  fast_drop: { pl: 'szybki spadek', en: 'fast drop', de: 'schneller Abfall' },
  loop_stale: { pl: 'pętla nie działa', en: 'loop not running', de: 'Loop läuft nicht' },
  sensor_ending: { pl: 'sensor się kończy', en: 'sensor ending', de: 'Sensor läuft ab' },
  phone_battery: { pl: 'niska bateria telefonu', en: 'phone battery low', de: 'Handy-Akku schwach' },
};
const EMOJI: Record<AlertRule, string> = { no_data: '⚠️', urgent_low: '🔴', low: '🟠', high: '🟡', fast_drop: '↘️', loop_stale: '⚙️', sensor_ending: '📅', phone_battery: '🔋' };
/** alarmy, po których wysyłamy „koniec alarmu”, gdy warunek minie (tylko jeśli coś wysłano) */
export const RESOLVES = new Set<AlertRule>(['no_data', 'urgent_low', 'low', 'high', 'loop_stale']);
const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const ruleLabel = (rule: AlertRule, locale: string | null | undefined) => LABELS[rule][alertLang(locale)];

/**
 * „Tryb: Sport do 18:00” (czysty tekst): dopisek do alarmu cukru, gdy w chwili zakolejkowania działał tryb. Koniec z datą (dd.mm),
 * gdy nie wypada dziś w strefie osoby. Nazwa trybu to tekst klienta: w HTML trzeba ją zescapować (robi to wołający).
 */
export function modeNote(loc: AlertLang, name: string, until: Date | null, timeZone: string, nowMs: number): string {
  const head = T(loc, `Tryb: ${name}`, `Mode: ${name}`, `Modus: ${name}`);
  if (!until) return head;
  const ymd = (d: Date, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  let zone = timeZone;
  try { ymd(until, zone); } catch { zone = 'UTC'; }
  const day = ymd(until, zone);
  const hm = formatHm(until, zone);
  const when = day === ymd(new Date(nowMs), zone) ? hm : `${day.slice(8, 10)}.${day.slice(5, 7)} ${hm}`;
  return `${head} ${T(loc, 'do', 'until', 'bis')} ${when}`;
}
/** alarmy cukru, przy których pokazujemy aktywny tryb (reszta reguł nie ma z nim związku) */
const MODE_NOTE_RULES = new Set<string>(['urgent_low', 'low', 'high', 'fast_drop']);

/**
 * Treść w Telegramie (HTML): kto i co (pogrubione), wartość ze strzałką i zmianą, kiedy był odczyt, ewentualnie co sprawdzić.
 * `test` = przykładowy alarm „niski cukier” z panelu; `resolved` = koniec alarmu `ofRule`.
 */
export function telegramAlert(rule: AlertRule | 'test' | 'resolved', o: {
  person: string; value: number | null; units: 'mg/dl' | 'mmol'; locale: string; last?: Reading | null; delta5?: number | null;
  now: number; timeZone: string; ofRule?: AlertRule | null; threshold?: number | null; mode?: { name: string; until: Date | null } | null; fetchFailed?: boolean;
}): string {
  const loc = alertLang(o.locale);
  const g = (x: number) => fmtG(x, o.units, loc);
  const P = esc(o.person);
  let time: Intl.DateTimeFormat;
  try { time = new Intl.DateTimeFormat(alertLocaleTag(loc), { hour: '2-digit', minute: '2-digit', timeZone: o.timeZone }); } catch { time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }); }
  const change = (d: number | null | undefined) => (d === null || d === undefined ? '' : ` (${d > 0 ? '+' : d < 0 ? '−' : '±'}${o.units === 'mmol' ? toDisplay(Math.abs(d), 'mmol').toFixed(1).replace('.', decimalComma(loc) ? ',' : '.') : Math.abs(d)} ${T(loc, 'w 5 min', 'in 5 min', 'in 5 Min.')})`);
  const arrow = (r?: Reading | null) => (r?.[2] ? ` ${ARROWS[r[2]] ?? ''}` : '');
  const when = (r: Reading) => {
    const m = Math.max(0, Math.round((o.now - r[0]) / MIN));
    return T(loc, `Odczyt ${m < 1 ? 'przed chwilą' : `${m} min temu`}, ${time.format(r[0])}`, `Reading ${m < 1 ? 'just now' : `${m} min ago`}, ${time.format(r[0])}`, `Messwert ${m < 1 ? 'gerade eben' : `vor ${m} Min.`}, ${time.format(r[0])}`);
  };
  const head = (emoji: string, label: string) => `<b>${emoji} ${P} · ${esc(label)}</b>`;
  if (rule === 'test') {
    return [
      T(loc, '🧪 <i>Test – tak wygląda alarm. Przyciski poniżej działają.</i>', '🧪 <i>Test – this is how an alarm looks. The buttons below work.</i>', '🧪 <i>Test – so sieht ein Alarm aus. Die Tasten unten funktionieren.</i>'),
      head('🟠', LABELS.low[loc]),
      `<b>${g(64)} ↘</b>${change(-4)}`,
      when([o.now - 2 * MIN, 64, 'FortyFiveDown']),
    ].join('\n');
  }
  if (rule === 'resolved') {
    const of = o.ofRule ?? 'low';
    const lines = [`<b>✅ ${P} · ${T(loc, 'koniec alarmu', 'alarm over', 'Alarm vorbei')}: ${esc(LABELS[of][loc])}</b>`];
    if (of === 'no_data') lines.push(T(loc, 'Odczyty znowu płyną.', 'Readings are coming in again.', 'Es kommen wieder Messwerte.'));
    if (of === 'loop_stale') lines.push(T(loc, 'Pętla znowu wysyła status.', 'The loop is reporting again.', 'Der Loop meldet sich wieder.'));
    if (o.last) lines.push(`${T(loc, 'Teraz', 'Now', 'Jetzt')} <b>${g(o.last[1])}${arrow(o.last)}</b>`);
    return lines.join('\n');
  }
  const v = o.value ?? 0;
  const label = LABELS[rule][loc];
  const modeLine = o.mode && MODE_NOTE_RULES.has(rule) ? [`🏷 ${esc(modeNote(loc, o.mode.name, o.mode.until, o.timeZone, o.now))}`] : [];
  switch (rule) {
    case 'urgent_low':
    case 'low':
      return [head(EMOJI[rule], label), `<b>${g(v)}${arrow(o.last)}</b>${change(o.delta5)}`, ...(o.last ? [when(o.last)] : []), ...modeLine].join('\n');
    case 'high':
      return [head(EMOJI.high, label), `<b>${g(v)}${arrow(o.last)}</b>${change(o.delta5)}`, T(loc, 'Powyżej progu od co najmniej 30 min.', 'Above the threshold for at least 30 min.', 'Seit mindestens 30 Min. über der Schwelle.'), ...(o.last ? [when(o.last)] : []), ...modeLine].join('\n');
    case 'fast_drop':
      return [head(EMOJI.fast_drop, label), o.last ? `<b>${g(o.last[1])}${arrow(o.last)}</b>${change(v)}` : '', ...(o.last ? [when(o.last)] : []), ...modeLine].filter(Boolean).join('\n');
    case 'no_data':
      return [head(EMOJI.no_data, T(loc, `brak odczytów od ${v} min`, `no readings for ${v} min`, `seit ${v} Min. keine Messwerte`)), ...(o.last ? [T(loc, `Ostatni: ${g(o.last[1])} o ${time.format(o.last[0])}`, `Last: ${g(o.last[1])} at ${time.format(o.last[0])}`, `Zuletzt: ${g(o.last[1])} um ${time.format(o.last[0])}`)] : []), noDataAdvice(loc, o.fetchFailed)].join('\n');
    case 'loop_stale':
      return [head(EMOJI.loop_stale, label), T(loc, `AAPS / Loop nie wysłał statusu od ${v} min.`, `AAPS / Loop has not reported for ${v} min.`, `AAPS / Loop meldet sich seit ${v} Min. nicht.`), T(loc, 'Sprawdź telefon z pętlą i pompę.', 'Check the loop phone and the pump.', 'Prüfe das Loop-Handy und die Pumpe.')].join('\n');
    case 'sensor_ending':
      return [head(EMOJI.sensor_ending, label), T(loc, `Koniec za ok. ${v} h – przygotuj nowy sensor.`, `Ends in about ${v} h – have a new sensor ready.`, `Läuft in etwa ${v} Std. ab – leg einen neuen Sensor bereit.`)].join('\n');
    case 'phone_battery':
      return [head(EMOJI.phone_battery, label), T(loc, `Telefon wysyłający dane ma <b>${v}%</b>. Podłącz ładowarkę, żeby odczyty nie przestały płynąć.`, `The uploader phone is at <b>${v}%</b>. Plug in the charger so readings keep coming.`, `Das Uploader-Handy hat noch <b>${v} %</b>. Schließ das Ladegerät an, damit weiter Messwerte kommen.`)].join('\n');
  }
}

// ------------------------------------------------------------------------------------------------ ustawienia (API)

const ruleBody = z.object({
  rule: z.enum(ALERT_RULES),
  enabled: z.boolean(),
  threshold: z.number().int().optional(),
  telegram: z.boolean(),
  email: z.boolean(),
  /** pominięte = bez zmian (starsze fronty nie znają SMS i push) */
  sms: z.boolean().optional(),
  push: z.boolean().optional(),
}).strict();
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const alertsBody = z.object({
  rules: z.array(ruleBody).max(ALERT_RULES.length).optional(),
  quiet: z.object({ enabled: z.boolean(), start: hhmm, end: hhmm, muteLow: z.boolean().optional() }).strict().optional(),
}).strict();
export const recipientPatch = z.object({
  enabled: z.boolean().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  /** null = jak konto (locale) / jak osoba (jednostka) */
  locale: z.enum(['pl', 'en', 'de', 'cs', 'uk']).nullable().optional(),
  units: z.enum(['mg/dl', 'mmol']).nullable().optional(),
}).strict();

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

interface RuleRow { instance_id: string; rule: AlertRule; enabled: boolean; threshold: number | null; telegram: boolean; email: boolean; sms?: boolean | null; push?: boolean | null }
interface SettingsRow { instance_id: string; quiet_on: boolean; quiet_start: number; quiet_end: number; quiet_mute_low: boolean }

export function mergeRules(rows: RuleRow[]) {
  return ALERT_RULES.map((rule) => {
    const d = RULE_DEFS[rule];
    const r = rows.find((x) => x.rule === rule);
    const threshold = r?.threshold ?? d.threshold;
    return { rule, enabled: r?.enabled ?? d.enabled, threshold: Math.min(d.max, Math.max(d.min, threshold)), telegram: r?.telegram ?? true, email: r?.email ?? d.email, sms: r?.sms ?? d.sms, push: r?.push ?? d.push };
  });
}
const quietOf = (s: SettingsRow | undefined): Quiet => (s ? { enabled: s.quiet_on, start: s.quiet_start, end: s.quiet_end, muteLow: s.quiet_mute_low } : DEFAULT_QUIET);

export interface PersonRow { sub_id: string; instance_id: string; subdomain: string; settings: Record<string, any> | null; account_tz: string | null; istatus: string }

async function people(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow[]> {
  return (await ctx.db.query(
    `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain, i.settings, i.status AS istatus, a.timezone AS account_tz
       FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted' JOIN accounts a ON a.id = s.account_id
      WHERE s.account_id = $1 AND ${liveSubscriptionSql()}
        AND ($2::uuid IS NULL OR s.id = $2) ORDER BY s.created_at, s.id`,
    [accountId, subscriptionId ?? null],
  )).rows as PersonRow[];
}

async function personView(ctx: Ctx, p: PersonRow) {
  const rules = (await ctx.db.query('SELECT * FROM alert_rules WHERE instance_id=$1', [p.instance_id])).rows as RuleRow[];
  const st = (await ctx.db.query('SELECT * FROM alert_settings WHERE instance_id=$1', [p.instance_id])).rows[0] as SettingsRow | undefined;
  const states = (await ctx.db.query('SELECT rule, snooze_until FROM alert_state WHERE instance_id=$1', [p.instance_id])).rows as { rule: string; snooze_until: Date | null }[];
  const active = new Set(states.map((r) => r.rule));
  const muted = new Set(states.filter((r) => isMuted(r.snooze_until)).map((r) => r.rule));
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
      return { ...r, free: !!d.free, breaksQuiet: breaksQuiet(r.rule, q), unit: d.unit, min: d.min, max: d.max, active: active.has(r.rule), muted: muted.has(r.rule) };
    }),
  };
}

type AlertEventAction = 'ack' | 'undo' | 'snooze' | 'mute' | 'delivered';
type AlertChannel = ChannelKind;
type ActionVia = ChannelKind | 'panel';
interface HistoryEvent { action: AlertEventAction; by: string; at: Date; channel?: AlertChannel; via?: ActionVia }

const eventRank = (a: AlertEventAction) => (a === 'delivered' ? 0 : a === 'ack' ? 1 : a === 'snooze' ? 2 : a === 'mute' ? 3 : 4);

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

/** W tej samej transakcji co zmiana alert_log / alert_state przyciskiem. `via` = kanał, z którego przyszło kliknięcie. */
async function recordAlertEvent(tx: Queryable, alertId: string | number, action: AlertEventAction, actor: string, at: Date, via: ActionVia = 'telegram') {
  await tx.query(
    `INSERT INTO alert_events(alert_id, action, actor_name, at, via) VALUES ($1,$2,$3,$4,$5)`,
    [alertId, action, actor, at, via],
  );
}

/** GET /v1/me/alerts – reguły każdej osoby, odbiorcy z kanałami, dostępność kanałów (i limit SMS) oraz historia z doręczeniami */
export async function getAlerts(ctx: Ctx, accountId: string) {
  const now = ctx.clock.now();
  const list = await people(ctx, accountId);
  const recipients = await loadRecipients(ctx.db, accountId, now);
  const acc = (await ctx.db.query('SELECT email, app_alerts_edit, sms_fallback_min FROM accounts WHERE id=$1', [accountId])).rows[0] as { email: string; app_alerts_edit: boolean; sms_fallback_min: number } | undefined;
  const history = list.length ? (await ctx.db.query(
    `SELECT l.id, l.instance_id, i.subdomain, l.rule, l.of_rule, l.at, l.sent_at, l.value, l.status, l.delivered, l.acked_at, l.acked_by, l.undone_at, l.undone_by, l.telegram, l.email, l.sms, l.push
       FROM alert_log l JOIN instances i ON i.id = l.instance_id WHERE l.instance_id = ANY($1::uuid[]) ORDER BY l.at DESC, l.id DESC LIMIT ${HISTORY_LIMIT}`,
    [list.map((p) => p.instance_id)],
  )).rows : [];
  const ids = history.map((h) => h.id);
  const stored = ids.length ? (await ctx.db.query(
    `SELECT alert_id, action, actor_name, channel, via, at FROM alert_events WHERE alert_id = ANY($1::bigint[]) ORDER BY at ASC, id ASC`,
    [ids],
  )).rows as { alert_id: number; action: AlertEventAction; actor_name: string; channel: string | null; via: string | null; at: Date }[] : [];
  const deliveries = ids.length ? (await ctx.db.query(
    `SELECT alert_id, recipient_id, kind, recipient_name, status, error, at, updated_at, due_at FROM alert_deliveries WHERE alert_id = ANY($1::bigint[]) ORDER BY at ASC, id ASC`,
    [ids],
  )).rows as { alert_id: number; recipient_id: string | null; kind: ChannelKind; recipient_name: string; status: string; error: string | null; at: Date; updated_at: Date; due_at: Date | null }[] : [];
  const byAlert = new Map<string, HistoryEvent[]>();
  for (const e of stored) {
    const k = String(e.alert_id);
    const listEv = byAlert.get(k) ?? [];
    const ev: HistoryEvent = { action: e.action, by: e.actor_name, at: e.at };
    if (e.channel && (CHANNEL_KINDS as readonly string[]).includes(e.channel)) ev.channel = e.channel as ChannelKind;
    if (e.via && e.action !== 'delivered') ev.via = e.via as ActionVia;
    listEv.push(ev);
    byAlert.set(k, listEv);
  }
  const sms = smsAvailable(ctx.config) ? await smsUsage(ctx, accountId, now) : null;
  return {
    channels: {
      telegram: { available: !!ctx.config.telegram.bot, bot: ctx.config.telegram.bot },
      email: acc?.email ?? null,
      // `misconfigured`: zmienne kanału w env są niepełne albo błędne (QA Q14): kanał jest wtedy niedostępny, a panel mówi dlaczego
      // `replies`: nadawca odbiera odpowiedź „1” / „2” (numer, nie nazwa alfanumeryczna) – panel tylko wtedy ją obiecuje (PR-12)
      sms: { available: !!sms, misconfigured: !!ctx.config.channelIssues.sms, used: sms?.used ?? 0, limit: sms?.limit ?? 0, exhausted: !!sms && sms.used >= sms.limit, resetsAt: sms?.resetsAt ?? null, replies: !!sms && smsRepliesWork(ctx.config) },
      // `phones`: telefony z aplikacją, które dostają alarmy (kanał push właściciela działa też bez Web Push na serwerze)
      push: {
        available: pushCanSend(ctx.config), misconfigured: !!ctx.config.channelIssues.push, publicKey: pushCanSend(ctx.config) ? ctx.config.push.publicKey : null,
        devices: await countPushDevices(ctx, accountId), phones: await countAlarmPhones(ctx.db, accountId, now),
      },
    },
    recipients,
    // telefony z aplikacją mogą zmieniać reguły i godziny ciszy (przełącznik w panelu, PUT /v1/me/alerts/app-edit)
    appEdit: acc?.app_alerts_edit ?? true,
    // SMS zapasowy: ile minut SMS czeka na potwierdzenie odbioru przez telefon z aplikacją (0 = od razu)
    smsFallbackMin: acc?.sms_fallback_min ?? 0,
    items: await Promise.all(list.map((p) => personView(ctx, p))),
    history: history.map((h) => ({
      id: String(h.id), subscriptionId: list.find((p) => p.instance_id === h.instance_id)!.sub_id, subdomain: h.subdomain, rule: h.rule, ofRule: h.of_rule ?? null, at: h.at, value: h.value,
      status: h.status, delivered: h.delivered, ackedAt: h.acked_at, ackedBy: h.acked_by, undoneAt: h.undone_at, undoneBy: h.undone_by, telegram: h.telegram, email: h.email, sms: h.sms, push: h.push,
      events: eventsFor(h, byAlert.get(String(h.id)), acc?.email ?? null),
      deliveries: deliveries.filter((d) => String(d.alert_id) === String(h.id)).map((d) => ({ recipientId: d.recipient_id, recipient: d.recipient_name, channel: d.kind, status: d.status, error: d.error, at: d.at, updatedAt: d.updated_at, dueAt: d.due_at })),
    })),
  };
}

/**
 * Zmiana alarmów z aplikacji (polecenie właściciela 10.10.2026): przełącznik w panelu, czy telefony z aplikacją mogą zmieniać reguły, progi i godziny ciszy
 * (PUT /v1/me/alerts z sesji telefonu). Domyślnie tak; wyłączony np. gdy aplikacja jest na telefonie dziecka. Akcje na alarmie (Zajmuję się, Wycisz)
 * i alarm testowy działają zawsze. Przełącza go tylko sesja przeglądarki (trasa w me.ts).
 */
export const appEditBody = z.object({ enabled: z.boolean() }).strict();
export async function setAppEdit(ctx: Ctx, accountId: string, b: z.infer<typeof appEditBody>) {
  await ctx.db.query('UPDATE accounts SET app_alerts_edit=$2 WHERE id=$1', [accountId, b.enabled]);
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'alerts.app_edit', entityType: 'account', entityId: accountId, meta: { enabled: b.enabled } });
  return { appEdit: b.enabled };
}
/**
 * SMS zapasowy (B11, migracja 073; właściciel 11.10.2026: „po ilu minutach – w ustawieniach, w panelu WWW i w aplikacji”): ile minut SMS czeka na
 * potwierdzenie odbioru alarmu przez telefon z aplikacją; 0 = SMS od razu, jak przed zmianą. Ustawienie konta (cała rodzina), domyślnie 3 min.
 */
export const SMS_FALLBACK_CHOICES = [0, 2, 3, 5, 10, 15] as const;
export const smsFallbackBody = z.object({ minutes: z.number().int().refine((v) => (SMS_FALLBACK_CHOICES as readonly number[]).includes(v), { message: SMS_FALLBACK_CHOICES.join(', ') }) }).strict();
export async function smsFallbackMinOf(q: Queryable, accountId: string): Promise<number> {
  const r = (await q.query('SELECT sms_fallback_min FROM accounts WHERE id=$1', [accountId])).rows[0] as { sms_fallback_min: number } | undefined;
  return r?.sms_fallback_min ?? 0;
}
/** PUT /v1/me/alerts/sms-fallback – panel i aplikacja (z telefonu tylko przy dozwolonej zmianie alarmów, jak PUT /v1/me/alerts) */
export async function setSmsFallback(ctx: Ctx, accountId: string, b: z.infer<typeof smsFallbackBody>) {
  await ctx.db.query('UPDATE accounts SET sms_fallback_min=$2 WHERE id=$1', [accountId, b.minutes]);
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'alerts.sms_fallback', entityType: 'account', entityId: accountId, meta: { minutes: b.minutes } });
  return { smsFallbackMin: b.minutes };
}

/** PUT /v1/me/alerts z sesji telefonu: 403 `app_edit_disabled`, gdy panel zablokował zmiany alarmów z aplikacji */
export async function assertAppEdit(ctx: Ctx, accountId: string) {
  const r = (await ctx.db.query('SELECT app_alerts_edit FROM accounts WHERE id=$1', [accountId])).rows[0] as { app_alerts_edit: boolean } | undefined;
  if (r && !r.app_alerts_edit) throw new ProblemError(403, 'app_edit_disabled', 'Changing alarms from the app is turned off in the web panel');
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
    const before = mergeRules((await ctx.db.query('SELECT * FROM alert_rules WHERE instance_id=$1 AND rule=$2', [p.instance_id, r.rule])).rows as RuleRow[]).find((x) => x.rule === r.rule)!;
    const saved = (await ctx.db.query(
      `INSERT INTO alert_rules(instance_id, rule, enabled, threshold, telegram, email, sms, push, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (instance_id, rule) DO UPDATE SET enabled=EXCLUDED.enabled, threshold=COALESCE(EXCLUDED.threshold, alert_rules.threshold),
         telegram=EXCLUDED.telegram, email=EXCLUDED.email, sms=COALESCE(EXCLUDED.sms, alert_rules.sms), push=COALESCE(EXCLUDED.push, alert_rules.push), updated_at=EXCLUDED.updated_at
       RETURNING *`,
      [p.instance_id, r.rule, r.enabled, r.threshold ?? null, r.telegram, r.email, r.sms ?? null, r.push ?? null, now],
    )).rows as RuleRow[];
    const after = mergeRules(saved).find((x) => x.rule === r.rule)!;
    // wyłączona reguła albo nowy próg (po domyślnych i granicach): trwający epizod się kończy (nowy warunek zacznie od zera). Sama zmiana
    // kanałów go nie rusza – „Zajmuję się” i rytm ponowień zostają, rodzina nie dostaje alarmu od nowa (AUD-066)
    if (!after.enabled || after.threshold !== before.threshold) await ctx.db.query('DELETE FROM alert_state WHERE instance_id=$1 AND rule=$2', [p.instance_id, r.rule]);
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

/**
 * POST /v1/me/alerts/telegram/link – jednorazowy link do bota (ważny 1 h). Otwarcie go dodaje czat jako kanał Telegram: nowego odbiorcy
 * (bez `recipientId`) albo istniejącego (`recipientId` – osoba, która ma już SMS / e-mail, dostaje też Telegram).
 */
export async function createTelegramLink(ctx: Ctx, accountId: string, recipientId?: string) {
  const bot = ctx.config.telegram.bot;
  if (!bot) throw new ProblemError(503, 'telegram_unavailable', 'Telegram notifications are not configured on this server');
  const now = ctx.clock.now();
  if (recipientId) await recipientOf(ctx, accountId, recipientId);
  const code = randomBytes(12).toString('base64url');
  const expiresAt = new Date(now.getTime() + LINK_TTL_MS);
  await ctx.db.query('DELETE FROM telegram_link_codes WHERE account_id=$1 AND (expires_at < $2 OR used_at IS NOT NULL)', [accountId, now]);
  await ctx.db.query('INSERT INTO telegram_link_codes(code, account_id, expires_at, recipient_id) VALUES ($1,$2,$3,$4)', [code, accountId, expiresAt, recipientId ?? null]);
  return { url: `https://t.me/${bot}?start=${code}`, expiresAt };
}

async function recipientOf(ctx: Ctx, accountId: string, id: string): Promise<RecipientRow> {
  const r = (await ctx.db.query('SELECT * FROM alert_recipients WHERE id=$1 AND account_id=$2', [id, accountId])).rows[0] as RecipientRow | undefined;
  if (!r) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
  return r;
}

async function recipientView(ctx: Ctx, accountId: string, id: string) {
  const v = (await loadRecipients(ctx.db, accountId, ctx.clock.now())).find((r) => r.id === id);
  if (!v) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
  return v;
}

/** PATCH /v1/me/alerts/recipients/:id – wycisz / nazwij odbiorcę, ustaw jego język i jednostkę (null = jak konto / osoba) */
export async function updateRecipient(ctx: Ctx, accountId: string, id: string, b: z.infer<typeof recipientPatch>) {
  const r = await ctx.db.query(
    `UPDATE alert_recipients SET enabled=COALESCE($3, enabled), name=COALESCE($4, name),
            locale = CASE WHEN $5::boolean THEN $6 ELSE locale END, units = CASE WHEN $7::boolean THEN $8 ELSE units END
      WHERE id=$1 AND account_id=$2`,
    [id, accountId, b.enabled ?? null, b.name ?? null, b.locale !== undefined, b.locale ?? null, b.units !== undefined, b.units ?? null],
  );
  if (!r.rowCount) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
  // „Odcisz” daje kanałom po błędzie trwałym (bot zablokowany, zły numer, wygasły push) kolejną szansę – jak dotąd, gdy odciszony odbiorca
  // dostawał znów próby wysyłki; bez tego odbiorca wyglądałby na włączonego, a jego jedyny kanał dalej by milczał
  if (b.enabled === true) await ctx.db.query('UPDATE alert_channels SET enabled=true, failed_at=NULL WHERE recipient_id=$1 AND failed_at IS NOT NULL', [id]);
  return recipientView(ctx, accountId, id);
}

/**
 * DELETE /v1/me/alerts/recipients/:id (kanały znikają kaskadowo; dyżury tej osoby wracają do „wszyscy”). Odbiorca-właściciel to urządzenia
 * push konta, więc jego usunięcie wyrejestrowuje też je (inaczej panel mówiłby „push włączony”, a alarm nie miałby dokąd pójść).
 */
export async function deleteRecipient(ctx: Ctx, accountId: string, id: string) {
  await withTx(ctx.db, async (tx) => {
    await releaseDuty(tx, 'SELECT id FROM alert_recipients WHERE id=$1 AND account_id=$2', [id, accountId]);
    const r = await tx.query('DELETE FROM alert_recipients WHERE id=$1 AND account_id=$2 RETURNING is_owner', [id, accountId]);
    if (!r.rowCount) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
    if (r.rows[0]!.is_owner) await tx.query('DELETE FROM push_subscriptions WHERE account_id=$1', [accountId]);
  });
}

/**
 * Osoba na dyżurze znika (panel, /stop) w trakcie epizodu, który szedł tylko do niej: klucz obcy zeruje routed_to i only_recipient (045), więc
 * eskalacja nie ma już czego sprawdzać, a reszta rodziny czekałaby na ponowienie (niski 30 min, wysoki 120 min). Epizod bez „Zajmuję się”
 * i bez eskalacji wraca do kolejki od razu – następny tick wysyła go do wszystkich (AUD-005). Wołać PRZED usunięciem odbiorców `recipients`.
 */
async function releaseDuty(q: Queryable, recipients: string, params: unknown[]): Promise<void> {
  await q.query(
    `UPDATE alert_state SET last_queued_at=NULL, last_sent_at=NULL WHERE routed_to IN (${recipients}) AND escalated_at IS NULL AND acked_by IS NULL`,
    params,
  );
}

const MAX_RECIPIENTS = 20;
const MAX_CHANNELS = 6;

/**
 * POST /v1/me/alerts/recipients – nowa osoba (opcjonalnie od razu z kanałem SMS albo e-mail). Kanał e-mail / SMS dostaje alarmy dopiero po potwierdzeniu
 * (AUD-006): prośba (link albo kod) wychodzi od razu; adres potwierdzonego konta jest potwierdzony bez prośby.
 */
export async function addRecipient(ctx: Ctx, accountId: string, b: z.infer<typeof recipientBody>) {
  const now = ctx.clock.now();
  const n = (await ctx.db.query('SELECT count(*)::int AS n FROM alert_recipients WHERE account_id=$1', [accountId])).rows[0]!.n as number;
  if (n >= MAX_RECIPIENTS) throw new ProblemError(409, 'recipient_limit_reached', `At most ${MAX_RECIPIENTS} recipients per account`);
  const address = b.channel ? normalizeAddress(b.channel.kind, b.channel.address) : null;
  const made = await withTx(ctx.db, async (tx) => {
    const r = (await tx.query(
      `INSERT INTO alert_recipients(account_id, chat_id, name, enabled, created_at, locale, units) VALUES ($1, NULL, $2, true, ${nextCreatedAt('$3', '$1')}, $4, $5) RETURNING id`,
      [accountId, b.name, now, b.locale ?? null, b.units ?? null],
    )).rows[0] as { id: string };
    const channelId = b.channel && address ? await insertChannel(tx, r.id, b.channel.kind, address, 10, now) : null;
    return { id: r.id, channelId };
  });
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'alerts.recipient_added', entityType: 'account', entityId: accountId, meta: { channel: b.channel?.kind ?? null } });
  if (made.channelId) await requestNewChannelVerification(ctx, made.channelId);
  return recipientView(ctx, accountId, made.id);
}

/** zapis kanału (nowy albo ponownie dodany: włączony, bez błędu trwałego); potwierdzenie adresu zostaje, jakie było. Zwraca id kanału. */
async function insertChannel(q: Queryable, recipientId: string, kind: ChannelKind, address: string, priority: number, now: Date, extra: { label?: string | null; verified?: boolean } = {}): Promise<string> {
  return ((await q.query(
    `INSERT INTO alert_channels(recipient_id, kind, address, label, priority, enabled, verified_at, created_at)
     VALUES ($1,$2,$3,$4,$5,true,$6,$7)
     ON CONFLICT (recipient_id, kind, address) DO UPDATE SET enabled=true, failed_at=NULL, label=COALESCE(EXCLUDED.label, alert_channels.label)
     RETURNING id`,
    [recipientId, kind, address, extra.label ?? null, priority, extra.verified ? now : null, now],
  )).rows[0] as { id: string }).id;
}

/** POST /v1/me/alerts/recipients/:id/channels – SMS albo e-mail dla istniejącej osoby (Telegram linkiem, push z urządzenia); alarmy po potwierdzeniu adresu (AUD-006) */
export async function addChannel(ctx: Ctx, accountId: string, recipientId: string, b: z.infer<typeof channelBody>) {
  const now = ctx.clock.now();
  await recipientOf(ctx, accountId, recipientId);
  const address = normalizeAddress(b.kind, b.address);
  const n = (await ctx.db.query('SELECT count(*)::int AS n FROM alert_channels WHERE recipient_id=$1', [recipientId])).rows[0]!.n as number;
  if (n >= MAX_CHANNELS) throw new ProblemError(409, 'channel_limit_reached', `At most ${MAX_CHANNELS} channels per recipient`);
  const channelId = await insertChannel(ctx.db, recipientId, b.kind, address, b.priority ?? 10, now);
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'alerts.channel_added', entityType: 'account', entityId: accountId, meta: { channel: b.kind } });
  await requestNewChannelVerification(ctx, channelId);
  return recipientView(ctx, accountId, recipientId);
}

/**
 * PATCH /v1/me/alerts/recipients/:id/channels/:channelId – włącz / wyłącz, priorytet (włączenie czyści błąd trwały). Włączenie kanału sprzed migracji 056, któremu minął
 * okres przejściowy, nie przywraca alarmów: kanał czeka na potwierdzenie jak nowy (AUD-006), a pętla utrzymania nie wyłącza go drugi raz.
 */
export async function updateChannel(ctx: Ctx, accountId: string, recipientId: string, channelId: string, b: z.infer<typeof channelPatch>) {
  await recipientOf(ctx, accountId, recipientId);
  const r = await ctx.db.query(
    `UPDATE alert_channels SET enabled=COALESCE($3, enabled), priority=COALESCE($4, priority), failed_at = CASE WHEN $3::boolean IS TRUE THEN NULL ELSE failed_at END,
            verify_grace = CASE WHEN $3::boolean IS TRUE AND verify_grace AND verify_deadline <= $5 THEN false ELSE verify_grace END
      WHERE id=$1 AND recipient_id=$2`,
    [channelId, recipientId, b.enabled ?? null, b.priority ?? null, ctx.clock.now()],
  );
  if (!r.rowCount) throw new ProblemError(404, 'channel_not_found', 'No such channel');
  return recipientView(ctx, accountId, recipientId);
}

/**
 * DELETE /v1/me/alerts/recipients/:id/channels/:channelId. Kanał push właściciela to jego urządzenia (push_subscriptions), więc jego
 * usunięcie wyrejestrowuje też wszystkie urządzenia konta (inaczej panel i przeglądarki twierdziłyby, że push działa, a alarm nie dojdzie).
 * Kanał push innego odbiorcy to jego telefony opiekuna (B8): zostają sparowane (cukier, dyżury), ale z wyłączonymi alarmami – aplikacja to pokazuje,
 * a ponowne włączenie alarmów w niej zakłada kanał od nowa. Przeglądarek właściciela nie rusza.
 */
export async function deleteChannel(ctx: Ctx, accountId: string, recipientId: string, channelId: string) {
  await recipientOf(ctx, accountId, recipientId);
  await withTx(ctx.db, async (tx) => {
    const r = await tx.query(
      'DELETE FROM alert_channels c USING alert_recipients r WHERE c.id=$1 AND c.recipient_id=$2 AND r.id = c.recipient_id RETURNING c.kind, c.address, r.is_owner',
      [channelId, recipientId],
    );
    if (!r.rowCount) throw new ProblemError(404, 'channel_not_found', 'No such channel');
    const { kind, address, is_owner } = r.rows[0] as { kind: ChannelKind; address: string; is_owner: boolean };
    if (kind === 'push' && is_owner) await tx.query('DELETE FROM push_subscriptions WHERE account_id=$1', [accountId]);
    if (kind === 'push' && !is_owner) await tx.query(`UPDATE app_devices SET alarms_enabled=false WHERE recipient_id=$1 AND role='caregiver'`, [recipientId]);
    // `alert_recipients.chat_id` zostaje na odbiorcy dla zgodności ze starymi zapytaniami, a syncLegacyChats odtwarza z niego kanał Telegram przy następnej wysyłce:
    // usunięty w panelu kanał wracałby, a były członek rodziny dostawałby alarmy dalej (QA Q2). Zerujemy go tak samo jak /stop.
    if (kind === 'telegram') await tx.query('UPDATE alert_recipients SET chat_id=NULL WHERE id=$1 AND chat_id=$2', [recipientId, address]);
  });
}

/**
 * POST /v1/me/alerts/test – test do wszystkich kanałów osoby (niepotwierdzone e-maile i SMS-y pominięte, AUD-006), wysłany od razu (nie czeka na tick); raz na minutę
 * na osobę i najwyżej ALERT_TEST_DAILY_LIMIT na dobę na konto (429 `test_daily_limit`). Sprawdzenie i zapis pod blokadą konta: równoległe żądania nie przejdą razem.
 */
/**
 * POST /v1/me/alerts/test – alarm testowy na wszystkie kanały osoby; `pushOnly` (POST /v1/app/device/test-alarm, „Wyślij alarm testowy” w aplikacji) – tylko push,
 * bez Telegrama, SMS-a i e-maili rodziny, a z `onlyRecipient` tylko do urządzeń tego odbiorcy (telefon właściciela: jego telefony i przeglądarki; telefon
 * opiekuna: telefony tego opiekuna – test z babcinego telefonu nie dzwoni u rodziców). Te same limity (raz na minutę na osobę, `testsPerDay` na konto).
 */
export async function sendTest(ctx: Ctx, accountId: string, subscriptionId: string | undefined, opts: { pushOnly?: boolean; onlyRecipient?: string } = {}) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const all = !opts.pushOnly;
  const now = ctx.clock.now();
  const r = await withTx(ctx.db, async (tx) => {
    await tx.query('SELECT 1 FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    const recent = (await tx.query(`SELECT 1 FROM alert_log WHERE instance_id=$1 AND rule='test' AND at > $2 LIMIT 1`, [p.instance_id, new Date(now.getTime() - TEST_GAP_MS)])).rowCount;
    if (recent) throw new ProblemError(429, 'test_throttled', 'A test was sent a moment ago – try again in a minute', { retryAfterSeconds: 60 });
    const day = (await tx.query(
      `SELECT count(*)::int AS n, min(l.at) AS first FROM alert_log l JOIN instances i ON i.id = l.instance_id WHERE i.account_id=$1 AND l.rule='test' AND l.at > $2`,
      [accountId, new Date(now.getTime() - DAY)],
    )).rows[0] as { n: number; first: Date | null };
    if (day.n >= ctx.config.alertLimits.testsPerDay) {
      const wait = day.first ? new Date(day.first).getTime() + DAY - now.getTime() : DAY;
      throw new ProblemError(429, 'test_daily_limit', `At most ${ctx.config.alertLimits.testsPerDay} tests a day`, { retryAfterSeconds: Math.max(1, Math.ceil(wait / 1000)) });
    }
    return (await tx.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, sms, push, status, only_recipient)
       VALUES ($1,'test',$2,NULL,$3,$3,$3,true,'queued',(SELECT id FROM alert_recipients WHERE id = $4::uuid))
       RETURNING id`,
      [p.instance_id, now, all, opts.onlyRecipient ?? null],
    )).rows[0] as { id: string };
  });
  // Wysyła orchestrator: tylko on ma bota, Twilio i klucz VAPID (runtime.ts). Proces bez żadnego nadawcy (API) zostawia test w kolejce do najbliższego
  // ticku – inaczej zamknąłby wiersz samym e-mailem właściciela, a test z panelu nigdy nie sprawdziłby Telegrama, SMS-a ani push-a. Proces z nadawcami
  // (testy, tryb jednoprocesowy) wysyła od razu.
  if (canSendHere(ctx)) await deliverTestNow(ctx, String(r.id));
  return { id: String(r.id), queued: true };
}

// ------------------------------------------------------------------------------------------------ orchestrator

interface InstRow {
  account_id: string; instance_id: string; subdomain: string; settings: Record<string, any> | null; account_tz: string | null; data: GlucoseSnapshot | null; sensor_life: number | null;
  /** osoba ma teraz ekran Dyżurów / Powiadomień (`screenSql`) */
  shifts_on: boolean; quiet_on: boolean;
}
/**
 * Warunek „subskrypcja instancji `i` ma ekran planu `key` w chwili $1”. Dyżury działają tylko dla osoby z ekranem Dyżurów, a godziny ciszy tylko z ekranem
 * Powiadomień, który je ustawia: bez ekranu alarm idzie od razu do wszystkich i także w nocy, bo nic ukrytego przed rodziną nie może go wyciszać (decyzja
 * właściciela 9.10.2026). Jak tryby (`screen_modes`, mode-rules.ts) – czytany co tick w zapytaniu instancji, bez osobnego zapytania na osobę ani na alarm.
 */
const screenSql = (key: 'screen_shifts' | 'screen_alerts') =>
  `EXISTS (SELECT 1 FROM subscription_entitlements e WHERE e.subscription_id = i.subscription_id AND e.feature_key = '${key}' AND (e.valid_until IS NULL OR e.valid_until > $1))`;
interface StateRow { rule: AlertRule; since: Date; last_sent_at: Date | null; last_queued_at: Date | null; snooze_until: Date | null; acked_by: string | null; acked_at: Date | null; key: string | null; routed_to: string | null; escalated_at: Date | null }
/** reguły, które przy dyżurach (domyślnie) od razu idą do wszystkich */
const URGENT = new Set<AlertRule>(['urgent_low', 'no_data']);

/** „brak danych” w pierwszej dobie epizodu: SMS najwyżej co tyle (decyzja właściciela 8.10.2026, PR-12); Telegram, push i e-mail dalej co repeatMin (60 min) */
const NO_DATA_SMS_FIRST_DAY_MS = 3 * 60 * MIN;

/**
 * Ponowienie „brak danych” niesie SMS najwyżej co NO_DATA_SMS_FIRST_DAY_MS w pierwszej dobie epizodu, a potem najwyżej raz na dobę
 * (decyzje właściciela 6.10 i 8.10.2026). Długa awaria sensora ponawia się co godzinę (repeatMin 60) także w nocy, aż ktoś kliknie
 * „Zajmuję się”, a co godzinę SMS wyczerpywał miesięczny limit planu przed późniejszym „bardzo niskim cukrem”. Telegram, push i e-mail
 * dalej co repeatMin; pierwszy alarm epizodu i eskalacja dyżuru bez zmian (zawsze z SMS-em, jeśli reguła go ma).
 *
 * Odstęp liczony od ostatniego wiersza tego epizodu, z którego SMS faktycznie wyszedł: doręczenie `sms` ze statusem `sent`,
 * `delivered` albo `confirmed`. Nie liczą się `skipped` (limit planu, brak nadawcy – nic nie wyszło i nic nie kosztowało) ani
 * `failed` (także „undelivered” ze statusu Twilio): przy awarii bramki albo numeru następne ponowienie znowu próbuje SMS, żeby
 * rodzina, która ma tylko SMS, dostała go choć raz w odstępie.
 */
async function noDataSmsDue(ctx: Ctx, instanceId: string, since: Date, nowMs: number): Promise<boolean> {
  const gap = nowMs - new Date(since).getTime() < DAY ? NO_DATA_SMS_FIRST_DAY_MS : DAY;
  const last = (await ctx.db.query(
    `SELECT max(l.at) AS at FROM alert_log l
      WHERE l.instance_id=$1 AND l.rule='no_data' AND l.at >= $2
        AND EXISTS (SELECT 1 FROM alert_deliveries d WHERE d.alert_id = l.id AND d.kind = 'sms' AND d.status IN ('sent','delivered','confirmed'))`,
    [instanceId, since],
  )).rows[0]?.at as Date | null | undefined;
  return !last || nowMs - new Date(last).getTime() >= gap;
}

/**
 * Osoba na dyżurze (shifts.ts), do której idzie alarm tej reguły, albo null = do wszystkich: dyżury wyłączone, nieobsadzone albo „pilne do wszystkich”, reguła bez
 * kanału odbiorców (sam e-mail) albo osoba nie ma pilnego kanału dla tej reguły: Telegram, SMS lub push włączony w regule i dostępny na serwerze. E-mail nie jest kanałem
 * pilnym (skrzynki nikt nie musi czytać na bieżąco), więc dyżurny tylko z e-mailem nie przejmuje alarmu: czekanie na eskalację tylko opóźniłoby resztę rodziny (QA Q8 i R2).
 */
async function dutyFor(ctx: Ctx, accountId: string, route: Awaited<ReturnType<typeof alertRouting>> | undefined, rule: { rule: AlertRule; telegram: boolean; email: boolean; sms: boolean; push: boolean }, now: Date): Promise<string | null> {
  if (!route?.recipientId || (route.urgentAll && URGENT.has(rule.rule)) || !toRecipients(rule)) return null;
  // niepotwierdzony numer nie jest kanałem (AUD-006): dyżurny tylko z nim nie przejmuje alarmu; urządzenie push bez nadawcy tutaj (przeglądarka bez
  // Web Push na serwerze) też nie
  return (await targetsOf(ctx.db, accountId, route.recipientId, kindsFor(ctx, { ...rule, email: false }), now)).some((t) => pushReachable(ctx, t)) ? route.recipientId : null;
}

/**
 * Ślad decyzji silnika (AUD-032): dlaczego alarm epizodu nie wyszedł w tym ticku – logowane przy ZMIANIE powodu per (instancja, reguła), nie co tick.
 * `hold` = brak świeżych danych albo strefa histerezy, `quiet` = godziny ciszy, `snoozed` = drzemka, `acked` = „Zajmuję się”, `no_channel` = reguła bez
 * kanału, `previous_queued` = poprzedni alarm epizodu jeszcze się wysyła. Bez wartości glikemii.
 */
type HeldReason = 'hold' | 'quiet' | 'snoozed' | 'acked' | 'no_channel' | 'previous_queued';
const heldReasons = new Map<string, HeldReason>();
function heldBack(ctx: Ctx, tick: string | undefined, instanceId: string, rule: AlertRule, reason: HeldReason): void {
  const key = `${instanceId}:${rule}`;
  if (heldReasons.get(key) === reason) return;
  heldReasons.set(key, reason);
  ctx.log.info({ tick, instance_id: instanceId, rule, reason }, 'alerts: alarm held back');
}
const forgetHeld = (instanceId: string, rule: AlertRule) => heldReasons.delete(`${instanceId}:${rule}`);

/** kiedy ostatnio zalogowano odczyty z przyszłości danej instancji (log najwyżej raz na FUTURE_WARN_EVERY_MS) */
const futureWarnedAt = new Map<string, number>();
function warnFutureReadings(ctx: Ctx, instanceId: string, count: number, nowMs: number): void {
  const last = futureWarnedAt.get(instanceId);
  if (last !== undefined && Math.abs(nowMs - last) < FUTURE_WARN_EVERY_MS) return;
  futureWarnedAt.set(instanceId, nowMs);
  ctx.log.warn({ instance_id: instanceId, future_readings: count }, 'alerts: readings dated in the future ignored');
}

/**
 * Scheduler: reguły każdej działającej instancji → epizody → wiersze `queued` w alert_log. `errors` = instancje (i kroki), których ocena się
 * nie udała w tym ticku – pozostałe są ocenione mimo to (AUD-014).
 */
export async function evaluateAlerts(ctx: Ctx, opts: { tickId?: string } = {}): Promise<{ queued: number; errors: string[] }> {
  const now = ctx.clock.now();
  const nowMs = now.getTime();
  const errors: string[] = [];
  // tryby, które przestały obowiązywać (koniec czasu, utrata funkcji): porządek w historii; silnik i tak ich nie stosuje (loadActiveMode), więc błąd nie zatrzymuje oceny
  try {
    await closeStaleActivations(ctx.db, now);
  } catch (e) {
    errors.push(`modes: ${(e as Error).message}`);
    ctx.log.warn({ err: (e as Error).message }, 'alerts: closing stale modes failed');
  }
  const rows = (await ctx.db.query(
    `SELECT i.account_id, i.id AS instance_id, i.subdomain, i.settings, a.timezone AS account_tz, g.data,
            (SELECT life_days FROM instance_supplies s WHERE s.instance_id = i.id AND s.item = 'sensor') AS sensor_life,
            ${screenSql('screen_shifts')} AS shifts_on, ${screenSql('screen_alerts')} AS quiet_on
       FROM instances i JOIN accounts a ON a.id = i.account_id JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE i.status = 'running' AND g.fetched_at IS NOT NULL`,
    [now],
  )).rows as InstRow[];
  let queued = 0;
  const routes = new Map<string, Awaited<ReturnType<typeof alertRouting>>>();
  for (const r of rows) {
    let at: AlertRule | null = null;
    try {
      // osoba bez ekranu Dyżurów: bez grafiku (route null) – alarm od razu do wszystkich, a epizod u dyżurnego eskaluje w tym ticku, jak po wyłączeniu dyżurów
      if (r.shifts_on && !routes.has(r.account_id)) routes.set(r.account_id, await alertRouting(ctx, r.account_id, nowMs));
      const route = r.shifts_on ? routes.get(r.account_id)! : null;
      // JEDNO miejsce, w którym ustawienia osoby łączą się z trybem: tylko progi low i high (services/mode-rules.ts), reszta bez zmian
      const mode = await loadActiveMode(ctx.db, r.instance_id, now);
      const rules = applyModeToRules(mergeRules((await ctx.db.query('SELECT * FROM alert_rules WHERE instance_id=$1', [r.instance_id])).rows as RuleRow[]), mode);
      /** migawka trybu do wiersza alarmu: nazwa i koniec do treści, drzemka (tylko low i high) do przycisku */
      const snap = (rule: AlertRule) => [mode?.name ?? null, mode?.endsAt ?? null, mode && MODE_TUNABLE_RULES.includes(rule) ? mode.snoozeMin : null] as const;
      const quiet = quietOf((await ctx.db.query('SELECT * FROM alert_settings WHERE instance_id=$1', [r.instance_id])).rows[0] as SettingsRow | undefined);
      const states = (await ctx.db.query('SELECT * FROM alert_state WHERE instance_id=$1', [r.instance_id])).rows as StateRow[];
      const lc = localClock(tzOf(r.settings, r.account_tz))(nowMs);
      // godziny ciszy tylko z ekranem Powiadomień osoby: bez niego żaden alarm nie czeka do rana, także przy domyślnych 22–07
      const quietNow = r.quiet_on && inQuiet(quiet, lc.hour * 60 + lc.minute);
      const snapshot = r.data?.readings ?? [];
      // odczyty z przyszłości nie liczą się do alarmów (zostają w migawce); ślad w logu bez wartości, najwyżej raz na godzinę na instancję
      const readings = pastReadings(snapshot, nowMs);
      if (readings.length < snapshot.length) warnFutureReadings(ctx, r.instance_id, snapshot.length - readings.length, nowMs);
      // pusta migawka (np. doba bez odczytów): ostatni odczyt z archiwum, żeby „brak danych” trwał dalej (zapytanie tylko w tym przypadku, po kluczu głównym);
      // z archiwum też bez odczytów z przyszłości (archiveReadings zapisuje je jak każdy inny)
      const lastReadingAt = readings.length ? null : (((await ctx.db.query('SELECT max(at) AS at FROM glucose_readings WHERE instance_id=$1 AND at <= $2', [r.instance_id, new Date(nowMs + FUTURE_TOLERANCE_MS)])).rows[0]?.at as Date | null | undefined)?.getTime() ?? null);
      const input: EvalInput = { readings, loop: r.data?.loop ?? null, device: r.data?.device ?? null, sensorLifeDays: r.sensor_life ?? 10, lastReadingAt };
      for (const rule of rules) {
        at = rule.rule;
        const st = states.find((s) => s.rule === rule.rule);
        if (!rule.enabled) {
          if (st) await ctx.db.query('DELETE FROM alert_state WHERE instance_id=$1 AND rule=$2', [r.instance_id, rule.rule]);
          continue;
        }
        const v = evaluateRule(rule.rule, rule.threshold, input, nowMs);
        if (v.state === 'off') {
          if (st) {
            await ctx.db.query('DELETE FROM alert_state WHERE instance_id=$1 AND rule=$2', [r.instance_id, rule.rule]);
            forgetHeld(r.instance_id, rule.rule);
            // alarm dotarł do rodziny → dostaje też „koniec alarmu” (inaczej nie wie, czy dalej trzeba działać)
            const resolved = !!st.last_sent_at && RESOLVES.has(rule.rule) && kindsFor(ctx, { rule: 'resolved', telegram: rule.telegram, email: false, sms: false, push: rule.push }).length > 0;
            ctx.log.info({ tick: opts.tickId, instance_id: r.instance_id, rule: rule.rule, resolved_sent: resolved }, 'alerts: episode ended');
            if (resolved) {
              // „koniec alarmu” tam, gdzie szedł alarm: do osoby na dyżurze (usuniętej w trakcie – do wszystkich), a po eskalacji do wszystkich; kanałami bezpłatnymi (Telegram, push), bez SMS i e-maila
              await ctx.db.query(
                `INSERT INTO alert_log(instance_id, rule, of_rule, at, value, telegram, email, sms, push, status, only_recipient) VALUES ($1,'resolved',$2,$3,$4,$5,false,false,$6,'queued',(SELECT id FROM alert_recipients WHERE id = $7::uuid))`,
                [r.instance_id, rule.rule, now, input.readings.at(-1)?.[1] ?? null, rule.telegram, rule.push, st.escalated_at ? null : st.routed_to],
              );
              // kopie alarmów tego epizodu w Telegramie: bez „Zajmuję się” i „Drzemki”, z godziną końca (AUD-065). Edytuje krok następstw po wysyłce,
              // nie ocena – wolny Telegram nie opóźnia ani oceny, ani „koniec alarmu”; wiersze powstają raz na epizod, więc ponowienia wysyłki ich nie dublują
              await ctx.db.query(
                `INSERT INTO alert_followups(alert_id, action, actor_name, notify, at)
                   SELECT id, 'resolved', '', false, $3 FROM alert_log WHERE instance_id=$1 AND rule=$2 AND at >= $4 AND telegram ORDER BY id`,
                [r.instance_id, rule.rule, now, st.since],
              );
              queued++;
            }
          }
          continue;
        }
        // dyżur: bez „Zajmuję się” po escalateMin (albo alarm do niej nie doszedł) – ten sam alarm do wszystkich
        if (st && st.routed_to && !st.escalated_at && !ackActive(rule.rule, st, nowMs) && !(st.snooze_until && new Date(st.snooze_until).getTime() > nowMs)) {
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
          // bez grafiku (dyżury wyłączone albo osoba straciła ekran Dyżurów) – od razu do wszystkich
          if (undelivered || noAnswer || (!route && lastRow)) {
            // „Zajmuję się” / drzemka mogą wejść między odczytem stanu a zapisem. Jedna transakcja: eskalacja
            // tylko gdy nikt nie zajmuje się alarmem (albo potwierdzenie wygasło) i drzemka nie trwa. Inaczej wiersz eskalacji nie powstaje.
            const value = v.state === 'on' ? v.value : lastRow?.value ?? null;
            const won = await withTx(ctx.db, async (tx) => {
              const upd = await tx.query(
                `UPDATE alert_state SET escalated_at=$3, last_queued_at=$3
                  WHERE instance_id=$1 AND rule=$2 AND escalated_at IS NULL AND (acked_by IS NULL OR acked_at IS NULL OR acked_at <= $4)
                    AND (snooze_until IS NULL OR snooze_until <= $3)
                  RETURNING instance_id`,
                [r.instance_id, rule.rule, now, new Date(nowMs - RULE_DEFS[rule.rule].ackMin * MIN)],
              );
              if (!upd.rowCount) return false;
              await tx.query(
                // `email` jak w regule: eskalacja „do wszystkich” obejmuje też e-maile odbiorców (nie-właścicieli); e-mail właściciela konta wyszedł z pierwszym alarmem i nie powtarza się (deliverOne)
                `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, sms, push, status, escalated, mode_name, mode_until, mode_snooze_min) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'queued',true,$9,$10,$11)`,
                [r.instance_id, rule.rule, now, value, rule.telegram, rule.email, rule.sms, rule.push, ...snap(rule.rule)],
              );
              return true;
            });
            if (won) {
              queued++;
              forgetHeld(r.instance_id, rule.rule);
              ctx.log.info({ tick: opts.tickId, instance_id: r.instance_id, rule: rule.rule, why: undelivered ? 'undelivered' : route ? 'no_answer' : 'no_route' }, 'alerts: escalated to everyone');
            }
            continue;
          }
        }
        if (v.state === 'hold') {
          if (st) heldBack(ctx, opts.tickId, r.instance_id, rule.rule, 'hold');
          continue;
        }
        const d = RULE_DEFS[rule.rule];
        const fresh = !st || (v.key !== undefined && st.key !== v.key);
        let routedTo: string | null = null;
        if (fresh) {
          routedTo = await dutyFor(ctx, r.account_id, route, rule, now);
          await ctx.db.query(
            `INSERT INTO alert_state(instance_id, rule, since, key, routed_to) VALUES ($1,$2,$3,$4,(SELECT id FROM alert_recipients WHERE id = $5::uuid))
             ON CONFLICT (instance_id, rule) DO UPDATE SET since=EXCLUDED.since, key=EXCLUDED.key, last_sent_at=NULL, last_queued_at=NULL, snooze_until=NULL, acked_by=NULL, acked_at=NULL,
               routed_to=EXCLUDED.routed_to, escalated_at=NULL`,
            [r.instance_id, rule.rule, now, v.key ?? null, routedTo],
          );
          forgetHeld(r.instance_id, rule.rule);
          ctx.log.info({ tick: opts.tickId, instance_id: r.instance_id, rule: rule.rule, on_call: routedTo !== null }, 'alerts: episode started');
        }
        // rytm ponowień od późniejszego z: zakolejkowania, dostarczenia (ponowiona wysyłka nie skraca przerwy do następnego alarmu)
        const lastQueued = fresh ? null : [st!.last_queued_at, st!.last_sent_at].reduce<Date | null>((m, x) => (x && (!m || new Date(x) > new Date(m)) ? x : m), null);
        const snoozed = !fresh && st!.snooze_until && new Date(st!.snooze_until).getTime() > nowMs;
        // „Zajmuję się” wstrzymuje ponowienia tylko przez ackMin; potem, gdy warunek trwa, rytm ponowień wraca (AUD-007)
        const acked = !fresh && ackActive(rule.rule, st!, nowMs);
        const due = !lastQueued || (d.repeatMin !== null && !acked && nowMs - new Date(lastQueued).getTime() >= d.repeatMin * MIN);
        const quietBlock = quietNow && !breaksQuiet(rule.rule, quiet);
        if (!due || snoozed || quietBlock || !toFamily(rule)) {
          // zwykły rytm ponowień (jeszcze nie pora) nie jest powodem do logu; reszta – raz przy zmianie
          const why: HeldReason | null = !toFamily(rule) ? 'no_channel' : snoozed ? 'snoozed' : acked ? 'acked' : !due ? null : 'quiet';
          if (why) heldBack(ctx, opts.tickId, r.instance_id, rule.rule, why);
          continue;
        }
        // poprzedni alarm tego epizodu jeszcze się ponawia – drugi tylko by go zdublował
        if (!fresh && (await ctx.db.query(`SELECT 1 FROM alert_log WHERE instance_id=$1 AND rule=$2 AND status='queued' AND at >= $3 LIMIT 1`, [r.instance_id, rule.rule, st!.since])).rowCount) {
          heldBack(ctx, opts.tickId, r.instance_id, rule.rule, 'previous_queued');
          continue;
        }
        // epizod zostaje przy osobie z dyżuru, w którym się zaczął (do eskalacji); nowy epizod – nowy routing. Osoba usunięta w trakcie
        // (routed_to wyzerowany kluczem obcym albo usunięta w tym ticku) = do wszystkich: INSERT bierze only_recipient tylko z istniejącego odbiorcy
        const only = fresh ? routedTo : (st!.escalated_at ? null : st!.routed_to);
        // ponowienie „brak danych”: SMS najwyżej co 3 h w pierwszej dobie, potem raz na dobę (noDataSmsDue); reszta kanałów bez zmian
        const sms = rule.sms && (fresh || rule.rule !== 'no_data' || (await noDataSmsDue(ctx, r.instance_id, st!.since, nowMs)));
        await ctx.db.query(
          `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, sms, push, status, only_recipient, mode_name, mode_until, mode_snooze_min) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'queued',(SELECT id FROM alert_recipients WHERE id = $9::uuid),$10,$11,$12)`,
          [r.instance_id, rule.rule, now, v.value, rule.telegram, rule.email, sms, rule.push, only, ...snap(rule.rule)],
        );
        await ctx.db.query('UPDATE alert_state SET last_queued_at=$3 WHERE instance_id=$1 AND rule=$2', [r.instance_id, rule.rule, now]);
        forgetHeld(r.instance_id, rule.rule);
        ctx.log.info({ tick: opts.tickId, instance_id: r.instance_id, rule: rule.rule, repeat: !fresh, to: only ? 'on_call' : 'everyone' }, 'alerts: alarm queued');
        queued++;
      }
    } catch (e) {
      // jedna instancja (jej dane, chwilowy błąd zapytania) nie zatrzymuje oceny pozostałych; następny tick spróbuje znowu (AUD-014)
      const msg = (e as Error).message;
      errors.push(`instance ${r.instance_id}${at ? ` ${at}` : ''}: ${msg}`);
      ctx.log.warn({ instance_id: r.instance_id, rule: at, err: msg }, 'alerts: instance evaluation failed');
    }
  }
  return { queued, errors };
}

/** ponowienia chwilowo nieudanej wysyłki: po 30 s, 1, 2 i 4 min (co najmniej co przebieg pętli) – potem status końcowy */
export const DELIVERY_ATTEMPTS = 5;
const RETRY_BASE_MS = 30_000;
/** dzierżawa zajętego wiersza: dłuższa niż wysyłka do wszystkich odbiorców (timeout Telegrama 10 s na wiadomość) */
const CLAIM_MS = 2 * MIN;
const FLUSH_BUDGET_MS = 30_000;
const FLUSH_MAX = 100;
/** push: jak długo usługa trzyma alarm dla urządzenia offline (po tym czasie i tak jest nieaktualny) */
const PUSH_TTL_SEC = 3600;

type TgOutcome = 'ok' | 'blocked' | 'failed';
/** wynik na kanale: `ok` / `failed` (ponowienie) / trwałe: `blocked` (Telegram), `gone` (push wygasł), `invalid` (numer), `skipped` (limit SMS, brak nadawcy) */
type ChOutcome = 'ok' | 'failed' | 'blocked' | 'gone' | 'invalid' | 'skipped' | 'deferred';
const FINAL_CH = new Set<ChOutcome>(['ok', 'blocked', 'gone', 'invalid', 'skipped', 'deferred']);
/**
 * `tg` = wynik per odbiorca na Telegramie (jak dotąd), `ch` = wynik per kanał (alert_channels.id), `kinds` = kanały, którymi odbiorca dostał
 * (do tekstu „Kamil · Telegram, SMS”), `messages` = oryginalna treść per message_id, `chats` = czat tej wiadomości (cofnięcie przywraca każdą kopię).
 * Wartość glukozy i tak jest w alert_log.value.
 */
interface Delivery { tg?: Record<string, TgOutcome>; ch?: Record<string, ChOutcome>; kinds?: Record<string, ChannelKind[]>; names?: string[]; /** e-mail konta: `skipped` = dzienny limit adresu (AUD-006) */ email?: 'ok' | 'skipped'; messages?: Record<string, string>; chats?: Record<string, string> }
interface ClaimedRow { id: string; instance_id: string; rule: AlertRule | 'test' | 'resolved'; of_rule: AlertRule | null; at: Date; value: number | null; telegram: boolean; email: boolean; sms: boolean; push: boolean; attempts: number; delivery: Delivery | null; acked_at: Date | null; only_recipient: string | null; escalated: boolean; mode_name: string | null; mode_until: Date | null; mode_snooze_min: number | null }
interface TargetRow {
  subdomain: string; settings: Record<string, any> | null; account_id: string; account_email: string; account_verified: boolean; locale: string; account_tz: string | null; data: GlucoseSnapshot | null; since: Date | null;
  /** ostatnie pobranie z Nightscouta padło (error_at > fetched_at) – „brak odczytów” w wariancie awarii serwisu (AUD-030) */
  fetch_failed: boolean;
}
type FlushOutcome = 'sent' | 'partial' | 'failed' | 'skipped' | 'retry';
const CLAIM_COLUMNS = 'id, instance_id, rule, of_rule, at, value, telegram, email, sms, push, attempts, delivery, acked_at, only_recipient, escalated, mode_name, mode_until, mode_snooze_min';

/** locale i jednostka ODBIORCY (babcia po polsku w mg/dL, tata w Niemczech po niemiecku w mmol/L); brak ustawienia = konto / osoba */
function forRecipient<T extends { locale: string; settings: Record<string, any> | null }>(x: T, rec: Pick<RecipientRow, 'locale' | 'units'> | null): T & { units: Units } {
  const own = unitsOf(x.settings);
  const units = rec?.units ?? own;
  // `unitsOf` czyta najpierw `instanceSettings.units` (zamówienie z sekcją „dostosuj”), a dopiero `settings.units`: jednostkę odbiorcy trzeba więc nadpisać w obu miejscach,
  // inaczej odbiorca z `units: 'mmol'` dostawał „52 mg/dL” przy instancji z ustawieniami w mg/dL (QA Q4)
  const settings = units === own
    ? x.settings
    : { ...(x.settings ?? {}), units, ...(x.settings?.instanceSettings ? { instanceSettings: { ...x.settings.instanceSettings, units } } : {}) };
  return { ...x, locale: rec?.locale ?? x.locale, settings, units };
}

/** Treść alarmu w Telegramie (HTML), łącznie z dopiskiem dyżuru – ta sama, którą wysyłamy i którą cofnięcie przywraca. */
async function telegramBody(ctx: Ctx, r: { rule: ClaimedRow['rule']; of_rule: AlertRule | null; value: number | null; only_recipient: string | null; escalated: boolean; instance_id: string; mode_name?: string | null; mode_until?: Date | null }, x: { subdomain: string; settings: Record<string, any> | null; account_id: string; locale: string; account_tz: string | null; data: GlucoseSnapshot | null; fetch_failed?: boolean | null }, now: Date): Promise<string> {
  const loc = alertLang(x.locale);
  const base = messageBase(x, r.value);
  let tgText = telegramAlert(r.rule, { ...base, now: now.getTime(), timeZone: tzOf(x.settings, x.account_tz), ofRule: r.of_rule, mode: r.mode_name ? { name: r.mode_name, until: r.mode_until ? new Date(r.mode_until) : null } : null });
  const isAlarm = r.rule !== 'test' && r.rule !== 'resolved';
  if (isAlarm && (r.only_recipient || r.escalated)) {
    const sh = await shiftNote(ctx, x.account_id, r.instance_id, r.rule);
    if (r.escalated) tgText = `${T(loc, `⏫ <i>Bez reakcji${sh?.routed_name ? ` od ${esc(sh.routed_name)}` : ''} – alarm idzie do wszystkich.</i>`, `⏫ <i>No answer${sh?.routed_name ? ` from ${esc(sh.routed_name)}` : ''} – the alarm goes to everyone.</i>`, `⏫ <i>Keine Reaktion${sh?.routed_name ? ` von ${esc(sh.routed_name)}` : ''} – der Alarm geht an alle.</i>`)}\n${tgText}`;
    else tgText = `${tgText}\n${T(loc, `🩺 <i>Masz dyżur. Bez „Zajmuję się” po ${sh?.escalate_min ?? 10} min alarm dostanie reszta rodziny.</i>`, `🩺 <i>You are on call. Without “On it” the rest of the family gets it after ${sh?.escalate_min ?? 10} min.</i>`, `🩺 <i>Du hast Bereitschaft. Ohne „Ich kümmere mich“ bekommt die restliche Familie den Alarm nach ${sh?.escalate_min ?? 10} Min.</i>`)}`;
  }
  return tgText;
}

async function shiftNote(ctx: Ctx, accountId: string, instanceId: string, rule: string) {
  return (await ctx.db.query(
    `SELECT s.escalate_min, (SELECT name FROM alert_recipients WHERE id = st.routed_to) AS routed_name
       FROM shift_settings s LEFT JOIN alert_state st ON st.instance_id = $2 AND st.rule = $3 WHERE s.account_id = $1`,
    [accountId, instanceId, rule],
  )).rows[0] as { escalate_min: number; routed_name: string | null } | undefined;
}

/**
 * SMS: krótko, bez wartości glikemii (treść nieszyfrowana, u operatora i na ekranie blokady) – osoba, rodzaj alarmu, jak odpowiedzieć.
 * `1` = Zajmuję się, `2` = Drzemka (odpowiedź trafia webhookiem Twilio do handleSmsInbound). `replies: false` – nadawca alfanumeryczny, który
 * odpowiedzi nie odbiera (smsSenderTakesReplies): bez instrukcji odpowiedzi, link do panelu zostaje.
 */
export function smsText(rule: AlertRule | 'test' | 'resolved', o: { person: string; value: number | null; locale: string; brand: string; ofRule?: AlertRule | null; onCall?: boolean; escalated?: boolean; link?: string | null; fetchFailed?: boolean; replies?: boolean }): string {
  const loc = alertLang(o.locale);
  const reply = o.replies === false ? '' : T(loc, 'Odpowiedz 1 = zajmuję się, 2 = drzemka.', 'Reply 1 = on it, 2 = snooze.', 'Antworte 1 = ich kümmere mich, 2 = schlummern.');
  const tail = [reply, o.link].filter(Boolean).join(' ');
  if (rule === 'test') return T(loc, `${o.brand} TEST: ${o.person} – niski cukier (przykład).`, `${o.brand} TEST: ${o.person} – low glucose (example).`, `${o.brand} TEST: ${o.person} – niedriger Zucker (Beispiel).`) + (reply ? ` ${reply}` : '');
  if (rule === 'resolved') return T(loc, `${o.brand}: ${o.person} – koniec alarmu: ${ruleLabel(o.ofRule ?? 'low', loc)}.`, `${o.brand}: ${o.person} – alarm over: ${ruleLabel(o.ofRule ?? 'low', loc)}.`, `${o.brand}: ${o.person} – Alarm vorbei: ${ruleLabel(o.ofRule ?? 'low', loc)}.`);
  const what = rule !== 'no_data' ? ruleLabel(rule, loc)
    : o.fetchFailed ? T(loc, `brak odczytów od ${o.value ?? 0} min – nie możemy pobrać danych z Nightscouta`, `no readings for ${o.value ?? 0} min – we can't fetch data from Nightscout`, `seit ${o.value ?? 0} Min. keine Messwerte – wir können keine Daten von Nightscout abrufen`)
      : T(loc, `brak odczytów od ${o.value ?? 0} min`, `no readings for ${o.value ?? 0} min`, `seit ${o.value ?? 0} Min. keine Messwerte`);
  const note = o.escalated ? T(loc, ' Bez reakcji dyżuru – alarm do wszystkich.', ' No answer from on-call – alarm to everyone.', ' Keine Reaktion der Bereitschaft – Alarm an alle.') : o.onCall ? T(loc, ' Masz dyżur.', ' You are on call.', ' Du hast Bereitschaft.') : '';
  return `${o.brand}: ${o.person} – ${what}.${note}${tail ? ` ${tail}` : ''}`;
}

/** payload Web Push (JSON): tytuł i treść jak w e-mailu (w jednostce i języku odbiorcy), przyciski akcji, token do /v1/alerts/act */
export function pushPayload(ctx: Ctx, r: { id: string | number; rule: ClaimedRow['rule']; of_rule: AlertRule | null; value: number | null; mode_snooze_min?: number | null; only_recipient?: string | null; escalated?: boolean }, base: ReturnType<typeof messageBase>, channelId: string, now: Date) {
  const loc = alertLang(base.locale);
  const hasButtons = r.rule === 'test' || (r.rule !== 'resolved' && RULE_DEFS[r.rule].buttons);
  const snz = r.mode_snooze_min ?? DEFAULT_SNOOZE_MIN;
  const msg = r.rule === 'resolved'
    ? { title: `✅ ${base.person} · ${T(loc, 'koniec alarmu', 'alarm over', 'Alarm vorbei')}: ${ruleLabel(r.of_rule ?? 'low', loc)}`, detail: base.last ? `${T(loc, 'Teraz', 'Now', 'Jetzt')} ${fmtG(base.last[1], base.units, loc)}` : '' }
    : alertMessage(r.rule, base);
  // test z telefonu idzie tylko do urządzeń tego odbiorcy (`only_recipient`), ale to nie dyżur
  const onCall = !!r.only_recipient && r.rule !== 'test';
  const body = [msg.detail, r.escalated ? T(loc, '⏫ Bez reakcji dyżuru – alarm idzie do wszystkich.', '⏫ No answer from on-call – the alarm goes to everyone.', '⏫ Keine Reaktion der Bereitschaft – der Alarm geht an alle.') : onCall ? T(loc, '🩺 Masz dyżur.', '🩺 You are on call.', '🩺 Du hast Bereitschaft.') : ''].filter(Boolean).join('\n');
  const panel = ctx.config.appUrl.replace(/\/$/, '');
  return {
    v: 1, kind: 'alert', id: String(r.id), rule: r.rule, tag: `alert-${r.id}`, title: msg.title, body, locale: loc, at: now.toISOString(),
    url: `${panel}/dashboard/today`,
    act: `${ctx.config.publicApiUrl}/v1/alerts/act`,
    token: actionToken(ctx.config.jwtSecret, r.id, channelId, now),
    actions: hasButtons ? [{ action: 'ack', title: ackLabel(loc, r.rule) }, { action: 'snooze', title: T(loc, `😴 Drzemka ${snz} min`, `😴 Snooze ${snz} min`, `😴 Schlummern ${snz} Min.`) }] : [],
    renotify: r.rule !== 'resolved',
  };
}

/** doręczenie na telefon z aplikacją w alert_deliveries.provider_ref (potwierdzenie odbioru szuka po nim razem z id alarmu) */
export const appDeliveryRef = (phoneId: string) => `app:${phoneId}`;

/**
 * Poziom alarmu na telefonie (kanały Androida): `critical` – bardzo niski cukier i brak danych (dzwoni jak budzik, pełny ekran), `alarm` – reszta reguł
 * z przyciskami i test, `reminder` – sensor i bateria (zwykłe powiadomienie), `update` – koniec alarmu, „X zajmuje się” i notki (cicho).
 */
export type AppAlarmLevel = 'critical' | 'alarm' | 'reminder' | 'update';
const appLevel = (rule: AlertRule | 'test' | 'resolved'): AppAlarmLevel =>
  rule === 'resolved' ? 'update' : rule === 'test' ? 'alarm' : URGENT.has(rule) ? 'critical' : RULE_DEFS[rule].buttons ? 'alarm' : 'reminder';
/** klucz epizodu na telefonie (tag powiadomienia): powtórzenia, eskalacja, „X zajmuje się” i koniec alarmu podmieniają to samo powiadomienie */
const appAlarmKey = (r: { id: string | number; instance_id: string; rule: AlertRule | 'test' | 'resolved'; of_rule: AlertRule | null }) =>
  r.rule === 'test' ? `test-${r.id}` : `a-${r.instance_id}-${r.rule === 'resolved' ? r.of_rule ?? 'low' : r.rule}`;

/**
 * Dane FCM alarmu dla telefonu z aplikacją (plan-mobile.md B6, decyzja właściciela 10.10.2026: aplikacja zastępuje SMS, więc treść niesie wartość cukru
 * jak Telegram i Web Push). Tytuł, treść, przyciski i token akcji jak w Web Push (`pushPayload`, język i jednostka odbiorcy); `act` i `receipt` – adresy dla
 * usługi telefonu (akcja z powiadomienia bez otwierania aplikacji, potwierdzenie odbioru), `dev` – telefon (do potwierdzenia). Wszystkie wartości to napisy (FCM).
 */
export function appAlarmData(ctx: Ctx, r: ClaimedRow, base: ReturnType<typeof messageBase>, channelId: string, phoneId: string, now: Date): Record<string, string> {
  const web = pushPayload(ctx, r, base, channelId, now);
  return {
    t: 'alarm', v: '1', kind: r.rule === 'resolved' ? 'resolved' : r.rule === 'test' ? 'test' : 'alarm', level: appLevel(r.rule),
    id: web.id, key: appAlarmKey(r), rule: r.rule === 'resolved' ? r.of_rule ?? 'low' : r.rule,
    title: web.title, body: web.body, locale: web.locale, at: web.at,
    token: web.token, act: web.act, receipt: `${ctx.config.publicApiUrl.replace(/\/$/, '')}/v1/app/receipt`, dev: phoneId,
    ack: web.actions[0]?.title ?? '', snooze: web.actions[1]?.title ?? '',
    // „Wycisz ten alarm” tylko tam, gdzie wolno (muteAllowed); pusty = aplikacja nie pokazuje przycisku
    mute: web.actions.length && muteAllowed(r.rule) ? T(web.locale, '🔕 Wycisz ten alarm', '🔕 Mute this alarm', '🔕 Diesen Alarm stummschalten') : '',
  };
}

/** notka dla telefonu (cicho): „X zajmuje się” podmienia powiadomienie alarmu (`key` epizodu) i ucisza dzwonienie; raport z nocy i inne – własny klucz */
function appNoteData(o: { key: string; id: string; title: string; body: string; locale: AlertLang; at: Date }): Record<string, string> {
  return { t: 'alarm', v: '1', kind: 'note', level: 'update', id: o.id, key: o.key, title: o.title, body: o.body, locale: o.locale, at: o.at.toISOString() };
}

/** przycisk „Zajmuję się” z ważnością potwierdzenia tej reguły (Telegram, push) */
const ackLabel = (loc: AlertLang, rule: ClaimedRow['rule']) => T(loc, `✋ Zajmuję się (${ackMinOf(rule)} min)`, `✋ On it (${ackMinOf(rule)} min)`, `✋ Ich kümmere mich (${ackMinOf(rule)} Min.)`);

function alarmButtons(ctx: Ctx, r: { id: string | number; rule: ClaimedRow['rule']; mode_snooze_min?: number | null }, loc: AlertLang): TelegramButton[] {
  const snz = r.mode_snooze_min ?? DEFAULT_SNOOZE_MIN;
  const panel = panelLink(ctx.config.appUrl);
  const hasButtons = r.rule === 'test' || (r.rule !== 'resolved' && RULE_DEFS[r.rule].buttons);
  return [
    ...(hasButtons
      ? [{ text: ackLabel(loc, r.rule), data: `a:${r.id}` }, { text: T(loc, `😴 Drzemka ${snz} min`, `😴 Snooze ${snz} min`, `😴 Schlummern ${snz} Min.`), data: `s:${r.id}` }]
      : []),
    ...(panel && r.rule !== 'resolved' ? [{ text: T(loc, '📈 Otwórz wykres', '📈 Open the chart', '📈 Diagramm öffnen'), url: `${panel}/dashboard/today` }] : []),
  ];
}

/**
 * Kolejność wysyłki (AUD-029, decyzja właściciela 8.10.2026): bardzo niski cukier nie czeka za falą „brak danych” (awaria chmury CGM), potem
 * brak danych, pętla, niski, wysoki, reszta (w tym „koniec alarmu”), test z panelu na końcu; w obrębie priorytetu – kolejność zakolejkowania.
 * CASE zamiast kolumny: kolejka `queued` jest mała (indeks częściowy alert_log_queued_idx), sortowanie jej wierszy nic nie kosztuje.
 */
const CLAIM_ORDER = `CASE rule WHEN 'urgent_low' THEN 0 WHEN 'no_data' THEN 1 WHEN 'loop_stale' THEN 2 WHEN 'low' THEN 3 WHEN 'high' THEN 4 WHEN 'test' THEN 6 ELSE 5 END, id`;

/**
 * Zajmuje najpilniejszy gotowy wiersz kolejki (CLAIM_ORDER) na CLAIM_MS. SKIP LOCKED + warunek na claimed_until: drugi orchestrator (albo
 * równoległy przebieg) nigdy nie dostanie tego samego wiersza, a po awarii procesu wiersz wraca do kolejki po dzierżawie. `attempts` rośnie
 * już przy zajęciu (AUD-064): próba przerwana awarią procesu też się liczy, a po DELIVERY_ATTEMPTS wiersz kończy się statusem końcowym.
 */
async function claimNext(ctx: Ctx, now: Date): Promise<ClaimedRow | undefined> {
  return (await ctx.db.query(
    `UPDATE alert_log SET claimed_until = $2, attempts = attempts + 1
      WHERE id = (SELECT id FROM alert_log WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
                    AND (claimed_until IS NULL OR claimed_until <= $1) ORDER BY ${CLAIM_ORDER} LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING ${CLAIM_COLUMNS}`,
    [now, new Date(now.getTime() + CLAIM_MS)],
  )).rows[0] as ClaimedRow | undefined;
}

/**
 * Test z POST (proces z nadawcami): ta sama dzierżawa co `claimNext`, tylko ten wiersz i tylko `rule=test`.
 * Pętla nie weźmie go drugi raz (status przestaje być `queued`, a w trakcie wysyłki `claimed_until` jest w przyszłości).
 * Prawdziwy alarm zostaje w kolejce do ticku.
 */
async function deliverTestNow(ctx: Ctx, id: string): Promise<void> {
  const now = ctx.clock.now();
  const r = (await ctx.db.query(
    `UPDATE alert_log SET claimed_until = $2, attempts = attempts + 1
      WHERE id = $1 AND rule = 'test' AND status = 'queued'
        AND (next_attempt_at IS NULL OR next_attempt_at <= $3)
        AND (claimed_until IS NULL OR claimed_until <= $3)
      RETURNING ${CLAIM_COLUMNS}`,
    [id, new Date(now.getTime() + CLAIM_MS), now],
  )).rows[0] as ClaimedRow | undefined;
  if (!r) return;
  const out = await deliverOne(ctx, r, now);
  if (out.email) await flushOutbox(ctx, 10, { dedupePrefix: `alert:${id}` });
}

/**
 * Testy z kolejki w każdym przebiegu pętli `live` orchestratora (co 15 s, loops.ts): API nie ma nadawców, więc test z aplikacji albo z panelu czekał na tick
 * opieki (do minuty; właściciel 10.10.2026: „zanim będzie alarm, mija 30–60 s”). Ta sama dzierżawa co claimNext (deliverTestNow), tylko wiersze `test`:
 * prawdziwe alarmy dalej idą tickiem opieki, a wiersz w trakcie wysyłki albo czekający na ponowienie (`next_attempt_at`) zostaje.
 */
export async function flushQueuedTests(ctx: Ctx): Promise<{ sent: number; errors: string[] }> {
  const now = ctx.clock.now();
  const ids = (await ctx.db.query(
    `SELECT id FROM alert_log WHERE rule = 'test' AND status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
        AND (claimed_until IS NULL OR claimed_until <= $1) ORDER BY id LIMIT 20`,
    [now],
  )).rows as { id: string }[];
  const errors: string[] = [];
  for (const { id } of ids) {
    try {
      await deliverTestNow(ctx, String(id));
    } catch (e) {
      // wiersz zostaje zajęty do końca dzierżawy, potem bierze go tick opieki (attempts już podbite)
      errors.push(`test ${id}: ${(e as Error).message}`);
    }
  }
  return { sent: ids.length - errors.length, errors };
}

/** zapas (Telegram, SMS), który mimo prób nie wyszedł przez tyle czasu od alarmu, kończy się `failed` (alarm i tak jest już nieaktualny) */
const BACKUP_GIVE_UP_MS = 30 * MIN;

/**
 * Zapas za telefonem z aplikacją (B11, migracja 073; Telegram od 11.10.2026, decyzja właściciela): doręczenie Telegram albo SMS czekające (`waiting`),
 * którego czas minął. Wychodzi, gdy telefon odbiorcy nie potwierdził odbioru tego alarmu (albo zgłosił, że go nie pokazał – wyłączone powiadomienia),
 * nikt nie zareagował („Zajmuję się”, „Drzemka”, „Wycisz”), epizod trwa, a kanał działa; inaczej `skipped` z powodem (`phone_confirmed`, `handled`,
 * `over`, `channel_off`, `no_sender`, `sms_limit`). Tick opieki i pętla `live` (co 15 s): wiersz zajęty pod blokadą (FOR UPDATE SKIP LOCKED)
 * w transakcji z wysyłką, więc drugi proces go nie weźmie; chwilowy błąd Twilio albo Telegrama – kolejna próba za minutę, do 30 min od alarmu.
 * Kopia w Telegramie trafia do `delivery` alarmu, więc „Zajmuję się” z innego kanału i koniec alarmu edytują ją jak każdą inną.
 */
export async function flushBackups(ctx: Ctx, opts: { tickId?: string; max?: number } = {}): Promise<{ sent: number; skipped: number; errors: string[] }> {
  const out = { sent: 0, skipped: 0, errors: [] as string[] };
  if (!ctx.sms && !ctx.telegram) return out;
  for (let n = 0; n < (opts.max ?? 20); n++) {
    try {
      const r = await withTx(ctx.db, (tx) => backupOne(ctx, tx, ctx.clock.now(), opts.tickId));
      if (r === null) break;
      if (r === 'sent') out.sent++;
      else if (r === 'skipped') out.skipped++;
    } catch (e) {
      out.errors.push(`backup: ${(e as Error).message}`);
      break;
    }
  }
  return out;
}

async function backupOne(ctx: Ctx, tx: Queryable, now: Date, tickId?: string): Promise<'sent' | 'skipped' | 'retry' | 'failed' | null> {
  const d = (await tx.query(
    `SELECT id, alert_id, account_id, recipient_id, channel_id, kind, recipient_name, at FROM alert_deliveries
      WHERE status = 'waiting' AND due_at <= $1 ORDER BY due_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
    [now],
  )).rows[0] as { id: string; alert_id: string; account_id: string; recipient_id: string | null; channel_id: string | null; kind: 'sms' | 'telegram'; recipient_name: string; at: Date } | undefined;
  if (!d) return null;
  const finish = async (status: 'sent' | 'delivered' | 'skipped' | 'failed', error: string | null, providerRef: string | null = null) => {
    await tx.query('UPDATE alert_deliveries SET status=$2, error=$3, provider_ref=COALESCE($4, provider_ref), updated_at=$5 WHERE id=$1', [d.id, status, error, providerRef, now]);
    ctx.log[status === 'failed' ? 'warn' : 'info']({ tick: tickId, alert_id: String(d.alert_id), channel: d.kind, channel_id: d.channel_id, outcome: status, ...(error ? { error } : {}), fallback: true }, 'alerts: delivery');
    return status === 'delivered' ? 'sent' : status;
  };
  /** chwilowy błąd dostawcy: następna próba za `afterMs`, po BACKUP_GIVE_UP_MS od alarmu – koniec */
  const retryLater = async (error: string, afterMs = MIN) => {
    if (now.getTime() - new Date(d.at).getTime() > BACKUP_GIVE_UP_MS) return finish('failed', error);
    await tx.query('UPDATE alert_deliveries SET due_at=$2, error=$3, updated_at=$4 WHERE id=$1', [d.id, new Date(now.getTime() + afterMs), error, now]);
    return 'retry' as const;
  };
  const l = (await tx.query(
    `SELECT l.instance_id, l.rule, l.of_rule, l.at, l.value, l.acked_at, l.only_recipient, l.escalated, l.mode_name, l.mode_until, l.mode_snooze_min,
            i.subdomain, i.settings, i.account_id, a.locale, a.email AS account_email, (a.email_verified_at IS NOT NULL) AS account_verified, a.timezone AS account_tz,
            g.data, COALESCE(g.error_at > g.fetched_at, false) AS fetch_failed, s.since, s.acked_by, s.acked_at AS state_acked_at, s.snooze_until
       FROM alert_log l JOIN instances i ON i.id = l.instance_id JOIN accounts a ON a.id = i.account_id
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
       LEFT JOIN alert_state s ON s.instance_id = l.instance_id AND s.rule = l.rule
      WHERE l.id = $1`,
    [d.alert_id],
  )).rows[0] as {
    instance_id: string; rule: AlertRule; of_rule: AlertRule | null; at: Date; value: number | null; acked_at: Date | null; only_recipient: string | null; escalated: boolean;
    mode_name: string | null; mode_until: Date | null; mode_snooze_min: number | null;
    subdomain: string; settings: Record<string, any> | null; account_id: string; locale: string; account_email: string; account_verified: boolean; account_tz: string | null;
    data: GlucoseSnapshot | null; fetch_failed: boolean; since: Date | null; acked_by: string | null; state_acked_at: Date | null; snooze_until: Date | null;
  } | undefined;
  // epizod minął albo trwa już nowy: spóźniony zapas tylko by mylił
  if (!l || !l.since || new Date(l.since).getTime() > new Date(l.at).getTime()) return finish('skipped', 'over');
  // ktoś zareagował: „Zajmuję się” na tym alarmie albo w epizodzie (ważne), drzemka, wyciszenie
  if (l.acked_at || ackActive(l.rule, { acked_by: l.acked_by, acked_at: l.state_acked_at }, now.getTime()) || (l.snooze_until && new Date(l.snooze_until).getTime() > now.getTime())) {
    return finish('skipped', 'handled');
  }
  // telefon odbiorcy potwierdził odbiór tego alarmu (POST /v1/app/receipt) albo ktoś na nim zareagował
  if (d.recipient_id && (await tx.query(
    `SELECT 1 FROM alert_deliveries WHERE alert_id=$1 AND recipient_id=$2 AND kind='push' AND provider_ref LIKE 'app:%' AND status IN ('delivered','confirmed') LIMIT 1`,
    [d.alert_id, d.recipient_id],
  )).rowCount) return finish('skipped', 'phone_confirmed');
  const ch = d.channel_id ? (await tx.query(
    `SELECT c.*, r.locale AS recipient_locale, r.units AS recipient_units FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id
      WHERE c.id=$1 AND c.kind=$3 AND r.enabled AND ${liveChannelSql('c', 'r', '$2')}`,
    [d.channel_id, now, d.kind],
  )).rows[0] as (ChannelRow & { recipient_locale: string | null; recipient_units: Units | null }) | undefined : undefined;
  if (!ch) return finish('skipped', 'channel_off');
  if (d.kind === 'telegram') {
    if (!ctx.telegram) return finish('skipped', 'no_sender');
    const xr = forRecipient(l, { locale: ch.recipient_locale, units: ch.recipient_units });
    const loc = alertLang(xr.locale);
    const text = await telegramBody(ctx, l, xr, now);
    const res = await ctx.telegram.send(ch.address, text, alarmButtons(ctx, { id: d.alert_id, rule: l.rule, mode_snooze_min: l.mode_snooze_min }, loc), { html: true });
    if (res.ok) {
      const mid = String(res.messageId);
      // kopia jak z wysyłki alarmu: akcje z innych kanałów i koniec alarmu ją edytują, a notka „X zajmuje się” do tego czatu już osobno nie idzie
      await tx.query(
        `UPDATE alert_log SET delivery = COALESCE(delivery, '{}'::jsonb) || jsonb_build_object(
            'messages', COALESCE(delivery->'messages', '{}'::jsonb) || jsonb_build_object($2::text, $3::text),
            'chats', COALESCE(delivery->'chats', '{}'::jsonb) || jsonb_build_object($2::text, $4::text)) WHERE id = $1`,
        [d.alert_id, mid, text, ch.address],
      );
      await tx.query(`INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered',$2,'telegram',$3)`, [d.alert_id, d.recipient_name, now]);
      return finish('delivered', null, mid);
    }
    if (res.error === 'blocked') {
      await disableChannel(tx, ch, now);
      return finish('failed', 'blocked');
    }
    const error = res.error === 'unauthorized' ? 'telegram_unauthorized' : res.error === 'rate_limited' ? 'telegram_rate_limited' : 'telegram_send_failed';
    return retryLater(error, res.error === 'rate_limited' && res.retryAfterSec ? Math.max(MIN, res.retryAfterSec * 1000) : MIN);
  }
  const from = smsSenderFor(ctx.config, ch.address);
  if (!from) return finish('skipped', 'no_sender');
  const outside = SMS_OUTSIDE_LIMIT.includes(l.rule);
  if (!outside) {
    const u = await smsUsage(ctx, l.account_id, now);
    if (u.used >= u.limit) {
      const x = { ...l, data: null } as unknown as TargetRow;
      await smsLimitNotice(ctx, x, now, tickId);
      return finish('skipped', 'sms_limit');
    }
  }
  const panel = panelLink(ctx.config.appUrl);
  const text = smsText(l.rule, {
    person: personOf(l.subdomain), value: l.value, locale: ch.recipient_locale ?? l.locale, brand: ctx.config.brand, ofRule: l.of_rule, onCall: !!l.only_recipient,
    escalated: l.escalated, link: panel ? `${panel}/dashboard/today` : null, fetchFailed: l.fetch_failed, replies: smsSenderTakesReplies(from),
  });
  const res = await ctx.sms!.send(ch.address, text, { from, statusCallbackUrl: `${ctx.config.publicApiUrl}/v1/webhooks/twilio/status` });
  if (res.ok) {
    await tx.query(`INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered',$2,'sms',$3)`, [d.alert_id, d.recipient_name, now]);
    return finish('sent', null, res.providerRef ?? null);
  }
  if (res.error === 'invalid_number') {
    await disableChannel(tx, ch, now);
    return finish('failed', 'invalid_number');
  }
  return retryLater('sms_send_failed');
}

/**
 * Scheduler: wysyłka kolejki – każdy odbiorca konta na każdym swoim kanale (Telegram, SMS, push, e-mail), e-mail do właściciela
 * (outbox); chwilowe błędy ponawiane. `emails` = e-maile alarmów dodane do outboxu w tym przebiegu (także przy ponowieniu innego kanału).
 * `errors` (tylko gdy były) = wiersze, przy których wysyłka rzuciła wyjątek (reszta kolejki poszła dalej).
 */
export async function flushAlerts(ctx: Ctx, opts: { budgetMs?: number; tickId?: string } = {}): Promise<{ sent: number; failed: number; retrying: number; emails: number; errors?: string[] }> {
  const started = Date.now();
  const budget = opts.budgetMs ?? FLUSH_BUDGET_MS;
  let sent = 0;
  let failed = 0;
  let retrying = 0;
  let emails = 0;
  const errors: string[] = [];
  for (let n = 0; n < FLUSH_MAX && Date.now() - started < budget; n++) {
    const now = ctx.clock.now();
    const r = await claimNext(ctx, now);
    if (!r) break;
    let out: { outcome: FlushOutcome; email: boolean; botError?: 'unauthorized' };
    try {
      out = await deliverOne(ctx, r, now, opts.tickId);
    } catch (e) {
      // wyjątek przy jednym wierszu (zapytanie, nadawca) nie zatrzymuje kolejki pozostałych kont (AUD-014)
      const msg = (e as Error).message;
      errors.push(`alert ${r.id}: ${msg}`);
      ctx.log.warn({ alert_id: r.id, instance_id: r.instance_id, rule: r.rule, err: msg }, 'alerts: delivery failed with an exception');
      out = { outcome: await deliveryCrashed(ctx, r, now), email: false };
    }
    if (out.email) emails++;
    // cofnięty token bota: zadanie alertsFlush z błędem (heartbeat, status, ping /fail) – raz na przebieg, nie per wiersz
    if (out.botError && !errors.includes(`telegram ${out.botError}`)) errors.push(`telegram ${out.botError}`);
    if (out.outcome === 'sent' || out.outcome === 'partial') sent++;
    else if (out.outcome === 'failed') failed++;
    else if (out.outcome === 'retry') retrying++;
  }
  return { sent, failed, retrying, emails, ...(errors.length ? { errors } : {}) };
}

/**
 * Wyjątek w deliverOne: wiersz jak po chwilowym błędzie kanału – ten sam backoff, dzierżawa zwolniona (attempts podbite przy zajęciu); po
 * DELIVERY_ATTEMPTS status końcowy `failed` (eskalacja dyżuru widzi „nie doszło”, a wiersz nie blokuje kolejki w nieskończoność). Kanały, które
 * już dostały alarm, są zapisane w `delivery` (deliverOne zapisuje wynik po każdym kanale), więc ponowienie ich nie dubluje.
 */
async function deliveryCrashed(ctx: Ctx, r: ClaimedRow, now: Date): Promise<'retry' | 'failed'> {
  const attempt = r.attempts;
  const retry = attempt < DELIVERY_ATTEMPTS;
  await ctx.db.query(
    `UPDATE alert_log SET next_attempt_at=$2, claimed_until=NULL, last_error='delivery_exception',
            status = CASE WHEN $3::boolean THEN status ELSE 'failed' END, sent_at = CASE WHEN $3::boolean THEN sent_at ELSE $4 END
      WHERE id=$1`,
    [r.id, retry ? new Date(now.getTime() + RETRY_BASE_MS * 2 ** (attempt - 1)) : null, retry, now],
  );
  return retry ? 'retry' : 'failed';
}

/** odbiorcy wpisani starym kodem (sam chat_id, bez wiersza kanału – np. testy, skrypty) dostają kanał Telegram przy pierwszej wysyłce */
async function syncLegacyChats(q: Queryable, accountId: string): Promise<void> {
  await q.query(
    `INSERT INTO alert_channels (recipient_id, kind, address, priority, verified_at, created_at)
       SELECT r.id, 'telegram', r.chat_id, 10, r.created_at, r.created_at FROM alert_recipients r
        WHERE r.account_id = $1 AND r.chat_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM alert_channels c WHERE c.recipient_id = r.id AND c.kind = 'telegram')
       ON CONFLICT DO NOTHING`,
    [accountId],
  );
}

const KIND_LABEL: Record<ChannelKind, string> = { telegram: 'Telegram', sms: 'SMS', push: 'push', email: 'e-mail' };
/**
 * „Kamil, Ola · Telegram; Babcia · SMS, e-mail; e-mail”: odbiorcy z tym samym zestawem kanałów razem (odbiorcy z samym Telegramem =
 * dokładnie jak dotąd: „Kamil, Ola · Telegram”), w kolejności wysyłki; na końcu e-mail właściciela.
 */
function deliveredText(d: Delivery, loc: AlertLang, recipientsOrder: string[]): string | null {
  const kinds = d.kinds ?? {};
  const names = d.names ?? [];
  const groups = new Map<string, { label: string; names: string[] }>();
  const seen = new Set<string>();
  void recipientsOrder; // kolejność = kolejność DOSTARCZENIA (jak dotąd: kto dostał najpierw, ten pierwszy), nie kolejność listy
  for (const id of Object.keys(kinds)) {
    if (seen.has(id) || !kinds[id]?.length) continue;
    seen.add(id);
    const name = names[Object.keys(kinds).indexOf(id)] ?? '';
    const key = kinds[id]!.join(',');
    const g = groups.get(key) ?? { label: kinds[id]!.map((k) => KIND_LABEL[k]).join(', '), names: [] };
    g.names.push(name);
    groups.set(key, g);
  }
  const parts = [...groups.values()].map((g) => `${g.names.join(', ')} · ${g.label}`);
  if (d.email === 'ok') parts.push(T(loc, 'e-mail', 'e-mail', 'E-Mail'));
  return parts.join('; ') || null;
}

/** kanał po błędzie trwałym (bot zablokowany, subskrypcja push wygasła, zły numer): wyłączony do odnowienia; odbiorca bez innego kanału – wyciszony */
async function disableChannel(q: Queryable, ch: ChannelRow, now: Date): Promise<void> {
  await q.query('UPDATE alert_channels SET enabled=false, failed_at=$2 WHERE id=$1', [ch.id, now]);
  await q.query(
    `UPDATE alert_recipients r SET enabled=false WHERE r.id=$1 AND NOT EXISTS (SELECT 1 FROM alert_channels c WHERE c.recipient_id = r.id AND c.enabled AND c.failed_at IS NULL)`,
    [ch.recipient_id],
  );
}

/**
 * SQL: nowy `delivery` wysyłki (parametr `p`, jsonb) z kopiami w Telegramie, które w międzyczasie dopisał Telegram zapasowy (flushBackups) – zapis całości
 * ich nie gubi, więc „Zajmuję się” i koniec alarmu dalej je edytują
 */
const keepCopiesSql = (p: string) => `CASE WHEN delivery ? 'messages' THEN ${p}::jsonb || jsonb_build_object(
    'messages', (delivery->'messages') || COALESCE(${p}::jsonb->'messages', '{}'::jsonb),
    'chats', COALESCE(delivery->'chats', '{}'::jsonb) || COALESCE(${p}::jsonb->'chats', '{}'::jsonb)) ELSE ${p}::jsonb END`;

async function deliverOne(ctx: Ctx, r: ClaimedRow, now: Date, tickId?: string): Promise<{ outcome: FlushOutcome; email: boolean; botError?: 'unauthorized' }> {
  const x = (await ctx.db.query(
    `SELECT i.subdomain, i.settings, i.account_id, a.email AS account_email, (a.email_verified_at IS NOT NULL) AS account_verified, a.locale, a.timezone AS account_tz, g.data,
            COALESCE(g.error_at > g.fetched_at, false) AS fetch_failed, (SELECT s.since FROM alert_state s WHERE s.instance_id = i.id AND s.rule = $2) AS since
       FROM instances i JOIN accounts a ON a.id = i.account_id LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE i.id = $1`,
    [r.instance_id, r.rule],
  )).rows[0] as TargetRow | undefined;
  const attempt = r.attempts; // podbite przy zajęciu wiersza (claimNext)
  const d: Delivery & { tg: Record<string, TgOutcome>; ch: Record<string, ChOutcome>; kinds: Record<string, ChannelKind[]>; names: string[] } = {
    tg: { ...r.delivery?.tg },
    ch: { ...r.delivery?.ch },
    kinds: Object.fromEntries(Object.entries(r.delivery?.kinds ?? {}).map(([k, v]) => [k, [...v]])),
    names: [...(r.delivery?.names ?? [])],
    ...(r.delivery?.email ? { email: r.delivery.email } : {}),
    ...(r.delivery?.messages ? { messages: { ...r.delivery.messages } } : {}),
    ...(r.delivery?.chats ? { chats: { ...r.delivery.chats } } : {}),
  };
  const isAlarm = r.rule !== 'test' && r.rule !== 'resolved';
  // epizod minął (albo trwa już nowy) lub ktoś się tym zajmuje – spóźniony alarm tylko by mylił
  const ended = (ackedAt: Date | null, since: Date | null) => isAlarm && (!!ackedAt || !since || new Date(since).getTime() > new Date(r.at).getTime());
  // „Zajmuję się” obsługuje równolegle pętla Telegrama / webhook SMS – w trakcie wysyłki stan czytany ponownie przed każdym kolejnym kanałem
  const endedNow = async () => {
    if (!isAlarm) return false;
    const s = (await ctx.db.query(
      'SELECT l.acked_at, s.since FROM alert_log l LEFT JOIN alert_state s ON s.instance_id = l.instance_id AND s.rule = l.rule WHERE l.id = $1',
      [r.id],
    )).rows[0] as { acked_at: Date | null; since: Date | null } | undefined;
    return !s || ended(s.acked_at, s.since);
  };
  let over = !x || ended(r.acked_at, x.since);
  const okCount = () => Object.keys(d.kinds).length + (d.email === 'ok' ? 1 : 0);
  const okBefore = okCount();
  let emailQueued = false;
  /** doręczenia ostatniego kanału (zdarzenia `delivered` i wiersze alert_deliveries zapisuje saveProgress zaraz po wysyłce) */
  const fresh: { recipient: RecipientRow | null; channel: ChannelRow | null; kind: ChannelKind; name: string; status: 'sent' | 'delivered' | 'failed' | 'skipped' | 'waiting'; error?: string; providerRef?: string | null; dueAt?: Date }[] = [];
  /** SMS pominięty z powodu limitu planu – właściciel konta dostaje powiadomienie (smsLimitNotice) */
  let limitHit = false;
  let pending = false;
  let lastError: string | null = null;
  /** token bota odrzucony przy wysyłce: błąd zadania alertsFlush (heartbeat, ping /fail), nie tylko nieudany kanał (AUD-008) */
  let botError: 'unauthorized' | undefined;
  /** 429 z Telegrama: następna próba nie wcześniej niż retry_after */
  let retryAfterMs = 0;
  let sends = 0;
  const order: string[] = [];
  const deliveredNow = () => deliveredText(d, alertLang(x?.locale), order);
  let sentMarked = false;
  /**
   * Wynik kanału zapisany zaraz po wysyłce, krótkimi zapytaniami poza transakcją (AUD-064): `delivery` – ponowienie (po wyjątku, awarii procesu
   * albo chwilowym błędzie innego kanału) pomija kanały, które już dostały alarm; zdarzenie `delivered` i wiersz alert_deliveries – odporne na
   * kanał albo odbiorcę usuniętego w trakcie (recordDelivery). Pierwsze nowe doręczenie tej próby przesuwa rytm ponowień epizodu (last_sent_at).
   */
  const saveProgress = async () => {
    await ctx.db.query(`UPDATE alert_log SET delivery=${keepCopiesSql('$2')}, delivered=$3 WHERE id=$1`, [r.id, JSON.stringify(d), deliveredNow()]);
    for (const f of fresh.splice(0)) {
      if (f.status === 'sent' || f.status === 'delivered') {
        await ctx.db.query(
          `INSERT INTO alert_events(alert_id, action, actor_name, channel, at) SELECT $1::bigint,'delivered',$2,$3,$4 WHERE EXISTS (SELECT 1 FROM alert_log WHERE id = $1::bigint)`,
          [r.id, f.name, f.kind, now],
        );
      }
      if (x) await recordDelivery(ctx.db, { alertId: r.id, accountId: x.account_id, recipientId: f.recipient?.id ?? null, channelId: f.channel?.id ?? null, kind: f.kind, recipientName: f.name, status: f.status, error: f.error ?? null, providerRef: f.providerRef ?? null, at: now, dueAt: f.dueAt ?? null });
    }
    if (isAlarm && !sentMarked && okCount() > okBefore) {
      sentMarked = true;
      await ctx.db.query(
        'UPDATE alert_state SET last_sent_at=$3 WHERE instance_id=$1 AND rule=$2 AND since <= $4 AND (last_sent_at IS NULL OR last_sent_at < $3)',
        [r.instance_id, r.rule, now, r.at],
      );
    }
  };
  /** klucz wyniku w `delivery.ch`: kanał, a przy push także urządzenie (kanał push właściciela rozwija się na jego przeglądarki i telefony) */
  const keyOf = (t: Target) => (t.phone ? `${t.channel.id}:app:${t.phone.id}` : t.device ? `${t.channel.id}:${t.device.id}` : t.channel.id);
  const done = (t: Target, kind: ChannelKind, chOutcome: ChOutcome) => {
    d.ch[keyOf(t)] = chOutcome;
    const first = !d.kinds[t.recipient.id];
    if (first) {
      d.kinds[t.recipient.id] = [];
      d.names.push(t.recipient.name);
    }
    if (!d.kinds[t.recipient.id]!.includes(kind)) d.kinds[t.recipient.id]!.push(kind);
  };
  if (x && !over) {
    const kinds = kindsFor(ctx, r);
    await syncLegacyChats(ctx.db, x.account_id);
    const targets = kinds.length ? (await targetsOf(ctx.db, x.account_id, r.only_recipient, kinds, now)).filter((t) => pushReachable(ctx, t)) : [];
    for (const t of targets) if (!order.includes(t.recipient.id)) order.push(t.recipient.id);
    // e-mail / SMS czekający na potwierdzenie adresu nic nie dostaje (AUD-006); w historii „pominięte – niepotwierdzony”, raz na wiersz
    const unconfirmed = kinds.filter((k) => k === 'sms' || k === 'email');
    for (const t of unconfirmed.length ? await targetsOf(ctx.db, x.account_id, r.only_recipient, unconfirmed, now, { unverified: true }) : []) {
      if (d.ch[keyOf(t)]) continue;
      d.ch[keyOf(t)] = 'skipped';
      fresh.push({ recipient: t.recipient, channel: t.channel, kind: t.channel.kind, name: t.recipient.name, status: 'skipped', error: 'unverified' });
      ctx.log.info({ tick: tickId, alert_id: String(r.id), instance_id: r.instance_id, rule: r.rule, channel: t.channel.kind, channel_id: t.channel.id, outcome: 'skipped', error: 'unverified' }, 'alerts: delivery');
    }
    // kanał push właściciela bez żadnego urządzenia (AUD-026: ostatnie wyrejestrowane, np. wylogowanie z „Wyłącz alarmy”) – w historii „pominięte – brak urządzeń”, raz na wiersz
    for (const t of kinds.includes('push') ? await targetsOf(ctx.db, x.account_id, r.only_recipient, ['push'], now, { noDevices: true }) : []) {
      if (d.ch[keyOf(t)]) continue;
      d.ch[keyOf(t)] = 'skipped';
      fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'push', name: t.recipient.name, status: 'skipped', error: 'no_devices' });
      ctx.log.info({ tick: tickId, alert_id: String(r.id), instance_id: r.instance_id, rule: r.rule, channel: 'push', channel_id: t.channel.id, outcome: 'skipped', error: 'no_devices' }, 'alerts: delivery');
    }
    if (fresh.length) await saveProgress();
    const sms = kinds.includes('sms') && targets.some((t) => t.channel.kind === 'sms') ? await smsUsage(ctx, x.account_id, now) : null;
    let smsLeft = sms ? sms.limit - sms.used : 0;
    const texts = new Map<string, Promise<string>>();
    const tgTextFor = (rec: RecipientRow) => {
      const key = `${rec.locale ?? ''}|${rec.units ?? ''}`;
      if (!texts.has(key)) texts.set(key, telegramBody(ctx, r, forRecipient(x, rec), now));
      return texts.get(key)!;
    };
    const panel = panelLink(ctx.config.appUrl);
    // Najpierw telefon z aplikacją (B11; Telegram od 11.10.2026, decyzja właściciela): osoba, której telefon dostaje ten alarm, dostaje Telegram i SMS dopiero,
    // gdy telefon nie potwierdzi odbioru w czasie z ustawień i nikt nie zareaguje (flushBackups). Decyzja po wysyłce na telefon – nieudany push (brak
    // internetu u Google, zły token) = Telegram i SMS od razu, jak dotąd. „Koniec alarmu” taka osoba dostaje tylko na telefon; test – wszystkimi kanałami;
    // 0 min w ustawieniach = wszystko naraz, jak przed B11.
    const phoneFirst = new Set(targets.filter((t) => t.phone).map((t) => t.recipient.id));
    const backupOf = (t: Target) => (t.channel.kind === 'sms' || t.channel.kind === 'telegram') && phoneFirst.has(t.recipient.id);
    const backupMin = (isAlarm || r.rule === 'resolved') && targets.some(backupOf) ? await smsFallbackMinOf(ctx.db, x.account_id) : 0;
    const postponed: Target[] = [];
    const sendSms = async (t: Target, xr: TargetRow) => {
      const from = smsSenderFor(ctx.config, t.channel.address);
      // bardzo niski cukier idzie SMS-em także po wyczerpaniu limitu i nie zużywa go (SMS_OUTSIDE_LIMIT)
      const outside = SMS_OUTSIDE_LIMIT.includes(r.rule);
      if (!from || (smsLeft <= 0 && !outside)) {
        d.ch[keyOf(t)] = 'skipped';
        if (from) limitHit = true;
        fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'sms', name: t.recipient.name, status: 'skipped', error: from ? 'sms_limit' : 'no_sender' });
        return;
      }
      const text = smsText(r.rule, { person: personOf(x.subdomain), value: r.value, locale: xr.locale, brand: ctx.config.brand, ofRule: r.of_rule, onCall: !!r.only_recipient && isAlarm, escalated: r.escalated, link: isAlarm && panel ? `${panel}/dashboard/today` : null, fetchFailed: x.fetch_failed, replies: smsSenderTakesReplies(from) });
      const res = await ctx.sms!.send(t.channel.address, text, { from, statusCallbackUrl: `${ctx.config.publicApiUrl}/v1/webhooks/twilio/status` });
      if (res.ok) {
        done(t, 'sms', 'ok');
        if (!outside) smsLeft--;
        fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'sms', name: t.recipient.name, status: 'sent', providerRef: res.providerRef });
      } else if (res.error === 'invalid_number') {
        d.ch[keyOf(t)] = 'invalid';
        await disableChannel(ctx.db, t.channel, now);
        fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'sms', name: t.recipient.name, status: 'failed', error: 'invalid_number' });
      } else {
        d.ch[keyOf(t)] = 'failed';
        pending = true;
        lastError = 'sms_send_failed';
      }
    };
    const sendTelegram = async (t: Target) => {
      const loc = alertLang(forRecipient(x, t.recipient).locale);
      const tgText = await tgTextFor(t.recipient);
      const res = await ctx.telegram!.send(t.channel.address, tgText, alarmButtons(ctx, r, loc), { html: true });
      if (res.ok) {
        d.tg[t.recipient.id] = 'ok';
        done(t, 'telegram', 'ok');
        d.messages = { ...d.messages, [String(res.messageId)]: tgText };
        d.chats = { ...d.chats, [String(res.messageId)]: t.channel.address };
        fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'telegram', name: t.recipient.name, status: 'delivered', providerRef: String(res.messageId) });
      } else if (res.error === 'blocked') {
        // czat zablokował bota – przestajemy do niego pisać (klient widzi to na liście odbiorców); bez ponowień
        d.tg[t.recipient.id] = 'blocked';
        d.ch[keyOf(t)] = 'blocked';
        await disableChannel(ctx.db, t.channel, now);
        fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'telegram', name: t.recipient.name, status: 'failed', error: 'blocked' });
      } else {
        d.tg[t.recipient.id] = 'failed';
        d.ch[keyOf(t)] = 'failed';
        pending = true;
        lastError = res.error === 'unauthorized' ? 'telegram_unauthorized' : res.error === 'rate_limited' ? 'telegram_rate_limited' : 'telegram_send_failed';
        if (res.error === 'unauthorized') botError = 'unauthorized';
        if (res.error === 'rate_limited' && res.retryAfterSec) retryAfterMs = Math.max(retryAfterMs, res.retryAfterSec * 1000);
      }
    };
    // wiersz zapisany kodem sprzed kanałów (P15): ma wynik per odbiorca w `delivery.tg`, a nie ma `delivery.ch` (nowy wiersz ma `delivery` puste `{}`, a po pierwszej
    // próbie oba klucze). Tylko w takim wierszu `tg` rozstrzyga, że odbiorca już dostał na Telegramie. W wierszu nowego kodu `tg` jest jedynie skrótem „któryś czat
    // tej osoby przyjął” i NIE może pomijać jej drugiego czatu (QA Q1).
    const beforeChannels = r.delivery?.tg !== undefined && r.delivery.ch === undefined;
    for (const t of targets) {
      const prev = d.ch[keyOf(t)];
      if (prev && FINAL_CH.has(prev)) continue;
      // eskalacja: skrzynka właściciela dostała e-mail z pierwszym alarmem (konta albo kanału odbiorcy), więc drugi list na ten adres nie wychodzi (jak QA Q9)
      if (r.escalated && t.channel.kind === 'email' && sameMailbox(t.channel.address, x.account_email)) continue;
      if (beforeChannels && t.channel.kind === 'telegram' && (d.tg[t.recipient.id] === 'ok' || d.tg[t.recipient.id] === 'blocked') && !prev) {
        // wysyłka sprzed kanałów (stare wiersze `delivery.tg`): ten odbiorca już dostał na Telegramie
        continue;
      }
      if (backupMin > 0 && backupOf(t)) {
        // „koniec alarmu”: Telegram tej osoby alarmu nie dostał (albo widzi koniec w edycji swojej kopii), więc nic nowego tam nie idzie
        if (isAlarm) postponed.push(t);
        continue;
      }
      if (sends > 0 && (await endedNow())) {
        over = true;
        break;
      }
      sends++;
      const xr = forRecipient(x, t.recipient);
      const loc = alertLang(xr.locale);
      switch (t.channel.kind) {
        case 'telegram': {
          await sendTelegram(t);
          break;
        }
        case 'sms': {
          await sendSms(t, xr);
          break;
        }
        case 'push': {
          if (t.phone) {
            // telefon z aplikacją (A4): alarm z wartością i przyciskami przez Firebase; telefon potwierdza odbiór (POST /v1/app/receipt → `delivered`)
            const res = await ctx.appPush!.send(t.phone.push_token, appAlarmData(ctx, r, messageBase(xr, r.value), t.channel.id, t.phone.id, now), { ttlSec: PUSH_TTL_SEC, priority: 'high' });
            if (res.ok) {
              done(t, 'push', 'ok');
              fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'push', name: t.recipient.name, status: 'sent', providerRef: appDeliveryRef(t.phone.id) });
            } else if (res.error === 'gone') {
              // Firebase nie zna już tego tokenu (aplikacja odinstalowana albo dane wyczyszczone): telefon przestaje dostawać alarmy, aż aplikacja zgłosi nowy token
              d.ch[keyOf(t)] = 'gone';
              await ctx.db.query('UPDATE app_devices SET push_token=NULL WHERE id=$1 AND push_token=$2', [t.phone.id, t.phone.push_token]);
              fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'push', name: t.recipient.name, status: 'failed', error: 'gone' });
            } else {
              d.ch[keyOf(t)] = 'failed';
              pending = true;
              lastError = 'app_push_failed';
            }
            break;
          }
          const dev = t.device!; // targetsOf rozwija kanał push właściciela na jego urządzenia z push_subscriptions
          const payload = pushPayload(ctx, r, messageBase(xr, r.value), t.channel.id, now);
          const res = await ctx.push!.send({ endpoint: dev.endpoint, p256dh: dev.p256dh, auth: dev.auth }, JSON.stringify(payload), { ttlSec: PUSH_TTL_SEC, urgency: r.rule === 'resolved' ? 'normal' : 'high' });
          if (res.ok) {
            done(t, 'push', 'ok');
            fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'push', name: t.recipient.name, status: 'sent' });
          } else if (res.error === 'gone') {
            // usługa push: to urządzenie wygasło na stałe – znika z push_subscriptions; po ostatnim kanał jest wyłączany (odbiorca bez innego kanału – wyciszony)
            d.ch[keyOf(t)] = 'gone';
            if ((await dropPushDevice(ctx.db, x.account_id, dev.id)) === 0) await disableChannel(ctx.db, t.channel, now);
            fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'push', name: t.recipient.name, status: 'failed', error: 'gone' });
          } else {
            d.ch[keyOf(t)] = 'failed';
            pending = true;
            lastError = 'push_send_failed';
          }
          break;
        }
        case 'email': {
          if (await emailLimitReached(ctx, t.channel.address, now)) {
            d.ch[keyOf(t)] = 'skipped';
            fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'email', name: t.recipient.name, status: 'skipped', error: 'email_daily_limit' });
            break;
          }
          // e-mail odbiorcy: w outboxie tylko id alarmu i kanału (treść w jego języku i jednostce składa alertMailPayload przy wysyłce)
          const link = `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/alerts`;
          await enqueueEmail(ctx.db, now, {
            to: t.channel.address, template: 'glucose_alert',
            payload: { locale: xr.locale, alertId: String(r.id), link, channelId: t.channel.id },
            dedupeKey: `alert:${r.id}:${t.channel.id}`,
          });
          done(t, 'email', 'ok');
          emailQueued = true;
          fresh.push({ recipient: t.recipient, channel: t.channel, kind: 'email', name: t.recipient.name, status: 'sent' });
          break;
        }
      }
      // wynik per kanał (AUD-032): kanał, odbiorca jako id, kod błędu; bez nazw, adresów i wartości glikemii. Nieudana wysyłka – `warn` (AUD-008)
      const chOut = d.ch[keyOf(t)];
      ctx.log[chOut === 'failed' || chOut === 'blocked' ? 'warn' : 'info']({ tick: tickId, alert_id: String(r.id), instance_id: r.instance_id, rule: r.rule, channel: t.channel.kind, channel_id: t.channel.id, outcome: chOut ?? null, ...(chOut === 'failed' ? { error: lastError } : chOut === 'skipped' ? { error: fresh.at(-1)?.error ?? null } : {}) }, 'alerts: delivery');
      await saveProgress();
    }
    // Telegram i SMS osób z telefonem: telefon przyjął alarm (Firebase) – czekają na potwierdzenie odbioru; nie przyjął – idą od razu
    for (const t of over ? [] : postponed) {
      const kind = t.channel.kind as 'sms' | 'telegram';
      const phoneOk = targets.some((p) => p.phone && p.recipient.id === t.recipient.id && d.ch[keyOf(p)] === 'ok');
      if (phoneOk) {
        const dueAt = new Date(now.getTime() + backupMin * MIN);
        d.ch[keyOf(t)] = 'deferred';
        fresh.push({ recipient: t.recipient, channel: t.channel, kind, name: t.recipient.name, status: 'waiting', dueAt });
        ctx.log.info({ tick: tickId, alert_id: String(r.id), instance_id: r.instance_id, rule: r.rule, channel: kind, channel_id: t.channel.id, outcome: 'deferred', due_in_min: backupMin }, 'alerts: delivery');
      } else {
        if (sends > 0 && (await endedNow())) {
          over = true;
          break;
        }
        sends++;
        if (kind === 'sms') await sendSms(t, forRecipient(x, t.recipient));
        else await sendTelegram(t);
        const chOut = d.ch[keyOf(t)];
        ctx.log[chOut === 'failed' || chOut === 'blocked' ? 'warn' : 'info']({ tick: tickId, alert_id: String(r.id), instance_id: r.instance_id, rule: r.rule, channel: kind, channel_id: t.channel.id, outcome: chOut ?? null, why: 'phone_not_reached' }, 'alerts: delivery');
      }
      await saveProgress();
    }
    // ten sam adres co właściciela ma już list od odbiorcy (z linkiem „Zajmuję się”: właściciel dodaje siebie właśnie po to) – drugiego na ten adres nie wysyłamy (QA Q9)
    const ownerCovered = targets.some((t) => t.channel.kind === 'email' && sameMailbox(t.channel.address, x.account_email) && d.ch[keyOf(t)] === 'ok');
    // eskalacja: e-mail konta już wyszedł z pierwszym alarmem; niepotwierdzony adres konta nie dostaje alarmu z imieniem i wartością (AUD-001)
    const wantEmail = r.email && r.rule !== 'resolved' && !d.email && !ownerCovered && !r.escalated && x.account_verified;
    if (wantEmail && !over && sends > 0 && (await endedNow())) over = true;
    if (wantEmail && !over && (await emailLimitReached(ctx, x.account_email, now))) {
      // ponad dzienny limit maili alarmowych na ten adres (AUD-006): pozostałe kanały bez zmian, w historii „pominięte – limit e-maili”
      d.email = 'skipped';
      fresh.push({ recipient: null, channel: null, kind: 'email', name: x.account_email, status: 'skipped', error: 'email_daily_limit' });
      ctx.log.info({ tick: tickId, alert_id: String(r.id), instance_id: r.instance_id, rule: r.rule, channel: 'email_account', outcome: 'skipped', error: 'email_daily_limit' }, 'alerts: delivery');
      await saveProgress();
    } else if (wantEmail && !over) {
      const link = `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/alerts`;
      // w outboxie tylko id alarmu – treść (osoba, wartość) składa alertMailPayload przy wysyłce;
      // dedupe po id: po ponowieniu (albo awarii między zapisami) ten sam mail nie trafi do kolejki drugi raz
      await enqueueEmail(ctx.db, now, { to: x.account_email, template: 'glucose_alert', payload: { locale: x.locale, alertId: String(r.id), link }, dedupeKey: `alert:${r.id}` });
      d.email = 'ok';
      emailQueued = true;
      fresh.push({ recipient: null, channel: null, kind: 'email', name: x.account_email, status: 'sent' });
      ctx.log.info({ tick: tickId, alert_id: String(r.id), instance_id: r.instance_id, rule: r.rule, channel: 'email_account', outcome: 'ok' }, 'alerts: delivery');
      await saveProgress();
    }
  }
  const okNow = okCount();
  const delivered = deliveredNow();
  if (pending && !over && attempt < DELIVERY_ATTEMPTS) {
    await ctx.db.query(
      `UPDATE alert_log SET next_attempt_at=$2, claimed_until=NULL, delivery=${keepCopiesSql('$3')}, delivered=$4, last_error=$5 WHERE id=$1`,
      [r.id, new Date(now.getTime() + Math.max(RETRY_BASE_MS * 2 ** (attempt - 1), retryAfterMs)), JSON.stringify(d), delivered, lastError],
    );
    if (limitHit && x) await smsLimitNotice(ctx, x, now, tickId);
    return { outcome: 'retry', email: emailQueued, ...(botError ? { botError } : {}) };
  }
  const notOk = Object.values(d.ch).filter((s) => s !== 'ok' && s !== 'skipped' && s !== 'deferred').length + Object.entries(d.tg).filter(([id, s]) => s !== 'ok' && !Object.keys(d.ch).length && !d.kinds[id]).length;
  const status: Exclude<FlushOutcome, 'retry'> = okNow === 0 ? (notOk === 0 ? 'skipped' : 'failed') : notOk > 0 ? 'partial' : 'sent';
  await ctx.db.query(
    `UPDATE alert_log SET status=$2, next_attempt_at=NULL, claimed_until=NULL, delivery=${keepCopiesSql('$3')}, delivered=$4, last_error=$5, sent_at=$6 WHERE id=$1`,
    [r.id, status, JSON.stringify(d), delivered, over ? 'episode_over' : lastError, now],
  );
  if (limitHit && x) await smsLimitNotice(ctx, x, now, tickId);
  return { outcome: status, email: emailQueued, ...(botError ? { botError } : {}) };
}

/** powiadomienie o wyczerpanym limicie SMS (smsLimitNotice): bez danych osoby, z dniem odnowienia limitu */
function smsLimitText(loc: AlertLang, limit: number, resetsAt: Date): { title: string; body: string } {
  const date = resetsAt.toLocaleDateString(alertLocaleTag(loc), { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return {
    title: T(loc, '📵 Limit SMS na ten miesiąc wyczerpany', "📵 This month's SMS limit is used up", '📵 SMS-Limit für diesen Monat aufgebraucht'),
    body: T(loc,
      `Limit planu: ${limit} SMS na miesiąc. Do ${date} alarmy nie idą SMS-em, tylko Telegramem, push i e-mailem; bardzo niski cukier nadal idzie SMS-em. Kto ma tylko SMS, nie dostanie pozostałych alarmów – dodaj mu w panelu Telegram albo powiadomienia push.`,
      `Plan limit: ${limit} SMS a month. Until ${date} alarms do not go by SMS, only by Telegram, push and e-mail; very low glucose still goes by SMS. Anyone with SMS only will miss the other alarms – add Telegram or push notifications for them in the panel.`, `Limit des Tarifs: ${limit} SMS pro Monat. Bis ${date} gehen Alarme nicht per SMS, sondern nur per Telegram, Push und E-Mail; sehr niedriger Zucker geht weiter per SMS. Wer nur SMS hat, verpasst die übrigen Alarme – richte im Panel Telegram oder Push-Benachrichtigungen für diese Personen ein.`),
  };
}

/**
 * Pierwszy SMS pominięty w miesiącu z powodu limitu planu: właściciel konta dostaje JEDNO powiadomienie bezpłatnym kanałem (decyzja właściciela
 * 8.10.2026, AUD-073) – Telegramem i push, gdy jest odbiorcą z takim kanałem, inaczej e-mailem na potwierdzony adres konta. Raz na miesiąc limitu:
 * wiersz sms_limit_notices (konto, miesiąc) zakłada tylko pierwszy; gdy nic nie wyszło (brak kanału, chwilowy błąd), wiersz znika i spróbuje
 * następny pominięty SMS. Treść bez imion, numerów i wartości. Błąd nie przerywa wysyłki alarmów (tylko log).
 */
async function smsLimitNotice(ctx: Ctx, x: TargetRow, now: Date, tickId?: string): Promise<void> {
  const period = monthStart(now);
  try {
    if (!(await ctx.db.query('INSERT INTO sms_limit_notices(account_id, period, at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [x.account_id, period, now])).rowCount) return;
    const { limit, resetsAt } = await smsUsage(ctx, x.account_id, now);
    // wiersz z zapytania o dwie kolumny (pg zwraca `any`)
    const owner = (await ctx.db.query('SELECT id, locale FROM alert_recipients WHERE account_id=$1 AND is_owner ORDER BY created_at LIMIT 1', [x.account_id])).rows[0] as { id: string; locale: string | null } | undefined;
    const loc = alertLang(owner?.locale ?? x.locale);
    const link = `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/alerts`;
    const build = (l: AlertLang) => {
      const msg = smsLimitText(l, limit, resetsAt);
      return { html: `<b>${esc(msg.title)}</b>\n${esc(msg.body)}`, title: msg.title };
    };
    let via: 'telegram_push' | 'email' | null = null;
    if (owner && (await notifyRecipients(ctx, x.account_id, [owner.id], { build, url: link })) > 0) via = 'telegram_push';
    else if (x.account_verified && (await enqueueEmail(ctx.db, now, {
      to: x.account_email, template: 'sms_limit_reached', payload: { locale: loc, limit, resetsAt: resetsAt.toISOString(), link },
      dedupeKey: `sms_limit:${x.account_id}:${period.toISOString().slice(0, 7)}`,
    }))) via = 'email';
    if (!via) await ctx.db.query('DELETE FROM sms_limit_notices WHERE account_id=$1 AND period=$2', [x.account_id, period]);
    ctx.log.info({ tick: tickId, account_id: x.account_id, via }, 'alerts: sms limit notice');
  } catch (e) {
    ctx.log.warn({ tick: tickId, account_id: x.account_id, err: (e as Error).message }, 'alerts: sms limit notice failed'); // wyjątek z pg albo nadawcy: Error
  }
}

const sameMailbox = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** dzienny limit maili alarmowych na jeden adres (ALERT_EMAIL_DAILY_LIMIT, AUD-006) – liczone z outboxu, wszystkie konta i kanały razem */
async function emailLimitReached(ctx: Ctx, address: string, now: Date): Promise<boolean> {
  const n = (await ctx.db.query(
    `SELECT count(*)::int AS n FROM email_outbox WHERE lower(to_email) = lower($1) AND template = 'glucose_alert' AND created_at > $2`,
    [address, new Date(now.getTime() - DAY)],
  )).rows[0]!.n as number;
  return n >= ctx.config.alertLimits.emailsPerAddressPerDay;
}

/** osoba, wartość alarmu i bieżący odczyt ze skrótu glukozy (strzałka, zmiana w 5 min) */
function messageBase(x: { subdomain: string; settings: Record<string, any> | null; locale: string; data: GlucoseSnapshot | null; fetch_failed?: boolean | null }, value: number | null) {
  const readings = x.data?.readings ?? [];
  const last = readings.at(-1) ?? null;
  const prev = last ? [...readings].reverse().find(([t]) => t <= last[0] - 4 * MIN && t >= last[0] - 6 * MIN) : undefined;
  return { person: personOf(x.subdomain), value, units: unitsOf(x.settings), locale: x.locale, last, delta5: last && prev ? last[1] - prev[1] : null, fetchFailed: !!x.fetch_failed };
}

/**
 * Outbox: treść e-maila alarmu w chwili wysyłki. email_outbox trzyma tylko { locale, alertId, link, channelId? } – bez wartości
 * cukru i imienia (dane zdrowotne są w alert_log i skrócie glukozy, usuwanych z instancją). Alarm już usunięty →
 * ogólna wiadomość „zajrzyj do panelu” bez treści. `channelId` (e-mail odbiorcy): treść w jego języku i jednostce, link „Zajmuję się”
 * (tylko z potwierdzonego adresu – akcje z niepotwierdzonego kanału są odrzucane, AUD-006).
 * Wypis (AUD-006): mail odbiorcy ma link wypisu i nagłówek List-Unsubscribe z one-click (RFC 8058) na POST /v1/alerts/unsubscribe; mail właściciela konta –
 * List-Unsubscribe do ustawień powiadomień (e-mail konta wyłącza się przy regułach).
 */
export async function alertMailPayload(ctx: Ctx, p: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = typeof p.alertId === 'string' && /^\d{1,18}$/.test(p.alertId) ? p.alertId : null;
  const channelId = typeof p.channelId === 'string' && /^[0-9a-f-]{36}$/.test(p.channelId) ? p.channelId : null;
  const app = ctx.config.appUrl.replace(/\/$/, '');
  const unsub = channelId ? unsubscribeToken(ctx.config.jwtSecret, channelId) : null;
  const unsubscribe = unsub
    ? { unsubscribeUrl: `${app}/#/alerts/unsubscribe?token=${encodeURIComponent(unsub)}`, listUnsubscribeUrl: `${ctx.config.publicApiUrl.replace(/\/$/, '')}/v1/alerts/unsubscribe?token=${encodeURIComponent(unsub)}`, listUnsubscribeOneClick: true }
    : { listUnsubscribeUrl: `${app}/dashboard/alerts` };
  const x = id ? (await ctx.db.query(
    `SELECT l.rule, l.value, l.mode_name, l.mode_until, i.subdomain, i.settings, a.locale, a.timezone AS account_tz, g.data, COALESCE(g.error_at > g.fetched_at, false) AS fetch_failed
       FROM alert_log l JOIN instances i ON i.id = l.instance_id JOIN accounts a ON a.id = i.account_id
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE l.id = $1`,
    [id],
  )).rows[0] as { rule: AlertRule | 'test' | 'resolved'; value: number | null; mode_name: string | null; mode_until: Date | null; subdomain: string; settings: Record<string, any> | null; locale: string; account_tz: string | null; data: GlucoseSnapshot | null; fetch_failed: boolean } | undefined : undefined;
  const { title: _t, detail: _d, alertId: _a, channelId: _c, ...rest } = p;
  if (!x || x.rule === 'resolved') return { ...rest, ...unsubscribe };
  const rec = channelId ? (await ctx.db.query('SELECT r.locale, r.units, c.verified_at FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id WHERE c.id=$1', [channelId])).rows[0] as Pick<RecipientRow, 'locale' | 'units'> & { verified_at: Date | null } | undefined : undefined;
  const xr = forRecipient(x, rec ?? null);
  const msg = alertMessage(x.rule, messageBase(xr, x.value));
  const noteLoc = alertLang(xr.locale);
  const note = x.mode_name && MODE_NOTE_RULES.has(x.rule) ? modeNote(noteLoc, x.mode_name, x.mode_until ? new Date(x.mode_until) : null, tzOf(x.settings, x.account_tz), ctx.clock.now().getTime()) : null;
  const hasButtons = x.rule === 'test' || RULE_DEFS[x.rule].buttons;
  const ackUrl = channelId && id && hasButtons && rec?.verified_at ? `${app}/#/alerts/act?token=${encodeURIComponent(actionToken(ctx.config.jwtSecret, id, channelId, ctx.clock.now()))}` : null;
  return { ...rest, locale: xr.locale, title: msg.title, detail: [msg.detail, note].filter(Boolean).join('\n'), ...(ackUrl ? { ackUrl } : {}), ...unsubscribe };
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

/** kody systemowe Node dla błędów sieci i limitu czasu */
const NETWORK_ERROR_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNABORTED', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT']);
const TRANSIENT_SQLSTATE = /^(08|40|53|57|58)/; // połączenie, wycofanie transakcji (40001 serializacja, 40P01 deadlock), zasoby, przerwanie przez operatora, błąd systemu
const PERMANENT_SQLSTATE = /^(22|23|42)/; // zła dana, naruszenie ograniczenia, błąd zapytania
/**
 * ile razy wraca aktualizacja bota po błędzie danego rodzaju, zanim ją porzucimy: przejściowy długo (pętla odpytuje co 5 s po błędzie, więc ok. 2,5 min chwilowej awarii; stała granica chroni
 * przed aktualizacją, która „przejściowo” psuje się za każdym razem i zatrzymałaby bota wszystkich kont), nieznany krótko, trwały wcale
 */
const TELEGRAM_UPDATE_RETRIES = { transient: 30, unknown: 2, permanent: 0 } as const;

/**
 * Rodzaj błędu obsługi jednej aktualizacji bota (QA R2 / Q5): `transient` (SQLSTATE 08, 40001, 40P01, 53, 57, 58; błąd sieci lub limit czasu) – aktualizacja ma wrócić przy następnym odpytaniu;
 * `permanent` (SQLSTATE 22, 23, 42; błąd logiki: TypeError, RangeError, ReferenceError, SyntaxError) – ta sama aktualizacja da ten sam błąd, więc nie może blokować paczki; `unknown` – reszta.
 */
export function telegramUpdateErrorKind(e: unknown): 'transient' | 'permanent' | 'unknown' {
  const err = (e ?? {}) as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof err.code === 'string' ? err.code : '';
  if (NETWORK_ERROR_CODES.has(code)) return 'transient';
  if (/^[0-9A-Z]{5}$/.test(code)) return TRANSIENT_SQLSTATE.test(code) ? 'transient' : PERMANENT_SQLSTATE.test(code) ? 'permanent' : 'unknown';
  if (err.name === 'AbortError' || err.name === 'TimeoutError' || /timeout|timed out|connection terminated|socket hang up|fetch failed|not queryable/i.test(String(err.message ?? ''))) return 'transient';
  if (e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError || e instanceof SyntaxError) return 'permanent';
  return 'unknown';
}
/** porażki aktualizacji bota w tym procesie (update_id → ile razy), osobno dla każdego kontekstu */
const updateFailures = new WeakMap<object, Map<number, number>>();

async function saveTelegramOffset(ctx: Ctx, next: number, now: Date): Promise<void> {
  await ctx.db.query(
    `INSERT INTO admin_settings(key, value, updated_at) VALUES ($1, $2::jsonb, $3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at`,
    [OFFSET_KEY, JSON.stringify({ offset: next }), now],
  );
}

/** Scheduler: wiadomości do bota – /start <kod> (dołączenie odbiorcy), /stop, przyciski „Zajmuję się” / „Drzemka 15 min” */
export async function pollTelegram(ctx: Ctx, opts: { timeoutSec?: number; signal?: AbortSignal } = {}): Promise<{ updates: number; linked: number; retryAfterMs?: number }> {
  if (!ctx.telegram) return { updates: 0, linked: 0 };
  const row = (await ctx.db.query(`SELECT value FROM admin_settings WHERE key=$1`, [OFFSET_KEY])).rows[0] as { value?: { offset?: number } } | undefined;
  const offset = Number(row?.value?.offset ?? 0);
  let updates: TelegramUpdate[];
  try {
    updates = await ctx.telegram.updates(offset, opts);
  } catch (e) {
    // limit (429) i chwilowy błąd: przerwa (retry_after) bez błędu pętli. Cofnięty token (401) i drugi konsument getUpdates (409) – błąd pętli
    // Telegrama: heartbeat (failed_tasks), /v1/status i log error. Dawniej oba wyglądały jak „brak wiadomości” (AUD-008).
    if (e instanceof TelegramApiError && (e.code === 'rate_limited' || e.code === 'transient')) {
      ctx.log.warn({ code: e.code, retry_after: e.retryAfterSec ?? null }, 'telegram getUpdates failed, polling again later');
      return { updates: 0, linked: 0, ...(e.retryAfterSec ? { retryAfterMs: e.retryAfterSec * 1000 } : {}) };
    }
    if (e instanceof TelegramApiError) ctx.log.error({ code: e.code, err: e.message }, 'telegram getUpdates refused: bot buttons and /start do not work');
    throw e;
  }
  if (!updates.length) return { updates: 0, linked: 0 };
  const now = ctx.clock.now();
  const failures = updateFailures.get(ctx) ?? updateFailures.set(ctx, new Map()).get(ctx)!;
  let linked = 0;
  for (const u of updates) {
    try {
      linked += await handleTelegramUpdate(ctx, u, now);
      failures.delete(u.updateId);
    } catch (e) {
      const kind = telegramUpdateErrorKind(e);
      const attempt = (failures.get(u.updateId) ?? 0) + 1;
      // błąd przejściowy (nieznany krótko): aktualizacja wraca przy następnym odpytaniu, jak dawniej w main; inaczej chwilowy błąd dokładnie przy „Zajmuję się” gubiłby potwierdzenie alarmu
      // (QA R2 / Q5). Poprzednie aktualizacje paczki są obsłużone: offset przesuwamy do tej, więc wraca ona (i następne), a nie cała paczka z duplikatami powitań.
      if (attempt <= TELEGRAM_UPDATE_RETRIES[kind]) {
        failures.set(u.updateId, attempt);
        ctx.log.warn({ updateId: u.updateId, attempt, kind, error: (e as Error).message }, 'telegram update failed, it comes back with the next poll');
        if (u.updateId > offset) await saveTelegramOffset(ctx, u.updateId, now).catch(() => undefined);
        throw e;
      }
      // błąd trwały (naruszenie ograniczenia, zła dana, błąd logiki) albo ponowienia wyczerpane: jedna wadliwa wiadomość nie zatrzymuje reszty paczki ani przesunięcia offsetu
      // (inaczej cała paczka szłaby od nowa przy każdym odpytaniu, z duplikatami powitań; QA Q5)
      failures.delete(u.updateId);
      ctx.log.error({ updateId: u.updateId, kind, attempt, error: (e as Error).message }, 'telegram update failed and is dropped');
    }
  }
  await saveTelegramOffset(ctx, Math.max(...updates.map((u) => u.updateId)) + 1, now);
  return { updates: updates.length, linked };
}

/** jedna wiadomość do bota: przycisk, /start <kod> (dołączenie odbiorcy), /stop; zwraca 1, gdy dołączył odbiorca */
async function handleTelegramUpdate(ctx: Ctx, u: TelegramUpdate, now: Date): Promise<number> {
  if (u.callback) {
    await handleButton(ctx, u.chatId, u.name, u.callback, now);
    return 0;
  }
  const text = (u.text ?? '').trim();
  const start = /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{8,64})$/.exec(text);
  if (start) {
    // link „do istniejącej osoby”, otwarty z czatu, który ma już INNA osoba tego konta: odmowa z wyjaśnieniem, bez zużycia kodu i bez zmian u odbiorców
    // (UNIQUE(account_id, chat_id) i tak by tego nie przepuścił; dawniej pollTelegram rzucał 23505 po zużyciu kodu; QA Q5)
    const pending = (await ctx.db.query('SELECT account_id, recipient_id FROM telegram_link_codes WHERE code=$1 AND used_at IS NULL AND expires_at > $2', [start[1], now])).rows[0] as { account_id: string; recipient_id: string | null } | undefined;
    const holder = pending?.recipient_id ? await recipientWithChat(ctx.db, pending.account_id, u.chatId) : null;
    if (holder && holder.id !== pending!.recipient_id) {
      await ctx.telegram!.send(u.chatId, `Ten czat jest już połączony z osobą „${holder.name}” w ${ctx.config.brand}. Żeby połączyć go z inną osobą, usuń najpierw jego kanał Telegram w panelu (Powiadomienia › Kanały) albo otwórz ten link z innego konta Telegrama. Link nadal działa.\nThis chat is already connected to “${holder.name}” in ${ctx.config.brand}. To connect it to another person, remove its Telegram channel in the panel first or open this link from another Telegram account. The link still works.\nDieser Chat ist in ${ctx.config.brand} bereits mit „${holder.name}“ verbunden. Um ihn mit einer anderen Person zu verbinden, entferne zuerst seinen Telegram-Kanal im Panel oder öffne diesen Link mit einem anderen Telegram-Konto. Der Link funktioniert weiterhin.`);
      return 0;
    }
    const code = (await ctx.db.query(
      `UPDATE telegram_link_codes SET used_at=$2 WHERE code=$1 AND used_at IS NULL AND expires_at > $2 RETURNING account_id, recipient_id`,
      [start[1], now],
    )).rows[0] as { account_id: string; recipient_id: string | null } | undefined;
    if (!code) {
      await ctx.telegram!.send(u.chatId, `Ten link wygasł albo był już użyty. Wygeneruj nowy w panelu ${ctx.config.brand} (Powiadomienia › Kanały).\nThis link has expired or was already used – create a new one in the ${ctx.config.brand} panel.\nDieser Link ist abgelaufen oder wurde schon benutzt – erstelle einen neuen im ${ctx.config.brand}-Panel.`);
      return 0;
    }
    await linkTelegramChat(ctx, code.account_id, code.recipient_id, u.chatId, u.name.slice(0, 60), now);
    await audit(ctx.db, now, { actorType: 'system', action: 'alerts.telegram_linked', entityType: 'account', entityId: code.account_id });
    // powitanie w języku osoby, dla której był link (jej ustawienie w panelu), inaczej konta
    const loc = alertLang(((await ctx.db.query(
      'SELECT COALESCE(r.locale, a.locale) AS locale FROM accounts a LEFT JOIN alert_recipients r ON r.id = $2 AND r.account_id = a.id WHERE a.id=$1',
      [code.account_id, code.recipient_id],
    )).rows[0] as { locale: string | null } | undefined)?.locale ?? 'pl');
    const who = ((await ctx.db.query(`SELECT subdomain FROM instances WHERE account_id=$1 AND status <> 'deleted' ORDER BY created_at`, [code.account_id])).rows as { subdomain: string }[]).map((x) => esc(personOf(x.subdomain))).join(', ');
    const first = esc(u.name.split(' ')[0] ?? '');
    const welcome = loc === 'pl'
      ? [`👋 <b>Cześć${first ? ` ${first}` : ''}! Połączono z ${ctx.config.brand}.</b>`, who ? `Będziesz dostawać powiadomienia o: <b>${who}</b>.` : '', '', 'Pod alarmem są przyciski:', `✋ <b>Zajmuję się</b> – reszta rodziny zobaczy, że działasz, a ponowienia ucichną na ${ACK_RANGE} min (zależnie od alarmu),`, '😴 <b>Drzemka 15 min</b> – cisza na kwadrans.', 'Gdy wszystko wróci do normy, przyjdzie ✅ „koniec alarmu”.', '', '<i>To dodatek – alarmy aplikacji CGM zostaw włączone.</i> /stop – wyłącz powiadomienia.']
      : loc === 'de'
        ? [`👋 <b>Hallo${first ? ` ${first}` : ''}! Mit ${ctx.config.brand} verbunden.</b>`, who ? `Du bekommst Benachrichtigungen zu: <b>${who}</b>.` : '', '', 'Unter einem Alarm gibt es Tasten:', `✋ <b>Ich kümmere mich</b> – die restliche Familie sieht, dass du dich darum kümmerst, und die Wiederholungen pausieren ${ACK_RANGE} Min. (je nach Alarm),`, '😴 <b>Schlummern 15 Min.</b> – eine Viertelstunde Ruhe.', 'Wenn alles wieder normal ist, kommt ✅ „Alarm vorbei“.', '', '<i>Das ist eine Ergänzung – lass die Alarme deiner CGM-App eingeschaltet.</i> /stop – Benachrichtigungen ausschalten.']
        : [`👋 <b>Hi${first ? ` ${first}` : ''}! Connected to ${ctx.config.brand}.</b>`, who ? `You will get notifications about: <b>${who}</b>.` : '', '', 'Under an alarm there are buttons:', `✋ <b>On it</b> – the rest of the family sees you are on it and the repeats pause for ${ACK_RANGE} min (depending on the alarm),`, '😴 <b>Snooze 15 min</b> – quiet for a quarter of an hour.', 'When everything is back to normal, ✅ “alarm over” arrives.', '', '<i>This is an extra – keep your CGM app alarms on.</i> /stop – turn notifications off.'];
    await ctx.telegram!.send(u.chatId, welcome.filter((x, i) => x !== '' || i > 1).join('\n'), [], { html: true });
    return 1;
  } else if (/^\/stop(?:@\w+)?$/.test(text)) {
    // kanał Telegram tego czatu znika; odbiorca bez innych kanałów (i nie właściciel) znika razem z nim – jak dotąd
    await ctx.db.query(`DELETE FROM alert_channels WHERE kind='telegram' AND address=$1`, [u.chatId]);
    const gone = `r.chat_id=$1 AND NOT r.is_owner AND NOT EXISTS (SELECT 1 FROM alert_channels c WHERE c.recipient_id = r.id)`;
    await releaseDuty(ctx.db, `SELECT r.id FROM alert_recipients r WHERE ${gone}`, [u.chatId]);
    await ctx.db.query(`DELETE FROM alert_recipients r WHERE ${gone}`, [u.chatId]);
    await ctx.db.query('UPDATE alert_recipients SET chat_id=NULL WHERE chat_id=$1', [u.chatId]);
    await ctx.telegram!.send(u.chatId, `Nie będziesz już dostawać powiadomień ${ctx.config.brand}. / You will no longer get ${ctx.config.brand} notifications. / Du bekommst keine ${ctx.config.brand}-Benachrichtigungen mehr.`);
  } else if (/^\/start/.test(text)) {
    await ctx.telegram!.send(u.chatId, `Otwórz link z panelu ${ctx.config.brand} (Powiadomienia › Kanały), żeby się połączyć. / Open the link from the ${ctx.config.brand} panel to connect. / Öffne den Link aus dem ${ctx.config.brand}-Panel, um dich zu verbinden.`);
  }
  return 0;
}

/** odbiorca konta, który ma już ten czat Telegrama (kanał albo stary `chat_id`); pierwszy wg dołączenia */
async function recipientWithChat(q: Queryable, accountId: string, chatId: string): Promise<{ id: string; name: string } | null> {
  return ((await q.query(
    `SELECT r.id, r.name FROM alert_recipients r LEFT JOIN alert_channels c ON c.recipient_id = r.id AND c.kind='telegram' AND c.address=$2
      WHERE r.account_id=$1 AND (c.id IS NOT NULL OR r.chat_id=$2) ORDER BY r.created_at LIMIT 1`,
    [accountId, chatId],
  )).rows[0] as { id: string; name: string } | undefined) ?? null;
}

/**
 * Czat Telegrama jako kanał: wskazanego odbiorcy (link z `recipientId`), odbiorcy, który już ma ten czat (ponowne /start = włączenie),
 * inaczej nowego odbiorcy o imieniu z Telegrama. `chat_id` na odbiorcy zostaje dla zgodności ze starymi zapytaniami.
 */
async function linkTelegramChat(ctx: Ctx, accountId: string, recipientId: string | null, chatId: string, name: string, now: Date): Promise<void> {
  let rid = recipientId;
  if (rid && !(await ctx.db.query('SELECT 1 FROM alert_recipients WHERE id=$1 AND account_id=$2', [rid, accountId])).rowCount) rid = null;
  if (!rid) rid = (await recipientWithChat(ctx.db, accountId, chatId))?.id ?? null;
  if (!rid) {
    rid = ((await ctx.db.query(
      `INSERT INTO alert_recipients(account_id, chat_id, name, enabled, created_at) VALUES ($1,$2,$3,true,${nextCreatedAt('$4', '$1')}) RETURNING id`,
      [accountId, chatId, name, now],
    )).rows[0] as { id: string }).id;
  } else {
    await ctx.db.query('UPDATE alert_recipients SET enabled=true, chat_id=COALESCE(chat_id, $2) WHERE id=$1', [rid, chatId]);
  }
  await insertChannel(ctx.db, rid, 'telegram', chatId, 10, now, { verified: true });
}

interface ButtonLog {
  id: string; instance_id: string; rule: AlertRule | 'test' | 'resolved'; of_rule: AlertRule | null; at: Date; value: number | null;
  only_recipient: string | null; escalated: boolean; delivery: Delivery | null; acked_at: Date | null; acked_by: string | null; account_id: string; subdomain: string;
  settings: Record<string, any> | null; locale: string; account_tz: string | null; data: GlucoseSnapshot | null; fetch_failed: boolean;
  mode_name: string | null; mode_until: Date | null; mode_snooze_min: number | null;
}
const BUTTON_LOG_SQL = `SELECT l.id, l.instance_id, l.rule, l.of_rule, l.at, l.value, l.only_recipient, l.escalated, l.delivery, l.acked_at, l.acked_by, l.mode_name, l.mode_until, l.mode_snooze_min,
            i.account_id, i.subdomain, i.settings, a.locale, a.timezone AS account_tz, g.data, COALESCE(g.error_at > g.fetched_at, false) AS fetch_failed
       FROM alert_log l JOIN instances i ON i.id = l.instance_id JOIN accounts a ON a.id = i.account_id
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id`;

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

/** akcje na alarmie: „Zajmuję się”, „Drzemka”, „Cofnij”, „Wycisz do końca alarmu” */
export type AlarmAct = 'ack' | 'snooze' | 'undo' | 'mute';
type ButtonAction = AlarmAct | 'invalid';
type PressResult = 'ok' | 'rejected';

/** Każde naciśnięcie: kto, który alarm, akcja, wynik, kanał. Bez tokenu, bez callback id i bez treści wiadomości. */
function logPress(ctx: Ctx, e: { user: string; chatId: string | null; alertId: string | null; action: ButtonAction; result: PressResult; reason: string; via?: ActionVia }) {
  ctx.log.info({ user: e.user, chatId: e.chatId, alertId: e.alertId, action: e.action, result: e.result, reason: e.reason, via: e.via ?? 'telegram' }, 'telegram button');
}

interface PressOut { result: PressResult; reason: string; notify?: boolean }

function familyLabel(log: ButtonLog, loc: AlertLang): string {
  return log.rule === 'test' || log.rule === 'resolved' ? log.rule : ruleLabel(log.rule as AlertRule, loc);
}

/**
 * Krótka notka „X zajmuje się” / „X cofa” do reszty rodziny – na każdym kanale, który NIE dostał kopii alarmu do edycji:
 *  - Telegram: czaty bez kopii (kto ma kopię w `delivery.chats`, widzi edycję oryginału – druga wiadomość tylko by ją dublowała),
 *  - push: wszystkie urządzenia (bez przycisków),
 *  - SMS: tylko odbiorcy, którzy dostali ten alarm SMS-em (koszt; liczy się do limitu, poza bardzo niskim – jak sam alarm, SMS_OUTSIDE_LIMIT),
 *  - e-mail: nie (alarm e-mailem ma link do panelu z historią).
 * Przy dyżurze (`only_recipient`) nikt jej nie dostaje – reszta rodziny alarmu nie widziała. `actor` = kanał, z którego przyszło kliknięcie.
 */
async function tellFamily(ctx: Ctx, log: ButtonLog, actor: { chatId?: string | null; channelId?: string | null; recipientId?: string | null }, text: (loc: AlertLang) => string, now: Date) {
  const edited = new Set(Object.values(log.delivery?.chats ?? {}));
  const plainOf = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const targets = await targetsOf(ctx.db, log.account_id, null, ['telegram', 'push', 'sms'], now);
  // osoba, której telefon z aplikacją dostaje alarmy, dostaje notkę na telefon; jej Telegram alarmu nie dostał (z kopią czat i tak widzi edycję)
  const phoneFirst = new Set(ctx.appPush ? targets.filter((t) => t.phone).map((t) => t.recipient.id) : []);
  const smsTo = new Set(((await ctx.db.query(`SELECT channel_id FROM alert_deliveries WHERE alert_id=$1 AND kind='sms' AND status IN ('sent','delivered','confirmed')`, [log.id])).rows as { channel_id: string | null }[]).map((r) => r.channel_id).filter(Boolean));
  let smsLeft: number | null = null;
  for (const t of targets) {
    if (t.channel.id === actor.channelId) continue;
    // notka w języku tego odbiorcy (jak jego alarm), inaczej konta
    const noteLoc = alertLang(t.recipient.locale ?? log.locale);
    const plain = plainOf(text(noteLoc));
    switch (t.channel.kind) {
      case 'telegram':
        if (!ctx.telegram || t.channel.address === actor.chatId || edited.has(t.channel.address) || phoneFirst.has(t.recipient.id)) continue;
        await ctx.telegram.send(t.channel.address, text(noteLoc), [], { html: true });
        break;
      case 'push': {
        if (t.phone) {
          if (!ctx.appPush) continue;
          await ctx.appPush.send(t.phone.push_token, appNoteData({ key: appAlarmKey(log), id: String(log.id), title: plain, body: '', locale: noteLoc, at: now }), { ttlSec: PUSH_TTL_SEC, priority: 'high' });
          continue;
        }
        if (!ctx.push || !t.device) continue;
        const payload = { v: 1, kind: 'note', id: String(log.id), tag: `alert-${log.id}`, title: plain, body: '', locale: noteLoc, url: `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/alerts`, actions: [], renotify: false };
        await ctx.push.send({ endpoint: t.device.endpoint, p256dh: t.device.p256dh, auth: t.device.auth }, JSON.stringify(payload), { ttlSec: PUSH_TTL_SEC, urgency: 'normal' });
        break;
      }
      case 'sms': {
        if (!ctx.sms || !smsTo.has(t.channel.id)) continue;
        if (smsLeft === null) {
          const u = await smsUsage(ctx, log.account_id, now);
          smsLeft = u.limit - u.used;
        }
        const from = smsSenderFor(ctx.config, t.channel.address);
        const outside = SMS_OUTSIDE_LIMIT.includes(log.rule);
        if ((smsLeft <= 0 && !outside) || !from) continue;
        const res = await ctx.sms.send(t.channel.address, `${ctx.config.brand}: ${plain}`, { from });
        if (res.ok) {
          if (!outside) smsLeft--;
          await recordDelivery(ctx.db, { alertId: log.id, accountId: log.account_id, recipientId: t.recipient.id, channelId: t.channel.id, kind: 'sms', recipientName: t.recipient.name, status: 'sent', providerRef: res.providerRef, at: now });
        }
        break;
      }
      default:
        break;
    }
  }
}

/** edycje kopii alarmu w Telegramie po akcji z dowolnego kanału; `actorChat` = czat, który kliknął (tam zostaje „Cofnij”) */
function telegramEdits(ctx: Ctx, log: ButtonLog, who: string, now: Date, actorChat: { chatId: string; messageId?: number } | null) {
  const zone = tzOf(log.settings, log.account_tz);
  // język kopii = język odbiorcy, do którego czatu poszła (tak jak sama treść alarmu, forRecipient), inaczej konta; jedno zapytanie na serię edycji
  let chatLangs: Promise<Map<string, AlertLang>> | null = null;
  const langOf = async (chat: string): Promise<AlertLang> => {
    chatLangs ??= ctx.db.query(
      `SELECT COALESCE(c.address, r.chat_id) AS address, r.locale FROM alert_recipients r
         LEFT JOIN alert_channels c ON c.recipient_id = r.id AND c.kind = 'telegram'
        WHERE r.account_id = $1 AND (c.id IS NOT NULL OR r.chat_id IS NOT NULL)`,
      [log.account_id],
    ).then((res) => new Map((res.rows as { address: string; locale: string | null }[]).map((x) => [x.address, alertLang(x.locale ?? log.locale)])));
    return (await chatLangs).get(chat) ?? alertLang(log.locale);
  };
  const undoButton = (loc: AlertLang): TelegramButton[] => [{ text: T(loc, 'Cofnij', 'Undo', 'Rückgängig'), data: `u:${log.id}` }];
  const chartOf = (loc: AlertLang) => alarmButtons(ctx, log, loc).filter((b) => b.url);
  const storedText = (messageId: number | undefined) => (messageId != null ? log.delivery?.messages?.[String(messageId)] : undefined);
  const originalText = async (messageId: number | undefined) => storedText(messageId) ?? telegramBody(ctx, log, log, new Date(log.at));
  const copies = () => {
    const ids = new Set<string>([...Object.keys(log.delivery?.messages ?? {}), ...(actorChat?.messageId != null ? [String(actorChat.messageId)] : [])]);
    return [...ids].map((id) => {
      const mid = Number(id);
      const dest = log.delivery?.chats?.[id] ?? (actorChat && mid === actorChat.messageId ? actorChat.chatId : undefined);
      return { mid, dest };
    }).filter((c): c is { mid: number; dest: string } => !!c.dest);
  };
  const claimLine = (loc: AlertLang, by: string, at: Date) => T(loc,
    `✋ ${esc(by)} zajmuje się od ${formatHm(at, zone)}`, `✋ ${esc(by)} is on it since ${formatHm(at, zone)}`, `✋ ${esc(by)} kümmert sich seit ${formatHm(at, zone)} darum`);
  return {
    // Każda kopia z delivery.messages/chats. „Cofnij” tylko u osoby, która potwierdziła; reszta bez przycisków albo z samym „Otwórz wykres”.
    claimAll: async () => {
      for (const c of copies()) {
        const loc = await langOf(c.dest);
        await safeEdit(ctx, c.dest, c.mid, `${await originalText(c.mid)}\n${claimLine(loc, who, now)}`, actorChat && c.dest === actorChat.chatId ? undoButton(loc) : chartOf(loc));
      }
    },
    snooze: async (until: Date) => {
      const hm = formatHm(until, zone);
      const line = (loc: AlertLang) => T(loc, `😴 Drzemka do ${hm}`, `😴 Snooze until ${hm}`, `😴 Schlummern bis ${hm}`);
      if (actorChat) {
        const loc = await langOf(actorChat.chatId);
        await safeEdit(ctx, actorChat.chatId, actorChat.messageId, `${await originalText(actorChat.messageId)}\n${line(loc)}`, undoButton(loc));
        return;
      }
      // drzemka spoza Telegrama: każda kopia dostaje dopisek (bez „Cofnij” – cofa ten, kto kliknął, swoim kanałem)
      for (const c of copies()) {
        const loc = await langOf(c.dest);
        await safeEdit(ctx, c.dest, c.mid, `${await originalText(c.mid)}\n${line(loc)}`, chartOf(loc));
      }
    },
    // wyciszenie do końca alarmu (z aplikacji): każda kopia dostaje dopisek, bez przycisków akcji (cofa ten, kto wyciszył, swoim kanałem)
    muted: async () => {
      const hm = formatHm(now, zone);
      for (const c of copies()) {
        const loc = await langOf(c.dest);
        const line = T(loc, `🔕 ${esc(who)} wycisza alarm do końca (od ${hm})`, `🔕 ${esc(who)} muted the alarm until it ends (since ${hm})`, `🔕 ${esc(who)} hat den Alarm bis zu seinem Ende stummgeschaltet (seit ${hm})`);
        await safeEdit(ctx, c.dest, c.mid, `${await originalText(c.mid)}\n${line}`, chartOf(loc));
      }
    },
    restored: async () => {
      for (const c of copies()) await safeEdit(ctx, c.dest, c.mid, await originalText(c.mid), alarmButtons(ctx, log, await langOf(c.dest)));
    },
    // koniec epizodu (`now` = koniec, AUD-065): każda kopia bez „Zajmuję się”, „Drzemki” i „Cofnij”, zostaje „Otwórz wykres”; kto się zajmował – zostaje
    ended: async () => {
      const hm = formatHm(now, zone);
      for (const c of copies()) {
        const loc = await langOf(c.dest);
        const claim = log.acked_at && log.acked_by ? `\n${claimLine(loc, log.acked_by, new Date(log.acked_at))}` : '';
        const line = T(loc, `✅ Alarm minął o ${hm}`, `✅ Alarm over at ${hm}`, `✅ Alarm vorbei um ${hm}`);
        await safeEdit(ctx, c.dest, c.mid, `${await originalText(c.mid)}${claim}\n${line}`, chartOf(loc));
      }
    },
  };
}

/**
 * Edycje kopii alarmu w Telegramie PO zapisie akcji (AUD-070): poza transakcją, więc wolne API Telegrama (do 10 s na kopię) nie trzyma blokad
 * alert_log / alert_state – ocena i wysyłka alarmów innych kont nie czekają. W tym procesie jedna seria edycji naraz na alarm (pętla Telegrama
 * i następstwa akcji z API chodzą równolegle), a każda bierze AKTUALNY stan: późniejsze Cofnij nie zostaje nadpisane starszą edycją
 * „zajmuje się”, a edycja akcji, którą coś już zastąpiło, nic nie robi. Błąd edycji tylko w logu – akcja jest już zapisana.
 * `resolved` = koniec epizodu tego alarmu (AUD-065): ostateczny, bez sprawdzania stanu.
 */
const copyEdits = new Map<string, Promise<void>>();
async function editCopies(ctx: Ctx, log: ButtonLog, action: AlarmAct | 'resolved', edits: ReturnType<typeof telegramEdits>): Promise<void> {
  const key = String(log.id);
  const run = (copyEdits.get(key) ?? Promise.resolve()).then(async () => {
    const cur = (await ctx.db.query(
      `SELECT l.acked_at, CASE WHEN l.rule = 'test' THEN l.snooze_until ELSE s.snooze_until END AS snooze_until
         FROM alert_log l LEFT JOIN alert_state s ON s.instance_id = l.instance_id AND s.rule = l.rule WHERE l.id = $1`,
      [log.id],
    )).rows[0] as { acked_at: Date | null; snooze_until: Date | null } | undefined;
    if (!cur) return;
    const snoozed = !!cur.snooze_until && new Date(cur.snooze_until).getTime() > ctx.clock.now().getTime();
    if (action === 'resolved') await edits.ended();
    else if (action === 'mute' && isMuted(cur.snooze_until)) await edits.muted();
    else if (action === 'ack' && cur.acked_at) await edits.claimAll();
    else if (action === 'snooze' && snoozed) await edits.snooze(new Date(cur.snooze_until!));
    else if (action === 'undo' && !cur.acked_at && !snoozed) await edits.restored();
  }).catch((e: unknown) => {
    ctx.log.warn({ alert_id: key, action, err: (e as Error).message }, 'alert copies not edited');
  });
  copyEdits.set(key, run);
  try {
    await run;
  } finally {
    if (copyEdits.get(key) === run) copyEdits.delete(key);
  }
}

/**
 * Rdzeń „Zajmuję się” / „Drzemka” / „Cofnij” – wspólny dla Telegrama, SMS, push i e-maila. Zapis pod blokadą wiersza alarmu (i epizodu) i
 * zdarzenie w alert_events z kanałem (`via`) w krótkiej transakcji; edycje kopii w Telegramie robi po commicie `editCopies` (AUD-070).
 * Test nie ma alert_state: potwierdzenie i drzemka żyją tylko na wierszu alert_log.
 */
async function applyAction(ctx: Ctx, log: ButtonLog, action: AlarmAct, who: string, now: Date, via: ActionVia): Promise<PressOut> {
  const snoozeMin = log.mode_snooze_min ?? DEFAULT_SNOOZE_MIN;
  if (action === 'mute' && !muteAllowed(log.rule)) return { result: 'rejected', reason: 'not_mutable' };
  if (log.rule === 'test') {
    return withTx(ctx.db, async (tx) => {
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
        await recordAlertEvent(tx, log.id, 'undo', who, now, via);
        return { result: 'ok', reason: 'undone', notify: !!row.acked_at && !row.only_recipient } satisfies PressOut;
      }
      if (action === 'ack') {
        if (row.acked_at) return { result: 'rejected', reason: 'already' } satisfies PressOut;
        const first = await tx.query(
          `UPDATE alert_log SET acked_at=$2, acked_by=$3 WHERE id=$1 AND acked_at IS NULL RETURNING id`,
          [log.id, now, who],
        );
        if (!first.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
        await recordAlertEvent(tx, log.id, 'ack', who, now, via);
        return { result: 'ok', reason: 'acked', notify: !row.only_recipient } satisfies PressOut;
      }
      if (action === 'mute') {
        if (isMuted(row.snooze_until)) return { result: 'rejected', reason: 'already' } satisfies PressOut;
        await tx.query('UPDATE alert_log SET snooze_until=$2 WHERE id=$1', [log.id, MUTE_UNTIL]);
        await recordAlertEvent(tx, log.id, 'mute', who, now, via);
        return { result: 'ok', reason: 'muted', notify: !row.only_recipient } satisfies PressOut;
      }
      if (snoozeOn) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      const until = new Date(now.getTime() + snoozeMin * 60_000);
      const won = await tx.query(
        `UPDATE alert_log SET snooze_until=$2 WHERE id=$1 AND (snooze_until IS NULL OR snooze_until <= $3) RETURNING snooze_until`,
        [log.id, until, now],
      );
      if (!won.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      await recordAlertEvent(tx, log.id, 'snooze', who, now, via);
      return { result: 'ok', reason: 'snoozed' } satisfies PressOut;
    });
  }
  return withTx(ctx.db, async (tx) => {
    const row = (await tx.query(
      `SELECT acked_at, only_recipient FROM alert_log WHERE id=$1 FOR UPDATE`,
      [log.id],
    )).rows[0] as { acked_at: Date | null; only_recipient: string | null };
    const st = (await tx.query(
      `SELECT since, escalated_at, acked_by, acked_at, snooze_until FROM alert_state WHERE instance_id=$1 AND rule=$2 FOR UPDATE`,
      [log.instance_id, log.rule],
    )).rows[0] as { since: Date; escalated_at: Date | null; acked_by: string | null; acked_at: Date | null; snooze_until: Date | null } | undefined;
    await ctx.hooks?.afterAlertButtonLock?.({ action, alertId: String(log.id) });
    // alarm z bieżącego epizodu (jak w Cofnij): przycisk / link / SMS spod alarmu, który już minął, nie wycisza nowego epizodu tej reguły (AUD-065)
    const current = !!st && new Date(st.since).getTime() <= new Date(log.at).getTime();
    if (action === 'undo') {
      const cleared = await tx.query(
        `UPDATE alert_state SET acked_by=NULL, acked_at=NULL, snooze_until=NULL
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
      await recordAlertEvent(tx, log.id, 'undo', who, now, via);
      return { result: 'ok', reason: 'undone', notify: !!undid.rowCount && !row.only_recipient } satisfies PressOut;
    }
    if (!st || !current) return { result: 'rejected', reason: 'over' } satisfies PressOut;
    if (action === 'mute') {
      // do końca epizodu: wiersz stanu znika, gdy reguła przestaje być spełniona, i z nim wyciszenie; trwająca drzemka też przechodzi w wyciszenie
      if (isMuted(st.snooze_until)) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      await tx.query('UPDATE alert_state SET snooze_until=$3 WHERE instance_id=$1 AND rule=$2', [log.instance_id, log.rule, MUTE_UNTIL]);
      await recordAlertEvent(tx, log.id, 'mute', who, now, via);
      return { result: 'ok', reason: 'muted', notify: !row.only_recipient } satisfies PressOut;
    }
    if (action === 'ack') {
      // potwierdzenie, które jeszcze obowiązuje, zostaje; wygasłe (AUD-007) można złożyć od nowa
      const rule = log.rule as AlertRule; // nie 'test' (osobna ścieżka wyżej); 'resolved' nie ma alert_state, więc odpadł na `!st`
      if (ackActive(rule, st, now.getTime())) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      const expired = new Date(now.getTime() - RULE_DEFS[rule].ackMin * MIN);
      const won = await tx.query(
        `UPDATE alert_state SET acked_by=$3, acked_at=$4 WHERE instance_id=$1 AND rule=$2 AND (acked_by IS NULL OR acked_at IS NULL OR acked_at <= $5) RETURNING acked_by`,
        [log.instance_id, log.rule, who, now, expired],
      );
      if (!won.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
      const first = await tx.query(
        `UPDATE alert_log SET acked_at=$2, acked_by=$3 WHERE id=$1 AND (acked_at IS NULL OR acked_at <= $4) RETURNING id`,
        [log.id, now, who, expired],
      );
      await recordAlertEvent(tx, log.id, 'ack', who, now, via);
      return { result: 'ok', reason: 'acked', notify: !!first.rowCount && !row.only_recipient } satisfies PressOut;
    }
    if (st.snooze_until && new Date(st.snooze_until).getTime() > now.getTime()) return { result: 'rejected', reason: 'already' } satisfies PressOut;
    const until = new Date(now.getTime() + snoozeMin * 60_000);
    const won = await tx.query(
      `UPDATE alert_state SET snooze_until=$3 WHERE instance_id=$1 AND rule=$2 AND (snooze_until IS NULL OR snooze_until <= $4) RETURNING snooze_until`,
      [log.instance_id, log.rule, until, now],
    );
    if (!won.rowCount) return { result: 'rejected', reason: 'already' } satisfies PressOut;
    await recordAlertEvent(tx, log.id, 'snooze', who, now, via);
    return { result: 'ok', reason: 'snoozed' } satisfies PressOut;
  });
}

/** Powiadomienie reszty dopiero po commicie i tylko gdy zapis nadal taki, jaki dała ta akcja (wyścig z Cofnij / ponownym „Zajmuję się”). */
async function afterAction(ctx: Ctx, log: ButtonLog, out: PressOut, who: string, actor: { chatId?: string | null; channelId?: string | null; recipientId?: string | null }, now: Date) {
  if (out.result !== 'ok' || !out.notify || log.only_recipient) return;
  const person = personOf(log.subdomain);
  const w = `<b>${esc(who)}</b>`;
  const what = (loc: AlertLang) => `${esc(person)} · ${esc(familyLabel(log, loc))}`;
  const claimNote = (loc: AlertLang) => T(loc, `✋ ${w} zajmuje się: ${what(loc)}`, `✋ ${w} is on it: ${what(loc)}`, `✋ ${w} kümmert sich darum: ${what(loc)}`);
  const undoNote = (loc: AlertLang) => T(loc, `↩️ ${w} cofa potwierdzenie: ${what(loc)}`, `↩️ ${w} undid the acknowledgement: ${what(loc)}`, `↩️ ${w} hat „Ich kümmere mich“ zurückgenommen: ${what(loc)}`);
  if (out.reason === 'muted') {
    const muteNote = (loc: AlertLang) => T(loc, `🔕 ${w} wycisza alarm do końca: ${what(loc)}`, `🔕 ${w} muted the alarm until it ends: ${what(loc)}`, `🔕 ${w} hat den Alarm bis zu seinem Ende stummgeschaltet: ${what(loc)}`);
    const cur = (await ctx.db.query(
      `SELECT CASE WHEN l.rule = 'test' THEN l.snooze_until ELSE s.snooze_until END AS snooze_until
         FROM alert_log l LEFT JOIN alert_state s ON s.instance_id = l.instance_id AND s.rule = l.rule WHERE l.id = $1`,
      [log.id],
    )).rows[0] as { snooze_until: Date | null } | undefined;
    if (isMuted(cur?.snooze_until)) await tellFamily(ctx, log, actor, muteNote, now);
    return;
  }
  const still = (await ctx.db.query('SELECT acked_at FROM alert_log WHERE id=$1', [log.id])).rows[0] as { acked_at: Date | null } | undefined;
  const acked = !!still?.acked_at;
  if ((out.reason === 'acked' && acked) || (out.reason === 'undone' && !acked)) await tellFamily(ctx, log, actor, out.reason === 'undone' ? undoNote : claimNote, now);
}

/** odpowiedź na akcję z niepotwierdzonego adresu (link w mailu, „1” SMS-em) – nic nie zapisano */
const unverifiedToast = (loc: AlertLang, kind: 'email' | 'sms') => (kind === 'sms'
  ? T(loc, 'Ten numer nie jest jeszcze potwierdzony, więc nic nie zapisaliśmy. Potwierdź go kodem z osobnego SMS-a.', 'This number is not confirmed yet, so nothing was saved. Confirm it with the code from a separate text message.',
    'Diese Nummer ist noch nicht bestätigt, daher wurde nichts gespeichert. Bestätige sie mit dem Code aus einer separaten SMS.')
  : T(loc, 'Ten adres nie jest jeszcze potwierdzony, więc nic nie zapisaliśmy. Potwierdź go linkiem z osobnego maila.', 'This address is not confirmed yet, so nothing was saved. Confirm it with the link from a separate e-mail.',
    'Diese Adresse ist noch nicht bestätigt, daher wurde nichts gespeichert. Bestätige sie mit dem Link aus einer separaten E-Mail.'));

const toastOf = (out: PressOut, loc: AlertLang, snoozeMin: number, ackMin: number) => out.result === 'rejected'
  ? (out.reason === 'cannot' ? T(loc, 'Nie da się już cofnąć.', 'This can no longer be undone.', 'Das lässt sich nicht mehr rückgängig machen.')
    : out.reason === 'over' ? T(loc, 'Ten alarm już minął.', 'This alarm is already over.', 'Dieser Alarm ist schon vorbei.')
      : out.reason === 'not_mutable' ? T(loc, 'Tego alarmu nie da się wyciszyć do końca. „Zajmuję się” wstrzymuje go na 30 min.', 'This alarm cannot be muted until it ends. “On it” pauses it for 30 min.',
        'Dieser Alarm lässt sich nicht bis zu seinem Ende stummschalten. „Ich kümmere mich“ pausiert ihn für 30 Min.')
        : T(loc, 'To już zapisane', 'Already saved', 'Schon gespeichert'))
  : out.reason === 'acked' ? T(loc, `Zapisano: zajmujesz się tym. Ponowienia wstrzymane na ${ackMin} min.`, `Saved: you are on it. Repeats paused for ${ackMin} min.`, `Gespeichert: Du kümmerst dich darum. Wiederholungen pausieren ${ackMin} Min.`)
    : out.reason === 'undone' ? T(loc, 'Cofnięto.', 'Undone.', 'Rückgängig gemacht.')
      : out.reason === 'muted' ? T(loc, 'Wyciszono do końca tego alarmu. Gdy minie i wróci, znowu zadzwoni.', 'Muted until this alarm ends. If it ends and comes back, it rings again.',
        'Stummgeschaltet bis zum Ende dieses Alarms. Endet er und kommt wieder, klingelt er erneut.')
        : T(loc, `Drzemka ${snoozeMin} min.`, `Snoozed for ${snoozeMin} min.`, `Schlummern ${snoozeMin} Min.`);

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
    `${BUTTON_LOG_SQL}
      WHERE l.id=$1 AND EXISTS (
        SELECT 1 FROM alert_recipients r LEFT JOIN alert_channels c ON c.recipient_id = r.id AND c.kind='telegram'
         WHERE r.account_id = i.account_id AND (c.address = $2 OR r.chat_id = $2))`,
    [m[2], chatId],
  )).rows[0] as ButtonLog | undefined;
  if (!log) {
    const known = (await ctx.db.query('SELECT 1 FROM alert_log WHERE id=$1', [m[2]])).rowCount;
    logPress(ctx, { user: name, chatId, alertId: m[2], action, result: 'rejected', reason: known ? 'not_recipient' : 'not_found' });
    await ctx.telegram!.answer(cb.id, '—');
    return;
  }
  const who = name.slice(0, 60);
  const snoozeMin = log.mode_snooze_min ?? DEFAULT_SNOOZE_MIN;
  const ch = (await ctx.db.query(
    `SELECT c.id, c.recipient_id, r.locale FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id WHERE r.account_id=$1 AND c.kind='telegram' AND c.address=$2 LIMIT 1`,
    [log.account_id, chatId],
  )).rows[0] as { id: string; recipient_id: string; locale: string | null } | undefined;
  const out = await applyAction(ctx, log, action, who, now, 'telegram');
  logPress(ctx, { user: name, chatId, alertId: String(log.id), action, result: out.result, reason: out.reason });
  if (out.result === 'ok') await editCopies(ctx, log, action, telegramEdits(ctx, log, who, now, { chatId, messageId: cb.messageId }));
  if (out.result === 'ok' && out.reason === 'acked') await confirmDelivery(ctx.db, log.id, ch?.id ?? null, 'telegram', now);
  await afterAction(ctx, log, out, who, { chatId, channelId: ch?.id ?? null, recipientId: ch?.recipient_id ?? null }, now);
  await ctx.telegram!.answer(cb.id, toastOf(out, alertLang(ch?.locale ?? log.locale), snoozeMin, ackMinOf(log.rule)));
}

/**
 * Akcja spoza Telegrama: z przycisku push / linku w e-mailu (token kanału) albo z odpowiedzi SMS (kanał po numerze). Ten sam rdzeń,
 * te same edycje kopii w Telegramie, ta sama notka do reszty rodziny. Zwraca wynik dla UI (`toast` w języku konta).
 * Kanał e-mail / SMS z niepotwierdzonym adresem (także sprzed migracji 056 w okresie przejściowym) nie może niczego zapisać – `rejected` / `unverified`
 * (AUD-006: obca osoba pod adresem z literówką nie zatrzyma ponowień ani eskalacji).
 */
export async function actOnAlert(ctx: Ctx, o: { alertId: string; channelId: string; action: AlarmAct }): Promise<{ result: PressResult; reason: string; toast: string; by: string }> {
  const now = ctx.clock.now();
  const log = (await ctx.db.query(`${BUTTON_LOG_SQL} WHERE l.id=$1`, [o.alertId])).rows[0] as ButtonLog | undefined;
  if (!log) throw new ProblemError(404, 'alert_not_found', 'No such alarm');
  const ch = (await ctx.db.query(
    `SELECT c.id, c.kind, c.recipient_id, r.name, r.locale, c.verified_at FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id WHERE c.id=$1 AND r.account_id=$2`,
    [o.channelId, log.account_id],
  )).rows[0] as { id: string; kind: ChannelKind; recipient_id: string; name: string; locale: string | null; verified_at: Date | null } | undefined;
  if (!ch) {
    logPress(ctx, { user: '?', chatId: null, alertId: o.alertId, action: o.action, result: 'rejected', reason: 'not_recipient', via: 'panel' });
    throw new ProblemError(404, 'alert_not_found', 'No such alarm');
  }
  // odpowiedź w języku osoby, która kliknęła (jej kanał), inaczej konta
  const loc = alertLang(ch.locale ?? log.locale);
  const who = ch.name.slice(0, 60);
  if ((ch.kind === 'email' || ch.kind === 'sms') && !ch.verified_at) {
    logPress(ctx, { user: who, chatId: null, alertId: String(log.id), action: o.action, result: 'rejected', reason: 'unverified', via: ch.kind });
    return { result: 'rejected', reason: 'unverified', toast: unverifiedToast(loc, ch.kind), by: who };
  }
  const out = await applyAction(ctx, log, o.action, who, now, ch.kind);
  logPress(ctx, { user: who, chatId: null, alertId: String(log.id), action: o.action, result: out.result, reason: out.reason, via: ch.kind });
  if (out.result === 'ok' && out.reason === 'acked') await confirmDelivery(ctx.db, log.id, ch.id, ch.kind, now);
  if (out.result === 'ok' && !canSendHere(ctx)) {
    // API (webhook Twilio, przycisk push, link w e-mailu) nie ma nadawców: edycje kopii w Telegramie i notki do rodziny zostają orchestratorowi
    await queueFollowup(ctx, log, o.action, who, ch.id, !!out.notify, now);
  } else {
    if (out.result === 'ok') await editCopies(ctx, log, o.action, telegramEdits(ctx, log, who, now, null));
    await afterAction(ctx, log, out, who, { channelId: ch.id, recipientId: ch.recipient_id }, now);
  }
  return { result: out.result, reason: out.reason, toast: toastOf(out, loc, log.mode_snooze_min ?? DEFAULT_SNOOZE_MIN, ackMinOf(log.rule)), by: who };
}

/** ten proces może wysyłać (bot, Twilio, Web Push, Firebase): orchestrator i testy; API nie (runtime.ts) */
const canSendHere = (ctx: Ctx) => !!(ctx.telegram || ctx.sms || ctx.push || ctx.appPush);

async function queueFollowup(ctx: Ctx, log: ButtonLog, action: AlarmAct, who: string, channelId: string, notify: boolean, now: Date) {
  await ctx.db.query(
    `INSERT INTO alert_followups(alert_id, action, actor_name, actor_channel_id, notify, at) VALUES ($1,$2,$3,$4,$5,$6)`,
    [log.id, action, who, channelId, notify, now],
  );
}

/** `resolved` = koniec epizodu alarmu `alert_id` (AUD-065): wstawia ocena, `at` = koniec epizodu, bez osoby i bez notki */
interface FollowupRow { id: string; alert_id: string; action: AlarmAct | 'resolved'; actor_name: string; actor_channel_id: string | null; notify: boolean; at: Date }
/** czas kroku następstw w ticku (co najmniej jedno następstwo): koniec długiego epizodu to dziesiątki edycji – reszta w następnym ticku, a ocena alarmów nie czeka */
const FOLLOWUP_BUDGET_MS = 15_000;

/**
 * Scheduler (tick opieki): następstwa akcji przyjętych przez API – edycje kopii alarmu w Telegramie i notki „X zajmuje się” / „X cofa” dla reszty
 * rodziny (Telegram, push, SMS), czyli to, co przy akcji z Telegrama dzieje się od razu w procesie z botem. Liczone z AKTUALNEGO stanu alarmu
 * (akcja, po której przyszła inna, nie zostawia nieaktualnej linii), w kolejności zapisu; błąd jednego następstwa nie rusza reszty ani samej akcji.
 * Edycje po końcu epizodu (`resolved`) idą po następstwach akcji: notka „X zajmuje się” nie czeka za kopiami długiego epizodu.
 */
export async function flushFollowups(ctx: Ctx, opts: { max?: number; budgetMs?: number } = {}): Promise<{ done: number }> {
  if (!canSendHere(ctx)) return { done: 0 };
  const started = Date.now();
  let done = 0;
  for (let n = 0; n < (opts.max ?? 50) && (n === 0 || Date.now() - started < (opts.budgetMs ?? FOLLOWUP_BUDGET_MS)); n++) {
    const now = ctx.clock.now();
    const f = (await ctx.db.query(
      `UPDATE alert_followups SET claimed_until = $2
        WHERE id = (SELECT id FROM alert_followups WHERE done_at IS NULL AND (claimed_until IS NULL OR claimed_until <= $1) ORDER BY action = 'resolved', id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, alert_id, action, actor_name, actor_channel_id, notify, at`,
      [now, new Date(now.getTime() + CLAIM_MS)],
    )).rows[0] as FollowupRow | undefined;
    if (!f) break;
    try {
      await runFollowup(ctx, f, now);
    } catch (e) {
      ctx.log.error({ followup: f.id, err: (e as Error).message }, 'alert follow-up failed'); // informacja dla rodziny, nie stan alarmu: bez ponowień
    }
    await ctx.db.query('UPDATE alert_followups SET done_at=$2 WHERE id=$1', [f.id, now]);
    done++;
  }
  return { done };
}

async function runFollowup(ctx: Ctx, f: FollowupRow, now: Date): Promise<void> {
  const log = (await ctx.db.query(`${BUTTON_LOG_SQL} WHERE l.id=$1`, [f.alert_id])).rows[0] as ButtonLog | undefined;
  if (!log) return;
  await editCopies(ctx, log, f.action, telegramEdits(ctx, log, f.actor_name, new Date(f.at), null));
  if (f.action === 'ack' || f.action === 'undo' || f.action === 'mute') {
    await afterAction(ctx, log, { result: 'ok', reason: f.action === 'ack' ? 'acked' : f.action === 'mute' ? 'muted' : 'undone', notify: f.notify }, f.actor_name, { channelId: f.actor_channel_id }, now);
  }
}

/** POST /v1/alerts/act – token z push / e-maila (bez logowania: odbiorca nie musi mieć konta) */
export async function actWithToken(ctx: Ctx, b: z.infer<typeof actBody>) {
  const t = parseActionToken(ctx.config.jwtSecret, b.token, ctx.clock.now());
  if (!t) throw new ProblemError(401, 'invalid_token', 'The link has expired or is invalid');
  const r = await actOnAlert(ctx, { alertId: t.alertId, channelId: t.channelId, action: b.action });
  return { ok: r.result === 'ok', reason: r.reason, message: r.toast };
}

/**
 * POST /v1/app/receipt: token akcji z treści alarmu (ten sam co przy przyciskach), telefon, który go dostał, i czy go pokazał (`shown: false` – powiadomienia
 * aplikacji albo kanał alarmów wyłączone w telefonie; aplikacja sprzed 0.5.1 pola nie wysyła)
 */
export const appReceiptBody = z.object({ token: z.string().min(20).max(200), device: z.string().uuid(), shown: z.boolean().optional() }).strict();

/**
 * POST /v1/app/receipt – usługa Firebase w aplikacji potwierdza odbiór alarmu zaraz po jego przyjściu, także przy zamkniętej aplikacji (bez sesji: token
 * akcji z treści alarmu, jak przycisk). Doręczenie na ten telefon przechodzi z `sent` na `delivered` (historia w panelu; od niego zależy, czy idzie zapas:
 * Telegram i SMS, B11). Telefon, który alarm dostał, ale go nie pokazał (wyłączone powiadomienia), to doręczenie nieudane (`failed`, `notifications_off`):
 * zapas tej osoby idzie od razu, bez czekania. Telefon, który odbiera alarmy, żyje – jego sesja się przesuwa (extendPhoneSession). Nieznany telefon albo
 * doręczenie już potwierdzone (`delivered`, `confirmed`) – bez zmian i bez błędu (ponowienie z telefonu nic nie psuje).
 */
export async function appReceipt(ctx: Ctx, b: z.infer<typeof appReceiptBody>): Promise<void> {
  const now = ctx.clock.now();
  const t = parseActionToken(ctx.config.jwtSecret, b.token, now);
  if (!t) throw new ProblemError(401, 'invalid_token', 'The alarm token has expired or is invalid');
  const shown = b.shown !== false;
  const r = await ctx.db.query(
    `UPDATE alert_deliveries SET status=$5, error=$6, updated_at=$4 WHERE alert_id=$1 AND channel_id=$2 AND kind='push' AND provider_ref=$3 AND status='sent'`,
    [t.alertId, t.channelId, appDeliveryRef(b.device), now, shown ? 'delivered' : 'failed', shown ? null : 'notifications_off'],
  );
  if (!r.rowCount) return;
  if (!shown) {
    await ctx.db.query(
      `UPDATE alert_deliveries SET due_at=$3, updated_at=$3 WHERE alert_id=$1 AND status='waiting' AND recipient_id = (SELECT recipient_id FROM alert_channels WHERE id=$2)`,
      [t.alertId, t.channelId, now],
    );
  }
  await extendPhoneSession(ctx.db, b.device, now);
}

/**
 * Kanał push odbiorcy, którym jest telefon (zakładany, gdy go nie ma – bez włączania wyłączonego): przez niego idą akcje z aplikacji, jak przycisk push.
 * Telefon właściciela – kanał właściciela; telefon opiekuna (B8) – kanał jego odbiorcy, więc „Zajmuję się” podpisuje imię opiekuna.
 */
async function phonePushChannel(ctx: Ctx, accountId: string, recipientId: string | null, now: Date): Promise<string> {
  const find = async () => (await ctx.db.query(
    `SELECT c.id FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id
      WHERE r.account_id=$1 AND ($3::uuid IS NULL AND r.is_owner OR r.id = $3::uuid) AND c.kind='push' AND c.address=$2 LIMIT 1`,
    [accountId, PUSH_DEVICES_ADDRESS, recipientId],
  )).rows[0] as { id: string } | undefined;
  const have = await find();
  if (have) return have.id;
  if (recipientId) {
    await ctx.db.query(
      `INSERT INTO alert_channels(recipient_id, kind, address, priority, enabled, verified_at, created_at) VALUES ($1,'push',$2,5,false,$3,$3)
       ON CONFLICT (recipient_id, kind, address) DO NOTHING`,
      [recipientId, PUSH_DEVICES_ADDRESS, now],
    );
  } else {
    await withTx(ctx.db, (tx) => ensurePushChannel(tx, accountId, now));
  }
  return (await find())!.id;
}

/**
 * POST /v1/app/alerts/{id}/act – „Zajmuję się” / „Drzemka” / „Cofnij” z ekranu alarmu w aplikacji. Ten sam rdzeń co przycisk push (`via` = push, potwierdza
 * doręczenie push, notka „X zajmuje się” do reszty rodziny); kto kliknął = odbiorca tego telefonu: właściciel albo opiekun (`recipientId`, B8). Alarm innego
 * konta = 404. Telefon opiekuna bez kanału push (alarmy wyłączone) dostaje kanał wyłączony – tylko do podpisu kliknięcia, bez alarmów.
 */
export async function actFromApp(ctx: Ctx, accountId: string, alertId: string, action: AlarmAct, recipientId: string | null = null) {
  const now = ctx.clock.now();
  const own = /^\d{1,18}$/.test(alertId)
    ? (await ctx.db.query('SELECT 1 FROM alert_log l JOIN instances i ON i.id = l.instance_id WHERE l.id=$1 AND i.account_id=$2', [alertId, accountId])).rowCount
    : 0;
  if (!own) throw new ProblemError(404, 'alert_not_found', 'No such alarm');
  const r = await actOnAlert(ctx, { alertId, channelId: await phonePushChannel(ctx, accountId, recipientId, now), action });
  return { ok: r.result === 'ok', reason: r.reason, message: r.toast };
}

/**
 * Telefon z żywą sesją: czy dzwoni i odbiorca, któremu dzwoni – opiekun: jego odbiorca, właściciel: odbiorca-właściciel (`create` zakłada go przy pierwszej
 * potrzebie, odczyt bez `create` zwraca null, gdy go jeszcze nie ma).
 */
async function phoneRecipient(ctx: Ctx, accountId: string, deviceId: string, now: Date, create: boolean): Promise<{ recipientId: string | null; ringing: boolean }> {
  const d = (await ctx.db.query(
    `SELECT d.role, d.recipient_id, ${ringingPhoneSql('d', '$3')} AS ringing FROM app_devices d WHERE d.id=$1 AND d.account_id=$2 AND d.revoked_at IS NULL`,
    [deviceId, accountId, now],
  )).rows[0] as { role: 'owner' | 'caregiver'; recipient_id: string | null; ringing: boolean } | undefined;
  if (!d) throw new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again');
  if (d.role === 'caregiver' && d.recipient_id) return { recipientId: d.recipient_id, ringing: d.ringing };
  const owner = create
    ? (await ownerRecipient(ctx.db, accountId, now)).id
    : ((await ctx.db.query('SELECT id FROM alert_recipients WHERE account_id=$1 AND is_owner ORDER BY created_at LIMIT 1', [accountId])).rows[0]?.id as string | undefined) ?? null;
  return { recipientId: owner, ringing: d.ringing };
}

/**
 * POST /v1/app/device/test-alarm – „Wyślij alarm testowy” w aplikacji: test tylko kanałem push odbiorcy tego telefonu (właściciel: jego telefony i przeglądarki,
 * opiekun: jego telefony), bez Telegrama, SMS-a i e-maili rodziny. Telefon, który prosi, musi mieć włączone alarmy i token Firebase – inaczej
 * 409 `phone_alarms_off` (test nie miałby gdzie zadzwonić).
 */
export async function sendPhoneTestAlarm(ctx: Ctx, accountId: string, deviceId: string) {
  const now = ctx.clock.now();
  const phone = await phoneRecipient(ctx, accountId, deviceId, now, true);
  if (!phone.ringing) throw new ProblemError(409, 'phone_alarms_off', 'Turn on alarms on this phone first (and let the app register for push)');
  return sendTest(ctx, accountId, undefined, { pushOnly: true, onlyRecipient: phone.recipientId ?? undefined });
}

/**
 * Ostatni alarm testowy, który mógł dojść do tego telefonu (GET /v1/app/device → `lastTest`, ekran „Ten telefon”; właściciel 10.10.2026: wynik testu ma tam
 * zostać): test z panelu (do wszystkich) albo z telefonu tego samego odbiorcy – test z telefonu babci nie jest „pominięty” u rodziców.
 * `queued` – czeka na wysyłkę (pętla co 15 s), `sent` – Firebase go przyjął, `delivered` – telefon potwierdził odbiór, `confirmed` – odpowiedź z kanału push
 * („Zajmuję się”), `failed` / `skipped` – nieudana wysyłka do tego telefonu, `missed` – wysyłka skończona bez tego telefonu (np. alarmy były w nim wyłączone).
 */
export async function lastPhoneTest(ctx: Ctx, accountId: string, deviceId: string) {
  const { recipientId } = await phoneRecipient(ctx, accountId, deviceId, ctx.clock.now(), false);
  const r = (await ctx.db.query(
    `SELECT l.id, l.at, l.status AS log_status, d.status, d.updated_at
       FROM alert_log l JOIN instances i ON i.id = l.instance_id
       LEFT JOIN LATERAL (SELECT status, updated_at FROM alert_deliveries WHERE alert_id = l.id AND kind = 'push' AND provider_ref = $2 ORDER BY id DESC LIMIT 1) d ON true
      WHERE i.account_id = $1 AND l.rule = 'test' AND (l.only_recipient IS NULL OR l.only_recipient = $3) ORDER BY l.at DESC, l.id DESC LIMIT 1`,
    [accountId, appDeliveryRef(deviceId), recipientId],
  )).rows[0] as { id: string; at: Date; log_status: string; status: string | null; updated_at: Date | null } | undefined;
  if (!r) return null;
  return {
    id: String(r.id), at: new Date(r.at).toISOString(), status: r.status ?? (r.log_status === 'queued' ? 'queued' : 'missed'),
    updatedAt: new Date(r.updated_at ?? r.at).toISOString(),
  };
}

/** okno, w którym „1” / „2” z numeru dotyczy ostatniego alarmu wysłanego na ten numer */
const SMS_REPLY_WINDOW_MS = 12 * 3_600_000;

/**
 * Webhook Twilio (wiadomość przychodząca): `1` = Zajmuję się, `2` = Drzemka, `0` / STOP = wyłącz kanał. Dotyczy ostatniego alarmu
 * wysłanego SMS-em na ten numer w ciągu 12 h. Raz na MessageSid (Twilio ponawia webhooki). Zwraca, co zrobiono (do logu i testów).
 */
/** wiersz `pending` starszy niż to to obsługa przerwana awarią procesu: ponowienie webhooka może ją przejąć (świeży `pending` = ktoś właśnie ją obsługuje) */
const SMS_PENDING_STALE_MS = 60_000;

export async function handleSmsInbound(ctx: Ctx, m: { sid: string; from: string; body: string }): Promise<{ handled: string; reply?: string }> {
  const now = ctx.clock.now();
  const from = m.from.trim();
  const body = m.body.trim().toLowerCase();
  const sid = m.sid || `local-${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  // MessageSid zajmuje jedna obsługa (Twilio ponawia webhooki); `pending` starszy niż SMS_PENDING_STALE_MS można przejąć (obsługa przerwana awarią procesu)
  const claimed = await ctx.db.query(
    `INSERT INTO sms_inbound(provider_ref, from_number, body, handled, at) VALUES ($1,$2,$3,'pending',$4)
     ON CONFLICT (provider_ref) DO UPDATE SET at = EXCLUDED.at, from_number = EXCLUDED.from_number, body = EXCLUDED.body
       WHERE sms_inbound.handled = 'pending' AND sms_inbound.at < $5
     RETURNING provider_ref`,
    [sid, from, body.slice(0, 160), now, new Date(now.getTime() - SMS_PENDING_STALE_MS)],
  );
  if (!claimed.rowCount) return { handled: 'duplicate' };
  try {
    return await processSmsReply(ctx, { sid, from, body, now });
  } catch (e) {
    // obsługa przerwana błędem (baza, sieć): zwalniamy MessageSid, żeby ponowienie webhooka przez Twilio po 5xx dostało prawdziwą obsługę, a nie „duplicate”;
    // dawniej wiersz zostawał `pending`, więc „1” ginęło po chwilowym błędzie, a alarm dalej się powtarzał (QA Q6)
    await ctx.db.query(`DELETE FROM sms_inbound WHERE provider_ref=$1 AND handled='pending'`, [sid]).catch(() => undefined);
    throw e;
  }
}

async function processSmsReply(ctx: Ctx, m: { sid: string; from: string; body: string; now: Date }): Promise<{ handled: string; reply?: string }> {
  const { sid, from, body, now } = m;
  // dedupe starszy niż 30 dni nie jest już potrzebny (Twilio ponawia webhooki godzinami, nie tygodniami)
  await ctx.db.query(`DELETE FROM sms_inbound WHERE at < $1`, [new Date(now.getTime() - 30 * 86_400_000)]);
  const finish = async (handled: string) => {
    await ctx.db.query('UPDATE sms_inbound SET handled=$2 WHERE provider_ref=$1', [sid, handled]);
    return { handled };
  };
  const chans = (await ctx.db.query(
    `SELECT c.id, c.recipient_id, r.account_id, r.name, c.verified_at, COALESCE(r.locale, a.locale) AS locale FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id JOIN accounts a ON a.id = r.account_id
      WHERE c.kind='sms' AND c.address=$1 ORDER BY c.created_at`,
    [from],
  )).rows as { id: string; recipient_id: string; account_id: string; name: string; verified_at: Date | null; locale: string }[];
  if (!chans.length) return finish('unknown_number');
  // wypis działa zawsze, także z niepotwierdzonego numeru
  if (body === 'stop' || body === '0') {
    await ctx.db.query(`UPDATE alert_channels SET enabled=false WHERE kind='sms' AND address=$1`, [from]);
    return finish('stopped');
  }
  const action = body === '1' ? 'ack' : body === '2' ? 'snooze' : body === '3' ? 'undo' : null;
  if (!action) return finish('ignored');
  // „1” / „2” tylko z potwierdzonego numeru (AUD-006); niepotwierdzony dostaje w odpowiedzi wyjaśnienie, że nic nie zapisano
  const verified = chans.filter((c) => c.verified_at);
  if (!verified.length) return { ...(await finish('unverified')), reply: `${ctx.config.brand}: ${unverifiedToast(alertLang(chans[0]!.locale), 'sms')}` };
  const last = (await ctx.db.query(
    `SELECT d.alert_id, d.channel_id FROM alert_deliveries d WHERE d.channel_id = ANY($1::uuid[]) AND d.kind='sms' AND d.status IN ('sent','delivered','confirmed') AND d.at >= $2
      ORDER BY d.at DESC, d.id DESC LIMIT 1`,
    [verified.map((c) => c.id), new Date(now.getTime() - SMS_REPLY_WINDOW_MS)],
  )).rows[0] as { alert_id: string; channel_id: string } | undefined;
  if (!last) return finish('no_recent_alert');
  const r = await actOnAlert(ctx, { alertId: String(last.alert_id), channelId: last.channel_id, action });
  const out = await finish(`${action}:${r.result}:${r.reason}`);
  // „1” / „2” do alarmu, który już minął (AUD-065): odpowiedź w treści webhooka (TwiML), inaczej odpowiadający myśli, że wyciszył bieżący
  return r.reason === 'over' ? { ...out, reply: `${ctx.config.brand}: ${r.toast}` } : out;
}

/** Webhook Twilio (status doręczenia): delivered / undelivered / failed, z ceną gdy znana – do historii i kosztu per konto */
export async function handleSmsStatus(ctx: Ctx, s: { sid: string; status: string; errorCode?: string | null; price?: string | null; priceUnit?: string | null }): Promise<{ updated: boolean }> {
  const now = ctx.clock.now();
  const st = s.status.toLowerCase();
  if (st === 'delivered' || st === 'read') return { updated: await updateDeliveryByProvider(ctx.db, s.sid, { status: 'delivered', price: s.price ?? null, currency: s.priceUnit ?? null }, now) };
  if (st === 'undelivered' || st === 'failed') return { updated: await updateDeliveryByProvider(ctx.db, s.sid, { status: 'failed', error: s.errorCode ? `twilio_${s.errorCode}` : 'undelivered', price: s.price ?? null, currency: s.priceUnit ?? null }, now) };
  // queued / sending / sent: tylko cena, jeśli przyszła
  if (s.price) {
    await ctx.db.query(`UPDATE alert_deliveries SET cost_micros=$2, cost_currency=$3, updated_at=$4 WHERE provider_ref=$1 AND kind='sms'`, [s.sid, Math.round(Math.abs(Number(s.price)) * 1_000_000), (s.priceUnit ?? 'USD').toUpperCase(), now]);
  }
  return { updated: false };
}

/**
 * Pętla opieki (shifts.ts, raport z nocy itp.): wiadomość tekstowa do odbiorców konta kanałami bezpłatnymi (Telegram HTML, push), bez SMS
 * (koszt) i bez e-maila. `ids` = tylko ci odbiorcy (null = wszyscy włączeni). `build` składa treść w języku odbiorcy (jego ustawienie, inaczej konta).
 */
export async function notifyRecipients(ctx: Ctx, accountId: string, ids: string[] | null, msg: { build: (loc: AlertLang) => { html: string; title: string }; url?: string }): Promise<number> {
  let n = 0;
  await syncLegacyChats(ctx.db, accountId);
  const targets = (await targetsOf(ctx.db, accountId, null, ['telegram', 'push'], ctx.clock.now())).filter((t) => !ids || ids.includes(t.recipient.id));
  // osoba z telefonem, który dostaje alarmy: notka tylko na telefon, jak alarm (chyba że w ustawieniach „od razu”: wtedy wszystko naraz)
  const phoneFirst = new Set(ctx.appPush && targets.some((t) => t.phone) && (await smsFallbackMinOf(ctx.db, accountId)) > 0 ? targets.filter((t) => t.phone).map((t) => t.recipient.id) : []);
  const accountLocale = targets.length ? ((await ctx.db.query('SELECT locale FROM accounts WHERE id=$1', [accountId])).rows[0] as { locale: string | null } | undefined)?.locale ?? null : null;
  const plainOf = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  for (const t of targets) {
    const loc = alertLang(t.recipient.locale ?? accountLocale);
    const m = msg.build(loc);
    if (t.channel.kind === 'telegram' && ctx.telegram) {
      if (phoneFirst.has(t.recipient.id)) continue;
      const res = await ctx.telegram.send(t.channel.address, m.html, [], { html: true });
      if (res.ok) n++;
    } else if (t.channel.kind === 'push' && ctx.appPush && t.phone) {
      const plain = plainOf(m.html);
      const body = plain.startsWith(m.title) ? plain.slice(m.title.length).trim() : plain;
      const res = await ctx.appPush.send(t.phone.push_token, appNoteData({ key: `note-${accountId}`, id: `note-${ctx.clock.now().getTime()}`, title: m.title, body, locale: loc, at: ctx.clock.now() }), { ttlSec: 6 * 3600, priority: 'normal' });
      if (res.ok) n++;
    } else if (t.channel.kind === 'push' && ctx.push && t.device) {
      const payload = { v: 1, kind: 'note', id: `note-${Date.now()}`, tag: `note-${accountId}`, title: m.title, body: plainOf(m.html), locale: loc, url: msg.url ?? `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard`, actions: [], renotify: false };
      const res = await ctx.push.send({ endpoint: t.device.endpoint, p256dh: t.device.p256dh, auth: t.device.auth }, JSON.stringify(payload), { ttlSec: 6 * 3600, urgency: 'normal' });
      if (res.ok) n++;
    }
  }
  return n;
}
