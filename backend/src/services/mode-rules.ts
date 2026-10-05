import type { Queryable } from '../db.js';

/*
 * Tryby alarmów: JEDNO miejsce z granicami i regułą łączenia „bazowe ⊕ tryb”. Bezpieczeństwo zdrowotne, więc ostrożnie:
 *
 *  1. Tryb zmienia WYŁĄCZNIE próg „niski cukier” (`low`), próg „wysoki cukier” (`high`) i długość drzemki tych dwóch alarmów.
 *     Pozostałe reguły (w tym „bardzo niski cukier” `urgent_low` i „brak danych” `no_data`) są poza jego zasięgiem: funkcje
 *     poniżej ich nie ruszają, nawet gdyby wiersz w bazie miał inne wartości. Tryb nigdy niczego nie włącza ani nie wyłącza.
 *  2. Efektywny próg niski = max(ustawienie osoby, tryb): tryb może go tylko PODNIEŚĆ (wcześniejsze ostrzeżenie, np. sport),
 *     nigdy obniżyć poniżej tego, co osoba ustawiła sama. Wartość trybu jest dodatkowo ograniczona do 60–120 mg/dL.
 *  3. Efektywny próg wysoki = wartość trybu w granicach 140–350 mg/dL (może być niższy albo wyższy niż osoby, ale nie wyżej
 *     niż 350: powyżej tego ryzyko kwasicy rośnie, więc alarm zawsze zostaje).
 *  4. Drzemka 5–30 min (domyślnie 15) dotyczy tylko `low` i `high`. „Bardzo niski” i „brak danych” zawsze mają 15 min.
 *  5. Silnik czyta tryb tylko z aktywacji: niezakończonej, w oknie `started_at <= teraz < ends_at` i dla subskrypcji z funkcją
 *     `screen_modes`. Utrata funkcji oznacza powrót do progów bazowych (aktywacja jest wtedy zamykana).
 *
 * Wartości liczbowe w mg/dL niezależnie od jednostek instancji (jak progi w `alert_rules`). Te same granice są w CHECK migracji 033
 * i w walidacji API; tu jest trzecia warstwa: przycięcie przy odczycie przez silnik.
 * GRANICE SĄ DO ZATWIERDZENIA PRZEZ WŁAŚCICIELA (konserwatywne wartości pierwszej wersji, zmiana to edycja jednej stałej i migracji).
 */

export const MODE_LIMITS = {
  /** próg „niski cukier”, mg/dL */
  low: { min: 60, max: 120 },
  /** próg „wysoki cukier”, mg/dL */
  high: { min: 140, max: 350 },
  /** drzemka alarmów low i high, minuty */
  snoozeMin: { min: 5, max: 30 },
  nameMax: 40,
  maxModesPerPerson: 12,
  /** najkrótsze i najdłuższe trwanie aktywacji; bez jawnego końca serwer daje maksimum */
  minActiveMs: 5 * 60_000,
  maxActiveMs: 7 * 86_400_000,
  historyLimit: 20,
} as const;

/** drzemka alarmów bez trybu (jak SNOOZE_MS w alerts.ts) */
export const DEFAULT_SNOOZE_MIN = 15;
/** reguły, w których tryb zmienia próg i drzemkę; wszystkie pozostałe są poza zasięgiem trybu */
export const MODE_TUNABLE_RULES: readonly string[] = ['low', 'high'];

export const MODE_KINDS = ['day', 'illness', 'activity'] as const;
export type ModeKind = (typeof MODE_KINDS)[number];

export interface ModeValues { lowThreshold: number | null; highThreshold: number | null; snoozeMin: number | null }

