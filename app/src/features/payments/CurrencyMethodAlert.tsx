import { CreditCard } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { PAYMENT_METHOD_TYPES } from '@/api/types';
import type { PaymentMethodInfoDto, PaymentMethodType, ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { Button, buttonVariants } from '@/components/ui/button';
import { config } from '@/config';
import { findMethod } from '@/features/plans/usePlans';
import { methodLabel } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';

/** the payment method a 422 `method_not_available` / `currency_not_supported_for_method` talks about (one of the five known ones) */
export function problemMethod(p: ProblemDetails, fallback: PaymentMethodType): PaymentMethodType {
  return PAYMENT_METHOD_TYPES.find((m) => m === p.method) ?? fallback;
}

/**
 * 422 `currency_not_supported_for_method` (BLIK + a plan in EUR): says what the customer can do about it and – when the payment-methods list has `card`
 * for that currency (GET /v1/payment-methods?currency=) – offers a visible "Pay by card" button. `wizard` adds a link back to the plan step, `renew` a link to the support
 * (an existing subscription cannot change its currency here). The server `detail` is never shown; the text is translated.
 */
export function CurrencyMethodAlert({
  problem,
  offered,
  all,
  fallbackMethod,
  fallbackCurrency,
  context,
  onSwitchToCard,
}: {
  problem: ProblemDetails;
  /** GET /v1/payment-methods?currency=<plan currency>: what can be paid with right now */
  offered: PaymentMethodInfoDto[] | undefined;
  /** GET /v1/payment-methods without filter: where the rejected method does work */
  all: PaymentMethodInfoDto[] | undefined;
  fallbackMethod: PaymentMethodType;
  fallbackCurrency: string;
  context: 'wizard' | 'renew';
  onSwitchToCard: () => void;
}) {
  const { t } = useTranslation();
  const method = problemMethod(problem, fallbackMethod);
  const currency = problem.currency ?? fallbackCurrency;
  const allowed = (problem.allowedCurrencies ?? findMethod(all, method)?.currencies ?? []).join(', ');
  const cardOk = method !== 'card' && !!findMethod(offered, 'card');
  const key = `cur_err_${context}_${cardOk ? 'card' : 'nocard'}`;
  const tt = t as unknown as (k: string, o?: Record<string, unknown>) => string;
  return (
    <Banner tone="bad" role="alert" title={t('cur_err_h')} data-testid="problem-alert" data-problem-code="currency_not_supported_for_method">
      <p data-testid="currency-error-text">{tt(key, { method: methodLabel(t, method), allowed: allowed || 'PLN', currency })}</p>
      <p className="text-[0.85rem] text-muted">{t('problem_ref', { code: 'currency_not_supported_for_method' })}</p>
      <div className="mt-2 flex flex-wrap gap-3">
        {cardOk ? (
          <Button size="sm" onClick={onSwitchToCard} data-testid="currency-switch-card">
            <CreditCard aria-hidden="true" className="h-4 w-4" />
            {t('cur_err_switch')}
          </Button>
        ) : null}
        {context === 'wizard' ? (
          <Link to="/order/1" className={cn(buttonVariants({ size: 'sm', variant: 'secondary' }), 'no-underline')} data-testid="currency-change-plan">
            {t('cur_err_change_plan')}
          </Link>
        ) : (
          <a href={`mailto:${config.supportEmail}`} className={cn(buttonVariants({ size: 'sm', variant: 'secondary' }), 'no-underline')} data-testid="currency-contact">
            {t('cur_err_contact')}
          </a>
        )}
      </div>
    </Banner>
  );
}
