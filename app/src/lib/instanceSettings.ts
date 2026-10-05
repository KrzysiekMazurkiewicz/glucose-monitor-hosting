/**
 * Client-side mirror of backend/src/services/ns-settings.ts (validateInstanceSettings) – the backend stays the source of truth
 * (backend/openapi.yaml → InstanceSettings). The UI blocks what the backend would answer with 422 `invalid_instance_settings`,
 * and the mock adapter uses the SAME function, so both behave alike.
 *
 * Units: thresholds are ALWAYS in the unit chosen in the `units` field; nothing is converted silently on the way to the server
 * (a value that clearly belongs to the other unit is rejected with `wrong_units`).
 */
import type { InstanceSettingsDto, WireUnits } from '@/api/types';

/** Nightscout constant (lib/constants.json) – the backend converts with this one; the wizard must use it for the field conversion too */
export const MMOL_TO_MGDL = 18.01559;

/**
 * The older constant the panel screens still convert with: live/model.ts `MMOL` (readings, chart, reports, the therapy editor), api/medsRules.ts
 * (Leki i pomiary) and the CSV of the mock journal. They are not on MMOL_TO_MGDL yet because the switch changes some values they show and send
 * (345 mg/dL shows 19.1 mmol/L here and 19.2 with MMOL_TO_MGDL; a therapy target of 6.3 mmol/L is sent as 114 mg/dL here and 113 there): the owner
 * decides. One definition, so the switch is one place; mmolConstant.test.ts keeps 18.016 written here only.
 */
export const MMOL_TO_MGDL_LEGACY = 18.016;

export const THRESHOLD_KEYS = ['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh'] as const;
export type ThresholdKey = (typeof THRESHOLD_KEYS)[number];

/** openapi InstanceSettings: allowed range per unit (inclusive) */
export const THRESHOLD_RANGES: Record<WireUnits, Record<ThresholdKey, readonly [number, number]>> = {
  'mg/dl': { bgLow: [20, 100], bgTargetBottom: [40, 150], bgTargetTop: [100, 300], bgHigh: [120, 600] },
  mmol: { bgLow: [1.1, 5.5], bgTargetBottom: [2.2, 8.3], bgTargetTop: [5.6, 16.6], bgHigh: [6.7, 33.3] },
};
/** mg/dl and value < 20 → almost certainly mmol/L; mmol and value >= 50 → certainly mg/dL */
export const MGDL_SUSPICIOUS_BELOW = 20;
export const MMOL_SUSPICIOUS_FROM = 50;
/** Nightscout defaults (lib/settings.js) – used for every threshold the customer leaves out */
export const NS_DEFAULT_THRESHOLDS_MGDL: Record<ThresholdKey, number> = { bgHigh: 260, bgTargetTop: 180, bgTargetBottom: 80, bgLow: 55 };
/** Nightscout defaults for a timeago alarm that is on without minutes */
export const NS_DEFAULT_TIMEAGO_MINS = { warn: 15, urgent: 30 } as const;
export const TIMEAGO_MINUTES = [5, 720] as const;

export type SettingsIssueCode = 'out_of_range' | 'wrong_units' | 'threshold_order' | 'timeago_order';
export interface SettingsIssue {
  /** backend notation: `instanceSettings.bgLow`, … */
  field: string;
  code: SettingsIssueCode;
  message: string;
}

export const toMgdl = (v: number, units: WireUnits): number => (units === 'mmol' ? Math.round(v * MMOL_TO_MGDL) : Math.round(v));

/** mg/dL → display string in the given unit (mmol: one decimal) */
export function mgdlToDisplay(mg: number, units: WireUnits): string {
  return units === 'mmol' ? (Math.round((mg / MMOL_TO_MGDL) * 10) / 10).toFixed(1) : String(Math.round(mg));
}

/** Converts a value typed in one unit into the other (for the field conversion on a unit switch). `null` = not a number. */
export function convertDisplay(v: string, from: WireUnits, to: WireUnits): string | null {
  if (from === to) return v;
  const n = parseNumber(v);
  if (n === null) return null;
  return mgdlToDisplay(toMgdl(n, from), to);
}

/** "5,5" and "5.5" → 5.5; empty / garbage → null */
export function parseNumber(v: string): number | null {
  const s = v.trim().replace(',', '.');
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** minutes of a timeago alarm after filling the Nightscout default in; null = alarm off (false) → no comparison */
export function effectiveTimeago(v: boolean | number | undefined, def: number): number | null {
  if (v === false) return null;
  return typeof v === 'number' ? v : def;
}

const label = (units: WireUnits) => (units === 'mmol' ? 'mmol/L' : 'mg/dL');

/** identical rules to the backend (range per unit, wrong-unit heuristics, threshold order, timeago order) */
export function validateInstanceSettings(s: InstanceSettingsDto, units: WireUnits): SettingsIssue[] {
  const issues: SettingsIssue[] = [];
  const mg: Record<ThresholdKey, number> = { ...NS_DEFAULT_THRESHOLDS_MGDL };
  let thresholdsOk = true;
  for (const k of THRESHOLD_KEYS) {
    const v = s[k];
    if (v === undefined) continue;
    const field = `instanceSettings.${k}`;
    const [lo, hi] = THRESHOLD_RANGES[units][k];
    if (units === 'mmol' && v >= MMOL_SUSPICIOUS_FROM) {
      issues.push({ field, code: 'wrong_units', message: `${k} looks like mg/dL but units=mmol (${lo}–${hi} ${label(units)})` });
      thresholdsOk = false;
    } else if (units === 'mg/dl' && v < MGDL_SUSPICIOUS_BELOW) {
      issues.push({ field, code: 'wrong_units', message: `${k} looks like mmol/L but units=mg/dl (${lo}–${hi} ${label(units)})` });
      thresholdsOk = false;
    } else if (v < lo || v > hi) {
      issues.push({ field, code: 'out_of_range', message: `${k} must be between ${lo} and ${hi} ${label(units)}` });
      thresholdsOk = false;
    }
    mg[k] = toMgdl(v, units);
  }
  if (thresholdsOk && !(mg.bgLow < mg.bgTargetBottom && mg.bgTargetBottom < mg.bgTargetTop && mg.bgTargetTop < mg.bgHigh)) {
    issues.push({ field: 'instanceSettings.bgLow', code: 'threshold_order', message: 'thresholds must satisfy bgLow < bgTargetBottom < bgTargetTop < bgHigh' });
  }
  const warn = effectiveTimeago(s.alarmTimeagoWarn, NS_DEFAULT_TIMEAGO_MINS.warn);
  const urgent = effectiveTimeago(s.alarmTimeagoUrgent, NS_DEFAULT_TIMEAGO_MINS.urgent);
  if (warn !== null && urgent !== null && warn >= urgent) {
    issues.push({ field: 'instanceSettings.alarmTimeagoWarn', code: 'timeago_order', message: `alarmTimeagoWarn (${warn} min) must be less than alarmTimeagoUrgent (${urgent} min)` });
  }
  return issues;
}

/** true when the customer turns off a low-glucose alarm (alarmLow / alarmUrgentLow = false) → explicit confirmation required */
export const disablesLowAlarm = (s: InstanceSettingsDto | undefined): boolean => !!s && (s.alarmLow === false || s.alarmUrgentLow === false);
