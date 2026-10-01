import type { TFunction } from 'i18next';
import type { InstanceSettingsDto, WireUnits } from '@/api/types';
import { NS_DEFAULT_THRESHOLDS_MGDL, NS_DEFAULT_TIMEAGO_MINS, THRESHOLD_KEYS, THRESHOLD_RANGES, effectiveTimeago, mgdlToDisplay, toMgdl, type SettingsIssue, type ThresholdKey } from '@/lib/instanceSettings';
import { tl } from '@/lib/i18nHelpers';
import type { FieldErrors } from './validate';

/** element ids of the "Instance settings" controls (error summary links + focus) */
export const IS = {
  customize: 'f-customize',
  th: (k: ThresholdKey) => `f-th-${k}`,
  alarm: (k: 'high' | 'low' | 'urgentHigh' | 'urgentLow') => `f-al-${k}`,
  lowAck: 'c-lowalarm',
  warnMins: 'f-ta-warn-mins',
  urgentMins: 'f-ta-urgent-mins',
} as const;

/** backend `errors[].field` (`instanceSettings.bgLow`, …) → id of the control that shows the message */
export function fieldIdOf(field: string): string | null {
  const k = field.replace(/^instanceSettings\./, '');
  if (k === 'bgLow' || k === 'bgTargetBottom' || k === 'bgTargetTop' || k === 'bgHigh') return IS.th(k);
  if (k === 'alarmTimeagoWarn') return IS.warnMins;
  if (k === 'alarmTimeagoUrgent') return IS.urgentMins;
  return null;
}

const KEY_LABEL: Record<ThresholdKey, 'th_low' | 'th_bottom' | 'th_top' | 'th_high'> = {
  bgLow: 'th_low',
  bgTargetBottom: 'th_bottom',
  bgTargetTop: 'th_top',
  bgHigh: 'th_high',
};

const unitLabel = (u: WireUnits) => (u === 'mmol' ? 'mmol/L' : 'mg/dL');

/**
 * One message per backend issue code – the SAME text whether the client caught it first or the backend answered 422
 * `invalid_instance_settings` with `errors[].code`: `out_of_range` | `wrong_units` | `threshold_order` | `timeago_order`.
 */
export function issueMessage(t: TFunction, issue: SettingsIssue, units: WireUnits, settings: InstanceSettingsDto): string {
  const key = issue.field.replace(/^instanceSettings\./, '');
  switch (issue.code) {
    case 'out_of_range': {
      const th = key as ThresholdKey;
      const [lo, hi] = THRESHOLD_RANGES[units][th];
      return t('is_err_out_of_range', { field: t(KEY_LABEL[th]), min: fmt(lo, units), max: fmt(hi, units), unit: unitLabel(units) });
    }
    case 'wrong_units': {
      const th = key as ThresholdKey;
      const [lo, hi] = THRESHOLD_RANGES[units][th];
      return tl(t, units === 'mmol' ? 'is_err_wrong_units_mmol' : 'is_err_wrong_units_mgdl', { field: t(KEY_LABEL[th]), min: fmt(lo, units), max: fmt(hi, units) });
    }
    case 'threshold_order':
      return t('is_err_threshold_order');
    case 'timeago_order': {
      const warn = effectiveTimeago(settings.alarmTimeagoWarn, NS_DEFAULT_TIMEAGO_MINS.warn) ?? NS_DEFAULT_TIMEAGO_MINS.warn;
      const urgent = effectiveTimeago(settings.alarmTimeagoUrgent, NS_DEFAULT_TIMEAGO_MINS.urgent) ?? NS_DEFAULT_TIMEAGO_MINS.urgent;
      return t('is_err_timeago_order', { warn, urgent });
    }
  }
}

const fmt = (n: number, units: WireUnits) => (units === 'mmol' ? n.toFixed(1) : String(n));

export const KNOWN_CODES = ['out_of_range', 'wrong_units', 'threshold_order', 'timeago_order'] as const;

/** picks the issues of a 422 `invalid_instance_settings` body that the UI can show at a field (others → generic alert) */
export function knownIssues(errors: { field: string; code: string; message?: string | undefined }[] | undefined): SettingsIssue[] {
  const out: SettingsIssue[] = [];
  for (const e of errors ?? []) {
    if ((KNOWN_CODES as readonly string[]).includes(e.code) && fieldIdOf(e.field)) {
      out.push({ field: e.field, code: e.code as SettingsIssue['code'], message: e.message ?? '' });
    }
  }
  return out;
}

/**
 * `threshold_order` with a threshold left empty: Nightscout fills the gap with ITS default (55/80/180/260 mg/dL), so e.g. bgTargetTop = 16.6 mmol/L
 * (299 mg/dL) without bgHigh collides with the default bgHigh 260 mg/dL (14.4 mmol/L) → the backend answers 422 threshold_order (always on bgLow).
 * The client catches it before the request and puts the message on the field that is EMPTY (the one that silently takes the default), naming the default.
 * Returns null when both fields of the violating pair were typed (the generic message at bgLow stays) or when the order is fine.
 */
export function defaultedOrderIssue(t: TFunction, units: WireUnits, settings: InstanceSettingsDto): { id: string; message: string } | null {
  const mg: Record<ThresholdKey, number> = { ...NS_DEFAULT_THRESHOLDS_MGDL };
  for (const k of THRESHOLD_KEYS) {
    const v = settings[k];
    if (v !== undefined) mg[k] = toMgdl(v, units);
  }
  for (let i = 0; i + 1 < THRESHOLD_KEYS.length; i++) {
    const a = THRESHOLD_KEYS[i]!;
    const b = THRESHOLD_KEYS[i + 1]!;
    if (mg[a] < mg[b]) continue;
    const aDefault = settings[a] === undefined;
    const bDefault = settings[b] === undefined;
    if (aDefault === bDefault) return null; // both typed (generic message) – both empty cannot violate
    const empty = aDefault ? a : b;
    const other = aDefault ? b : a;
    return {
      id: IS.th(empty),
      message: t('is_err_threshold_order_default', {
        field: t(KEY_LABEL[empty]),
        value: mgdlToDisplay(NS_DEFAULT_THRESHOLDS_MGDL[empty], units),
        other: t(KEY_LABEL[other]),
        otherValue: String(settings[other]),
        unit: unitLabel(units),
      }),
    };
  }
  return null;
}

export function issuesToErrors(t: TFunction, issues: SettingsIssue[], units: WireUnits, settings: InstanceSettingsDto): FieldErrors {
  const out: FieldErrors = {};
  for (const i of issues) {
    if (i.code === 'threshold_order') {
      const d = defaultedOrderIssue(t, units, settings);
      if (d) {
        if (!out[d.id]) out[d.id] = d.message;
        continue;
      }
    }
    const id = fieldIdOf(i.field);
    if (id && !out[id]) out[id] = issueMessage(t, i, units, settings);
  }
  return out;
}
