import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { Banner } from '@/components/Banner';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PeriodBar, PlanCards, useCatalogCurrency } from '@/features/plans/PlanCards';
import { currenciesOf, findPlan, yearSaving } from '@/features/plans/usePlans';
import { cn } from '@/lib/utils';
import type { PlanTier } from '@/api/types';
import { StepHeading } from '../common';
import { useWizard } from '../WizardContext';
import { useExistingAccount } from '../useExistingAccount';

export function StepPlan() {
  const { t } = useTranslation();
  const { draft, update } = useWizard();
  const nav = useNavigate();
  const existing = useExistingAccount();
  const plans = useCatalogCurrency();
  const items = plans.data?.items;
  const save = yearSaving(items, draft.currency);
  const currencies = currenciesOf(items);
  const offer = findPlan(items, draft.plan, draft.period, draft.currency);

  return (
    <form
      noValidate
      className="grid gap-[22px]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!offer) return;
        if (draft.plan === 'plus') update({ period: 'year' });
        nav(existing ? '/order/3' : '/order/2');
      }}
    >
      <StepHeading step={1}>{t('s1_h')}</StepHeading>
      <p className="-mt-2.5 m-0 text-muted">{t('s1_p')}</p>
      <PeriodBar save={save} currencies={currencies.length ? currencies : ['EUR']} suggested={plans.data?.suggestedCurrency} />
      {plans.status === 'error' ? <ProblemAlert problem={plans.error} onRetry={plans.reload} /> : null}
      {plans.status === 'loading' && !plans.data ? <Skeleton className="h-[260px]" aria-busy="true" /> : null}
      {plans.data ? (
        <PlanCards
          plans={plans.data}
          period={draft.period}
          currency={draft.currency}
          mode="order"
          selected={draft.plan}
          onSelect={(tier: PlanTier) => update({ plan: tier, ...(tier === 'plus' ? { period: 'year' as const } : {}) })}
          onPeriod={(period) => update({ period })}
        />
      ) : null}
      <Banner tone="info" role="note" title={t('beta_title')} className="!mb-0">
        <p>{t('beta_pricing')}</p>
      </Banner>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Link to="/pricing" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('back')}</Link>
        <Button type="submit" size="lg" disabled={!offer}>
          {t('next')}
          <ArrowRight aria-hidden="true" className="h-5 w-5" />
        </Button>
      </div>
    </form>
  );
}
