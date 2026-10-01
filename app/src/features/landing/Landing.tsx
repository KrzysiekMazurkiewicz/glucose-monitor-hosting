import { ArrowRight, Bell, Clock, CreditCard, Database, Download, Heart, KeyRound, LineChart, Lock, Server, ShieldCheck, Smartphone, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeading } from '@/components/PageHeading';
import { config, instanceHost } from '@/config';
import { PricingSection } from '@/features/pricing/PricingSection';
import { useWizard } from '@/features/wizard/WizardContext';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { GlucoseChart, chartLast } from './GlucoseChart';
import { SeatsMeter } from './SeatsMeter';
import { useCapacity } from './useCapacity';

function Chip({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-[0.9rem] font-medium">
      {icon}
      {children}
    </span>
  );
}

function FaqItem({ q, a }: { q: string; a: string }) {
  return (
    <details className="group rounded-[10px] border border-border bg-surface">
      <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-3 px-5 py-3 font-bold [&::-webkit-details-marker]:hidden">
        <span>{q}</span>
        <span aria-hidden="true" className="text-2xl leading-none text-primary group-open:hidden">+</span>
        <span aria-hidden="true" className="hidden text-2xl leading-none text-primary group-open:inline">–</span>
      </summary>
      <p className="mx-5 mb-[18px] mt-0 text-muted">{a}</p>
    </details>
  );
}

