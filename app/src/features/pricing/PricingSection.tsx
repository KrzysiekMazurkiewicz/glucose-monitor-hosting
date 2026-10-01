import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Banner } from '@/components/Banner';
import { ProblemAlert } from '@/components/ProblemAlert';
import { buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useCapacity } from '@/features/landing/useCapacity';
import { effectivePeriod, findPlan, groupPlans, usePlans, yearSaving } from '@/features/plans/usePlans';
import { useWizard } from '@/features/wizard/WizardContext';
import { formatMoney } from '@/lib/format';
import { CURRENCIES, planLabel, tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import type { BillingPeriod, Currency } from '@/api/types';
import type { FeatureCode } from '@/features/plans/usePlans';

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
            'min-h-[44px] whitespace-nowrap rounded-[9px] px-4 font-semibold text-foreground hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-primary aria-pressed:text-primary-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function PeriodCurrencyToggles({ savePct, className }: { savePct: number; className?: string }) {
  const { t } = useTranslation();
  const { draft, update } = useWizard();
  const plans = usePlans();
  // the backend has no yearly plan in every currency (e.g. PLN): the yearly option is disabled instead of showing a made-up price
  const yearOk = !plans.data || !!findPlan(plans.data, 'standard', 'year', draft.currency);
  return (
    <div className={cn('mb-8 flex flex-wrap items-center justify-center gap-3.5', className)}>
      <Segmented<BillingPeriod>
        label={t('billing_period')}
        value={yearOk ? draft.period : 'month'}
        onChange={(period) => update({ period })}
        options={[
          { value: 'month', label: t('monthly') },
          {
            value: 'year',
            disabled: !yearOk,
            label: (
              <>
                {t('yearly')}
                {savePct > 0 ? (
                  <span className="ml-1.5 rounded-full bg-accent-soft px-2 py-0.5 text-[0.8rem] font-bold text-accent">{t('save_pct', { n: savePct })}</span>
                ) : null}
              </>
            ),
          },
        ]}
      />
      <Segmented<Currency>
        label={t('currency')}
        value={draft.currency}
        onChange={(currency) => update({ currency, currencyTouched: true, ...(plans.data && !findPlan(plans.data, 'standard', 'year', currency) ? { period: 'month' as const } : {}) })}
        options={CURRENCIES.map((c) => ({ value: c, label: c }))}
      />
    </div>
  );
}

function Features({ features }: { features: FeatureCode[] }) {
  const { t } = useTranslation();
  return (
    <ul className="my-4 mb-6 grid flex-1 list-none gap-2.5 p-0">
      {features.map((f) => (
        <li key={f} className="flex items-start gap-2.5">
          <Check aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-ok" />
          <span>{tl(t, f)}</span>
        </li>
      ))}
    </ul>
  );
}

export function PricingSection() {
  const { t, i18n } = useTranslation();
  const { draft, update } = useWizard();
  const plans = usePlans();
  const { full } = useCapacity();
  const lang = i18n.language;
  const save = yearSaving(plans.data, draft.currency);
  const period = effectivePeriod(plans.data, draft.currency, draft.period);
  const tiers = plans.data ? groupPlans(plans.data) : [];

  return (
    <div id="pricing-box">
      <PeriodCurrencyToggles savePct={save} />
      {plans.status === 'error' ? <ProblemAlert problem={plans.error} onRetry={plans.reload} /> : null}
      {plans.status === 'loading' && !plans.data ? (
        <div className="grid gap-5 md:grid-cols-2" aria-busy="true">
          {[0, 1].map((i) => <Skeleton key={i} className="h-[420px]" />)}
        </div>
      ) : null}
      {plans.data ? (
        <div className="mx-auto grid max-w-[860px] items-stretch gap-5 md:grid-cols-2">
          {tiers.map((p) => {
            const plan = findPlan(plans.data, p.tier, period, draft.currency);
            const price = plan?.priceMinor ?? 0;
            const free = p.tier === 'trial';
            const headId = `pl-${p.tier}`;
            const sub = free
              ? t('price_free_sub', { days: p.trialDays ?? 14 })
              : period === 'year'
                ? t('price_year_sub', {
                    total: formatMoney(price, draft.currency, lang),
                    m: formatMoney(Math.round(price / 12), draft.currency, lang),
                  })
                : t('price_month_sub');
            return (
              <Card key={p.tier} className={cn('relative flex flex-col', p.popular && 'border-2 border-primary')}>
                <article aria-labelledby={headId} className="flex h-full flex-col">
                  {p.popular ? (
                    <span className="absolute -top-3.5 left-6 rounded-full bg-primary px-3 py-1 text-[0.82rem] font-extrabold text-primary-foreground">{t('popular')}</span>
                  ) : null}
                  <h3 id={headId}>{planLabel(t, p.tier)}</h3>
                  <p className="m-0 text-[0.9rem] text-muted">{tl(t, `p_${p.tier}_d`)}</p>
                  <div className="my-2 text-[clamp(2rem,4vw,2.6rem)] font-extrabold leading-[1.1] tracking-tight">
                    {plan ? formatMoney(price, draft.currency, lang) : '—'}
                    {!free ? <small className="ml-1 text-base font-semibold tracking-normal text-muted">{period === 'year' ? t('per_year') : t('per_month')}</small> : null}
                  </div>
                  <div className="min-h-[1.6em] text-[0.9rem] text-muted">{sub}</div>
                  <Features features={p.features} />
                  <Link
                    to={full ? '/waitlist' : '/order/1'}
                    onClick={() => update({ plan: p.tier })}
                    className={cn(buttonVariants({ variant: p.popular ? 'primary' : 'secondary' }), 'no-underline')}
                  >
                    {full ? t('cta_waitlist') : free ? t('cta_start') : t('choose_plan', { plan: planLabel(t, p.tier) })}
                  </Link>
                </article>
              </Card>
            );
          })}
        </div>
      ) : null}
      <Banner tone="info" role="note" title={t('beta_title')} className="mx-auto mt-7 max-w-[820px]">
        <p>
          {t('beta_pricing')} <Link to="/status">{t('nav_status')}</Link>
        </p>
      </Banner>
      <p className="mt-6 text-center text-[0.9rem] text-muted">{t('pricing_foot')}</p>
    </div>
  );
}

