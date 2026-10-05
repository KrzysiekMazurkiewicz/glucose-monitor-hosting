import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { config } from '@/config';
import { useEmailTemplatesAccess } from '@/features/emails/useEmailTemplatesAccess';
import { FooterVersion } from '@/features/system/FooterVersion';
import { contactMailboxes } from '@/features/contact/mailboxes';
import { Disclaimer } from '@/features/landing/Disclaimer';
import { useMarket } from '@/features/landing/useMarket';
import { useLangPath } from '@/seo/useLangPath';
import { EmailAddress } from '../EmailAddress';
import { LogoMark, LogoText } from '../Logo';

export function Footer() {
  const { t } = useTranslation();
  const emails = useEmailTemplatesAccess();
  const { market } = useMarket();
  const langPath = useLangPath();
  const linkCls = 'text-foreground';
  const mailCls = `${linkCls} inline-block max-w-full hyphens-none break-normal`;
  return (
    <footer className="border-t border-border bg-surface pb-24 pt-10">
      <div className="wrap">
        <div className="grid gap-8 md:grid-cols-[1.4fr_1fr_1fr]">
          <div>
            <Link to={langPath('/')} className="flex items-center gap-2.5 text-foreground no-underline hover:text-foreground">
              <LogoMark />
              <LogoText />
            </Link>
            <p className="mt-3 max-w-[30em] text-muted">{t('ftr_about')}</p>
          </div>
          <nav aria-label={t('ftr_product')}>
            <h2 className="mb-2 text-[1rem]">{t('ftr_product')}</h2>
            <ul className="grid gap-1.5">
              <li><Link className={linkCls} to="/how">{t('nav_how')}</Link></li>
              <li><Link className={linkCls} to="/pricing">{t('nav_pricing')}</Link></li>
              <li><Link className={linkCls} to="/faq">{t('nav_faq')}</Link></li>
              <li><Link className={linkCls} to={langPath('/migrate')} data-testid="footer-migrate">{t('nav_migrate')}</Link></li>
              <li><Link className={linkCls} to="/status">{t('nav_status')}</Link></li>
              <li><Link className={linkCls} to="/dashboard">{t('nav_dash')}</Link></li>
              {emails.allowed ? <li><Link className={linkCls} to="/emails">{t('emails_h')}</Link></li> : null}
            </ul>
          </nav>
          <nav aria-label={t('ftr_legal')}>
            <h2 className="mb-2 text-[1rem]">{t('ftr_legal')}</h2>
            <ul className="grid gap-1.5">
              <li><Link className={linkCls} to="/terms">{t('terms')}</Link></li>
              <li><Link className={linkCls} to="/privacy">{t('privacy')}</Link></li>
              <li><Link className={linkCls} to="/contact">{t('contact')}</Link></li>
            </ul>
          </nav>
        </div>
        <nav aria-label={t('ftr_contact')} className="mt-8" data-testid="footer-emails">
          <ul className="m-0 flex list-none flex-wrap gap-x-6 gap-y-3 p-0">
            {contactMailboxes(t).map((box) => (
              <li key={box.id} className="max-w-full min-w-0">
                <a className={mailCls} href={`mailto:${box.email}`} aria-label={`${box.title}: ${box.email}`} data-testid={`footer-email-${box.id}`}>
                  <span className="font-semibold">{box.title}</span>
                  <span className="block"><EmailAddress email={box.email} /></span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div role="note" className="mt-7 flex items-start gap-3 rounded-[10px] border border-warn bg-warn-bg p-4">
          <Info aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 text-warn" />
          <p className="m-0"><b>{t('beta_title')}</b> {t('beta_short')}</p>
        </div>
        {/* regional wording: EU "not a medical device", US "general wellness" (legalReview.ts) */}
        <Disclaimer market={market} className="mt-3" />
        <p className="mt-3.5 text-[0.88rem] text-muted">© 2026 {config.brand} · {t('ftr_gdpr')} · {t('ftr_oss')}<FooterVersion /></p>
      </div>
    </footer>
  );
}
