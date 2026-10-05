import type { CheckoutRequest, InstanceSettingsDto, SignupRequest } from '@/api/types';
import { config, type LangCode } from '@/config';
import { parseNumber, THRESHOLD_KEYS } from '@/lib/instanceSettings';
import { fingerprint } from '@/lib/validation';
import { wireUnits, type Draft, type Secrets } from './WizardContext';

export function buildSignup(d: Draft, s: Secrets, lang: LangCode): SignupRequest {
  return {
    email: d.email.trim(),
    ...(d.authMode === 'password' ? { password: s.password } : {}),
    locale: lang,
    timezone: d.timeZone,
    ...(d.country ? { country: d.country } : {}),
    consents: { terms: true, privacy: true, healthData: true, termsVersion: config.termsVersion },
  };
}

/** minutes field → wire value: off → false; on + minutes → integer; on + empty → omitted (Nightscout default applies on the server) */
function timeagoWire(on: boolean, mins: string): boolean | number | undefined {
  if (!on) return false;
  const n = parseNumber(mins);
  return n === null ? undefined : Math.round(n);
}

/**
 * `instanceSettings` for POST /v1/checkout – only when the optional section is on. Thresholds are sent EXACTLY as typed, in the
 * unit of `units` (which is sent explicitly too): the backend never converts silently, so a value from another unit would be a 422.
 * An empty threshold is omitted (Nightscout default). `dataSource` is metadata only; there are no credentials anywhere.
 */
export function buildInstanceSettings(d: Draft): InstanceSettingsDto | undefined {
  if (!d.customize) return undefined;
  const out: InstanceSettingsDto = { units: wireUnits(d.units) };
  for (const k of THRESHOLD_KEYS) {
    const n = parseNumber(d.th[k]);
    if (n !== null) out[k] = n;
  }
  out.alarmHigh = d.alarm.high;
  out.alarmLow = d.alarm.low;
  out.alarmUrgentHigh = d.alarm.urgentHigh;
  out.alarmUrgentLow = d.alarm.urgentLow;
  const warn = timeagoWire(d.timeago.warnOn, d.timeago.warnMins);
  const urgent = timeagoWire(d.timeago.urgentOn, d.timeago.urgentMins);
  if (warn !== undefined) out.alarmTimeagoWarn = warn;
  if (urgent !== undefined) out.alarmTimeagoUrgent = urgent;
  if (d.isLanguage) out.language = d.isLanguage;
  if (d.dataSource) out.dataSource = d.dataSource;
  return out;
}

/** POST /v1/checkout body. Catalog id + interval + currency. Plus is always yearly. `method` is left out for the free plan. */
export function buildCheckout(d: Draft, s: Secrets, offer: { id: string; tier: 'trial' | 'standard' | 'plus'; priceMinor: number }): CheckoutRequest {
  const instanceSettings = buildInstanceSettings(d);
  const free = offer.tier === 'trial' || offer.priceMinor === 0;
  const interval = offer.tier === 'plus' ? 'year' : d.period;
  return {
    planId: offer.id,
    ...(free ? {} : { interval, currency: d.currency }),
    subdomain: d.subdomain.trim().toLowerCase(),
    apiSecret: s.apiSecret,
    settings: { units: wireUnits(d.units), timezone: d.timeZone, language: d.nsLang },
    method: free ? undefined : d.pay,
    ...(instanceSettings ? { instanceSettings } : {}),
    // the server saves it on an account that has no country yet and ignores it otherwise
    ...(d.country ? { country: d.country } : {}),
  };
}

export function checkoutFingerprint(req: CheckoutRequest): string {
  return fingerprint(req);
}
