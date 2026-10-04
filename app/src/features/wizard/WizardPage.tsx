import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useApi } from '@/api/context';
import { isSessionLost, toProblem } from '@/api/problem';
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
 *
 * A draft that says "signed up" (`accountCreated`) must be backed by a live session: GET /v1/me when the wizard
 * starts and again on the payment step. A definite 401 drops the sign-up and lands on step 2. A network error / 5xx
 * says nothing about the session. A signed-in customer adding another instance is left on that path while the
 * session is alive; `sessionLost` wins over the skip so a dead cookie is not bounced back to step 3.
 */
export function WizardPage() {
  const { t } = useTranslation();
  const { step: stepParam } = useParams();
  const [sp] = useSearchParams();
  // back from a cancelled Stripe payment (`/order/4?canceled=1`): the secrets are gone (memory only), so the guard below lands on step 3 – keep the flag
  const canceled = sp.get('canceled') === '1';
  const keep = canceled ? '?canceled=1' : '';
  const { draft, secrets, reset, dropSession, sessionLost } = useWizard();
  const nav = useNavigate();
  const api = useApi();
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

  // refs hold the latest values: the answer may arrive after the guard below has already moved the customer
  const latest = useRef({ signedUp: draft.accountCreated, step });
  useEffect(() => {
    latest.current = { signedUp: draft.accountCreated, step };
  });
  const startChecked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const email = latest.current.signedUp;
    if (!email || fresh) return;
    if (step !== 4 && startChecked.current) return;
    startChecked.current = true;
    api.getMe().then(
      () => undefined,
      (e: unknown) => {
        if (!mounted.current || latest.current.signedUp !== email || !isSessionLost(toProblem(e))) return;
        dropSession();
        if (latest.current.step >= 3) nav('/order/2', { replace: true });
      },
    );
  }, [api, step, dropSession, nav, fresh]);

  if (!Number.isInteger(n) || n < 1 || n > 4) return <Navigate to="/order/1" replace />;
  if (cap.full) return <Navigate to="/waitlist" replace />;
  // deep links past step 1 wait for the session: a signed-in customer skips the account step
  const signedIn = !!existing && !sessionLost;
  if (existing === undefined && step > 1) return null;
  if (signedIn && step === 2) return <Navigate to="/order/3" replace />;
  const allowed = step === 1 ? 1 : Math.min(step, firstIncompleteStep(draft, secrets, t, signedIn));
  if (allowed < step) return <Navigate to={`/order/${allowed}${keep}`} replace />;

  return (
    <Page>
      <PageHeading title={t('order_h')} announceTitle={false} />
      <Stepper current={step} skipAccount={signedIn} />
      {signedIn ? (
        <Banner tone="info" role="note" title={t('add_inst_h')} data-testid="add-instance-note">
          <p className="m-0">{t('add_inst_p', { email: existing.email })}</p>
        </Banner>
      ) : null}
      <div className="grid items-start gap-7 lg:grid-cols-[1fr_340px]">
        <Card className="min-w-0">
          {step === 1 ? <StepPlan /> : null}
          {step === 2 ? <StepAccount /> : null}
          {step === 3 ? <StepNightscout canceled={canceled} /> : null}
          {step === 4 ? <StepPayment /> : null}
        </Card>
        <Summary plans={plans.data} />
      </div>
    </Page>
  );
}
