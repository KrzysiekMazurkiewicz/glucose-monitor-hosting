import { displayFractionDigits, fromDisplay, toDisplay, type GlucoseUnit } from './glucose-units.js';

/*
 * Glycemia definitions: the default thresholds, the bounds of every glucose-valued field and the report bands, all in the canonical
 * unit (whole mg/dL). Values in mmol/L are never typed in, they come out of `glucose-units.ts` (54/70/180/250 mg/dL show as
 * 3.0/3.9/10.0/13.9) and are pinned by test/unit/glycemia-defs.test.ts and the shared vectors in qa/contract/vectors/units.json.
 * Data only for now: the validators of alerts, modes, the school card, therapy, measurements and Nightscout settings still carry their
 * own literals, and the test pins every entry below to the validator it describes, so moving them here later cannot move a bound.
 */

/**
 * The four anchors, mg/dL: where default thresholds sit and where report bands are cut
 * (Nightscout BG_LOW, BG_TARGET_BOTTOM, BG_TARGET_TOP, BG_HIGH). They survive mg/dL -> mmol/L -> mg/dL unchanged.
 */
export const DEFAULT_THRESHOLDS_MGDL = { veryLow: 54, low: 70, high: 180, veryHigh: 250 } as const;
export type ThresholdKey = keyof typeof DEFAULT_THRESHOLDS_MGDL;

/** The default thresholds in the unit of the person: 54/70/180/250 -> 3.0/3.9/10.0/13.9 mmol/L. */
export function defaultThresholds(units: GlucoseUnit): Record<ThresholdKey, number> {
  return Object.fromEntries(Object.entries(DEFAULT_THRESHOLDS_MGDL).map(([k, v]) => [k, toDisplay(v, units)])) as Record<ThresholdKey, number>;
}

export interface GlycemiaDef {
  /** `glucose`: mg/dL (also a difference or a sensitivity, mg/dL per unit of insulin); `rate`: mg/dL per minute x 10 (fast drop, 30 = 3 mg/dL/min). */
  quantity: 'glucose' | 'rate';
  /** Inclusive bounds and the default, canonical. */
  min: number;
  max: number;
  default?: number;
}

export const GLYCEMIA_DEFS = {
  /** a CGM reading that is kept (glucose_readings.mgdl CHECK) */
  reading: { quantity: 'glucose', min: 20, max: 600 },
  'alert.urgentLow': { quantity: 'glucose', min: 40, max: 65, default: DEFAULT_THRESHOLDS_MGDL.veryLow },
  'alert.low': { quantity: 'glucose', min: 55, max: 100, default: DEFAULT_THRESHOLDS_MGDL.low },
  /** the high alert and the high end of the school card default to the "very high" anchor (250), not to the 180 that ends the target range */
  'alert.high': { quantity: 'glucose', min: 140, max: 400, default: DEFAULT_THRESHOLDS_MGDL.veryHigh },
  'alert.fastDrop': { quantity: 'rate', min: 15, max: 60, default: 30 },
  'mode.low': { quantity: 'glucose', min: 60, max: 120 },
  'mode.high': { quantity: 'glucose', min: 140, max: 350 },
  'school.low': { quantity: 'glucose', min: 55, max: 100, default: DEFAULT_THRESHOLDS_MGDL.low },
  'school.high': { quantity: 'glucose', min: 140, max: 400, default: DEFAULT_THRESHOLDS_MGDL.veryHigh },
  'therapy.isf': { quantity: 'glucose', min: 5, max: 600 },
  'therapy.target': { quantity: 'glucose', min: 60, max: 270 },
  /** a glucose measurement entered in Medications and measurements, in either unit */
  'measurement.glucose': { quantity: 'glucose', min: 20, max: 800 },
  'ns.bgLow': { quantity: 'glucose', min: 20, max: 100 },
  'ns.bgTargetBottom': { quantity: 'glucose', min: 40, max: 150 },
  'ns.bgTargetTop': { quantity: 'glucose', min: 100, max: 300 },
  'ns.bgHigh': { quantity: 'glucose', min: 120, max: 600 },
} as const satisfies Record<string, GlycemiaDef>;
export type GlycemiaKey = keyof typeof GLYCEMIA_DEFS;
/** Keys whose value converts like a glucose level (not the fast-drop rate: its display unit is not defined yet). */
export type GlucoseKey = { [K in GlycemiaKey]: (typeof GLYCEMIA_DEFS)[K]['quantity'] extends 'glucose' ? K : never }[GlycemiaKey];

/**
 * The bounds of a field in the unit of the person: the first and the last value of the display grid whose canonical value stays
 * inside [min, max] (mmol/L grid 0.1, so 20-100 mg/dL is 1.1-5.5; mg/dL the bounds themselves).
 */
export function displayRange(key: GlucoseKey, units: GlucoseUnit): { min: number; max: number } {
  const { min, max } = GLYCEMIA_DEFS[key];
  const k = 10 ** displayFractionDigits(units);
  const canon = (i: number) => fromDisplay(i / k, units);
  let lo = Math.round(toDisplay(min, units) * k);
  while (canon(lo - 1) >= min) lo -= 1;
  while (canon(lo) < min) lo += 1;
  let hi = Math.round(toDisplay(max, units) * k);
  while (canon(hi + 1) <= max) hi += 1;
  while (canon(hi) > max) hi -= 1;
  return { min: lo / k, max: hi / k };
}

export const REPORT_BANDS = ['veryLow', 'low', 'inRange', 'high', 'veryHigh'] as const;
export type ReportBand = (typeof REPORT_BANDS)[number];

/**
 * The five report bands (AGP, ADA/ATTD) in the unit of the person, both bounds inclusive on the display grid, null = open end:
 * mg/dL <54 | 54-69 | 70-180 | 181-250 | >250, mmol/L <3.0 | 3.0-3.8 | 3.9-10.0 | 10.1-13.9 | >13.9 (shown here as 2.9 and 14.0).
 * Not a plain conversion of the mg/dL bounds: 181 mg/dL shows as 10.0 and would overlap "in range", so every band starts one grid
 * step above the upper bound of the previous one.
 */
export function reportBands(units: GlucoseUnit): { band: ReportBand; from: number | null; to: number | null }[] {
  const A = DEFAULT_THRESHOLDS_MGDL;
  const k = 10 ** displayFractionDigits(units);
  const upper = [A.veryLow - 1, A.low - 1, A.high, A.veryHigh].map((mgdl) => toDisplay(mgdl, units));
  return REPORT_BANDS.map((band, i) => ({ band, from: i === 0 ? null : Math.round(upper[i - 1]! * k + 1) / k, to: upper[i] ?? null }));
}
