import type { TFunction } from 'i18next';
import { validationFailedText } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import type { Currency, PaymentMethodType, PlanTier } from '@/api/types';

/** t() for keys composed at runtime (typed t() only accepts literal keys). */
export function tl(t: TFunction, key: string, options?: Record<string, unknown>): string {
  return (t as unknown as (k: string, o?: Record<string, unknown>) => string)(key, options);
}

/** "4:32" for a wait of 272 s (whole minutes and seconds; at least 0:01) */
export function formatWait(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Human-readable, translated message for a Problem Details object. */
export function problemMessage(t: TFunction, p: ProblemDetails, o: { lang?: string; timeZone?: string } = {}): string {
  const lang = o.lang ?? 'en';
  const timeZone = o.timeZone;
  const mapped = validationFailedText(p);
  if (mapped) return tl(t, mapped.key, 'values' in mapped ? mapped.values : undefined);
  const code = p.code ?? 'unknown';
  if (code === 'subdomain_invalid') return subdomainInvalidMessage(t, p.reason);
  // AAPS: the same code reads better with the numbers the server sends (limit, resetsAt, Retry-After)
  if (code === 'aaps_limit_reached' && p.limit && p.resetsAt && !Number.isNaN(Date.parse(p.resetsAt))) {
    const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(Date.parse(p.resetsAt));
    return tl(t, 'problem_aaps_limit_reached_at', { limit: p.limit, time });
  }
  if (code === 'aaps_key_limit_reached' && p.limit) return tl(t, 'problem_aaps_key_limit_reached_n', { limit: p.limit });
  if (code === 'refresh_throttled' && p.retryAfterSeconds && p.retryAfterSeconds > 0) return tl(t, 'problem_refresh_throttled_in', { time: formatWait(p.retryAfterSeconds) });
  // AUD-001: a wrong code from the "confirm your address" e-mail says how many tries are left before only the link works
  if (code === 'verification_code_invalid' && typeof p.triesLeft === 'number') return tl(t, 'problem_verification_code_invalid_n', { n: p.triesLeft });
  const key = `problem_${code}`;
  const msg = tl(t, key, { defaultValue: '' });
  if (msg) return msg;
  return tl(t, 'problem_unknown');
}

export function planLabel(t: TFunction, plan: PlanTier): string {
  return tl(t, `p_${plan}`);
}

export function methodLabel(t: TFunction, m: PaymentMethodType): string {
  switch (m) {
    case 'card':
      return t('pay_card');
    case 'blik':
      return 'BLIK';
    case 'paypal':
      return 'PayPal';
    case 'p24':
      return 'Przelewy24';
    case 'sepa_debit':
      return t('pay_sepa');
  }
}

/** one-line description under a method in the picker ('' = none) */
export function methodDescription(t: TFunction, m: PaymentMethodType): string {
  switch (m) {
    case 'card':
      return 'Visa · Mastercard';
    case 'blik':
      return t('pay_blik_d');
    case 'paypal':
      return t('pay_paypal_d');
    case 'p24':
      return t('pay_p24_d');
    case 'sepa_debit':
      return t('pay_sepa_d');
  }
}

export const CURRENCIES: readonly Currency[] = ['EUR', 'PLN', 'USD'];

/** `reason` values the backend sends with 422 `subdomain_invalid` (backend/src/domain/subdomain.ts) – each has its own message. */
export const SUBDOMAIN_INVALID_REASONS = ['too_short', 'too_long', 'invalid_chars', 'invalid_edges', 'reserved'] as const;

/** Message for 422 `subdomain_invalid`: one per `reason`; a missing or unknown reason falls back to the generic text. */
export function subdomainInvalidMessage(t: TFunction, reason: string | undefined): string {
  if (reason && (SUBDOMAIN_INVALID_REASONS as readonly string[]).includes(reason)) return tl(t, `problem_subdomain_invalid_${reason}`);
  return t('problem_subdomain_invalid');
}
