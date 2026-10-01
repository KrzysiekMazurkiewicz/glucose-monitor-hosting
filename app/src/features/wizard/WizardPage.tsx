import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { Card } from '@/components/ui/card';
import { useCapacity } from '@/features/landing/useCapacity';
import { usePlans } from '@/features/plans/usePlans';
import { Stepper, Summary } from './common';
import { firstIncompleteStep } from './validate';
import { StepAccount } from './steps/StepAccount';
import { StepNightscout } from './steps/StepNightscout';
import { StepPayment } from './steps/StepPayment';
import { StepPlan } from './steps/StepPlan';
import { useWizard } from './WizardContext';
import { useExistingAccount } from './useExistingAccount';
import { Banner } from '@/components/Banner';

/**
 * Wizard shell. Guards deep links: secrets (password, API_SECRET, data-source password) are memory-only, so after a
 * reload the customer is sent back to the first step that still needs data. A full beta ("capacity_full")
 * redirects to the waiting list.
 */
export function WizardPage() {
  const { t } = useTranslation();
  const { step: stepParam } = useParams();
  const [sp] = useSearchParams();
  // back from a cancelled Stripe payment (`/order/4?canceled=1`): the secrets are gone (memory only), so the guard below lands on step 3 – keep the flag
  const canceled = sp.get('canceled') === '1';
  const keep = canceled ? '?canceled=1' : '';
  const { draft, secrets, reset } = useWizard();
  const nav = useNavigate();
  // "Add another Nightscout" on the dashboard (`/order/1?new=1`): start from a clean draft, not the previous order's subdomain and settings
  const fresh = sp.get('new') === '1';
  useEffect(() => {
    if (!fresh) return;
    reset();
    nav('/order/1', { replace: true });
  }, [fresh, reset, nav]);
  const plans = usePlans();
  const cap = useCapacity();
  const existing = useExistingAccount();
  const n = Number(stepParam);
  const step = n >= 1 && n <= 4 && Number.isInteger(n) ? (n as 1 | 2 | 3 | 4) : 1;

  if (!Number.isInteger(n) || n < 1 || n > 4) return <Navigate to="/order/1" replace />;
  if (cap.full) return <Navigate to="/waitlist" replace />;
  // deep links past step 1 wait for the session: a signed-in customer skips the account step
  if (existing === undefined && step > 1) return null;
  if (existing && step === 2) return <Navigate to="/order/3" replace />;
  const allowed = step === 1 ? 1 : Math.min(step, firstIncompleteStep(draft, secrets, t, !!existing));
  if (allowed < step) return <Navigate to={`/order/${allowed}${keep}`} replace />;

  return (
    <Page>
      <PageHeading title={t('order_h')} announceTitle={false} />
      <Stepper current={step} skipAccount={!!existing} />
      {existing ? (
        <Banner tone="info" role="note" title={t('add_inst_h')} data-testid="add-instance-note">
          <p className="m-0">{t('add_inst_p', { email: existing.email })}</p>
        </Banner>
      ) : null}
      <div className="grid items-start gap-7 lg:grid-cols-[1fr_340px]">
        <Card className="min-w-0">
          {step === 1 ? <StepPlan plans={plans} /> : null}
          {step === 2 ? <StepAccount /> : null}
          {step === 3 ? <StepNightscout canceled={canceled} /> : null}
          {step === 4 ? <StepPayment /> : null}
        </Card>
        <Summary plans={plans.data} />
      </div>
    </Page>
  );
}
