import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { Banner } from '@/components/Banner';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { PeriodCurrencyToggles } from '@/features/pricing/PricingSection';
import { effectivePeriod, findPlan, groupPlans, yearSaving } from '@/features/plans/usePlans';
import { formatMoney } from '@/lib/format';
import { planLabel, tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import type { PlanDto, PlanTier } from '@/api/types';
import type { AsyncState } from '@/lib/async';
import { StepHeading } from '../common';
import { useWizard } from '../WizardContext';
import { useExistingAccount } from '../useExistingAccount';

export function StepPlan({ plans }: { plans: AsyncState<PlanDto[]> & { reload: () => void } }) {
  const { t, i18n } = useTranslation();
  const { draft, update } = useWizard();
  const nav = useNavigate();
  const existing = useExistingAccount();
  const lang = i18n.language;
  const save = yearSaving(plans.data, draft.currency);
  const period = effectivePeriod(plans.data, draft.currency, draft.period);
  const tiers = plans.data ? groupPlans(plans.data) : [];

  return (
    <form
      noValidate
      className="grid gap-[22px]"
      onSubmit={(e) => {
        e.preventDefault();
        nav(existing ? '/order/3' : '/order/2');
      }}
    >
      <StepHeading step={1}>{t('s1_h')}</StepHeading>
      <p className="-mt-2.5 m-0 text-muted">{t('s1_p')}</p>
      <PeriodCurrencyToggles savePct={save} className="!mb-0 !justify-start" />
      {plans.status === 'error' ? <ProblemAlert problem={plans.error} onRetry={plans.reload} /> : null}
      {plans.status === 'loading' && !plans.data ? <Skeleton className="h-[260px]" /> : null}
      {plans.data ? (
        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="sr-only">{t('plan')}</legend>
          <RadioGroup value={draft.plan} onValueChange={(v) => update({ plan: v as PlanTier })} aria-label={t('plan')}>
            {tiers.map((p) => {
              const plan = findPlan(plans.data, p.tier, period, draft.currency);
              const price = plan?.priceMinor ?? null;
              const id = `plan-${p.tier}`;
              return (
                <label
                  key={p.tier}
                  htmlFor={id}
                  className={cn(
                    'flex min-h-[56px] cursor-pointer items-start gap-3 rounded-xl border-2 border-border bg-surface px-4 py-3.5 hover:border-input-border has-[:focus-visible]:outline has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary',
                    draft.plan === p.tier && 'border-primary bg-primary-soft',
                    price === null && 'opacity-60',
                  )}
                >
                  <RadioGroupItem id={id} value={p.tier} disabled={price === null} />
                  <span className="min-w-0 flex-1">
                    <b className="block">
                      {planLabel(t, p.tier)} {p.popular ? <Badge tone="info" className="ml-1">{t('popular')}</Badge> : null}
                    </b>
                    <span className="block text-[0.9rem] text-muted">{tl(t, `p_${p.tier}_d`)}</span>
                  </span>
                  <span className="shrink-0 text-right text-[1.15rem] font-extrabold">
                    {price === null ? '—' : formatMoney(price, draft.currency, lang)}
                    <small className="block text-[0.8rem] font-medium text-muted">
                      {price === null ? t('plan_unavailable') : price === 0 ? t('days_trial', { days: p.trialDays ?? 14 }) : period === 'year' ? t('per_year') : t('per_month')}
                    </small>
                  </span>
                </label>
              );
            })}
          </RadioGroup>
        </fieldset>
      ) : null}
      <Banner tone="info" role="note" title={t('beta_title')} className="!mb-0">
        <p>{t('beta_pricing')}</p>
      </Banner>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Link to="/pricing" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('back')}</Link>
        <Button type="submit" size="lg" disabled={!plans.data || !findPlan(plans.data, draft.plan, period, draft.currency)}>
          {t('next')}
          <ArrowRight aria-hidden="true" className="h-5 w-5" />
        </Button>
      </div>
    </form>
  );
}
