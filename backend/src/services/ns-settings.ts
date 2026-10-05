import { z } from 'zod';
import { fromDisplay } from '../domain/glucose-units.js';
import { ProblemError } from './errors.js';

/**
 * Whitelista ustawień instancji Nightscout przyjmowanych w POST /v1/checkout (`instanceSettings`).
 * Wszystko opcjonalne; nieznane klucze => 422 (strict). Progi podawane w jednostkach `units` (mg/dl albo mmol), ale do kontenera
 * trafiają ZAWSZE jako liczby całkowite mg/dL (Nightscout: BG_* „w mg/dl”; nowsze wersje przeliczają mmol tylko gdy BG_HIGH < 50).
 * `dataSource` to wyłącznie metadane (bez haseł/poświadczeń do usług glikemii) – nie zmienia ENV kontenera.
 */
export const NS_LANGUAGES = ['bg', 'cs', 'de', 'dk', 'el', 'en', 'es', 'fi', 'fr', 'he', 'hr', 'it', 'ko', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sv', 'tr', 'zh_cn', 'zh_tw'] as const;
export const DATA_SOURCES = ['xdrip', 'dexcom_share', 'libre_link_up', 'other'] as const;
export const NS_UNITS = ['mg/dl', 'mmol'] as const;
export type NsUnits = (typeof NS_UNITS)[number];

/**
 * Jednostki: progi (`bgLow`, `bgTargetBottom`, `bgTargetTop`, `bgHigh`) są ZAWSZE interpretowane w jednostkach `units` z requestu
 * (`instanceSettings.units`, a gdy brak: `settings.units`, domyślnie mg/dl). Nic nie jest po cichu zgadywane ani przeliczane z „drugiej” jednostki:
 * wartość ewidentnie z innej jednostki (mmol i >= 50, mg/dl i < 20) => 422 `invalid_instance_settings`. Do kontenera trafia zawsze liczba całkowita mg/dL.
 */
export const THRESHOLD_RANGES = {
  'mg/dl': { bgLow: [20, 100], bgTargetBottom: [40, 150], bgTargetTop: [100, 300], bgHigh: [120, 600] },
  mmol: { bgLow: [1.1, 5.5], bgTargetBottom: [2.2, 8.3], bgTargetTop: [5.6, 16.6], bgHigh: [6.7, 33.3] },
} as const;
export const MGDL_SUSPICIOUS_BELOW = 20; // mg/dl i < 20 => to prawie na pewno mmol/L
export const MMOL_SUSPICIOUS_FROM = 50; // mmol i >= 50 => to na pewno mg/dL
export const NS_DEFAULT_THRESHOLDS_MGDL = { bgHigh: 260, bgTargetTop: 180, bgTargetBottom: 80, bgLow: 55 } as const; // domyślne Nightscout (lib/settings.js)
/** Domyślne Nightscout (lib/settings.js: alarmTimeagoWarn/UrgentMins) – dla alarmów timeago włączonych bez podanych minut. */
export const NS_DEFAULT_TIMEAGO_MINS = { warn: 15, urgent: 30 } as const;
export const TIMEAGO_MINUTES = [5, 720] as const;
const ALARM_FLAG_KEYS = ['alarmHigh', 'alarmLow', 'alarmUrgentHigh', 'alarmUrgentLow', 'alarmTimeagoWarn', 'alarmTimeagoUrgent'] as const;

const num = z.number().finite();
const timeago = z.union([z.boolean(), z.number().int().min(TIMEAGO_MINUTES[0]).max(TIMEAGO_MINUTES[1])]);

export const instanceSettingsSchema = z.object({
  units: z.enum(NS_UNITS).optional(),
  bgHigh: num.optional(), bgTargetTop: num.optional(), bgTargetBottom: num.optional(), bgLow: num.optional(),
  alarmHigh: z.boolean().optional(), alarmLow: z.boolean().optional(), alarmUrgentHigh: z.boolean().optional(), alarmUrgentLow: z.boolean().optional(),
  alarmTimeagoWarn: timeago.optional(), alarmTimeagoUrgent: timeago.optional(),
  language: z.enum(NS_LANGUAGES).optional(),
  dataSource: z.enum(DATA_SOURCES).optional(),
}).strict();
export type InstanceSettings = z.infer<typeof instanceSettingsSchema>;

const THRESHOLD_KEYS = ['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh'] as const;
export const toMgdl = (v: number, units: NsUnits) => fromDisplay(v, units); // stała przeliczenia (Nightscout 18,01559) jest w domain/glucose-units.ts

export interface SettingsIssue { field: string; code: 'out_of_range' | 'wrong_units' | 'threshold_order' | 'timeago_order'; message: string }

/** Minuty efektywne alarmu timeago po uzupełnieniu domyślnymi Nightscouta; null = alarm wyłączony (false) => bez porównania. */
function effectiveTimeago(v: boolean | number | undefined, def: number): number | null {
  if (v === false) return null;
  return typeof v === 'number' ? v : def; // true / pominięte => Nightscout: włączony z domyślnymi minutami
}

/** Walidacja semantyczna (zakresy per jednostka, kolejność progów, kolejność timeago) z uzupełnieniem brakujących wartości domyślnymi Nightscouta. */
export function validateInstanceSettings(s: InstanceSettings, units: NsUnits): SettingsIssue[] {
  const issues: SettingsIssue[] = [];
  const unitLabel = units === 'mmol' ? 'mmol/L' : 'mg/dL';
  const mg: Record<string, number> = { ...NS_DEFAULT_THRESHOLDS_MGDL };
  let thresholdsOk = true;
  for (const k of THRESHOLD_KEYS) {
    const v = s[k];
    if (v === undefined) continue;
    const field = `instanceSettings.${k}`;
    const [lo, hi] = THRESHOLD_RANGES[units][k];
    if (units === 'mmol' && v >= MMOL_SUSPICIOUS_FROM) {
      issues.push({ field, code: 'wrong_units', message: `${k} looks like mg/dL but units=mmol; thresholds are interpreted in the requested units – send mmol/L (${lo}–${hi}) or set units=mg/dl` });
      thresholdsOk = false;
    } else if (units === 'mg/dl' && v < MGDL_SUSPICIOUS_BELOW) {
      issues.push({ field, code: 'wrong_units', message: `${k} looks like mmol/L but units=mg/dl (default); thresholds are interpreted in the requested units – send mg/dL (${lo}–${hi}) or set units=mmol` });
      thresholdsOk = false;
    } else if (v < lo || v > hi) {
      issues.push({ field, code: 'out_of_range', message: `${k} must be between ${lo} and ${hi} ${unitLabel}` });
      thresholdsOk = false;
    }
    mg[k] = toMgdl(v, units);
  }
  if (thresholdsOk && !(mg.bgLow < mg.bgTargetBottom && mg.bgTargetBottom < mg.bgTargetTop && mg.bgTargetTop < mg.bgHigh))
    issues.push({ field: 'instanceSettings.bgLow', code: 'threshold_order', message: 'thresholds must satisfy bgLow < bgTargetBottom < bgTargetTop < bgHigh (missing ones use Nightscout defaults 55/80/180/260 mg/dL)' });

  const warn = effectiveTimeago(s.alarmTimeagoWarn, NS_DEFAULT_TIMEAGO_MINS.warn);
  const urgent = effectiveTimeago(s.alarmTimeagoUrgent, NS_DEFAULT_TIMEAGO_MINS.urgent);
  if (warn !== null && urgent !== null && warn >= urgent)
    issues.push({
      field: 'instanceSettings.alarmTimeagoWarn', code: 'timeago_order',
      message: `alarmTimeagoWarn (${warn} min) must be less than alarmTimeagoUrgent (${urgent} min); a missing or true value uses the Nightscout default (warn ${NS_DEFAULT_TIMEAGO_MINS.warn}, urgent ${NS_DEFAULT_TIMEAGO_MINS.urgent} min); set alarmTimeagoUrgent higher, or false to turn an alarm off`,
    });
  return issues;
}

/** 422 `invalid_instance_settings` z listą pól w `errors[]` i czytelnym `detail`. Nie zwraca wartości podanych przez klienta. */
export function assertValidInstanceSettings(s: InstanceSettings | undefined, units: NsUnits): void {
  if (!s) return;
  const issues = validateInstanceSettings(s, units);
  if (issues.length === 0) return;
  throw new ProblemError(422, 'invalid_instance_settings', issues.map((i) => `${i.field.replace('instanceSettings.', '')}: ${i.message}`).join('; '), {
    errors: issues.map((i) => ({ field: i.field, code: i.code, message: i.message })),
  });
}

/** Klucze alarmowe ustawione jawnie na false (np. ['alarmLow']). Do audytu – tylko nazwy, bez wartości progów. */
export const disabledAlarmKeys = (s: InstanceSettings | undefined): string[] => (s ? ALARM_FLAG_KEYS.filter((k) => s[k] === false) : []);
/** Wyłączony alarm niskiego cukru (low lub urgent low) – wymaga śladu w audycie i potwierdzenia w UI. */
export const disablesLowAlarm = (s: InstanceSettings | undefined): boolean => !!s && (s.alarmLow === false || s.alarmUrgentLow === false);

const onOff = (b: boolean) => (b ? 'on' : 'off');

/** ENV kontenera Nightscout z ustawień (tylko to, co klient podał; reszta = domyślne Nightscout). `dataSource` nie generuje ENV. */
export function nightscoutEnvFor(raw: unknown, baseUnits?: unknown): Record<string, string> {
  const p = instanceSettingsSchema.safeParse(raw);
  if (!p.success) return {}; // zapisane dane niezgodne ze schematem (nie powinno się zdarzyć) => domyślne Nightscout
  const s = p.data;
  const units: NsUnits = s.units ?? (baseUnits === 'mmol' ? 'mmol' : 'mg/dl'); // te same jednostki, których użyła walidacja w API
  const env: Record<string, string> = {};
  if (s.units) env.DISPLAY_UNITS = s.units;
  const names = { bgHigh: 'BG_HIGH', bgTargetTop: 'BG_TARGET_TOP', bgTargetBottom: 'BG_TARGET_BOTTOM', bgLow: 'BG_LOW' } as const;
  for (const k of THRESHOLD_KEYS) if (s[k] !== undefined) env[names[k]] = String(toMgdl(s[k]!, units));
  const flags = { alarmHigh: 'ALARM_HIGH', alarmLow: 'ALARM_LOW', alarmUrgentHigh: 'ALARM_URGENT_HIGH', alarmUrgentLow: 'ALARM_URGENT_LOW' } as const;
  for (const [k, name] of Object.entries(flags) as Array<[keyof typeof flags, string]>) if (s[k] !== undefined) env[name] = onOff(s[k]!);
  const tw = s.alarmTimeagoWarn, tu = s.alarmTimeagoUrgent;
  if (tw !== undefined) { env.ALARM_TIMEAGO_WARN = onOff(tw !== false); if (typeof tw === 'number') env.ALARM_TIMEAGO_WARN_MINS = String(tw); }
  if (tu !== undefined) { env.ALARM_TIMEAGO_URGENT = onOff(tu !== false); if (typeof tu === 'number') env.ALARM_TIMEAGO_URGENT_MINS = String(tu); }
  if (s.language) env.LANGUAGE = s.language;
  return env;
}
