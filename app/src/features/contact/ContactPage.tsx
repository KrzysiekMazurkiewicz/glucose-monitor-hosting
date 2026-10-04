import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmailAddress } from '@/components/EmailAddress';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { contactMailboxes } from './mailboxes';

/** Public contact page: every inbox, with a short note on what it is for. */
export function ContactPage() {
  const { t } = useTranslation();
  const boxes = contactMailboxes(t);
  return (
    <Page narrow>
      <PageHeading title={t('contact')} />
      <p className="text-muted">{t('contact_lead')}</p>
      <ul className="mt-6 grid list-none gap-4 p-0" data-testid="contact-emails">
        {boxes.map((box) => (
          <li key={box.id}>
            <Card>
              <h2 className="mb-1 text-[1.15rem]">
                <a
                  href={`mailto:${box.email}`}
                  aria-label={`${box.title}: ${box.email}`}
                  aria-describedby={`contact-${box.id}-p`}
                  data-testid={`contact-email-${box.id}`}
                  className="inline-block max-w-full hyphens-none break-normal text-foreground"
                >
                  {box.title}
                  <span className="mt-1 block font-normal">
                    <EmailAddress email={box.email} />
                  </span>
                </a>
              </h2>
              <p id={`contact-${box.id}-p`} className="m-0 text-muted">{box.body}</p>
            </Card>
          </li>
        ))}
      </ul>
      <Link to="/" className={cn(buttonVariants({ variant: 'secondary' }), 'mt-6 no-underline')}>
        <ArrowLeft aria-hidden="true" className="h-4 w-4" />
        {t('nav_home')}
      </Link>
    </Page>
  );
}
