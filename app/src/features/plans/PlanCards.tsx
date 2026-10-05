import { Check, X } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { BillingPeriod, Currency, PlanDto, PlansCatalogDto } from '@/api/types';
import { ProblemAlert } from '@/components/ProblemAlert';
import { buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { useWizard } from '@/features/wizard/WizardContext';
import type { AsyncState } from '@/lib/async';
import { formatMoney } from '@/lib/format';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { isScreenFeatureKey, navKeyFromFeature } from '@/features/entitlements/screenCatalog';
import { currenciesOf, featureLabel, PANEL_FEATURES, featureRows, findPlan, initialCurrency, plusForSale, priceOf, unpurchasablePrice, yearSaving, type PlanOffer } from './offer';
import { usePlans } from './usePlans';

/**
 * Apply a suggested currency to the order draft until the customer picks one: `preferred` when the caller knows better (the landing page:
 * the currency of the visitor's market), else the catalogue's `suggestedCurrency` (the API's hint from the IP, the order wizard).
 */
export function useApplySuggestedCurrency(catalog: PlansCatalogDto | undefined, preferred?: Currency) {
  const { draft, update } = useWizard();
  const suggested = preferred ?? catalog?.suggestedCurrency;
  const items = catalog?.items;
  const period = draft.plan === 'plus' ? 'year' : draft.period;
  useEffect(() => {
    if (!suggested || !items || draft.currencyTouched) return;
    const next = initialCurrency(suggested, items, period, false, draft.currency, draft.plan);
    if (next !== draft.currency) update({ currency: next });
  }, [suggested, items, period, draft.plan, draft.currencyTouched, draft.currency, update]);
}

/** GET /v1/plans + `suggestedCurrency` applied (the order wizard). The landing page uses the cached variant, see features/pricing. */
export function useCatalogCurrency() {
  const plans = usePlans();
  useApplySuggestedCurrency(plans.data);
  return plans;
}

export function PlanCards({
  plans,
  period,
  currency,
  mode,
  selected,
  onSelect,
  onPeriod,
  orderTo,
}: {
  plans: PlansCatalogDto;
  period: BillingPeriod;
  currency: Currency;
  mode: 'marketing' | 'order';
  selected?: string;
  onSelect?: (tier: PlanDto['tier']) => void;
  onPeriod: (period: BillingPeriod) => void;
  /** where a marketing card's button goes (waitlist when the beta is full) */
  orderTo?: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const items = [...plans.items].sort((a, b) => a.sortOrder - b.sortOrder);
  const rows = featureRows(items);
  const screenRowsInCatalog = rows.filter((f) => isScreenFeatureKey(f.key));
  const panelCount = screenRowsInCatalog.length > 0 ? screenRowsInCatalog.length : PANEL_FEATURES.length;
  if (!items.length) {
    return <p className="m-0 rounded-xl border border-border bg-surface2 p-6 text-center" role="status">{t('pricing_empty')}</p>;
  }
  const cards = items.map((plan) => (
    <PlanCard
      key={plan.id}
      plan={plan}
      period={period}
      currency={currency}
      lang={lang}
      mode={mode}
      selected={selected === plan.tier}
      onSelect={() => onSelect?.(plan.tier)}
      onPeriod={onPeriod}
      orderTo={orderTo}
      panelCount={panelCount}
      screensInCatalog={screenRowsInCatalog.length > 0}
    />
  ));
  return (
    <div className="grid gap-8">
      {mode === 'order' ? (
        <RadioGroup value={selected} onValueChange={(v) => onSelect?.(v as PlanDto['tier'])} aria-label={t('plan')} className="grid items-stretch gap-5 md:grid-cols-2 xl:grid-cols-3">
          {cards}
        </RadioGroup>
      ) : (
        <div className="grid items-stretch gap-5 md:grid-cols-2 xl:grid-cols-3">{cards}</div>
      )}
      <Compare plans={items} rows={rows} lang={lang} screensInCatalog={screenRowsInCatalog.length > 0} />
    </div>
  );
}

function PlanCard({
  plan,
  period,
  currency,
  lang,
  mode,
  selected,
  onSelect,
  onPeriod,
  orderTo,
  panelCount,
  screensInCatalog,
}: {
  plan: PlanDto;
  period: BillingPeriod;
  currency: Currency;
  lang: string;
  mode: 'marketing' | 'order';
  selected: boolean;
  onSelect: () => void;
  onPeriod: (period: BillingPeriod) => void;
  orderTo?: string;
  panelCount: number;
  screensInCatalog: boolean;
}) {
  const { t } = useTranslation();
  const offer = findPlan([plan], plan.tier, period, currency);
  const blockedMinor = plan.tier === 'trial' ? undefined : unpurchasablePrice(plan, period, currency);
  const yearly = plan.tier === 'plus' && plusForSale([plan], currency);
  const plusMonth = plan.tier === 'plus' && period === 'month' && (yearly || priceOf(plan, 'year', 'EUR') !== undefined || priceOf(plan, 'year', 'PLN') !== undefined || priceOf(plan, 'year', 'USD') !== undefined || unpurchasablePrice(plan, 'year', 'EUR') !== undefined || unpurchasablePrice(plan, 'year', 'PLN') !== undefined || unpurchasablePrice(plan, 'year', 'USD') !== undefined);
  const headId = `pl-${plan.id}`;
  const blocked = blockedMinor !== undefined && !plusMonth;
  const unavailable = !offer && !plusMonth && !blocked;
  // monthly view: Plus still shows its yearly price (and the monthly equivalent) instead of “unavailable”
  const plusYear = plusMonth ? priceOf(plan, 'year', currency) : undefined;
  const price = offer && plan.tier !== 'trial' ? offer.priceMinor : plusYear ?? (blocked ? blockedMinor : plan.tier === 'trial' ? 0 : null);
  return (
    <Card
      className={cn('relative flex flex-col', (plan.recommended || selected) && 'border-2 border-primary', (plusMonth || unavailable || blocked) && 'bg-surface2/70')}
      data-testid={`plan-card-${plan.tier}`}
      data-state={plusMonth ? 'plus-yearly-only' : blocked ? 'not-purchasable' : unavailable ? 'unavailable' : 'ready'}
    >
      <article aria-labelledby={headId} className="flex h-full flex-col">
        {plan.recommended ? (
          <span className="absolute -top-3.5 left-6 rounded-full bg-primary px-3 py-1 text-[0.82rem] font-extrabold text-primary-foreground">{t('popular')}</span>
        ) : null}
        <div className="flex items-start gap-3">
          {mode === 'order' ? (
            <RadioGroupItem id={`plan-${plan.tier}`} value={plan.tier} disabled={!offer} aria-labelledby={headId} aria-describedby={plusMonth || blocked ? `${headId}-note` : undefined} />
          ) : null}
          <div className="min-w-0 flex-1">
            <h3 id={headId} className="m-0">{plan.name}</h3>
            {plan.description ? <p className="m-0 mt-1 text-[0.9rem] text-muted">{plan.description}</p> : null}
          </div>
        </div>
        <div className="my-2 text-[clamp(1.8rem,4vw,2.4rem)] font-extrabold leading-[1.1] tracking-tight">
          {price === null ? <span>{t('plan_unavailable')}</span> : formatMoney(price, currency, lang)}
          {offer && plan.tier !== 'trial' ? <small className="ml-1 text-base font-semibold tracking-normal text-muted">{period === 'year' ? t('per_year') : t('per_month')}</small> : null}
          {plusYear !== undefined ? <small className="ml-1 text-base font-semibold tracking-normal text-muted">{t('per_year')}</small> : null}
        </div>
        {plusYear !== undefined ? <p className="m-0 text-[0.9rem] text-muted" data-testid="plan-plus-month-equiv">{t('price_month_equiv', { m: formatMoney(Math.round(plusYear / 12), currency, lang) })}</p> : null}
        {plan.tier === 'trial' ? <p className="m-0 min-h-[1.6em] text-[0.9rem] text-muted">{t('price_free_sub', { days: plan.trialDays ?? 14 })}</p> : null}
        {plusMonth ? (
          <p id={`${headId}-note`} className="m-0 text-[0.95rem] font-semibold text-foreground" data-testid="plan-plus-yearly-only">{t('plus_year_only')}</p>
        ) : null}
        {blocked ? (
          <p id={`${headId}-note`} className="m-0 text-[0.95rem] font-semibold text-foreground" data-testid="plan-not-purchasable">{t('plan_not_purchasable')}</p>
        ) : null}
        {unavailable ? <p className="m-0 text-[0.95rem] text-muted" data-testid={`plan-missing-${plan.tier}`}>{t('plan_unavailable')}</p> : null}
        <ul className="my-4 mb-6 grid flex-1 list-none gap-2.5 p-0">
          {plan.features.filter((f) => !isScreenFeatureKey(f.key)).map((f) => (
            <li key={f.key} className="flex items-start gap-2.5">
              <Check aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-ok" />
              <span>{featureLabel(f, lang)}</span>
            </li>
          ))}
        </ul>
        <a href="#compare-h" className="-mt-3 mb-5 text-[0.9rem] font-semibold text-primary" data-testid="plan-all-features">{t(screensInCatalog ? 'compare_menu_link' : 'compare_all_link', { n: panelCount })}</a>
        {plusMonth && mode === 'marketing' && plusYear !== undefined ? (
          <Link to={orderTo ?? '/order/1'} onClick={onSelect} className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')} data-testid="plan-plus-choose-year">
            {t('plus_year_choose', { plan: plan.name })}
          </Link>
        ) : plusMonth ? (
          <button type="button" className={buttonVariants({ variant: 'secondary' })} onClick={() => onPeriod('year')} data-testid="plan-switch-year">
            {t('plus_year_switch')}
          </button>
        ) : mode === 'marketing' && offer ? (
          <Link to={orderTo ?? '/order/1'} onClick={onSelect} className={cn(buttonVariants({ variant: plan.recommended ? 'primary' : 'secondary' }), 'no-underline')}>
            {plan.tier === 'trial' ? t('cta_start') : t('choose_plan', { plan: plan.name })}
          </Link>
        ) : null}
      </article>
    </Card>
  );
}

function nameOf(f: { key: string; labelPl: string; labelEn: string }, lang: string, t: Parameters<typeof tl>[0]): string {
  const nav = navKeyFromFeature(f.key);
  return nav ? tl(t, `an_${nav}`) : featureLabel(f, lang);
}

function Compare({ plans, rows, lang, screensInCatalog }: { plans: PlanDto[]; rows: ReturnType<typeof featureRows>; lang: string; screensInCatalog: boolean }) {
  const { t } = useTranslation();
  const has = (plan: PlanDto, key: string) => plan.features.some((f) => f.key === key);
  const modules = rows.filter((f) => !isScreenFeatureKey(f.key));
  const screens = rows.filter((f) => isScreenFeatureKey(f.key));
  const shown = screensInCatalog ? [...modules, ...screens] : modules;
  return (
    <section aria-labelledby="compare-h" data-testid="plan-compare">
      <h3 id="compare-h" className="mb-3">{t('compare_h')}</h3>
      <div className="grid gap-3 md:hidden">
        {shown.map((f) => (
          <article key={f.key} className="rounded-xl border border-border bg-surface p-4" aria-labelledby={`cmp-${f.key}`}>
            <h4 id={`cmp-${f.key}`} className="m-0 text-[1rem]">{nameOf(f, lang, t)}</h4>
            <ul className="m-0 mt-2 list-none p-0">
              {plans.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 border-t border-border py-2 first:border-0">
                  <span>{p.name}</span>
                  <Included on={has(p, f.key)} yes={t('compare_in')} no={t('compare_out')} />
                </li>
              ))}
            </ul>
          </article>
        ))}
        {screensInCatalog ? null : <article className="rounded-xl border border-border bg-surface p-4" aria-labelledby="cmp-all" data-testid="plan-compare-all">
          <h4 id="cmp-all" className="m-0 text-[1rem]">{t('compare_all_h')}</h4>
          <p className="m-0 mt-1 text-[0.9rem] text-muted">{t('compare_all_p')}</p>
          <ul className="m-0 mt-2 grid list-none gap-2 p-0">
            {PANEL_FEATURES.map((k) => (
              <li key={k} className="flex items-start gap-2.5">
                <Check aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-ok" />
                <span>{t(`compare_f_${k}`)}</span>
              </li>
            ))}
          </ul>
        </article>}
      </div>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-xl border-collapse text-left text-[0.95rem]">
          <caption className="sr-only">{t('compare_caption')}</caption>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="px-3 py-2 font-semibold">{t('compare_h')}</th>
              {plans.map((p) => (
                <th key={p.id} scope="col" className="px-3 py-2 font-semibold">{p.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((f) => (
              <tr key={f.key} className="border-b border-border">
                <th scope="row" className="px-3 py-2.5 font-medium">{nameOf(f, lang, t)}</th>
                {plans.map((p) => (
                  <td key={p.id} className="px-3 py-2.5">
                    <Included on={has(p, f.key)} yes={t('compare_in')} no={t('compare_out')} />
                  </td>
                ))}
              </tr>
            ))}
            {screensInCatalog ? null : (
              <tr className="border-b border-border bg-surface2" data-testid="plan-compare-all">
                <th scope="colgroup" colSpan={plans.length + 1} className="px-3 py-2.5 font-semibold">
                  {t('compare_all_h')} <span className="font-normal text-muted">– {t('compare_all_p')}</span>
                </th>
              </tr>
            )}
            {screensInCatalog ? null : PANEL_FEATURES.map((k) => (
              <tr key={k} className="border-b border-border">
                <th scope="row" className="px-3 py-2.5 font-medium">{t(`compare_f_${k}`)}</th>
                {plans.map((p) => (
                  <td key={p.id} className="px-3 py-2.5">
                    <Included on yes={t('compare_in')} no={t('compare_out')} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Included({ on, yes, no }: { on: boolean; yes: string; no: string }) {
  return (
    <span className={cn('inline-flex items-center', on ? 'text-ok' : 'text-muted')} title={on ? yes : no}>
      {on ? <Check aria-hidden="true" className="h-5 w-5" strokeWidth={2.5} /> : <X aria-hidden="true" className="h-5 w-5 opacity-70" strokeWidth={2.5} />}
      <span className="sr-only">{on ? yes : no}</span>
    </span>
  );
}

export function PricingBoard({ full }: { full?: boolean }) {
  // the view applies suggestedCurrency itself, so plain usePlans() here (no double effect)
  const plans = usePlans();
  return <PricingBoardView plans={plans} full={full} />;
}

/**
 * the public price block over any catalogue state – live (usePlans) or cached (features/pricing/plansCache);
 * `currency`: the currency to suggest instead of the catalogue's (the landing page passes its market's)
 */
export function PricingBoardView({ plans, full, currency }: { plans: AsyncState<PlansCatalogDto> & { reload: () => void }; full?: boolean; currency?: Currency }) {
  const { t } = useTranslation();
  const { draft, update } = useWizard();
  useApplySuggestedCurrency(plans.data, currency);
  const items = plans.data?.items;
  const save = yearSaving(items, draft.currency);
  const currencies = currenciesOf(items);
  return (
    <div id="pricing-box">
      <PeriodBar save={save} currencies={currencies.length ? currencies : ['EUR']} suggested={plans.data ? (currency ?? plans.data.suggestedCurrency) : undefined} />
      {plans.status === 'error' ? <ProblemAlert problem={plans.error} onRetry={plans.reload} /> : null}
      {plans.status === 'loading' && !plans.data ? (
        <div className="grid gap-5 md:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-[420px]" />)}
          <p className="sr-only" role="status">{t('pricing_loading')}</p>
        </div>
      ) : null}
      {plans.data ? (
        <PlanCards
          plans={plans.data}
          period={draft.period}
          currency={draft.currency}
          mode="marketing"
          // a card shown in the given currency keeps it: the wizard it opens must not swap in the API's suggestion for the price the visitor clicked
          onSelect={(tier) => update({ plan: tier, ...(currency ? { currencyTouched: true } : {}), ...(tier === 'plus' ? { period: 'year' as const } : {}) })}
          onPeriod={(period) => update({ period })}
          orderTo={full ? '/waitlist' : '/order/1'}
        />
      ) : null}
    </div>
  );
}

export function PeriodBar({ save, currencies, suggested }: { save: number; currencies: readonly Currency[]; suggested?: Currency }) {
  const { t } = useTranslation();
  const { draft, update } = useWizard();
  return (
    <div className="mb-8 flex flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-3.5">
        <Segmented
          label={t('billing_period')}
          value={draft.period}
          onChange={(period) => update({ period })}
          options={[
            { value: 'month', label: t('monthly') },
            {
              value: 'year',
              label: (
                <>
                  {t('yearly')}
                  {save > 0 ? <span className="ml-1.5 rounded-full bg-accent-soft px-2 py-0.5 text-[0.8rem] font-bold text-accent">{t('save_pct', { n: save })}</span> : null}
                </>
              ),
            },
          ]}
        />
        <Segmented
          label={t('currency')}
          value={draft.currency}
          onChange={(currency) => update({ currency, currencyTouched: true })}
          options={currencies.map((c) => ({ value: c, label: c }))}
        />
      </div>
      {suggested ? <p className="m-0 text-center text-[0.9rem] text-muted" data-testid="currency-hint">{t('pricing_currency_hint', { currency: suggested })}</p> : null}
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: React.ReactNode; disabled?: boolean }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border border-border bg-surface2 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            'min-h-[44px] whitespace-nowrap rounded-[9px] px-4 font-semibold text-foreground hover:bg-surface focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-primary aria-pressed:text-primary-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export type { PlanOffer, AsyncState };
