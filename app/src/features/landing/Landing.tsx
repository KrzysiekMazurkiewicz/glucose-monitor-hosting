import { ArrowRight, Bell, Clock, Database, FileText, Moon, Users } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { buttonVariants } from '@/components/ui/button';
import { PageHeading } from '@/components/PageHeading';
import { config, instanceHost } from '@/config';
import { PricingSection } from '@/features/pricing/PricingSection';
import { usePlans } from '@/features/plans/usePlans';
import { useWizard } from '@/features/wizard/WizardContext';
import { tl } from '@/lib/i18nHelpers';
import { loadWizard, prefetchWhenIdle } from '@/lib/prefetch';
import { cn } from '@/lib/utils';
import { useCapacity } from './useCapacity';

/** CGM systems and uploaders a Nightscout instance takes data from (the "Works with" strip) */
const SOURCES = ['FreeStyle Libre 2 / 3', 'Dexcom G6 / G7 / ONE+', 'AAPS', 'Loop', 'xDrip+', 'Nightscout'];

const h2 = 'm-0 text-[clamp(2rem,4vw,3rem)] font-extrabold leading-[1.04] tracking-[-0.04em]';
const section = 'wrap py-14 sm:py-[88px]';

/** one person tile of the illustration (value colour: in range = ok, above = warn) */
function PersonTile({ name, value, arrow, high = false, active = false, big = false }: { name: string; value: number; arrow: string; high?: boolean; active?: boolean; big?: boolean }) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl bg-surface',
        big ? 'basis-[150px] border border-border px-3.5 py-3' : 'px-2.5 py-2',
        !big && (active ? 'border-2 border-foreground' : 'border border-border'),
      )}
    >
      <span className={cn('truncate font-bold', big ? 'text-base' : 'text-[0.75rem]')}>{name}</span>
      <span className={cn('shrink-0 font-extrabold', big ? 'text-[1.4rem]' : 'text-base', high ? 'text-warn' : 'text-ok')}>
        {value} {arrow}
      </span>
    </div>
  );
}

