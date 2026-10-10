/*
 * Glucose units: the numbers and the type, nothing else.
 *
 * Canon: glucose is stored and exchanged in whole mg/dL (database, API, alert thresholds). The unit of a person (`mg/dl` | `mmol`) is
 * metadata for showing and entering values; it never changes a stored value or the moment an alert fires.
 * Rounding is the one Nightscout shows: mg/dL whole numbers, mmol/L one decimal (`round(mg/dL / 18.01559 * 10) / 10`);
 * a value entered in mmol/L goes back as `round(mmol/L * 18.01559)`. Ties go away from zero.
 * No texts, no Intl and no i18n here: formatters (separator, unit label, language) live in the i18n layer and call `toDisplay`.
 */

export const GLUCOSE_UNITS = ['mg/dl', 'mmol'] as const;
export type GlucoseUnit = (typeof GLUCOSE_UNITS)[number];

/** mg/dL in 1 mmol/L: the Nightscout constant (`MMOL_TO_MGDL`, lib/constants.json). The only place in the backend that holds it. */
export const MGDL_PER_MMOL = 18.01559;

export const isGlucoseUnit = (v: unknown): v is GlucoseUnit => v === 'mg/dl' || v === 'mmol';

/**
 * Jednostka wyświetlania osoby z ustawień jej instancji (`instanceSettings.units`, starsze wiersze: `settings.units`); wszystko inne = mg/dL.
 * Jedno miejsce tej reguły (zapadka no-hardcoded-units: kolejne pliki przechodzą na tę funkcję).
 */
export function personUnits(settings: unknown): GlucoseUnit {
  const s = settings as { instanceSettings?: { units?: unknown } | null; units?: unknown } | null | undefined;
  const u = s?.instanceSettings?.units ?? s?.units;
  return u === 'mmol' ? 'mmol' : 'mg/dl';
}

/** Digits after the decimal point of a displayed value: mg/dL whole numbers, mmol/L one digit. */
export const displayFractionDigits = (units: GlucoseUnit): 0 | 1 => (units === 'mmol' ? 1 : 0);

/** Round half away from zero (Math.round sends -0.5 towards zero); never returns -0. NaN stays NaN. */
function roundHalfAway(x: number): number {
  const r = Math.sign(x) * Math.round(Math.abs(x));
  return r === 0 ? 0 : r;
}

/**
 * Canonical mg/dL to the number to show: whole mg/dL, or mmol/L with one decimal (70 -> 3.9). Also for a difference (delta, sensitivity).
 * A number, not a text: no separator, no unit label.
 */
export function toDisplay(mgdl: number, units: GlucoseUnit): number {
  return units === 'mmol' ? roundHalfAway((mgdl / MGDL_PER_MMOL) * 10) / 10 : roundHalfAway(mgdl);
}

/** A value entered in the unit of the person to canonical whole mg/dL (mmol/L 3.9 -> 70). Digits beyond the display precision are not rejected here. */
export function fromDisplay(value: number, units: GlucoseUnit): number {
  return roundHalfAway(units === 'mmol' ? value * MGDL_PER_MMOL : value);
}

/**
 * Wartość z jednostką do tekstów alarmów i raportów dyżurów: `5,6 mmol/L` (przecinek dziesiętny po polsku) albo `101 mg/dL`. Jedna funkcja
 * zamiast kopii w alerts.ts i shifts.ts; pełne formatowanie wg języka (spacje, minus, separatory) to i18n/format.ts.
 */
export function formatGlucoseShort(mgdl: number, units: GlucoseUnit, decimalComma: boolean): string {
  return units === 'mmol' ? `${toDisplay(mgdl, 'mmol').toFixed(1).replace('.', decimalComma ? ',' : '.')} mmol/L` : `${mgdl} mg/dL`;
}
