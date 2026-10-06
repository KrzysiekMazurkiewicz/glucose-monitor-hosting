import type { GlucoseUnit, MedUnit, ReadingType, ReadingUnit } from './types';

/*
 * Leki i pomiary: the rules of the backend (backend/src/services/meds.ts) in one place. The forms validate with them before the
 * request, and the mock adapter answers like the backend. Pure functions, no I/O, no mock code (so it is safe in the production bundle).
 */

/**
 * The older mg/dL per mmol/L of the panel screens, defined once here: Leki i pomiary, live/model.ts `MMOL` (readings, chart, reports, the therapy
 * editor) and the CSV of the mock journal take it from this line. Not yet the Nightscout and backend constant (lib/instanceSettings MMOL_TO_MGDL,
 * 18.01559) because the switch changes some values they show and send (345 mg/dL shows 19.1 mmol/L here and 19.2 with 18.01559; a therapy target of
 * 6.3 mmol/L is sent as 114 mg/dL here and 113 there): the owner decides. mmolConstant.test.ts keeps 18.016 written here only.
 */
export const MGDL_PER_MMOL = 18.016;
export const MED_KINDS = ['insulin_rapid', 'insulin_long', 'oral', 'other'] as const;
export const MED_UNITS = ['u', 'mg', 'ml', 'tab'] as const;
export const READING_TYPES = ['glucose', 'weight', 'blood_pressure', 'ketones', 'temperature'] as const;
export const GLUCOSE_UNITS = ['mg/dl', 'mmol'] as const;

export const MAX_NAME = 80;
export const MAX_NOTE = 200;
export const MAX_MEDICATIONS = 60;
/** an entry may be at most this far in the future (clock skew), and at most this old */
export const FUTURE_SLACK_MS = 5 * 60_000;
export const PAST_LIMIT_DAYS = 1095;

/** the largest single dose per unit (a sanity ceiling, not advice) */
export const DOSE_MAX: Record<MedUnit, number> = { u: 300, mg: 10_000, ml: 500, tab: 100 };
export const FIXED_UNIT: Record<Exclude<ReadingType, 'glucose'>, ReadingUnit> = { weight: 'kg', blood_pressure: 'mmhg', ketones: 'mmol/l', temperature: 'c' };

export interface Rule { min: number; max: number; decimals: number }
export const RULES = {
  'glucose:mg/dl': { min: 20, max: 800, decimals: 0 },
  'glucose:mmol': { min: 1.1, max: 44.4, decimals: 1 },
  weight: { min: 1, max: 500, decimals: 1 },
  ketones: { min: 0, max: 20, decimals: 1 },
  temperature: { min: 30, max: 45, decimals: 1 },
  systolic: { min: 50, max: 300, decimals: 0 },
  diastolic: { min: 30, max: 200, decimals: 0 },
} satisfies Record<string, Rule>;

/** `range` = out of min..max, `decimals` = too many decimal places (never rounded silently), `order` = systolic not above diastolic */
export type RuleCode = 'range' | 'decimals' | 'unit' | 'required' | 'order' | 'unexpected';
export interface RuleIssue { field: string; code: RuleCode; rule?: Rule }

export const hasAtMostDecimals = (v: number, d: number): boolean => {
  const k = 10 ** d;
  return Math.abs(v * k - Math.round(v * k)) < 1e-7;
};

export function doseIssues(dose: number, unit: MedUnit, field = 'dose'): RuleIssue[] {
  const rule = { min: 0, max: DOSE_MAX[unit], decimals: 2 };
  if (!Number.isFinite(dose) || !(dose > 0) || dose > rule.max) return [{ field, code: 'range', rule }];
  if (!hasAtMostDecimals(dose, 2)) return [{ field, code: 'decimals', rule }];
  return [];
}

export function readingIssues(r: { type: ReadingType; value: number; value2?: number | null; unit: string }): RuleIssue[] {
  const out: RuleIssue[] = [];
  const check = (v: number, rule: Rule, field: string) => {
    if (!Number.isFinite(v) || v < rule.min || v > rule.max) out.push({ field, code: 'range', rule });
    else if (!hasAtMostDecimals(v, rule.decimals)) out.push({ field, code: 'decimals', rule });
  };
  if (r.type === 'glucose') {
    if (r.unit !== 'mg/dl' && r.unit !== 'mmol') out.push({ field: 'unit', code: 'unit' });
    else check(r.value, RULES[`glucose:${r.unit}`], 'value');
  } else {
    if (r.unit !== FIXED_UNIT[r.type]) out.push({ field: 'unit', code: 'unit' });
    check(r.value, r.type === 'blood_pressure' ? RULES.systolic : RULES[r.type], 'value');
  }
  if (r.type === 'blood_pressure') {
    if (r.value2 == null) out.push({ field: 'value2', code: 'required' });
    else {
      check(r.value2, RULES.diastolic, 'value2');
      if (!out.length && r.value <= r.value2) out.push({ field: 'value2', code: 'order' });
    }
  } else if (r.value2 != null) out.push({ field: 'value2', code: 'unexpected' });
  return out;
}

/** glucose in mg/dL, converted once from mmol/L (1 decimal); the stored value is never rounded */
export const glucoseMgdl = (value: number, unit: GlucoseUnit): number => (unit === 'mmol' ? Math.round(value * MGDL_PER_MMOL * 10) / 10 : value);

/** HbA1c: % (NGSP) ↔ mmol/mol (IFCC): mmol/mol = (% − 2.15) × 10.929 */
export const hba1cToMmolMol = (pct: number): number => Math.round((pct - 2.15) * 10.929);
export const hba1cFromMmolMol = (mmolMol: number): number => Math.round((mmolMol / 10.929 + 2.15) * 10) / 10;
/** the Journal accepts HbA1c in % between 3 and 20 with one decimal */
export const HBA1C_RANGE = { min: 3, max: 20, decimals: 1 } satisfies Rule;
