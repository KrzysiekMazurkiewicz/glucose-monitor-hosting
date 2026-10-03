import { useTranslation } from 'react-i18next';
import type { Currency } from '@/api/types';

/**
 * Checkout failed after the catalogue listed a price the payment provider cannot charge
 * (no extra API fields — the failure is the problem response we already have).
 * Stays on the same screen and offers another currency.
 */
export function CurrencyCheckoutNotice({
  currency,
  alternative,
  onSwitch,
}: {
  currency: Currency;
  alternative: Currency | null;
  onSwitch: (currency: Currency) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="rounded-xl border-2 border-warn bg-warn-bg p-4 text-foreground" data-testid="checkout-currency-fail">
      <p className="m-0 font-semibold">{t('checkout_currency_h', { currency })}</p>
      <p className="mb-0 mt-1 text-[0.95rem]">{t('checkout_currency_p')}</p>
      {alternative ? (
        <button
          type="button"
          className="mt-3 inline-flex min-h-[44px] items-center rounded-[10px] bg-primary px-4 font-semibold text-primary-foreground focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary"
          onClick={() => onSwitch(alternative)}
          data-testid="checkout-currency-switch"
        >
          {t('checkout_currency_switch', { currency: alternative })}
        </button>
      ) : null}
    </div>
  );
}