/**
 * Gotowe szablony: klient tworzy z nich zwykły, edytowalny tryb (nazwy są po stronie interfejsu). Wartości konserwatywne:
 * żaden szablon nie zmniejsza czułości alarmów względem ustawień fabrycznych (niski 70, wysoki 250), a test tego pilnuje.
 * Sport: ostrzeżenie o niskim cukrze wcześniej (opóźnione niedocukrzenia po wysiłku). Choroba: czulsze alarmy jak w makiecie
 * „Dzień choroby” (niski poniżej 80, wysoki powyżej 200). Noc: ostrzeżenie o niskim cukrze wcześniej. Czas trwania (np. 3 dni
 * dla choroby) wybiera klient przy włączeniu.
 */
export const MODE_PRESETS: readonly ({ key: 'sport' | 'illness' | 'night'; kind: ModeKind } & ModeValues)[] = [
  { key: 'sport', kind: 'activity', lowThreshold: 90, highThreshold: null, snoozeMin: null },
  { key: 'illness', kind: 'illness', lowThreshold: 80, highThreshold: 200, snoozeMin: null },
  { key: 'night', kind: 'day', lowThreshold: 80, highThreshold: null, snoozeMin: null },
];

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** liczba całkowita w granicach albo null (brak, NaN, nie-liczba: ignorujemy, czyli bez zmiany progu) */
function pick(x: unknown, b: { min: number; max: number }): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? clamp(Math.round(x), b.min, b.max) : null;
}

/** Trzecia warstwa: przycięcie wartości trybu do granic niezależnie od tego, co jest w bazie. */
export function sanitizeMode(v: ModeValues): ModeValues {
  return { lowThreshold: pick(v.lowThreshold, MODE_LIMITS.low), highThreshold: pick(v.highThreshold, MODE_LIMITS.high), snoozeMin: pick(v.snoozeMin, MODE_LIMITS.snoozeMin) };
}

/** Efektywny próg niski: tryb może go tylko podnieść względem ustawienia osoby. */
export function effectiveLow(baseLow: number, mode: ModeValues | null): number {
  const m = mode ? sanitizeMode(mode).lowThreshold : null;
  return m === null ? baseLow : Math.max(baseLow, m);
}

/** Efektywny próg wysoki: wartość trybu w granicach (może być niższa albo wyższa niż osoby). */
export function effectiveHigh(baseHigh: number, mode: ModeValues | null): number {
  const m = mode ? sanitizeMode(mode).highThreshold : null;
  return m === null ? baseHigh : m;
}

/** Efektywna drzemka alarmu w minutach: tryb działa tylko dla `low` i `high`, reszta zawsze 15. */
export function snoozeMinFor(rule: string, mode: ModeValues | null): number {
  if (!mode || !MODE_TUNABLE_RULES.includes(rule)) return DEFAULT_SNOOZE_MIN;
  return sanitizeMode(mode).snoozeMin ?? DEFAULT_SNOOZE_MIN;
}
export const snoozeMsFor = (rule: string, mode: ModeValues | null) => snoozeMinFor(rule, mode) * 60_000;

/**
 * Reguły osoby po nałożeniu trybu. Zmienia TYLKO `threshold` reguł `low` i `high`; `enabled`, kanały i wszystkie inne reguły
 * zostają dokładnie takie, jakie były. Nie mutuje wejścia.
 */
export function applyModeToRules<T extends { rule: string; threshold: number }>(rules: readonly T[], mode: ModeValues | null): T[] {
  if (!mode) return rules.map((r) => ({ ...r }));
  return rules.map((r) => {
    if (r.rule === 'low') return { ...r, threshold: effectiveLow(r.threshold, mode) };
    if (r.rule === 'high') return { ...r, threshold: effectiveHigh(r.threshold, mode) };
    return { ...r };
  });
}

/** Błędy walidacji wartości trybu (API, ścisłe: poza granicami to błąd, nie przycięcie). */
export function validateModeValues(v: ModeValues): { field: string; code: 'out_of_range'; message: string }[] {
  const out: { field: string; code: 'out_of_range'; message: string }[] = [];
  const chk = (field: string, x: number | null, b: { min: number; max: number }) => {
    if (x !== null && (!Number.isInteger(x) || x < b.min || x > b.max)) out.push({ field, code: 'out_of_range', message: `${b.min}–${b.max}` });
  };
  chk('lowThreshold', v.lowThreshold, MODE_LIMITS.low);
  chk('highThreshold', v.highThreshold, MODE_LIMITS.high);
  chk('snoozeMin', v.snoozeMin, MODE_LIMITS.snoozeMin);
  return out;
}

