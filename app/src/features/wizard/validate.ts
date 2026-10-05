import type { TFunction } from 'i18next';
import type { Draft, Secrets } from './WizardContext';
import { wireUnits } from './WizardContext';
import { emailOk, passwordStrength, subdomainValid } from '@/lib/validation';
import { THRESHOLD_KEYS, TIMEAGO_MINUTES, disablesLowAlarm, parseNumber, validateInstanceSettings } from '@/lib/instanceSettings';
import { buildInstanceSettings } from './buildCheckout';
import { IS, fieldIdOf, issuesToErrors } from './instanceErrors';

/** field element id → message. Empty object = valid. */
export type FieldErrors = Record<string, string>;

export const F = {
  country: 'f-country',
  email: 'f-email',
  password: 'f-pw',
  terms: 'c-terms',
  health: 'c-health',
  adult: 'c-adult',
  subdomain: 'f-sub',
  secret: 'f-sec',
  renew: 'c-renew',
  method: 'pay-method',
} as const;

export function validateAccount(d: Draft, s: Secrets, t: TFunction): FieldErrors {
  const e: FieldErrors = {};
  if (!emailOk(d.email)) e[F.email] = t('e_email');
  // the account already exists (created before the trip to the payment page): the password is not needed again
  const created = d.accountCreated !== null && d.accountCreated === d.email.trim().toLowerCase();
  if (!created && d.authMode === 'password' && (passwordStrength(s.password) < 2 || s.password.length < 12)) {
    e[F.password] = t('e_pass');
  }
  if (!d.consents.terms) e[F.terms] = t('e_terms');
  else if (!d.consents.health) e[F.health] = t('e_terms');
  else if (!d.consents.adult) e[F.adult] = t('e_terms');
  return e;
}

/**
 * Step 3. The optional "Instance settings" section is validated with the SAME rules as the backend
 * (src/lib/instanceSettings.ts mirrors ns-settings.ts): range per unit, wrong-unit heuristics, bgLow < bgTargetBottom < bgTargetTop < bgHigh,
 * timeago warn < urgent (Nightscout defaults 15 / 30 for a missing value) and the explicit confirmation of a disabled low-glucose alarm.
 * Thresholds are checked in the unit chosen in the `units` field – there is no silent conversion.
 */
export function validateInstance(d: Draft, s: Secrets, t: TFunction): FieldErrors {
  const e: FieldErrors = {};
  if (!subdomainValid(d.subdomain)) e[F.subdomain] = t('sub_invalid');
  if (s.apiSecret.length < 12) e[F.secret] = t('e_secret');
  if (!d.customize) return e;

  const units = wireUnits(d.units);
  // text that is not a number can not be sent at all
  for (const k of THRESHOLD_KEYS) {
    const raw = d.th[k].trim();
    if (raw !== '' && parseNumber(raw) === null) e[IS.th(k)] = t('is_err_nan');
  }
  for (const [on, mins, id] of [
    [d.timeago.warnOn, d.timeago.warnMins, IS.warnMins],
    [d.timeago.urgentOn, d.timeago.urgentMins, IS.urgentMins],
  ] as const) {
    const raw = mins.trim();
    if (!on || raw === '') continue;
    const n = parseNumber(raw);
    if (n === null || !Number.isInteger(n) || n < TIMEAGO_MINUTES[0] || n > TIMEAGO_MINUTES[1]) {
      e[id] = t('is_err_timeago_range', { min: TIMEAGO_MINUTES[0], max: TIMEAGO_MINUTES[1] });
    }
  }
  const settings = buildInstanceSettings(d);
  if (settings) {
    // a control that already has a "not a number / minutes out of range" error keeps that message
    const issues = validateInstanceSettings(settings, units).filter((i) => {
      const id = fieldIdOf(i.field);
      return !(id && e[id]) && !(i.code === 'timeago_order' && (e[IS.warnMins] || e[IS.urgentMins]));
    });
    for (const [id, msg] of Object.entries(issuesToErrors(t, issues, units, settings))) if (!e[id]) e[id] = msg;
    if (disablesLowAlarm(settings) && !d.lowAlarmAck) e[IS.lowAck] = t('is_low_ack_required');
  }
  return e;
}

export function validatePayment(d: Draft, _free: boolean, t: TFunction): FieldErrors {
  const e: FieldErrors = {};
  if (!d.renewOk) e[F.renew] = t('e_renew');
  return e;
}

/** First wizard step whose data is still missing (secrets are in memory only, so a reload sends the customer back). */
/** `existingAccount`: a signed-in customer adds another instance – there is no account step to complete */
export function firstIncompleteStep(d: Draft, s: Secrets, t: TFunction, existingAccount = false): 1 | 2 | 3 | 4 {
  if (!existingAccount && Object.keys(validateAccount(d, s, t)).length) return 2;
  if (Object.keys(validateInstance(d, s, t)).length) return 3;
  return 4;
}
