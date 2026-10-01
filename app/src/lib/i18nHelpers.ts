import type { TFunction } from 'i18next';
import type { ProblemDetails } from '@/api/types';
import type { Currency, PaymentMethodType, PlanTier } from '@/api/types';

/** t() for keys composed at runtime (typed t() only accepts literal keys). */
export function tl(t: TFunction, key: string, options?: Record<string, unknown>): string {
  return (t as unknown as (k: string, o?: Record<string, unknown>) => string)(key, options);
}

/** Human-readable, translated message for a Problem Details object. */
export function problemMessage(t: TFunction, p: ProblemDetails): string {
  const code = p.code ?? 'unknown';
  if (code === 'subdomain_invalid') return subdomainInvalidMessage(t, p.reason);
  const key = `problem_${code}`;
  const msg = tl(t, key, { defaultValue: '' });
  if (msg) return msg;
  return tl(t, 'problem_unknown');
}

export function planLabel(t: TFunction, plan: PlanTier): string {
  return tl(t, `p_${plan}`);
}

export function methodLabel(t: TFunction, m: PaymentMethodType): string {
  return m === 'card' ? t('pay_card') : m === 'blik' ? 'BLIK' : 'PayPal';
}

export const CURRENCIES: readonly Currency[] = ['EUR', 'PLN'];

/** `reason` values the backend sends with 422 `subdomain_invalid` (backend/src/domain/subdomain.ts) – each has its own message. */
export const SUBDOMAIN_INVALID_REASONS = ['too_short', 'too_long', 'invalid_chars', 'invalid_edges', 'reserved'] as const;

/** Message for 422 `subdomain_invalid`: one per `reason`; a missing or unknown reason falls back to the generic text. */
export function subdomainInvalidMessage(t: TFunction, reason: string | undefined): string {
  if (reason && (SUBDOMAIN_INVALID_REASONS as readonly string[]).includes(reason)) return tl(t, `problem_subdomain_invalid_${reason}`);
  return t('problem_subdomain_invalid');
}