export function Landing() {
  const { t } = useTranslation();
  const { update } = useWizard();
  const { full } = useCapacity();
  const ctaTo = full ? '/waitlist' : '/order/1';
  const cta = full ? t('cta_waitlist') : t('cta_start');
  const steps = [
    { n: 1, icon: LineChart, k: 'how1' },
    { n: 2, icon: KeyRound, k: 'how2' },
    { n: 3, icon: Smartphone, k: 'how3' },
  ] as const;
  const feats = [
    { icon: Server, k: 'ft1' },
    { icon: Bell, k: 'ft2' },
    { icon: Database, k: 'ft3' },
    { icon: Users, k: 'ft4' },
    { icon: Lock, k: 'ft5' },
    { icon: Download, k: 'ft6' },
  ] as const;

  return (
    <>
      <section className="bg-[image:var(--hero-grad)] py-10 sm:py-16" aria-labelledby="hero-h">
        <div className="wrap grid items-center gap-12 lg:grid-cols-[1.05fr_0.95fr]">
          <div className="min-w-0">
            <span className="mb-[18px] inline-flex items-center gap-2 rounded-full bg-primary-soft px-3.5 py-1.5 text-[0.9rem] font-bold text-primary">
              <Heart aria-hidden="true" className="h-4 w-4" />
              {t('eyebrow')} · {t('beta')}
            </span>
            <PageHeading title={t('hero_h')} className="!mb-4 text-[clamp(1.9rem,5vw,3.25rem)]" />
            <p className="max-w-[34em] text-[1.15rem] text-muted sm:text-[1.25rem]">{t('hero_p')}</p>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Link to={ctaTo} onClick={() => update({ plan: 'trial' })} className={cn(buttonVariants({ size: 'lg' }), 'no-underline')}>
                {cta}
                <ArrowRight aria-hidden="true" className="h-5 w-5" />
              </Link>
              <Link to="/how" className={cn(buttonVariants({ variant: 'secondary', size: 'lg' }), 'no-underline')}>
                {t('cta_how')}
              </Link>
            </div>
            <SeatsMeter />
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Chip icon={<ShieldCheck aria-hidden="true" className="h-4 w-4" />}>{t('trust_eu')}</Chip>
              <Chip icon={<Lock aria-hidden="true" className="h-4 w-4" />}>{t('trust_ssl')}</Chip>
              <Chip icon={<CreditCard aria-hidden="true" className="h-4 w-4" />}>{t('trust_nocard')}</Chip>
              <Chip icon={<Users aria-hidden="true" className="h-4 w-4" />}>{t('trust_oss')}</Chip>
            </div>
          </div>
          <Card className="p-5" aria-label={t('demo_card')} role="group">
            <div className="mb-2 flex items-start justify-between gap-3">
              <div>
                <div className="text-[0.9rem] text-muted">{t('demo_card')}</div>
                <div className="text-[3rem] font-extrabold leading-none tracking-tight">
                  {chartLast()}
                  <small className="ml-1.5 text-base font-semibold text-muted">mg/dL</small>
                </div>
              </div>
              <Badge tone="ok">{t('inst_online')}</Badge>
            </div>
            <GlucoseChart alt={t('chart_alt')} />
            <div className="text-[0.8rem] text-muted">
              {t('demo_note')} · <span className="font-mono">{instanceHost('anna')}</span>
            </div>
          </Card>
        </div>
      </section>

      <section className="py-12 sm:py-[72px]" aria-labelledby="how-h">
        <div className="wrap">
          <div className="mx-auto mb-10 max-w-[40em] text-center">
            <h2 id="how-h" tabIndex={-1}>{t('how_h')}</h2>
            <p className="text-[1.05rem] text-muted">{t('how_p')}</p>
          </div>
          <ol className="grid list-none gap-5 p-0 md:grid-cols-3">
            {steps.map((s) => (
              <li key={s.n}>
                <Card className="relative h-full pt-14">
                  <span aria-hidden="true" className="absolute left-6 top-5 grid h-10 w-10 place-items-center rounded-full bg-primary font-extrabold text-primary-foreground">{s.n}</span>
                  <h3>{tl(t, `${s.k}_h`)}</h3>
                  <p className="text-muted">{tl(t, `${s.k}_p`)}</p>
                  <span className="inline-flex items-center gap-1.5 text-[0.9rem] font-semibold text-muted">
                    <Clock aria-hidden="true" className="h-4 w-4" />
                    {tl(t, `${s.k}_t`)}
                  </span>
                </Card>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="bg-surface2 py-12 sm:py-[72px]" aria-labelledby="feat-h">
        <div className="wrap">
          <div className="mx-auto mb-10 max-w-[40em] text-center"><h2 id="feat-h">{t('feat_h')}</h2></div>
          <ul className="grid list-none gap-5 p-0 sm:grid-cols-2 lg:grid-cols-3">
            {feats.map((f) => (
              <li key={f.k}>
                <Card className="h-full shadow-none">
                  <div className="mb-3 grid h-11 w-11 place-items-center rounded-xl bg-primary-soft text-primary">
                    <f.icon aria-hidden="true" className="h-5 w-5" />
                  </div>
                  <h3>{tl(t, `${f.k}_h`)}</h3>
                  <p className="m-0 text-muted">{tl(t, `${f.k}_p`)}</p>
                </Card>
              </li>
            ))}
          </ul>
          <p className="mb-2.5 mt-7 text-center text-muted">{t('sources_h')}</p>
          <ul className="flex list-none flex-wrap justify-center gap-2.5 p-0">
            {['Dexcom Share', 'LibreLinkUp', 'xDrip+', 'Medtronic CareLink', 'Glooko', 'AAPS / Loop'].map((s) => (
              <li key={s}><Chip>{s}</Chip></li>
            ))}
          </ul>
        </div>
      </section>

      <section className="py-12 sm:py-[72px]" aria-labelledby="pr-h">
        <div className="wrap">
          <div className="mx-auto mb-10 max-w-[40em] text-center">
            <h2 id="pr-h" tabIndex={-1}>{t('pr_h')}</h2>
            <p className="text-[1.05rem] text-muted">{t('pr_p')}</p>
          </div>
          <PricingSection />
        </div>
      </section>

      <section className="bg-surface2 py-12 sm:py-[72px]" aria-labelledby="faq-h">
        <div className="wrap">
          <div className="mx-auto mb-10 max-w-[40em] text-center"><h2 id="faq-h" tabIndex={-1}>{t('faq_h')}</h2></div>
          <div className="mx-auto grid max-w-[820px] gap-3">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <FaqItem key={i} q={tl(t, `faq_q${i}`)} a={tl(t, `faq_a${i}`)} />
            ))}
          </div>
        </div>
      </section>

      <section className="py-12 sm:py-[72px]">
        <div className="wrap">
          <div className="rounded-[20px] bg-primary px-7 py-12 text-center text-primary-foreground">
            <h2 className="text-primary-foreground">{t('band_h')}</h2>
            <p>{t('band_p')}</p>
            <Link
              to={ctaTo}
              onClick={() => update({ plan: 'trial' })}
              className={cn(buttonVariants({ size: 'lg' }), 'bg-surface text-primary no-underline hover:bg-surface hover:text-primary dark:bg-[#04211f] dark:text-[#4fd1c5]')}
            >
              {cta}
            </Link>
          </div>
        </div>
      </section>
      <span className="sr-only">{config.brand}</span>
    </>
  );
}
