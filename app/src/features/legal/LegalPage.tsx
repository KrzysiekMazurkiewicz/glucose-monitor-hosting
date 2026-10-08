import { ArrowLeft, AlertTriangle } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Banner } from '@/components/Banner';
import { EmailAddress } from '@/components/EmailAddress';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { buttonVariants } from '@/components/ui/button';
import { CONTACT_EMAILS, LEGAL_CONTROLLER, type ContactMailboxId, type LegalController } from '@/config';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { PrivacyController, PrivacyProcessors, PrivacyRetention } from './PrivacyDetails';

/** Mailto whose visible text is the inbox from CONTACT_EMAILS (domain lives in config.ts). */
function LegalMailto({ mailbox }: { mailbox: ContactMailboxId }) {
  const email = CONTACT_EMAILS[mailbox];
  return (
    <a href={`mailto:${email}`} className="inline-block max-w-full hyphens-none break-normal align-baseline" data-testid={`legal-email-${mailbox}`}>
      <EmailAddress email={email} />
    </a>
  );
}

/**
 * Terms / privacy drafts (texts in locales). The Beta "no SLA" warning is part of the terms. The privacy policy also shows the controller
 * (config.ts, empty until the owner fills it in), the recipients and processors and the retention periods (dataFlows.ts).
 */
export function LegalPage({ kind, controller = LEGAL_CONTROLLER }: { kind: 'terms' | 'privacy'; controller?: LegalController }) {
  const { t } = useTranslation();
  return (
    <Page narrow>
      <PageHeading title={t(kind)} />
      <p className="text-muted">{t('legal_draft')}</p>
      {kind === 'terms' ? (
        <Banner tone="warn" role="note" title={t('beta_title')}><p>{t('beta_terms')}</p></Banner>
      ) : null}
      {[1, 2, 3, 4, 5].map((i) => (
        <section key={i} aria-labelledby={`${kind}-h${i}`}>
          <h2 id={`${kind}-h${i}`} className="mb-1.5 mt-6 text-[1.2rem]">{tl(t, `${kind}_h${i}`)}</h2>
          <p className="m-0">
            {kind === 'terms' && i === 4 ? (
              <Trans i18nKey="terms_p4" components={{ privacyLink: <LegalMailto mailbox="privacy" /> }} />
            ) : (
              tl(t, `${kind}_p${i}`)
            )}
          </p>
          {kind === 'privacy' && i === 1 ? <PrivacyController controller={controller} /> : null}
          {kind === 'privacy' && i === 5 ? (
            <>
              <PrivacyProcessors />
              <PrivacyRetention />
            </>
          ) : null}
        </section>
      ))}
      <section aria-labelledby={`${kind}-h6`} data-testid="legal-contact">
        <h2 id={`${kind}-h6`} className="mb-1.5 mt-6 text-[1.2rem]">{t(kind === 'privacy' ? 'privacy_h6' : 'terms_h6')}</h2>
        <p className="m-0">
          {kind === 'privacy' ? (
            <Trans i18nKey="privacy_p6" components={{ privacyLink: <LegalMailto mailbox="privacy" /> }} />
          ) : (
            <Trans
              i18nKey="terms_p6"
              components={{
                billingLink: <LegalMailto mailbox="billing" />,
                supportLink: <LegalMailto mailbox="support" />,
              }}
            />
          )}
        </p>
      </section>
      <p className="mt-6 flex items-start gap-2 text-[0.92rem] text-muted"><AlertTriangle aria-hidden="true" className="mt-1 h-4 w-4 shrink-0" />{t('disc_body')}</p>
      <Link to="/" className={cn(buttonVariants({ variant: 'secondary' }), 'mt-4 no-underline')}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{t('nav_home')}</Link>
    </Page>
  );
}
