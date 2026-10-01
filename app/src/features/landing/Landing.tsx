import { ArrowDownRight, ArrowRight, ArrowUpRight, Bell, Check, Clock, CreditCard, Database, Download, Heart, KeyRound, LineChart, Lock, Minus, Server, ShieldCheck, Smartphone, Users } from 'lucide-react';
import { useEffect } from 'react';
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
import { loadWizard, prefetchWhenIdle } from '@/lib/prefetch';
import { cn } from '@/lib/utils';
import { GlucoseChart, chartLast, chartTimeInRange, chartTrend } from './GlucoseChart';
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

function DemoCard() {
  const { t } = useTranslation();
  const trend = chartTrend();
  const TrendIcon = trend === 'up' ? ArrowUpRight : trend === 'down' ? ArrowDownRight : ArrowRight;
  const stats = [
    { k: t('demo_tir'), v: `${chartTimeInRange()}%` },
    { k: t('demo_trend'), v: t(`demo_trend_${trend}`), icon: <TrendIcon aria-hidden="true" className="mr-0.5 inline h-4 w-4 align-[-2px]" /> },
    { k: t('demo_updated'), v: t('demo_updated_v') },
  ];
  return (
    <div className="relative min-w-0 sm:pb-10 lg:pl-4">
      <div aria-hidden="true" className="pointer-events-none absolute -inset-6 -z-10 rounded-[32px] bg-[radial-gradient(closest-side,var(--glow-1),transparent)]" />
      <Card className="glass rounded-[22px] p-5 shadow-[0_30px_60px_-30px_rgba(10,60,60,0.35)] sm:p-6 sm:pb-12" aria-label={t('demo_card')} role="group">
        <div className="mb-2 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[0.9rem] text-muted">{t('demo_card')}</div>
            <div className="flex items-baseline gap-2">
              <span className="text-[3.25rem] font-extrabold leading-none tracking-[-0.04em]">{chartLast()}</span>
              <small className="text-base font-semibold text-muted">mg/dL</small>
              <TrendIcon aria-hidden="true" className="h-6 w-6 self-center text-primary" />
            </div>
          </div>
          <Badge tone="ok" className="shrink-0">{t('inst_online')}</Badge>
        </div>
        <GlucoseChart alt={t('chart_alt')} />
        <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-border pt-3">
          {stats.map((s) => (
            <div key={s.k} className="min-w-0">
              <dt className="text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-muted">{s.k}</dt>
              <dd className="m-0 font-bold leading-snug">{s.icon}{s.v}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-3 text-[0.8rem] text-muted">
          {t('demo_note')} · <span className="font-mono">{instanceHost('anna')}</span>
        </div>
      </Card>
      <div className="glass mx-auto mt-4 flex max-w-[320px] items-center gap-3 rounded-2xl border border-border p-3 shadow-card sm:absolute sm:bottom-0 sm:left-2 sm:mt-0 lg:-left-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
          <Bell aria-hidden="true" className="h-5 w-5" />
        </span>
        <span className="min-w-0 text-[0.9rem] leading-snug">
          <span className="block text-[0.78rem] text-muted">{t('demo_push_h')}</span>
          <b>{t('demo_push_p', { v: chartLast() })}</b>
        </span>
      </div>
    </div>
  );
}

function CompareSection() {
  const { t } = useTranslation();
  const rows = [1, 2, 3, 4, 5, 6] as const;
  return (
    <section className="py-12 sm:py-[72px]" aria-labelledby="cmp-h">
      <div className="wrap">
        <div className="mx-auto mb-10 max-w-[40em] text-center">
          <h2 id="cmp-h">{t('cmp_h')}</h2>
          <p className="text-[1.05rem] text-muted">{t('cmp_p')}</p>
        </div>
        <div className="mx-auto grid max-w-[980px] gap-5 md:grid-cols-2">
          <Card className="relative border-2 border-primary shadow-[0_24px_48px_-28px_var(--primary)]">
            <span className="absolute -top-3 left-6 rounded-full bg-primary px-3 py-0.5 text-[0.8rem] font-bold text-primary-foreground">{t('cmp_us_tag')}</span>
            <h3 className="mb-4 mt-1 flex items-center gap-2.5"><LogoDot />{config.brand}</h3>
            <ul className="m-0 grid list-none gap-3.5 p-0">
              {rows.map((r) => (
                <li key={r} className="flex gap-3">
                  <span aria-hidden="true" className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ok-bg text-ok"><Check className="h-4 w-4" strokeWidth={3} /></span>
                  <span className="min-w-0">
                    <span className="block text-[0.85rem] font-semibold text-muted">{tl(t, `cmp_r${r}`)}</span>
                    <span className="font-semibold">{tl(t, `cmp_r${r}_us`)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          <Card className="shadow-none">
            <h3 className="mb-4 mt-1 flex items-center gap-2.5"><Server aria-hidden="true" className="h-5 w-5 text-muted" />{t('cmp_diy')}</h3>
            <ul className="m-0 grid list-none gap-3.5 p-0">
              {rows.map((r) => (
                <li key={r} className="flex gap-3">
                  <span aria-hidden="true" className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface2 text-muted"><Minus className="h-4 w-4" strokeWidth={3} /></span>
                  <span className="min-w-0">
                    <span className="block text-[0.85rem] font-semibold text-muted">{tl(t, `cmp_r${r}`)}</span>
                    <span>{tl(t, `cmp_r${r}_diy`)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <p className="mx-auto mt-6 max-w-[40em] text-center text-muted">
          <Download aria-hidden="true" className="mr-1.5 inline h-4 w-4 align-[-2px]" />
          {t('cmp_note')}
        </p>
      </div>
    </section>
  );
}

function LogoDot() {
  return <span aria-hidden="true" className="h-3 w-3 rounded-full bg-primary shadow-[0_0_0_4px_var(--primary-soft)]" />;
}

export function Landing() {
  const { t } = useTranslation();
  const { update } = useWizard();
  const { full } = useCapacity();
  const ctaTo = full ? '/waitlist' : '/order/1';
  useEffect(() => prefetchWhenIdle(loadWizard), []);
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
      <section className="hero-bg relative isolate overflow-hidden py-12 sm:py-20" aria-labelledby="hero-h">
        <div aria-hidden="true" className="hero-grid pointer-events-none absolute inset-0 -z-10" />
        <div className="wrap grid items-center gap-12 lg:grid-cols-[1.05fr_0.95fr] lg:gap-16">
          <div className="min-w-0">
            <span className="mb-5 inline-flex items-center gap-2 rounded-full bg-primary-soft px-3.5 py-1.5 text-[0.9rem] font-bold text-primary shadow-[0_1px_0_var(--surface)_inset]">
              <Heart aria-hidden="true" className="h-4 w-4" />
              {t('eyebrow')} · {t('beta')}
            </span>
            <PageHeading title={t('hero_h')} className="!mb-5 text-[clamp(2.1rem,5.4vw,3.6rem)] !leading-[1.06] !tracking-[-0.03em]" />
            <p className="max-w-[34em] text-[1.15rem] text-muted sm:text-[1.25rem]">{t('hero_p')}</p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                to={ctaTo}
                onClick={() => update({ plan: 'trial' })}
                className={cn(buttonVariants({ size: 'lg' }), 'group no-underline shadow-[0_10px_30px_-10px_var(--primary)]')}
              >
                {cta}
                <ArrowRight aria-hidden="true" className="h-5 w-5 transition-transform group-hover:translate-x-0.5" />
              </Link>
              <Link to="/how" className={cn(buttonVariants({ variant: 'secondary', size: 'lg' }), 'no-underline')}>
                {t('cta_how')}
              </Link>
            </div>
            <SeatsMeter />
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Chip icon={<ShieldCheck aria-hidden="true" className="h-4 w-4 text-primary" />}>{t('trust_eu')}</Chip>
              <Chip icon={<Lock aria-hidden="true" className="h-4 w-4 text-primary" />}>{t('trust_ssl')}</Chip>
              <Chip icon={<CreditCard aria-hidden="true" className="h-4 w-4 text-primary" />}>{t('trust_nocard')}</Chip>
              <Chip icon={<Users aria-hidden="true" className="h-4 w-4 text-primary" />}>{t('trust_oss')}</Chip>
            </div>
          </div>
          <DemoCard />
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
                <Card className="lift relative h-full">
                  <div className="mb-4 flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2.5 text-[0.85rem] font-bold uppercase tracking-[0.08em] text-primary">
                      <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-[1rem] font-extrabold tracking-normal text-primary-foreground">{s.n}</span>
                      {t('how_step', { n: s.n })}
                    </span>
                    <s.icon aria-hidden="true" className="h-6 w-6 text-muted" />
                  </div>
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
                <Card className="lift h-full shadow-none hover:shadow-card">
                  <div className="mb-4 grid h-12 w-12 place-items-center rounded-xl bg-gradient-to-br from-primary-soft to-surface2 text-primary ring-1 ring-inset ring-border">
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

      <CompareSection />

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
          <div className="relative isolate overflow-hidden rounded-[24px] bg-[var(--cta-bg)] bg-[image:var(--cta-grad)] px-7 py-14 text-center text-white sm:py-16">
            <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-24 -z-10 h-72 w-72 rounded-full bg-white/10 blur-2xl" />
            <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 -left-16 -z-10 h-72 w-72 rounded-full bg-white/10 blur-2xl" />
            <h2 className="text-white">{t('band_h')}</h2>
            <p className="mx-auto max-w-[32em] text-[1.1rem] text-white/90">{t('band_p')}</p>
            <Link
              to={ctaTo}
              onClick={() => update({ plan: 'trial' })}
              className={cn(buttonVariants({ size: 'lg' }), 'group mt-2 bg-white text-[#07524f] no-underline shadow-lg hover:bg-white hover:text-[#07524f]')}
            >
              {cta}
              <ArrowRight aria-hidden="true" className="h-5 w-5 transition-transform group-hover:translate-x-0.5" />
            </Link>
            <p className="mb-0 mt-4 text-[0.9rem] text-white/85">{t('trust_nocard')} · {t('trust_eu')}</p>
          </div>
        </div>
      </section>
      <span className="sr-only">{config.brand}</span>
    </>
  );
}