// ------------------------------------------------------------------------------------------------ odczyt z bazy (silnik)

export interface ActiveMode extends ModeValues {
  id: string;
  modeId: string | null;
  name: string;
  kind: ModeKind;
  startedAt: Date;
  endsAt: Date;
  openEnded: boolean;
  startedBy: string;
}

interface ActivationRow {
  id: string; mode_id: string | null; name: string; kind: ModeKind; low_threshold: number | null; high_threshold: number | null; snooze_min: number | null;
  started_at: Date; ends_at: Date; open_ended: boolean; started_by: string;
}

/** Warunek „subskrypcja instancji ma funkcję screen_modes w chwili $2”. Wspólny dla odczytu i zamykania aktywacji. */
const ENTITLED_SQL = `EXISTS (
  SELECT 1 FROM instances i JOIN subscription_entitlements e ON e.subscription_id = i.subscription_id
   WHERE i.id = a.instance_id AND e.feature_key = 'screen_modes' AND (e.valid_until IS NULL OR e.valid_until > $2))`;

export function toActiveMode(r: ActivationRow): ActiveMode {
  const v = sanitizeMode({ lowThreshold: r.low_threshold, highThreshold: r.high_threshold, snoozeMin: r.snooze_min });
  return { id: r.id, modeId: r.mode_id, name: r.name, kind: r.kind, ...v, startedAt: new Date(r.started_at), endsAt: new Date(r.ends_at), openEnded: r.open_ended, startedBy: r.started_by };
}

/**
 * Tryb obowiązujący teraz albo null. Jedyne źródło prawdy dla silnika alarmów, panelu i banera: aktywacja niezakończona,
 * `started_at <= teraz < ends_at` (w chwili `ends_at` tryb już nie działa) i subskrypcja z funkcją `screen_modes`.
 */
export async function loadActiveMode(db: Queryable, instanceId: string, now: Date): Promise<ActiveMode | null> {
  const r = (await db.query(
    `SELECT a.id, a.mode_id, a.name, a.kind, a.low_threshold, a.high_threshold, a.snooze_min, a.started_at, a.ends_at, a.open_ended, a.started_by
       FROM alert_mode_activations a
      WHERE a.instance_id = $1 AND a.ended_at IS NULL AND a.started_at <= $2 AND a.ends_at > $2 AND ${ENTITLED_SQL}
      ORDER BY a.started_at DESC LIMIT 1`,
    [instanceId, now],
  )).rows[0] as ActivationRow | undefined;
  return r ? toActiveMode(r) : null;
}

/**
 * Zamyka aktywacje, które przestały obowiązywać: minął `ends_at` (powód `expired`, koniec = `ends_at`) albo subskrypcja
 * straciła funkcję `screen_modes` (powód `entitlement`, koniec = teraz). Wołane z silnika alarmów co tick, więc działa bez
 * otwartej aplikacji. To tylko porządek w historii: silnik i tak nie stosuje takiej aktywacji (`loadActiveMode`).
 */
export async function closeStaleActivations(db: Queryable, now: Date): Promise<number> {
  const r = await db.query(
    `UPDATE alert_mode_activations a
        SET ended_at = CASE WHEN a.ends_at <= $1 THEN a.ends_at ELSE $1 END,
            ended_reason = CASE WHEN a.ends_at <= $1 THEN 'expired' ELSE 'entitlement' END
      WHERE a.ended_at IS NULL AND (a.ends_at <= $1 OR NOT ${ENTITLED_SQL.replace('$2', '$1')})`,
    [now],
  );
  return r.rowCount ?? 0;
}
