import { ArrowRight } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Banner } from '@/components/Banner';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PeriodBar, PlanCards, useCatalogCurrency } from '@/features/plans/PlanCards';
import { currenciesOf, findPlan, yearSaving } from '@/features/plans/usePlans';
import { countryName } from '@/lib/countries';
import { cn } from '@/lib/utils';
import type { PlanTier } from '@/api/types';
import { StepHeading } from '../common';
import { CountryField } from '../CountryField';
import { isClosedCountry, useClosedCountry, useCountryNeed } from '../country';
import { F } from '../validate';
import { useWizard } from '../WizardContext';
import { useExistingAccount } from '../useExistingAccount';

export function StepPlan() {
  const { t, i18n } = useTranslation();
  const { draft, update, ensureCountry, requestCountryHint, refusedCountries, setCountryError } = useWizard();
  const need = useCountryNeed();
  const closed = useClosedCountry();
  // asked first (before the plans) so the answer is on screen by the time "Continue" can be pressed; not for an account that already has a country
  useEffect(() => {
    if (need !== 'known' && need !== 'created' && !draft.country) void requestCountryHint();
  }, [need, draft.country, requestCountryHint]);
  const nav = useNavigate();
  const existing = useExistingAccount();
  const plans = useCatalogCurrency();
  const items = plans.data?.items;
  const save = yearSaving(items, draft.currency);
  const currencies = currenciesOf(items);
  const offer = findPlan(items, draft.plan, draft.period, draft.currency);

  /** `country` = what ends up chosen ('' = nothing); the field has to be filled (the payment step checks it again: a deep link can skip this step) */
  function proceed(country: string) {
    if (need === 'ask') {
      if (!country) {
        setCountryError(true);
        window.requestAnimationFrame(() => document.getElementById(F.country)?.focus());
        return;
      }
      if (isClosedCountry(country, refusedCountries)) {
        if (!draft.country) update({ country }); // the notice is shown from the draft: the answer that came in with the click has to be in it
        return;
      }
    }
    if (draft.plan === 'plus') update({ period: 'year' });
    nav(existing ? '/order/3' : '/order/2');
  }

  function next() {
    if (!offer) return;
    // the common case is synchronous; only a click that beats the suggestion waits for it
    if (need === 'ask' && !draft.country) void ensureCountry().then(proceed);
    else proceed(draft.country);
  }

  return (
    <form
      noValidate
      className="grid gap-[22px]"
      onSubmit={(e) => {
        e.preventDefault();
        next();
      }}
    >
      <StepHeading step={1}>{t('s1_h')}</StepHeading>
      <p className="-mt-2.5 m-0 text-muted">{t('s1_p')}</p>
      {need === 'ask' || need === 'created' ? <CountryField /> : null}
      {closed ? (
        <Banner tone="warn" role="status" title={t('country_closed_h', { country: countryName(closed, i18n.language) })} className="mb-0!" data-testid="country-closed">
          <p>{t('country_closed_p')}</p>
          <p className="mt-2.5">
            <Link to="/waitlist" className={cn(buttonVariants({ variant: 'primary' }), 'no-underline')}>{t('wl_btn')}</Link>
          </p>
        </Banner>
      ) : null}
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
      <Banner tone="info" role="note" title={t('beta_title')} className="mb-0!">
        <p>{t('beta_pricing')}</p>
      </Banner>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Link to="/pricing" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('back')}</Link>
        <Button type="submit" size="lg" disabled={!offer || !!closed}>
          {t('next')}
          <ArrowRight aria-hidden="true" className="h-5 w-5" />
        </Button>
      </div>
    </form>
  );
}