/** Hero illustration (example data, not a real reading): Nightscout in a browser, the clock view on a phone, an alarm. */
function HeroVisual() {
  const { t } = useTranslation();
  const names = [t('l2_vis_p1'), t('l2_vis_p2'), t('l2_vis_p3')];
  return (
    <div role="img" aria-label={t('l2_vis_label')} className="relative min-w-0 pb-[70px] lg:flex-[1_1_560px]">
      <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-[0_40px_80px_-40px_rgba(20,32,30,0.45)] sm:mr-[110px]">
        <div className="flex items-center gap-2 border-b border-border bg-surface2 px-3.5 py-2.5" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-border" />
          <span className="h-2.5 w-2.5 rounded-full bg-border" />
          <span className="h-2.5 w-2.5 rounded-full bg-border" />
          <span className="ml-2.5 flex h-6 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-surface px-2.5 font-mono text-[0.7rem] text-muted">{instanceHost('zosia')}</span>
        </div>
        <div className="flex flex-col gap-3.5 px-5 pb-5 pt-[18px]" aria-hidden="true">
          <div className="flex gap-2">
            <PersonTile name={names[0]!} value={142} arrow="↗" active />
            <PersonTile name={names[1]!} value={196} arrow="→" high />
            <PersonTile name={names[2]!} value={118} arrow="→" />
          </div>
          <div className="flex items-end justify-between gap-3">
            <div className="flex items-end gap-2.5">
              <span className="text-[3.25rem] font-extrabold leading-[0.85] tracking-[-0.06em] text-ok">142</span>
              <div className="flex flex-col gap-1">
                <span className="self-start rounded-full bg-ok-bg px-2 py-0.5 text-[0.65rem] font-bold text-ok">{t('l2_vis_inrange')}</span>
                <span className="text-[0.8rem] font-bold">↗ +3 mg/dL / 5 min</span>
              </div>
            </div>
            <div className="hidden gap-0.5 rounded-lg bg-surface2 p-0.5 text-[0.7rem] font-semibold min-[420px]:flex">
              <span className="px-2 py-1 text-muted">3 h</span>
              <span className="rounded-md bg-surface px-2 py-1">6 h</span>
              <span className="px-2 py-1 text-muted">24 h</span>
            </div>
          </div>
          <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="block h-[150px] w-full overflow-visible">
            <defs>
              <linearGradient id="l2-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--chart-line)" stopOpacity=".22" />
                <stop offset="1" stopColor="var(--chart-line)" stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1="0" y1="15" x2="600" y2="15" stroke="var(--border)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke" />
            <rect x="0" y="92" width="600" height="85" rx="8" fill="var(--chart-band)" opacity=".7" />
            <path d="M0,128 C40,118 80,104 120,100 C160,96 190,104 220,116 C250,128 280,150 320,160 C360,170 390,164 420,150 C450,136 470,124 500,120 L500,200 L0,200 Z" fill="url(#l2-area)" />
            <path d="M0,128 C40,118 80,104 120,100 C160,96 190,104 220,116 C250,128 280,150 320,160 C360,170 390,164 420,150 C450,136 470,124 500,120" fill="none" stroke="var(--chart-line)" strokeWidth="3" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            <circle cx="500" cy="120" r="7" fill="var(--chart-line)" stroke="var(--surface)" strokeWidth="3" />
          </svg>
          <div className="flex flex-col gap-1.5">
            <div className="flex h-2 gap-0.5 overflow-hidden rounded-[5px]">
              <div className="w-[3%] bg-bad" />
              <div className="w-[78%] bg-ok" />
              <div className="w-[15%] bg-warn" />
              <div className="w-[4%] bg-accent" />
            </div>
            <div className="flex justify-between gap-2 text-[0.7rem] text-muted">
              <span>{t('l2_vis_tir', { n: 78 })}</span>
              <span>GMI <b className="text-foreground">6,8%</b></span>
            </div>
          </div>
        </div>
      </div>

      {/* phone: Nightscout in the daytime – white screen, colourful values */}
      <div aria-hidden="true" className="absolute bottom-0 right-0 hidden h-[410px] w-[200px] flex-col overflow-hidden rounded-[34px] border-8 border-[#0B0F0E] bg-white text-[#14201E] shadow-[0_30px_60px_-24px_rgba(20,32,30,0.6)] sm:flex">
        <div className="flex justify-between px-4 pt-2.5 text-[0.65rem] font-bold">
          <span>12:40</span>
          <span className="h-3.5 w-11 rounded-lg bg-[#0B0F0E]" />
          <span>82%</span>
        </div>
        <div className="flex flex-col gap-1 px-4 pt-5">
          <span className="inline-flex items-center gap-1.5 text-[0.7rem] font-semibold text-[#4A5654]">
            <span className="grid h-5 w-5 place-items-center rounded-full bg-[#0E6B5E] text-[0.6rem] font-extrabold text-white">{names[0]!.charAt(0)}</span>
            {names[0]} · {t('l2_vis_ago')}
          </span>
          <div className="flex items-end gap-1">
            <span className="text-[4.25rem] font-extrabold leading-[0.9] tracking-[-0.06em] text-[#0B7A52]">128</span>
            <span className="pb-1.5 text-[1.4rem] font-bold text-[#0B7A52]">↗</span>
          </div>
          <span className="self-start rounded-full bg-[#0B7A52] px-2 py-0.5 text-[0.65rem] font-bold text-white">{t('l2_vis_inrange')} · +2 mg/dL</span>
        </div>
        <div className="px-2.5 pt-3">
          <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="block h-[78px] w-full">
            <defs>
              <linearGradient id="l2-phone" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#4F72B8" />
                <stop offset=".55" stopColor="#16A36E" />
                <stop offset="1" stopColor="#0E6B5E" />
              </linearGradient>
            </defs>
            <rect x="0" y="70" width="600" height="95" rx="12" fill="rgba(22,163,110,.14)" />
            <path d="M0,150 C80,140 140,96 220,92 C300,88 360,128 430,120 C500,112 550,96 600,90" fill="none" stroke="url(#l2-phone)" strokeWidth="4" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
        </div>
        <div className="grid grid-cols-2 gap-1.5 px-3 pt-3">
          <span className="flex flex-col rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-2 py-1.5"><b className="text-[0.95rem] text-[#0B7A52]">78%</b><span className="text-[0.55rem] text-[#4A5654]">{t('l2_vis_inrange')}</span></span>
          <span className="flex flex-col rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-2 py-1.5"><b className="text-[0.95rem] text-[#2F4F8F]">6,8%</b><span className="text-[0.55rem] text-[#4A5654]">GMI</span></span>
          <span className="col-span-2 flex h-2 gap-0.5 overflow-hidden rounded-[5px]">
            <span className="w-[3%] bg-[#E05A5A]" /><span className="w-[78%] bg-[#16A36E]" /><span className="w-[15%] bg-[#F2B45A]" /><span className="w-[4%] bg-[#B4532A]" />
          </span>
        </div>
        <div className="flex-1" />
        <span className="pb-4 text-center text-[0.65rem] font-bold uppercase tracking-[0.06em] text-[#0E6B5E]">{t('l2_vis_clock')}</span>
      </div>

      {/* alarm notification */}
      <div aria-hidden="true" className="absolute bottom-4 left-0 flex w-[240px] flex-col gap-1.5 rounded-2xl border border-border bg-surface p-3.5 shadow-[0_20px_40px_-20px_rgba(20,32,30,0.4)] lg:-left-4">
        <span className="inline-flex items-center gap-1.5 text-[0.7rem] font-bold text-info"><Bell className="h-3.5 w-3.5" />{t('l2_vis_alarm_h')}</span>
        <span className="text-[0.95rem] font-extrabold">{t('l2_vis_alarm_p', { name: names[0] })}</span>
        <span className="text-[0.75rem] text-muted">{t('l2_vis_alarm_n')}</span>
      </div>
    </div>
  );
}

