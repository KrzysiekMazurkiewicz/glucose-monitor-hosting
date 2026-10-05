import { ArrowRight, Check, Clock, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmailAddress } from '@/components/EmailAddress';
import { PageHeading } from '@/components/PageHeading';
import { buttonVariants } from '@/components/ui/button';
import { config } from '@/config';
import { trialDaysOf, useCachedPlans } from '@/features/pricing/plansCache';
import { useWizard } from '@/features/wizard/WizardContext';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { useSeo } from '@/seo/useSeo';
import { Disclaimer } from './Disclaimer';
import { legalReview } from './legalReview';
import { useCapacity } from './useCapacity';
import { useMarket } from './useMarket';

/** services people move from – names, not claims about them */
export const MIGRATE_FROM = ['Heroku', 'Railway', 'Fly.io', 'Render', '10BE'] as const;

/** a translated sentence with an `{{email}}` placeholder: the address is a component (wraps safely on narrow phones), so the sentence is split around it */
function WithEmail({ text }: { text: string }) {
  const [before = '', after = ''] = text.split('\u0000');
  return (
    <>
      {before}
      <a href={`mailto:${config.supportEmail}`}><EmailAddress email={config.supportEmail} /></a>
      {after}
    </>
  );
}

/**
 * "Move from Heroku / Railway / Fly.io / Render / 10BE" (P1 §4): the SEO landing for people whose free tier is ending.
 * It describes the move as it works today (owner's decision of 5 Oct 2026): a fresh instance here, the history import done by hand by our
 * team once the customer writes to us, uploaders switched by the customer. The page asks for no credentials and no MongoDB connection
 * string – step 2 warns against sending them by e-mail, the safe way to hand over the export is agreed after contact – and it promises no
 * duration. Nothing is offered as a button or a form that does not exist. The sentences that carry this arrangement (steps 2 and 3,
 * the time block, FAQ 9) are marked `data-legal-review`.
 */
