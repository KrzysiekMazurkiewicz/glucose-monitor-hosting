import { MailCheck, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi, useMockControl } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';

/**
 * "Check your inbox" in the payment step (AUD-001): the account exists, but the address is not confirmed, so no payment yet. The customer clicks the link
 * from the e-mail (any tab or device – the cookie session is shared, or the link signs in), comes back and continues to payment with the button of the step.
 * A typo in the address: back to step 2, the corrected address creates a new account. The mock build has no mailbox: a demo button "clicks" the link.
 */
export function EmailCheck({ email, notYet, onDemoConfirmed }: { email: string; notYet: boolean; onDemoConfirmed: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const control = useMockControl();
  const { announce } = useLive();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);

  async function resend() {
    setBusy(true);
    setProblem(null);
    try {
      await api.resendEmailVerification();
      setSent(true);
      announce(t('email_check_resent', { email }));
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3" aria-labelledby="email-check-h" data-testid="email-check">
      <Banner tone={notYet ? 'warn' : 'info'} role="status" className="mb-0!">
        <h3 id="email-check-h" className="m-0 flex items-center gap-2 text-[1rem] font-bold">
          <MailCheck aria-hidden="true" className="h-5 w-5 shrink-0" />
          {t('email_check_h')}
        </h3>
        <p>{t('email_check_p', { email })}</p>
        {notYet ? <p className="font-semibold" data-testid="email-check-not-yet">{t('email_check_not_yet')}</p> : null}
        {sent ? <p data-testid="email-check-resent">{t('email_check_resent', { email })}</p> : null}
      </Banner>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void resend()} data-testid="email-check-resend">
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          {t('email_check_resend')}
        </Button>
        <Link to="/order/2" className="text-[0.92rem] font-semibold" data-testid="email-check-wrong">{t('email_check_wrong')}</Link>
        {control ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              control.confirmEmail();
              onDemoConfirmed();
            }}
            data-testid="email-check-demo"
          >
            {t('email_check_demo')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
