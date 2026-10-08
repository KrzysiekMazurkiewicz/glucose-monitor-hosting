import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Banner } from '@/components/Banner';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { useAccountMe } from '@/features/account/live/hooks';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { PasswordForm } from './PasswordForm';

/*
 * Konto › Hasło (/dashboard/password, AUD-001): set a password (accounts that sign in with e-mail links – signed up without one, or the address was
 * confirmed in another browser) or change it (the current one, or a fresh sign-in with a link from the e-mail). OWASP ASVS 5.0 6.2.2 / 6.2.3.
 */
export function PasswordPage() {
  const { t } = useTranslation();
  const me = useAccountMe();
  const [saved, setSaved] = useState(false);
  const m = me.data;

  return (
    <AccountShell current="password" me={m}>
      <div className="flex max-w-[640px] flex-col gap-5" data-testid="password-page">
        <div className="flex flex-col gap-1">
          <span className="text-[0.8rem] text-muted">{t('an_g_account')}</span>
          <PageHeading title={t('pw_page_h')} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
          <p className="m-0 text-[0.9rem] leading-relaxed text-muted">{t('pw_page_lead')}</p>
        </div>
        {me.status === 'error' && !m ? <ProblemAlert problem={me.error} onRetry={me.reload} /> : null}
        {!m && me.status === 'loading' ? <Skeleton className="h-64 w-full rounded-xl" /> : null}
        {saved ? <Banner tone="info" role="status" className="mb-0!" data-testid="password-saved"><p>{t('pw_saved')}</p></Banner> : null}
        {m && m.emailVerified === false ? <Banner tone="warn" role="note" className="mb-0!" data-testid="password-unverified"><p>{t('pw_unverified')}</p></Banner> : null}
        {m && m.emailVerified !== false ? (
          <section className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6">
            {m.passwordSet === false ? <p className="m-0" data-testid="password-none">{t('pw_none')}</p> : null}
            <PasswordForm
              askCurrent={m.passwordSet !== false}
              email={m.email}
              onSaved={() => {
                setSaved(true);
                me.reload();
              }}
            />
          </section>
        ) : null}
      </div>
    </AccountShell>
  );
}
