import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PlansCatalogDto } from '@/api/types';
import { Banner } from '@/components/Banner';
import { buttonVariants } from '@/components/ui/button';
import { config } from '@/config';
import { legalReview } from '@/features/landing/legalReview';
import { SELECTABLE_COUNTRIES, currencyForCountry, isEuropeanUnion, type Market } from '@/features/landing/market';
import { PricingBoardView } from '@/features/plans/PlanCards';
import { initialCurrency } from '@/features/plans/offer';
import { useWizard } from '@/features/wizard/WizardContext';
import type { AsyncState } from '@/lib/async';
import { countryName } from '@/lib/countries';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import type { useCachedPlans } from './plansCache';

export { Segmented } from '@/features/plans/PlanCards';

type Catalog = ReturnType<typeof useCachedPlans>;

/** the cached catalogue as the AsyncState the price board renders: ready from any source = success (the stale note is separate) */
export function boardState(catalog: Catalog): AsyncState<PlansCatalogDto> & { reload: () => void } {
  const r = catalog.result;
  if (catalog.status === 'ready' && r) return { status: 'success', data: r.data, error: undefined, reload: catalog.reload };
  return { status: 'loading', data: r?.data, error: undefined, reload: catalog.reload };
}

/**
 * Price block of the landing page (P1 §5): prices from the 5-minute cache, the last known prices when the API fails,
 * the tax line of the visitor's market, "test prices" only until LAUNCHED, and a country picker that also sets the currency.
 * Until the visitor picks a currency the prices are in the currency of the market the page shows (`market.currency`), not in the
 * API's guess from the IP (`suggestedCurrency`, which the order wizard keeps using): /pl read from a German IP is in PLN, like its VAT line.
 * `full`: the beta seats are taken (the landing page's own `useCapacity`, so the page asks GET /v1/status once for both).
 */
export function PricingSection({ catalog, market, chosen, onCountry, full }: { catalog: Catalog; market: Market; chosen: boolean; onCountry: (cc: string | null) => void; full: boolean }) {
  const { t, i18n } = useTranslation();
  const { draft, update } = useWizard();
  const stale = catalog.result && (catalog.result.source === 'stale' || catalog.result.source === 'bundled');
  // a country the list does not name: 'EU' for a member state of the EU (its currency is EUR), 'OTHER' for the rest (euro users outside the EU included)
  const selectValue = (SELECTABLE_COUNTRIES as readonly string[]).includes(market.country) ? market.country : isEuropeanUnion(market.country) ? 'EU' : 'OTHER';
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-center gap-3">
        <label htmlFor="pricing-country" className="text-[0.95rem] font-semibold">{t('pr_for_country')}</label>
        <select
          id="pricing-country"
          data-testid="pricing-country"
          data-chosen={chosen ? 'true' : 'false'}
          value={selectValue}
          onChange={(e) => {
            const cc = e.target.value;
            onCountry(cc);
            // the picked market decides the currency of the whole order, by the one currency rule of the storefront; a currency the
            // catalogue has no price for (USD today) falls back to EUR, exactly like the API's own hint (the switcher below still
            // lets the visitor change it)
            const period = draft.plan === 'plus' ? 'year' : draft.period;
            update({ currency: initialCurrency(currencyForCountry(cc), catalog.result?.data.items, period, false, draft.currency, draft.plan), currencyTouched: true });
          }}
          className="min-h-[44px] rounded-[10px] border border-input-border bg-surface px-3 text-[0.95rem] font-semibold text-foreground"
        >
          {/* a country by the browser's own name for it, in the language of the page (as in the order form); the two catch-alls are our words */}
          {SELECTABLE_COUNTRIES.map((cc) => <option key={cc} value={cc}>{cc === 'EU' || cc === 'OTHER' ? tl(t, `cty_${cc}`) : countryName(cc, i18n.language)}</option>)}
        </select>
      </div>
      {stale ? (
        <Banner tone="warn" role="status" className="mx-auto max-w-[820px]" data-testid="pricing-stale">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span>{t('pr_stale')}</span>
            <button type="button" onClick={catalog.reload} className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'min-h-[36px]')} data-testid="pricing-retry">
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              {t('pr_retry')}
            </button>
          </p>
        </Banner>
      ) : null}
      <PricingBoardView plans={boardState(catalog)} full={full} currency={market.currency} />
      <Banner tone="info" role="note" title={t('beta_title')} className="mx-auto mt-7 max-w-[820px]">
        <p>
          {t('beta_pricing')} <Link to="/status">{t('nav_status')}</Link>
        </p>
      </Banner>
      <p className="mt-6 text-center text-[0.9rem] text-muted" data-testid="pricing-foot">
        <span {...legalReview(`lx_${market.taxRule}`)}>{tl(t, `lx_${market.taxRule}`)}</span>
        {config.launched ? null : <> <span data-testid="pricing-test-prices">{t('pr_test_prices')}</span></>}
      </p>
    </>
  );
}
