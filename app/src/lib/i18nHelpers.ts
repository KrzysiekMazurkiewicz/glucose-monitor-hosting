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