function FaqItem({ q, a }: { q: string; a: string }) {
  return (
    <details className="group border-b border-border">
      <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-4 py-5 text-[1.05rem] font-semibold [&::-webkit-details-marker]:hidden">
        <span>{q}</span>
        <span aria-hidden="true" className="shrink-0 text-2xl leading-none text-primary group-open:hidden">+</span>
        <span aria-hidden="true" className="hidden shrink-0 text-2xl leading-none text-primary group-open:inline">−</span>
      </summary>
      <p className="mb-[22px] mt-0 max-w-[680px] text-[0.95rem] leading-relaxed text-muted">{a}</p>
    </details>
  );
}

export function Landing() {
  const { t } = useTranslation();
  const { update } = useWizard();
  const { full, data: capacity, free } = useCapacity();
  const plans = usePlans();
  const fromApi = plans.data?.items.find((p) => p.tier === 'trial')?.trialDays;
  const trialDays = typeof fromApi === 'number' ? fromApi : config.trialDays;
  const ctaTo = full ? '/waitlist' : '/order/1';
  useEffect(() => prefetchWhenIdle(loadWizard), []);
  const names = [t('l2_vis_p1'), t('l2_vis_p2'), t('l2_vis_p3')];
  const ctaPrimary = (extra?: string) => (
    <Link
      to={ctaTo}
      onClick={() => update({ plan: 'trial' })}
      className={cn(buttonVariants({ size: 'lg' }), 'group h-[54px] rounded-lg px-6 text-base no-underline shadow-[0_10px_26px_-10px_var(--primary)]', extra)}
    >
      {full ? t('cta_waitlist') : t('l2_cta_trial', { days: trialDays })}
      <ArrowRight aria-hidden="true" className="h-5 w-5 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
  const personas = [
    { k: 'who1', tone: 'text-primary' },
    { k: 'who2', tone: 'text-info' },
    { k: 'who3', tone: 'text-accent' },
  ] as const;
  const feats = [
    { k: 'ft_alarm', icon: Bell },
    { k: 'ft_reports', icon: FileText },
    { k: 'ft_backup', icon: Database },
  ] as const;
  const soon = [1, 2, 3, 4] as const;
  const trust = [1, 2, 3] as const;

  return (
    <>
      {/* ---------------- hero ---------------- */}
      <section aria-labelledby="hero-h" className="wrap flex flex-col gap-12 pb-14 pt-12 sm:pt-16 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-col gap-[26px] lg:flex-[1_1_440px]">
          <span className="self-start rounded-full bg-primary-soft px-3 py-1.5 text-[0.8rem] font-semibold text-primary">{t('l2_eyebrow')}</span>
          <PageHeading
            title={t('l2_hero_a')}
            className="m-0! text-[clamp(2.3rem,4.2vw,3.5rem)] font-extrabold leading-[0.98]! tracking-tighter text-balance"
          >
            {' '}<span className="text-primary">{t('l2_hero_b')}</span>
          </PageHeading>
          <p className="m-0 max-w-[580px] text-[1.15rem] leading-[1.55] text-muted text-pretty sm:text-[1.2rem]">{t('l2_hero_p')}</p>
          <div className="flex flex-wrap items-center gap-3">
            {ctaPrimary()}
            <Link to="/how" className={cn(buttonVariants({ variant: 'secondary', size: 'lg' }), 'h-[54px] rounded-lg px-[22px] text-base no-underline')}>
              {t('cta_how')}
            </Link>
          </div>
          <ul className="m-0 flex list-none flex-wrap gap-x-[18px] gap-y-1 p-0 text-[0.8rem] text-muted">
            <li>{t('trust_nocard')}</li>
            <li aria-hidden="true">·</li>
            <li>{t('l2_meta_setup')}</li>
            <li aria-hidden="true">·</li>
            <li>{t('trust_eu')}</li>
          </ul>
        </div>
        <HeroVisual />
      </section>

      {/* ---------------- works with ---------------- */}
      <section aria-label={t('l2_works')} className="border-y border-border bg-surface">
        <div className="wrap flex flex-wrap items-center justify-center gap-x-5 gap-y-2 py-[22px]">
          <span className="text-[0.8rem] font-semibold text-muted">{t('l2_works')}</span>
          <ul className="m-0 flex list-none flex-wrap items-center justify-center gap-x-5 gap-y-2 p-0">
            {SOURCES.map((s, i) => (
              <li key={s} className="flex items-center gap-5 text-[0.95rem] font-bold text-muted">
                {i > 0 ? <span aria-hidden="true" className="font-normal text-border">/</span> : null}
                {s}
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ---------------- for whom ---------------- */}
      <section aria-labelledby="who-h" className={cn(section, 'flex flex-col gap-10')}>
        <h2 id="who-h" tabIndex={-1} className={cn(h2, 'max-w-[700px]')}>{t('l2_who_h')}</h2>
        <ul className="m-0 grid list-none gap-4 p-0 md:grid-cols-3">
          {personas.map((p) => (
            <li key={p.k} className="flex flex-col gap-3.5 rounded-[22px] border border-border bg-surface p-7">
              <span className={cn('text-[0.75rem] font-bold uppercase tracking-[0.08em]', p.tone)}>{tl(t, `l2_${p.k}_tag`)}</span>
              <h3 className="m-0 text-[1.35rem] font-extrabold tracking-[-0.02em]">{tl(t, `l2_${p.k}_h`)}</h3>
              <p className="m-0 text-[0.95rem] leading-[1.55] text-muted">{tl(t, `l2_${p.k}_p`)}</p>
            </li>
          ))}
        </ul>
      </section>

      {/* ---------------- what you get ---------------- */}
      <section aria-labelledby="feat-h" className="border-y border-border bg-surface">
        <div className={cn(section, 'flex flex-col gap-10')}>
          <h2 id="feat-h" tabIndex={-1} className={h2}>{t('l2_ft_h')}</h2>
          <ul className="m-0 grid list-none gap-3.5 p-0 sm:grid-cols-2">
            <li className="flex min-w-0 flex-col gap-3 rounded-[22px] bg-surface2 p-7 sm:col-span-2">
              <h3 className="m-0 inline-flex items-center gap-2 text-[1.25rem] font-extrabold tracking-[-0.02em]"><Users aria-hidden="true" className="h-5 w-5 text-primary" />{t('l2_ft_family_h')}</h3>
              <p className="m-0 max-w-[520px] text-[0.95rem] leading-[1.55] text-muted">{t('l2_ft_family_p')}</p>
              <div aria-hidden="true" className="flex flex-wrap gap-2.5 pt-1.5">
                <PersonTile big name={names[0]!} value={142} arrow="↗" />
                <PersonTile big name={names[1]!} value={196} arrow="→" high />
                <PersonTile big name={names[2]!} value={118} arrow="→" />
              </div>
            </li>
            <li className="flex flex-col gap-2.5 rounded-[22px] bg-black p-7 text-[#FF453A]">
              <h3 className="m-0 inline-flex items-center gap-2 text-[1.25rem] font-extrabold tracking-[-0.02em] text-[#FF6B61]"><Moon aria-hidden="true" className="h-5 w-5" />{t('l2_ft_clock_h')}</h3>
              <span aria-hidden="true" className="text-[4rem] font-extrabold leading-none tracking-tighter">74 →</span>
              <p className="m-0 text-[0.9rem] leading-normal text-[#F08A82]">{t('l2_ft_clock_p')}</p>
            </li>
            {feats.map((f) => (
              <li key={f.k} className="flex flex-col gap-2.5 rounded-[22px] bg-surface2 p-7">
                <h3 className="m-0 inline-flex items-center gap-2 text-[1.25rem] font-extrabold tracking-[-0.02em]"><f.icon aria-hidden="true" className="h-5 w-5 text-primary" />{tl(t, `l2_${f.k}_h`)}</h3>
                <p className="m-0 text-[0.95rem] leading-[1.55] text-muted">{tl(t, `l2_${f.k}_p`)}</p>
              </li>
            ))}
          </ul>

          <div className="flex flex-col gap-4" data-testid="coming-soon">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
              <h3 className="m-0 text-[1.35rem] font-extrabold tracking-[-0.02em]">{t('l2_soon_h')}</h3>
              <p className="m-0 max-w-[420px] text-[0.95rem] text-muted">{t('l2_soon_p')}</p>
            </div>
            <ul className="m-0 grid list-none gap-3.5 p-0 sm:grid-cols-2 lg:grid-cols-4">
              {soon.map((i) => (
                <li key={i} className="flex cursor-default select-none flex-col gap-2 rounded-[22px] border border-dashed border-border bg-surface2 p-6">
                  <span className="self-start rounded-full border border-border bg-surface px-2.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-[0.06em] text-muted">{t('l2_soon_badge')}</span>
                  <h4 className="m-0 text-[1.05rem] font-bold text-muted">{tl(t, `l2_soon${i}_h`)}</h4>
                  <p className="m-0 text-[0.9rem] leading-normal text-muted">{tl(t, `l2_soon${i}_p`)}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* ---------------- how it works ---------------- */}
      <section aria-labelledby="how-h" className={cn(section, 'flex flex-col gap-10')}>
        <div className="flex flex-wrap items-end justify-between gap-6">
          <h2 id="how-h" tabIndex={-1} className={h2}>{t('how_h')}</h2>
          <p className="m-0 max-w-[380px] text-base text-muted">{t('how_p')}</p>
        </div>
        <ol className="m-0 grid list-none gap-px overflow-hidden rounded-[22px] border border-border bg-border p-0 md:grid-cols-3">
          {([1, 2, 3] as const).map((n) => (
            <li key={n} className="flex flex-col gap-3.5 bg-surface p-7">
              <span aria-hidden="true" className="font-mono text-[0.8rem] text-primary">0{n}</span>
              <h3 className="m-0 text-[1.25rem] font-bold tracking-[-0.02em]">{tl(t, `how${n}_h`)}</h3>
              <p className="m-0 text-[0.95rem] leading-[1.55] text-muted">{tl(t, `how${n}_p`)}</p>
              <span className="mt-auto inline-flex items-center gap-1.5 text-[0.85rem] font-semibold text-muted">
                <Clock aria-hidden="true" className="h-4 w-4" />
                {tl(t, `how${n}_t`)}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {/* ---------------- pricing (plans from GET /v1/plans) ---------------- */}
      <section aria-labelledby="pr-h" className="border-y border-border bg-surface">
        <div className={cn(section, 'flex flex-col gap-10')}>
          <div className="flex flex-wrap items-end justify-between gap-6">
            <h2 id="pr-h" tabIndex={-1} className={cn(h2, 'max-w-[640px]')}>{t('pr_h')}</h2>
            <p className="m-0 max-w-[360px] text-[0.95rem] text-muted">{t('pr_p')}</p>
          </div>
          <PricingSection />
        </div>
      </section>

      {/* ---------------- trust ---------------- */}
      <section aria-label={t('l2_trust')} className="wrap grid gap-7 py-[72px] md:grid-cols-3">
        {trust.map((i) => (
          <div key={i} className="flex flex-col gap-2">
            <h3 className="m-0 text-[1.05rem] font-bold">{tl(t, `l2_tr${i}_h`)}</h3>
            <p className="m-0 text-[0.9rem] leading-[1.55] text-muted">{tl(t, `l2_tr${i}_p`)}</p>
          </div>
        ))}
      </section>

      {/* ---------------- FAQ ---------------- */}
      <section aria-labelledby="faq-h" className="border-t border-border bg-surface">
        <div className="mx-auto flex max-w-[880px] flex-col gap-8 px-4 py-14 sm:px-7 sm:py-[88px]">
          <h2 id="faq-h" tabIndex={-1} className={h2}>{t('faq_h')}</h2>
          <div className="flex flex-col border-t border-border">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <FaqItem key={i} q={tl(t, `faq_q${i}`)} a={tl(t, `faq_a${i}`, { brand: config.brand })} />
            ))}
          </div>
        </div>
      </section>

      {/* ---------------- closing band ---------------- */}
      <section aria-labelledby="band-h" className="bg-(--cta-bg) text-white">
        <div className="wrap flex flex-wrap items-center justify-between gap-7 py-[72px]">
          <div className="flex max-w-[640px] flex-col gap-3">
            <h2 id="band-h" className="m-0 text-[clamp(1.9rem,3.6vw,2.75rem)] font-extrabold leading-[1.05] tracking-[-0.04em] text-white">{t('l2_band_h', { days: trialDays })}</h2>
            <p className="m-0 text-[0.95rem] text-white/85" data-testid="band-seats">
              {t('slots_note')}
              {capacity && free !== null ? <> <span data-testid="seats-free">{free === 0 ? t('slots_none') : t('slots_free', { n: free, total: capacity.total })}</span>.</> : null}
            </p>
          </div>
          <Link
            to={ctaTo}
            onClick={() => update({ plan: 'trial' })}
            className="group inline-flex h-14 items-center gap-2 whitespace-nowrap rounded-lg bg-white px-7 text-base font-extrabold text-[#0a5a4f] no-underline hover:bg-[#F6F4EF] hover:text-[#0a5a4f]"
          >
            {full ? t('cta_waitlist') : t('l2_cta_trial', { days: trialDays })}
            <ArrowRight aria-hidden="true" className="h-5 w-5 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      </section>
    </>
  );
}
