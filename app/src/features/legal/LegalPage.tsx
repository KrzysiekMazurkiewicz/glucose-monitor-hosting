import { ArrowLeft, AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Banner } from '@/components/Banner';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { buttonVariants } from '@/components/ui/button';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';

/** Terms / privacy drafts (texts in locales). The Beta "no SLA" warning is part of the terms. */
export function LegalPage({ kind }: { kind: 'terms' | 'privacy' }) {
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
          <p className="m-0">{tl(t, `${kind}_p${i}`)}</p>
        </section>
      ))}
      <p className="mt-6 flex items-start gap-2 text-[0.92rem] text-muted"><AlertTriangle aria-hidden="true" className="mt-1 h-4 w-4 shrink-0" />{t('disc_body')}</p>
      <Link to="/" className={cn(buttonVariants({ variant: 'secondary' }), 'mt-4 no-underline')}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{t('nav_home')}</Link>
    </Page>
  );
}
