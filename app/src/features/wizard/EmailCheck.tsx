import { KeyRound, MailCheck, RefreshCw } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi, useMockControl } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { Field } from '@/components/Field';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * "Check your inbox" in the payment step (AUD-001): the account exists, but the address is not confirmed, so no payment yet. The customer clicks the link
 * from the e-mail (another tab of this browser: the password stays; another browser or device signs in there and asks for a new password), comes back and
 * continues to payment with the button of the step – or types the 6-digit code from the same e-mail here (mail read on the phone: the password stays and
 * the order goes on at once, `onConfirmed`). A typo in the address: back to step 2, the corrected address creates a new account. The mock build has no
 * mailbox: a demo button "clicks" the link and the demo note shows the code. The panel sits inside the payment form, so the code field has no form of its own.
 */
export function EmailCheck({ email, notYet, onConfirmed }: { email: string; notYet: boolean; onConfirmed: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const control = useMockControl();
  const { announce } = useLive();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [code, setCode] = useState('');
  const demoCode = control?.verificationCode() ?? null;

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

  async function confirmWithCode() {
    if (!code.trim() || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.verifyEmailCode(code.trim());
      setBusy(false);
      onConfirmed();
    } catch (e) {
      setProblem(toProblem(e));
      setBusy(false);
    }
  }

  /** Enter in the code field confirms the code (and does not submit the payment form around the panel) */
  function onCodeKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    void confirmWithCode();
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
      <div className="flex flex-col gap-2" data-testid="email-check-code">
        <p className="m-0 text-[0.92rem] text-muted">{t('email_check_code_p')}</p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t('email_check_code_label')} id="email-check-code-input" className="w-[200px]">
            {(p) => (
              <Input
                {...p}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={onCodeKey}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={9}
                className="font-mono tracking-[0.2em]"
              />
            )}
          </Field>
          <Button type="button" disabled={busy || !code.trim()} onClick={() => void confirmWithCode()} data-testid="email-check-code-submit">
            <KeyRound aria-hidden="true" className="h-4 w-4" />
            {t('email_check_code_submit')}
          </Button>
        </div>
      </div>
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
              onConfirmed();
            }}
            data-testid="email-check-demo"
          >
            {t('email_check_demo')}
          </Button>
        ) : null}
      </div>
      {demoCode ? <p className="m-0 text-[0.85rem] text-muted" data-testid="email-check-demo-code">{t('email_check_demo_code', { code: demoCode })}</p> : null}
    </section>
  );
}
