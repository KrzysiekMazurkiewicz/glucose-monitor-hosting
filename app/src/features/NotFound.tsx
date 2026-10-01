import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function NotFound() {
  const { t } = useTranslation();
  return (
    <Page narrow>
      <div className="py-10 text-center">
        <PageHeading title="404" />
        <p className="text-muted">{t('nf')}</p>
        <Link to="/" className={cn(buttonVariants(), 'no-underline')}>{t('nav_home')}</Link>
      </div>
    </Page>
  );
}
