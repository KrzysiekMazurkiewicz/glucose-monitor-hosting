import { DOSE_MAX, FIXED_UNIT, FUTURE_SLACK_MS, MAX_NAME, MAX_NOTE, PAST_LIMIT_DAYS, doseIssues, readingIssues, type RuleIssue } from '@/api/medsRules';
import type { GlucoseUnit, MedicationInput, MedKind, MedUnit, ReadingInput, ReadingType } from '@/api/types';
import { fmtNum, toNum, zonedToUtc } from './medsModel';
import type { MedsText } from './medsText';
import { fill } from './text';

/*
 * Leki i pomiary: validation of the three forms before the request. The same rules as the backend (`@/api/medsRules`), with messages in the
 * language of the UI. Pure functions; each returns the field errors, or the body to send when there are none.
 */

export type FieldErrors = Record<string, string>;
type Err = MedsText['err'];
type UnitLabels = MedsText['units'];

const DAY = 86_400_000;

function ruleText(i: RuleIssue, err: Err, lang: string): string {
  switch (i.code) {
    case 'range': return fill(err.range, { min: fmtNum(i.rule?.min ?? 0, lang), max: fmtNum(i.rule?.max ?? 0, lang) });
    case 'decimals': return i.rule?.decimals === 0 ? err.wholeNumber : fill(err.decimals, { n: i.rule?.decimals ?? 1 });
    case 'order': return err.order;
    case 'required': return err.required;
    default: return err.fix;
  }
}

function doseText(i: RuleIssue, unit: MedUnit, err: Err, lang: string, units: UnitLabels): string {
  if (i.code === 'decimals') return err.doseDecimals;
  // the unit labels "j." and "tabl." end with a dot of their own: do not print the sentence's dot twice
  return fill(err.dose, { max: fmtNum(DOSE_MAX[unit], lang, 0), unit: units[unit] }).replace(/\.\.$/, '.');
}

/** "YYYY-MM-DDTHH:mm" on the wall clock of the person → the UTC instant, or the message for the field */
export function parseWhen(local: string, timeZone: string, nowMs: number, err: Err): { at: Date; error?: undefined } | { at?: undefined; error: string } {
  const at = zonedToUtc(local, timeZone);
  if (!at) return { error: err.when };
  if (at.getTime() > nowMs + FUTURE_SLACK_MS) return { error: err.future };
  if (at.getTime() < nowMs - PAST_LIMIT_DAYS * DAY) return { error: err.past };
  return { at };
}

const noteError = (note: string, err: Err): string | null => (note.trim().length > MAX_NOTE ? err.note : null);

// ---------------------------------------------------------------------------------------------------- medication
export interface MedForm { name: string; kind: MedKind; unit: MedUnit; defaultDose: string }

export function validateMedication(f: MedForm, err: Err, lang: string, units: UnitLabels): { errors: FieldErrors; body: MedicationInput | null } {
  const errors: FieldErrors = {};
  const name = f.name.trim();
  if (!name || name.length > MAX_NAME) errors.name = err.name;
  const dose = toNum(f.defaultDose);
  let defaultDose: number | null = null;
  if (dose !== null) {
    if (Number.isNaN(dose)) errors.defaultDose = err.number;
    else {
      const issues = doseIssues(dose, f.unit, 'defaultDose');
      if (issues.length) errors.defaultDose = doseText(issues[0]!, f.unit, err, lang, units);
      else defaultDose = dose;
    }
  }
  if (Object.keys(errors).length) return { errors, body: null };
  return { errors, body: { name, kind: f.kind, unit: f.unit, defaultDose } };
}

// ---------------------------------------------------------------------------------------------------- intake
export interface IntakeForm { dose: string; when: string; note: string }
export interface IntakeBody { at: string; dose: number; note: string | null }

export function validateIntake(f: IntakeForm, unit: MedUnit, timeZone: string, nowMs: number, err: Err, lang: string, units: UnitLabels): { errors: FieldErrors; body: IntakeBody | null } {
  const errors: FieldErrors = {};
  const dose = toNum(f.dose);
  if (dose === null) errors.dose = err.required;
  else if (Number.isNaN(dose)) errors.dose = err.number;
  else {
    const issues = doseIssues(dose, unit);
    if (issues.length) errors.dose = doseText(issues[0]!, unit, err, lang, units);
  }
  const when = parseWhen(f.when, timeZone, nowMs, err);
  if (when.error) errors.when = when.error;
  const note = noteError(f.note, err);
  if (note) errors.note = note;
  if (Object.keys(errors).length) return { errors, body: null };
  return { errors, body: { at: when.at!.toISOString(), dose: dose!, note: f.note.trim() || null } };
}

// ---------------------------------------------------------------------------------------------------- reading
export interface ReadingForm { type: ReadingType; value: string; value2: string; unit: GlucoseUnit; when: string; note: string }
export interface ReadingBody { type: ReadingType; at: string; value: number; value2: number | null; unit: ReadingInput['unit'] | undefined; note: string | null }

export function validateReading(f: ReadingForm, timeZone: string, nowMs: number, err: Err, lang: string): { errors: FieldErrors; body: ReadingBody | null } {
  const errors: FieldErrors = {};
  const value = toNum(f.value);
  const value2 = f.type === 'blood_pressure' ? toNum(f.value2) : null;
  if (value === null) errors.value = err.required;
  else if (Number.isNaN(value)) errors.value = err.number;
  if (f.type === 'blood_pressure') {
    if (value2 === null) errors.value2 = err.required;
    else if (Number.isNaN(value2)) errors.value2 = err.number;
  }
  if (!errors.value && !errors.value2) {
    const unit = f.type === 'glucose' ? f.unit : FIXED_UNIT[f.type];
    for (const i of readingIssues({ type: f.type, value: value!, value2, unit })) {
      if (i.field === 'unit') continue;
      errors[i.field] ??= ruleText(i, err, lang);
    }
  }
  const when = parseWhen(f.when, timeZone, nowMs, err);
  if (when.error) errors.when = when.error;
  const note = noteError(f.note, err);
  if (note) errors.note = note;
  if (Object.keys(errors).length) return { errors, body: null };
  return {
    errors,
    body: { type: f.type, at: when.at!.toISOString(), value: value!, value2, unit: f.type === 'glucose' ? f.unit : undefined, note: f.note.trim() || null },
  };
}