export function MigratePage() {
  const { t } = useTranslation();
  const { update } = useWizard();
  const { full } = useCapacity();
  const { market } = useMarket();
  const catalog = useCachedPlans();
  // the length of the trial comes from the catalogue ("14 days" is data), the text only names it
  const trial = t('days_count', { count: trialDaysOf(catalog.result?.data) });
  useSeo('/migrate', { titleKey: 'seo_mig_title', descriptionKey: 'seo_mig_desc' });
  const ctaTo = full ? '/waitlist' : '/order/1';
  const steps = [1, 2, 3, 4] as const;
  const keep = [1, 2, 3, 4, 5, 6] as const;
  const lose = [1, 2, 3] as const;
  return (
    <div className="pb-16 sm:pb-[72px]" data-testid="migrate-page">
      <section className="wrap flex flex-col gap-6 pb-12 pt-12 sm:pt-16">
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label={t('mig_from_h')}>
          {MIGRATE_FROM.map((s) => <li key={s} className="rounded-full border border-border bg-surface px-3 py-1 text-[0.85rem] font-bold text-muted">{s}</li>)}
        </ul>
        <PageHeading title={t('mig_h')} className="m-0! max-w-[900px] text-[clamp(2rem,4vw,3.2rem)] font-extrabold leading-[1.02]! tracking-tighter text-balance" />
        <p className="m-0 max-w-[720px] text-[1.15rem] leading-[1.55] text-muted text-pretty">{t('mig_p')}</p>
        <div className="flex flex-wrap items-center gap-4">
          <Link to={ctaTo} onClick={() => update({ plan: 'trial' })} className={cn(buttonVariants({ size: 'lg' }), 'group h-[54px] rounded-lg px-6 text-base no-underline')}>
            {full ? t('cta_waitlist') : t('mig_cta')}
            <ArrowRight aria-hidden="true" className="h-5 w-5 transition-transform group-hover:translate-x-0.5" />
          </Link>
          <span className="text-[0.85rem] text-muted">{t('mig_cta_sub', { trial })}</span>
        </div>
      </section>

      <section aria-labelledby="mig-from-h" className="border-y border-border bg-surface">
        <div className="wrap flex flex-col gap-3 py-10">
          <h2 id="mig-from-h" className="m-0 text-[1.35rem] font-extrabold tracking-[-0.02em]">{t('mig_from_h')}</h2>
          <p className="m-0 max-w-[760px] text-base leading-[1.55] text-muted">{t('mig_from_p')}</p>
        </div>
      </section>

      <section aria-labelledby="mig-steps-h" className="wrap flex flex-col gap-8 py-14">
        <h2 id="mig-steps-h" className="m-0 text-[clamp(1.7rem,3.2vw,2.4rem)] font-extrabold leading-[1.05] tracking-[-0.03em]">{t('mig_steps_h')}</h2>
        <ol className="m-0 grid list-none gap-px overflow-hidden rounded-[22px] border border-border bg-border p-0 md:grid-cols-2 xl:grid-cols-4" data-testid="migrate-steps">
          {steps.map((n) => (
            <li key={n} className="flex flex-col gap-3 bg-surface p-7">
              <span aria-hidden="true" className="font-mono text-[0.8rem] text-primary">0{n}</span>
              <h3 className="m-0 text-[1.15rem] font-bold tracking-[-0.02em]" {...legalReview(`mig_s${n}_h`)}>{tl(t, `mig_s${n}_h`)}</h3>
              <p className="m-0 text-[0.95rem] leading-[1.55] text-muted" {...legalReview(`mig_s${n}_p`)}>{n === 2 ? <WithEmail text={t('mig_s2_p', { email: '\u0000' })} /> : tl(t, `mig_s${n}_p`, { trial })}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="border-y border-border bg-surface">
        <div className="wrap grid gap-8 py-14 md:grid-cols-2">
          <div className="flex flex-col gap-4" role="group" aria-labelledby="mig-keep-h">
            <h2 id="mig-keep-h" className="m-0 text-[1.35rem] font-extrabold tracking-[-0.02em]">{t('mig_keep_h')}</h2>
            <ul className="m-0 grid list-none gap-2.5 p-0" data-testid="migrate-keep">
              {keep.map((n) => (
                <li key={n} className="flex items-start gap-2.5 text-[0.95rem]"><Check aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-ok" />{tl(t, `mig_keep_${n}`)}</li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col gap-4" role="group" aria-labelledby="mig-lose-h">
            <h2 id="mig-lose-h" className="m-0 text-[1.35rem] font-extrabold tracking-[-0.02em]">{t('mig_lose_h')}</h2>
            <ul className="m-0 grid list-none gap-2.5 p-0" data-testid="migrate-lose">
              {lose.map((n) => (
                <li key={n} className="flex items-start gap-2.5 text-[0.95rem]"><X aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-muted" />{tl(t, `mig_lose_${n}`)}</li>
              ))}
            </ul>
            <div className="mt-2 flex flex-col gap-1.5 rounded-[18px] bg-surface2 p-5">
              <h3 className="m-0 inline-flex items-center gap-2 text-[1.05rem] font-bold"><Clock aria-hidden="true" className="h-4 w-4 text-primary" />{t('mig_time_h')}</h3>
              <p className="m-0 text-[0.95rem] leading-[1.55] text-muted" {...legalReview('mig_time_p')}>{t('mig_time_p')}</p>
            </div>
          </div>
        </div>
      </section>

      <section className="wrap flex flex-col gap-6 py-14">
        <div className="flex flex-wrap items-center justify-between gap-6 rounded-[22px] bg-(--cta-bg) p-8 text-white">
          <div className="flex flex-col gap-2">
            <h2 className="m-0 text-[clamp(1.5rem,3vw,2.1rem)] font-extrabold leading-[1.1] tracking-[-0.03em] text-white">{t('mig_cta')}</h2>
            <p className="m-0 text-[0.95rem] text-white/85">{t('mig_cta_sub', { trial })}</p>
          </div>
          <Link to={ctaTo} onClick={() => update({ plan: 'trial' })} className="group inline-flex h-14 items-center gap-2 whitespace-nowrap rounded-lg bg-white px-7 text-base font-extrabold text-[#0a5a4f] no-underline hover:bg-[#F6F4EF] hover:text-[#0a5a4f]">
            {full ? t('cta_waitlist') : t('mig_cta')}
            <ArrowRight aria-hidden="true" className="h-5 w-5 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
        <p className="m-0 text-[0.95rem] text-muted"><WithEmail text={t('mig_support', { email: '\u0000' })} /></p>
        <Disclaimer market={market} />
      </section>
    </div>
  );
}
