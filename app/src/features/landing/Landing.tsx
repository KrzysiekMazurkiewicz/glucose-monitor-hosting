import { ArrowRight, Baby, Check, Clock, CodeXml, Database, HeartHandshake, KeyRound, Mail, MapPin, MessageCircle, Moon, Pause, Play, Plus, UserRound, Users } from 'lucide-react';
import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PlanDto } from '@/api/types';
import { buttonVariants } from '@/components/ui/button';
import { PageHeading } from '@/components/PageHeading';
import { config, demoInstanceHost } from '@/config';
import { PricingSection } from '@/features/pricing/PricingSection';
import { trialDaysOf, useCachedPlans } from '@/features/pricing/plansCache';
import { useWizard } from '@/features/wizard/WizardContext';
import { formatNumber } from '@/lib/format';
import { trackEvent } from '@/lib/analytics';
import { tl } from '@/lib/i18nHelpers';
import { loadWizard, prefetchWhenIdle } from '@/lib/prefetch';
import { cn } from '@/lib/utils';
import { useLangPath } from '@/seo/useLangPath';
import { useSeo } from '@/seo/useSeo';
import { MODULE_ICONS, PERSONAS, availableModules, planBadgeFor, soonModules } from './catalog';
import { legalReview } from './legalReview';
import { alarmLanguage, exampleGlucose, exampleGlucoseWithUnit, unitLabel, type Market } from './market';
import { useLandingMotion } from './motion';
import { useCapacity } from './useCapacity';
import { useMarket } from './useMarket';
import './landing.css';

const h2 = 'm-0 text-[clamp(2rem,4.2vw,3.25rem)] font-extrabold leading-[1.02] tracking-[-0.045em] text-balance';
const kicker = 'inline-flex items-center gap-2 self-start text-[0.78rem] font-bold uppercase tracking-[0.12em] text-primary';
const section = 'wrap py-16 sm:py-24';

/** example readings of the illustrations, canonical mg/dL (shown in the market's unit) */
const EX = { zoe: 142, mum: 196, grandpa: 118, phone: 128, low: 64, night: 74, deltaUp: 3, deltaPhone: 2 } as const;

/** stagger index of a revealed block (landing.css: transition-delay = --d × 75 ms) */
const stagger = (n: number) => ({ '--d': n }) as CSSProperties;
/** delay of a one-shot step inside a revealed block, in ms */
const at = (ms: number) => ({ '--t': ms }) as CSSProperties;

const PERSONA_ICONS = { parents: Baby, adults: UserRound, seniors: HeartHandshake } as const;
const TRUST_ICONS = [MapPin, CodeXml, KeyRound] as const;

/** DNS-safe demo name from the illustration's first name ("Zosia" → zosia) */
function demoName(name: string): string {
  const ascii = name.normalize('NFD').replace(/[^a-zA-Z]/g, '').toLowerCase();
  return ascii || 'zoe';
}

/** one person tile of the illustration (value colour: in range = ok, above = warn) */
function PersonTile({ name, value, arrow, high = false, active = false, big = false }: { name: string; value: string; arrow: string; high?: boolean; active?: boolean; big?: boolean }) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl bg-surface',
        big ? 'basis-[150px] border border-border px-3.5 py-3' : 'px-2.5 py-2',
        !big && (active ? 'border-2 border-primary shadow-[0_0_0_4px_var(--primary-soft)]' : 'border border-border'),
      )}
    >
      <span className={cn('truncate font-bold', big ? 'text-base' : 'text-[0.75rem]')}>{name}</span>
      <span className={cn('shrink-0 font-extrabold tabular-nums', big ? 'text-[1.4rem]' : 'text-base', high ? 'text-warn' : 'text-ok')}>
        {value} {arrow}
      </span>
    </div>
  );
}

/** the CGM trace of the illustrations: one smooth day-curve, drawn in on load */
const TRACE = 'M0,128 C40,118 80,104 120,100 C160,96 190,104 220,116 C250,128 280,150 320,160 C360,170 390,164 420,150 C450,136 470,124 500,120';
/** two periods of a gentle wave for the phone's endlessly scrolling sparkline */
const WAVE = 'M0,150 C80,140 140,96 220,92 C300,88 360,128 430,120 C500,112 550,96 600,90 C680,84 740,140 820,142 C900,144 960,104 1030,98 C1100,92 1150,140 1200,150';

/**
 * Hero illustration (example data, not a real reading): Nightscout in a browser, the clock view on a phone, and an alarm on the
 * channel this market uses – in the market's unit. On a loop the alarm arrives, someone in the family presses "On it" and the
 * others see it; with motion paused or reduced every piece simply stands in its final place.
 */
function HeroVisual({ market }: { market: Market }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const names = [t('l2_vis_p1'), t('l2_vis_p2'), t('l2_vis_p3')];
  const g = (mgdl: number) => exampleGlucose(mgdl, market.units, lang);
  const unit = unitLabel(market.units);
  const delta = (mgdl: number) => `+${g(mgdl)} ${unit}`;
  const telegram = market.channel === 'telegram';
  const channel = telegram ? t('la_channel_telegram') : t('la_channel_email');
  const alarmLang = alarmLanguage(lang);
  return (
    <div role="img" aria-label={t('l2_vis_label')} className="relative min-w-0 pb-[118px] sm:pb-[84px] lg:pb-14">
      {/* Nightscout in the browser */}
      <div className="lp-card-in [--i:0] sm:mr-[124px]">
        <div className="lp-float-slow lp-loop overflow-hidden rounded-2xl border border-white/10 bg-surface text-foreground shadow-[0_60px_120px_-50px_rgba(0,0,0,0.85)]">
          <div className="flex items-center gap-2 border-b border-border bg-surface2 px-3.5 py-2.5" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
            <span className="ml-2.5 flex h-6 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-surface px-2.5 font-mono text-[0.7rem] text-muted" data-testid="demo-host">{demoInstanceHost(demoName(names[0]!))}</span>
          </div>
          <div className="flex flex-col gap-3.5 px-5 pb-5 pt-[18px]" aria-hidden="true">
            <div className="flex gap-2">
              <PersonTile name={names[0]!} value={g(EX.zoe)} arrow="↗" active />
              <PersonTile name={names[1]!} value={g(EX.mum)} arrow="→" high />
              <PersonTile name={names[2]!} value={g(EX.grandpa)} arrow="→" />
            </div>
            <div className="flex items-end justify-between gap-3">
              <div className="flex items-end gap-2.5">
                <span className="text-[3.4rem] font-extrabold leading-[0.85] tracking-[-0.06em] text-ok tabular-nums" data-testid="hero-value">{g(EX.zoe)}</span>
                <div className="flex flex-col gap-1">
                  <span className="inline-flex items-center gap-1.5 self-start rounded-full bg-ok-bg px-2 py-0.5 text-[0.65rem] font-bold text-ok"><span className="lp-live h-1.5! w-1.5!" />{t('l2_vis_inrange')} · {unit}</span>
                  <span className="text-[0.8rem] font-bold">↗ {t('l2_vis_delta', { delta: delta(EX.deltaUp) })}</span>
                </div>
              </div>
              <div className="hidden gap-0.5 rounded-lg bg-surface2 p-0.5 text-[0.7rem] font-semibold min-[420px]:flex">
                <span className="px-2 py-1 text-muted">3 h</span>
                <span className="rounded-md bg-surface px-2 py-1 shadow-sm">6 h</span>
                <span className="px-2 py-1 text-muted">24 h</span>
              </div>
            </div>
            <div className="relative h-[150px]">
              <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="absolute inset-0 block h-full w-full overflow-visible">
                <defs>
                  <linearGradient id="lp-area" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="var(--chart-line)" stopOpacity=".26" />
                    <stop offset="1" stopColor="var(--chart-line)" stopOpacity="0" />
                  </linearGradient>
                  <linearGradient id="lp-stroke" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0" stopColor="#4F72B8" />
                    <stop offset=".6" stopColor="var(--chart-line)" />
                    <stop offset="1" stopColor="var(--chart-line)" />
                  </linearGradient>
                </defs>
                <line x1="0" y1="15" x2="600" y2="15" stroke="var(--border)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke" />
                <rect x="0" y="92" width="600" height="85" rx="8" fill="var(--chart-band)" opacity=".7" />
                <line x1="500" y1="0" x2="500" y2="200" stroke="var(--border)" strokeDasharray="2 5" vectorEffect="non-scaling-stroke" />
                <path className="lp-fade-late" d={`${TRACE} L500,200 L0,200 Z`} fill="url(#lp-area)" />
                <path className="lp-draw" pathLength={1} d={TRACE} fill="none" stroke="url(#lp-stroke)" strokeWidth="3.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              </svg>
              {/* the "now" point as HTML, so it stays round on a stretched chart */}
              <span className="lp-fade-late absolute left-[83.333%] top-[60%] -translate-x-1/2 -translate-y-1/2 text-(--chart-line)">
                <span className="lp-live h-3.5! w-3.5! ring-[3px] ring-(--surface)" />
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="lp-grow-x flex h-2 gap-0.5 overflow-hidden rounded-[5px]">
                <div className="w-[3%] bg-bad" />
                <div className="w-[78%] bg-ok" />
                <div className="w-[15%] bg-warn" />
                <div className="w-[4%] bg-accent" />
              </div>
              <div className="flex justify-between gap-2 text-[0.7rem] text-muted">
                <span>{t('l2_vis_tir', { n: 78 })}</span>
                <span>GMI <b className="text-foreground">{formatNumber(6.8, lang)}%</b></span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* phone: Nightscout in the daytime – white screen, colourful values, a sparkline that keeps moving */}
      <div aria-hidden="true" className="lp-card-in [--i:1] absolute bottom-0 right-0 hidden sm:block">
        <div className="lp-float lp-loop flex h-[420px] w-[206px] flex-col overflow-hidden rounded-[36px] border-[9px] border-[#05090a] bg-white text-[#14201E] shadow-[0_40px_80px_-24px_rgba(0,0,0,0.85),0_0_0_1px_rgba(255,255,255,0.08)]">
          <div className="flex justify-between px-4 pt-2.5 text-[0.65rem] font-bold">
            <span>12:40</span>
            <span className="h-3.5 w-11 rounded-lg bg-[#05090a]" />
            <span>82%</span>
          </div>
          <div className="flex flex-col gap-1 px-4 pt-5">
            <span className="inline-flex items-center gap-1.5 text-[0.7rem] font-semibold text-[#4A5654]">
              <span className="grid h-5 w-5 place-items-center rounded-full bg-[#0E6B5E] text-[0.6rem] font-extrabold text-white">{names[0]!.charAt(0)}</span>
              {names[0]} · {t('l2_vis_ago')}
            </span>
            <div className="flex items-end gap-1">
              <span className="text-[4rem] font-extrabold leading-[0.9] tracking-[-0.06em] text-[#0B7A52] tabular-nums">{g(EX.phone)}</span>
              <span className="pb-1.5 text-[1.4rem] font-bold text-[#0B7A52]">↗</span>
            </div>
            <span className="self-start rounded-full bg-[#0B7A52] px-2 py-0.5 text-[0.65rem] font-bold text-white">{t('l2_vis_inrange')} · {delta(EX.deltaPhone)}</span>
          </div>
          <div className="relative mx-2.5 mt-3 h-[78px] overflow-hidden rounded-xl">
            <span className="absolute inset-x-0 top-[35%] h-[47%] bg-[rgba(22,163,110,.14)]" />
            <svg viewBox="0 0 1200 200" preserveAspectRatio="none" className="lp-scroll-line lp-loop absolute inset-y-0 left-0 block h-full w-[200%]">
              <defs>
                <linearGradient id="lp-phone" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stopColor="#4F72B8" />
                  <stop offset=".3" stopColor="#16A36E" />
                  <stop offset=".5" stopColor="#0E6B5E" />
                  <stop offset=".8" stopColor="#16A36E" />
                  <stop offset="1" stopColor="#4F72B8" />
                </linearGradient>
              </defs>
              <path d={WAVE} fill="none" stroke="url(#lp-phone)" strokeWidth="4" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
          <div className="grid grid-cols-2 gap-1.5 px-3 pt-3">
            <span className="flex flex-col rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-2 py-1.5"><b className="text-[0.95rem] text-[#0B7A52]">78%</b><span className="text-[0.55rem] text-[#4A5654]">{t('l2_vis_inrange')}</span></span>
            <span className="flex flex-col rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-2 py-1.5"><b className="text-[0.95rem] text-[#2F4F8F]">{formatNumber(6.8, lang)}%</b><span className="text-[0.55rem] text-[#4A5654]">GMI</span></span>
            <span className="col-span-2 flex h-2 gap-0.5 overflow-hidden rounded-[5px]">
              <span className="w-[3%] bg-[#E05A5A]" /><span className="w-[78%] bg-[#16A36E]" /><span className="w-[15%] bg-[#F2B45A]" /><span className="w-[4%] bg-[#B4532A]" />
            </span>
          </div>
          <div className="flex-1" />
          <span className="pb-4 text-center text-[0.65rem] font-bold uppercase tracking-[0.06em] text-[#0E6B5E]">{t('l2_vis_clock')}</span>
        </div>
      </div>

      {/* alarm notification, on the channel this market uses (Telegram or e-mail – the two the product has) */}
      <div aria-hidden="true" className="lp-card-in [--i:2] absolute bottom-9 left-0 w-[262px] max-w-[calc(100%-8px)] lg:-left-8">
        <div className="lp-notif lp-loop flex flex-col gap-1.5 rounded-2xl border border-border bg-surface p-3.5 text-foreground shadow-[0_30px_60px_-24px_rgba(0,0,0,0.7)]">
          <span className="flex items-center justify-between gap-2 text-[0.7rem] font-bold text-info">
            <span className="inline-flex items-center gap-1.5">{telegram ? <MessageCircle className="h-3.5 w-3.5" /> : <Mail className="h-3.5 w-3.5" />}{channel}</span>
            <span className="font-mono font-semibold text-muted">02:14</span>
          </span>
          <span className="text-[0.98rem] font-extrabold text-bad" data-testid="hero-alarm">{t('l2_vis_alarm_p', { name: names[0], value: exampleGlucoseWithUnit(EX.low, market.units, alarmLang) })}</span>
          <span className="text-[0.75rem] text-muted">{t('l2_vis_alarm_n')}</span>
          {telegram ? (
            <span className="mt-1 flex gap-1.5">
              <span className="lp-notif-press lp-loop inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-[0.72rem] font-bold text-primary-foreground"><Check className="h-3 w-3" />{t('la_onit')}</span>
              <span className="inline-flex items-center rounded-lg border border-border px-2.5 py-1 text-[0.72rem] font-bold text-muted">{t('la_snooze')}</span>
            </span>
          ) : null}
        </div>
      </div>
      {telegram ? (
        <div aria-hidden="true" className="lp-card-in [--i:3] absolute bottom-0 left-6 lg:left-2">
          <span className="lp-taken lp-loop inline-flex items-center gap-1.5 rounded-full border border-ok/30 bg-ok-bg px-3 py-1.5 text-[0.75rem] font-bold text-ok shadow-[0_16px_30px_-16px_rgba(0,0,0,0.6)]">
            <Check className="h-3.5 w-3.5" />
            {names[1]} · {t('la_onit')}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function FaqItem({ q, a, i }: { q: string; a: ReactNode; i: number }) {
  return (
    <div data-reveal="" style={stagger(i % 4)}>
      <details className="group border-b border-border">
        <summary className="flex min-h-[64px] cursor-pointer list-none items-center justify-between gap-4 py-5 text-[1.08rem] font-semibold transition-colors hover:text-primary [&::-webkit-details-marker]:hidden">
          <span>{q}</span>
          <span aria-hidden="true" className="lp-plus grid h-9 w-9 shrink-0 place-items-center rounded-full border border-border bg-surface text-primary group-open:border-primary group-open:bg-primary group-open:text-primary-foreground">
            <Plus className="h-4 w-4" />
          </span>
        </summary>
        <p className="mb-6 mt-0 max-w-[680px] text-[0.98rem] leading-relaxed text-muted">{a}</p>
      </details>
    </div>
  );
}

/** chip naming a module; links to its card in the feature section */
function ModuleChip({ k, label }: { k: string; label: string }) {
  const Icon = MODULE_ICONS[k];
  return (
    <a href={`#feat-${k}`} className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-[0.82rem] font-semibold text-foreground no-underline transition-colors hover:border-primary hover:bg-primary-soft hover:text-foreground">
      {Icon ? <Icon aria-hidden="true" className="h-3.5 w-3.5 text-primary" /> : null}
      {label}
    </a>
  );
}

/**
 * "How an alarm looks", in the market's unit and on a channel the product really has: a Telegram message with its buttons
 * (on-call shifts and "On it" live there), or an e-mail (the account's alarm e-mail). Push and SMS are not shown until they exist.
 * The sample is in the language the product sends alarms in (see `ALARM_LANGUAGES`): on a German page it is English, with a German note.
 * When the block scrolls into view the message arrives, "On it" is pressed and the "taken" line slides in – once.
 */
function AlarmExample({ market }: { market: Market }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const name = t('l2_vis_p1');
  const alarmLang = alarmLanguage(lang);
  const msg = t('la_msg', { name, value: exampleGlucoseWithUnit(EX.low, market.units, alarmLang) });
  const telegram = market.channel === 'telegram';
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:items-center" data-testid="alarm-example" data-channel={market.channel} data-alarm-lang={alarmLang}>
      <div data-reveal="" className="relative">
        <div aria-hidden="true" className="absolute -inset-6 -z-10 rounded-[40px] bg-[radial-gradient(60%_60%_at_30%_40%,var(--glow-1),transparent_70%)]" />
        <figure className="m-0 flex flex-col gap-3 rounded-[28px] border border-border bg-surface p-5 shadow-[0_40px_80px_-48px_rgba(20,32,30,0.55)] sm:p-7" aria-labelledby="alarm-ex-cap">
          <span className="inline-flex items-center gap-1.5 text-[0.8rem] font-bold text-muted">
            {telegram ? <MessageCircle aria-hidden="true" className="h-4 w-4 text-info" /> : <Mail aria-hidden="true" className="h-4 w-4 text-info" />}
            {telegram ? t('la_channel_telegram') : t('la_channel_email')}
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[0.75rem]">02:14</span>
          </span>
          <div className={cn('lp-on-reveal lp-pop flex flex-col gap-2 rounded-2xl p-4 text-[0.98rem] leading-snug', telegram ? 'rounded-tl-md bg-surface2' : 'border border-border bg-background')} style={at(150)}>
            <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-bold uppercase tracking-[0.06em] text-bad"><span className="lp-live" aria-hidden="true" />{config.brand}</span>
            <span className="font-semibold" data-testid="alarm-message">{msg}</span>
            {telegram ? (
              <div className="mt-1 flex flex-wrap gap-2" aria-hidden="true">
                <span className={cn(buttonVariants({ size: 'sm' }), 'lp-on-reveal lp-press-once pointer-events-none min-h-[36px] px-3 text-[0.85rem]')} style={at(1100)}><Check className="h-4 w-4" />{t('la_onit')}</span>
                <span className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'pointer-events-none min-h-[36px] px-3 text-[0.85rem]')}>{t('la_snooze')}</span>
              </div>
            ) : (
              <span className="text-[0.85rem] text-muted" data-testid="alarm-email-note">{t('la_email_note')}</span>
            )}
          </div>
          {telegram ? (
            <div className="lp-on-reveal lp-slide flex items-center gap-2 rounded-xl bg-ok-bg px-3 py-2.5 text-[0.85rem] font-semibold text-ok" style={at(1500)}>
              <Check aria-hidden="true" className="h-4 w-4 shrink-0" />
              {t('la_taken', { who: t('l2_vis_p2') })}
            </div>
          ) : null}
          <figcaption id="alarm-ex-cap" className="text-[0.78rem] text-muted">
            {t('la_note')}
            {alarmLang === lang ? null : <> <span data-testid="alarm-lang-note">{t('la_lang_note')}</span></>}
          </figcaption>
        </figure>
      </div>
      <div data-reveal="" style={stagger(2)} className="flex flex-col justify-center gap-5">
        <p className="m-0 text-[1.15rem] leading-[1.6] text-muted">{t(telegram ? 'la_p' : 'la_p_email')}</p>
        {telegram ? (
          <p className="m-0 flex items-start gap-3 rounded-2xl border border-border bg-surface p-4 text-[0.98rem] font-semibold">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Users aria-hidden="true" className="h-4 w-4" /></span>
            {t('la_escalation')}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <ModuleChip k="alerts" label={t('an_alerts')} />
          {telegram ? <ModuleChip k="shifts" label={t('an_shifts')} /> : null}
        </div>
      </div>
    </div>
  );
}

/** a decorative QR code: a fixed pseudo-random 21×21 pattern with the three finder squares */
function QrArt() {
  const n = 21;
  const cells: ReactNode[] = [];
  const finder = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (finder(x, y)) continue;
      if (((x * 7 + y * 13 + x * y * 3) % 5) < 2) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />);
    }
  }
  const eye = (x: number, y: number) => (
    <g key={`e${x}-${y}`}>
      <rect x={x} y={y} width="7" height="7" rx="1.2" />
      <rect x={x + 1} y={y + 1} width="5" height="5" rx=".8" fill="var(--surface)" />
      <rect x={x + 2} y={y + 2} width="3" height="3" rx=".5" />
    </g>
  );
  return (
    <svg viewBox="0 0 21 21" className="block h-full w-full" shapeRendering="crispEdges" fill="currentColor">
      {cells}
      {eye(0, 0)}
      {eye(14, 0)}
      {eye(0, 14)}
    </svg>
  );
}

export function Landing() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { update } = useWizard();
  const { full, data: capacity, free } = useCapacity();
  const catalog = useCachedPlans();
  const plans = catalog.result?.data.items as PlanDto[] | undefined;
  const { market, chosen, setCountry } = useMarket();
  const langPath = useLangPath();
  const { root: motionRoot, state: motionState, visible: heroVisible, toggle: toggleMotion } = useLandingMotion();
  // the length of the trial comes from the catalogue ("14 days" is data), the text only names it
  const trial = t('days_count', { count: trialDaysOf(catalog.result?.data) });
  useSeo('', { titleKey: 'seo_home_title', descriptionKey: 'seo_home_desc', vars: { trial } });
  const ctaTo = full ? '/waitlist' : '/order/1';
  useEffect(() => prefetchWhenIdle(loadWizard), []);
  const names = [t('l2_vis_p1'), t('l2_vis_p2'), t('l2_vis_p3')];
  const g = (mgdl: number) => exampleGlucose(mgdl, market.units, lang);
  const ctaPrimary = (place: 'hero' | 'bottom', extra?: string) => (
    <Link
      to={ctaTo}
      onClick={() => {
        update({ plan: 'trial' });
        trackEvent('cta_click', { place });
      }}
      className={cn('lp-btn-mint inline-flex h-[56px] items-center justify-center gap-2 whitespace-nowrap rounded-xl px-7 text-base font-extrabold no-underline', extra)}
    >
      {full ? t('cta_waitlist') : t('l2_cta_trial')}
      <ArrowRight aria-hidden="true" className="lp-arrow h-5 w-5" />
    </Link>
  );
  const modules = availableModules();
  const soon = soonModules();
  const groups = [...new Set(modules.map((m) => m.group))];
  const trust = [market.region === 'us-east' ? 'lm_region_us' : 'lm_region_eu', 'l2_tr2', 'l2_tr3'] as const;
  const faq = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
  const devices = (dup: boolean) => (
    <ul
      className={cn('m-0 flex shrink-0 list-none items-center gap-x-12 p-0 pr-12', dup && 'lp-marquee-dup')}
      {...(dup ? { 'aria-hidden': true } : { 'data-testid': 'works-with' })}
    >
      {market.devices.map((s) => (
        <li key={s} className="flex items-center gap-3 whitespace-nowrap text-[1.15rem] font-extrabold tracking-[-0.02em] text-muted sm:text-[1.3rem]">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-primary/60" />
          {s}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="lp" ref={motionRoot} data-motion={motionState}>
      {/* ---------------- hero: the night panel ---------------- */}
      <section
        aria-labelledby="hero-h"
        className="lp-night mx-2 mt-2 rounded-[28px] sm:mx-3 sm:rounded-[40px]"
        data-market={market.country}
        data-units={market.units}
        data-motion-scope=""
        data-visible={heroVisible ? 'true' : 'false'}
      >
        <div className="lp-aurora" aria-hidden="true"><i /><i /><i /></div>
        <div className="lp-grid" aria-hidden="true" />
        {motionState === 'reduced' ? null : (
          <button
            type="button"
            onClick={toggleMotion}
            className="absolute right-3 top-3 z-10 grid h-11 w-11 place-items-center rounded-full border border-white/20 bg-white/8 text-(--n-text) backdrop-blur-sm transition-colors hover:bg-white/15 sm:right-5 sm:top-5"
            aria-label={motionState === 'paused' ? t('l2_motion_play') : t('l2_motion_pause')}
            title={motionState === 'paused' ? t('l2_motion_play') : t('l2_motion_pause')}
            data-testid="motion-toggle"
          >
            {motionState === 'paused' ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}
          </button>
        )}
        <div className="wrap grid items-center gap-14 pb-16 pt-[76px] sm:pb-20 sm:pt-16 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-12 lg:pb-20 lg:pt-16">
          <div className="flex min-w-0 flex-col gap-6">
            <span className="lp-rise [--i:0] inline-flex items-center gap-2.5 self-start rounded-full border border-white/15 bg-white/6 px-3.5 py-1.5 text-[0.82rem] font-semibold text-[#c8f5ee]">
              <span className="lp-live text-(--n-mint)" aria-hidden="true" />
              {t('l2_eyebrow')}
            </span>
            <PageHeading
              id="hero-h"
              title={t('l2_hero_a')}
              className="lp-rise [--i:1] m-0! text-[clamp(2.4rem,4.6vw,4.1rem)] font-extrabold leading-[1]! tracking-[-0.05em] text-balance text-(--n-text)"
            >
              {' '}<span className="lp-grad-text">{t('l2_hero_b')}</span>
            </PageHeading>
            <p className="lp-rise [--i:2] m-0 max-w-[560px] text-[1.12rem] leading-[1.6] text-(--n-muted) text-pretty sm:text-[1.2rem]">{t('l2_hero_p')}</p>
            <div className="lp-rise [--i:3] flex flex-wrap items-center gap-3">
              {ctaPrimary('hero')}
              <Link to="/how" className="lp-btn-ghost inline-flex h-[56px] items-center justify-center rounded-xl px-6 text-base font-bold no-underline">
                {t('cta_how')}
              </Link>
            </div>
            <ul className="lp-rise [--i:4] m-0 flex list-none flex-wrap gap-x-5 gap-y-2 p-0 text-[0.85rem] font-medium text-(--n-muted)">
              <li className="inline-flex items-center gap-1.5"><Check aria-hidden="true" className="h-4 w-4 text-(--n-mint)" />{t('trust_nocard')}</li>
              <li className="inline-flex items-center gap-1.5"><Check aria-hidden="true" className="h-4 w-4 text-(--n-mint)" />{t('l2_meta_setup')}</li>
              <li className="inline-flex items-center gap-1.5" data-testid="hero-region"><Check aria-hidden="true" className="h-4 w-4 text-(--n-mint)" />{t(market.region === 'us-east' ? 'lm_hero_region_us' : 'lm_hero_region_eu')}</li>
            </ul>
          </div>
          <HeroVisual market={market} />
        </div>
      </section>

      {/* ---------------- works with (devices in the order this market knows them), a slow marquee ---------------- */}
      <section aria-label={t('l2_works')} className="py-9 sm:py-11">
        <div className="wrap flex flex-col items-center gap-4">
          <span className="text-[0.75rem] font-bold uppercase tracking-[0.14em] text-muted">{t('l2_works')}</span>
          <div className="lp-marquee w-full overflow-hidden">
            <div className="lp-marquee-track">
              {devices(false)}
              {devices(true)}
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- for whom: three personas, 2–3 modules each ---------------- */}
      <section aria-labelledby="who-h" className={cn(section, 'flex flex-col gap-12 pt-6 sm:pt-10')}>
        <div data-reveal="" className="flex flex-col gap-4">
          <span className={kicker}><span className="h-px w-6 bg-primary" aria-hidden="true" />{t('nav_who')}</span>
          <h2 id="who-h" tabIndex={-1} className={cn(h2, 'max-w-[760px]')}>{t('l2_who_h')}</h2>
        </div>
        <ul className="m-0 grid list-none gap-5 p-0 md:grid-cols-3" data-testid="personas">
          {PERSONAS.map((p, i) => {
            const Icon = PERSONA_ICONS[p.key];
            return (
              <li key={p.key} data-reveal="" style={stagger(i)} className="flex">
                <div className="lp-card relative flex w-full flex-col gap-4 overflow-hidden rounded-[28px] border border-border bg-surface p-7">
                  <span aria-hidden="true" className="absolute -right-6 -top-6 font-mono text-[7rem] font-extrabold leading-none text-foreground/[0.04]">0{i + 1}</span>
                  <span className="lp-icon grid h-12 w-12 place-items-center rounded-2xl bg-primary-soft text-primary"><Icon aria-hidden="true" className="h-6 w-6" /></span>
                  <span className={cn('text-[0.75rem] font-bold uppercase tracking-[0.1em]', p.tone)}>{tl(t, `lp_${p.key}_tag`)}</span>
                  <h3 className="m-0 text-[1.45rem] font-extrabold leading-tight tracking-[-0.03em]">{tl(t, `lp_${p.key}_h`)}</h3>
                  <p className="m-0 text-[0.97rem] leading-[1.6] text-muted">{tl(t, `lp_${p.key}_p`)}</p>
                  <div className="mt-auto flex flex-wrap gap-2 pt-2" role="group" aria-label={t('lp_modules')}>
                    {p.modules.map((k) => <ModuleChip key={k} k={k} label={tl(t, `an_${k}`)} />)}
                    {p.key === 'parents' ? <ModuleChip k="alerts" label={t('lp_chip_onit')} /> : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {/* ---------------- what you get: a bento of the three big things, then the module catalogue ---------------- */}
      <section aria-labelledby="feat-h" className="relative border-y border-border bg-surface">
        <div className={cn(section, 'flex flex-col gap-12')}>
          <div data-reveal="" className="flex flex-col gap-4">
            <span className={kicker}><span className="h-px w-6 bg-primary" aria-hidden="true" />{t('nav_features')}</span>
            <h2 id="feat-h" tabIndex={-1} className={h2}>{t('l2_ft_h')}</h2>
            <p className="m-0 max-w-[640px] text-[1.05rem] text-muted">{t('lf_sub')}</p>
          </div>
          <ul className="m-0 grid list-none gap-4 p-0 lg:grid-cols-3">
            <li data-reveal="" className="flex lg:col-span-2">
              <div className="lp-card flex w-full min-w-0 flex-col gap-3 overflow-hidden rounded-[28px] border border-border bg-surface2 p-7 sm:p-8">
                <h3 className="m-0 inline-flex items-center gap-2.5 text-[1.35rem] font-extrabold tracking-[-0.03em]"><span className="lp-icon grid h-10 w-10 place-items-center rounded-xl bg-primary-soft text-primary"><Users aria-hidden="true" className="h-5 w-5" /></span>{t('l2_ft_family_h')}</h3>
                <p className="m-0 max-w-[520px] text-[0.97rem] leading-[1.6] text-muted">{t('l2_ft_family_p')}</p>
                <div aria-hidden="true" className="mt-auto flex flex-wrap gap-2.5 pt-3">
                  {[{ v: EX.zoe, a: '↗', h: false }, { v: EX.mum, a: '→', h: true }, { v: EX.grandpa, a: '→', h: false }].map((p, i) => (
                    <div key={i} className="lp-on-reveal lp-pop flex min-w-0 flex-1 basis-[150px]" style={at(250 + i * 140)}>
                      <PersonTile big name={names[i]!} value={g(p.v)} arrow={p.a} high={p.h} />
                    </div>
                  ))}
                </div>
              </div>
            </li>
            <li data-reveal="" style={stagger(1)} className="flex">
              <div className="lp-card relative flex w-full flex-col gap-3 overflow-hidden rounded-[28px] border border-[#1b1b1b] bg-black p-7 text-[#FF453A] sm:p-8">
                <span aria-hidden="true" className="pointer-events-none absolute -bottom-16 -right-16 h-48 w-48 rounded-full bg-[radial-gradient(closest-side,rgba(255,69,58,0.28),transparent)]" />
                <h3 className="m-0 inline-flex items-center gap-2.5 text-[1.35rem] font-extrabold tracking-[-0.03em] text-[#FF6B61]"><Moon aria-hidden="true" className="h-5 w-5" />{t('l2_ft_clock_h')}</h3>
                <span aria-hidden="true" className="lp-breathe lp-loop text-[4.5rem] font-extrabold leading-none tracking-tighter tabular-nums">{g(EX.night)} →</span>
                <p className="m-0 text-[0.92rem] leading-normal text-[#F08A82]">{t('l2_ft_clock_p')}</p>
              </div>
            </li>
            <li data-reveal="" style={stagger(2)} className="flex lg:col-span-3">
              <div className="lp-card flex w-full flex-col gap-5 overflow-hidden rounded-[28px] border border-border bg-surface2 p-7 sm:flex-row sm:items-center sm:p-8">
                <div className="flex flex-col gap-2.5 sm:flex-1">
                  <h3 className="m-0 inline-flex items-center gap-2.5 text-[1.35rem] font-extrabold tracking-[-0.03em]"><span className="lp-icon grid h-10 w-10 place-items-center rounded-xl bg-primary-soft text-primary"><Database aria-hidden="true" className="h-5 w-5" /></span>{t('l2_ft_backup_h')}</h3>
                  <p className="m-0 max-w-[560px] text-[0.97rem] leading-[1.6] text-muted">{t('l2_ft_backup_p')}</p>
                </div>
                <div aria-hidden="true" className="flex flex-col gap-2 sm:w-[300px]">
                  {[92, 100, 76].map((w, i) => (
                    <div key={i} className="flex items-center gap-2.5">
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ok-bg text-ok"><Check className="h-3.5 w-3.5" /></span>
                      <span className="h-2 flex-1 overflow-hidden rounded-full bg-border">
                        <span className="lp-on-reveal lp-grow-x block h-full rounded-full bg-[linear-gradient(90deg,var(--primary),var(--ok))]" style={{ width: `${w}%`, animationDelay: `${300 + i * 200}ms` }} />
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </li>
          </ul>

          {groups.map((group) => (
            <div key={group} className="flex flex-col gap-4">
              <h3 data-reveal="" className="m-0 text-[0.8rem] font-bold uppercase tracking-[0.12em] text-muted">{tl(t, `an_g_${group}`)}</h3>
              <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3" data-testid={`modules-${group}`}>
                {modules.filter((m) => m.group === group).map((m, i) => {
                  const Icon = MODULE_ICONS[m.key]!;
                  const badge = planBadgeFor(plans, m.featureKey);
                  return (
                    <li key={m.key} id={`feat-${m.key}`} data-reveal="" style={stagger(i % 3)} className="flex scroll-mt-24" data-testid={`module-${m.key}`}>
                      <div className="lp-card flex w-full flex-col gap-3 rounded-[24px] border border-border bg-background p-6">
                        {/* heading and badges wrap under each other on narrow phones (300 px, long German / Polish names) */}
                        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                          <h4 className="m-0 inline-flex min-w-0 items-center gap-2.5 text-[1.12rem] font-extrabold tracking-[-0.02em] break-words">
                            <span className="lp-icon grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary"><Icon aria-hidden="true" className="h-[18px] w-[18px]" /></span>
                            {tl(t, `an_${m.key}`)}
                          </h4>
                          <span className="flex min-w-0 flex-wrap gap-1">
                            {badge ? <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[0.68rem] font-bold text-primary" data-testid="plan-badge">{t('lf_in_plan', { plan: badge.name })}</span> : null}
                            {m.euOnly ? <span className="rounded-full border border-border px-2 py-0.5 text-[0.68rem] font-bold text-muted">{t('lf_eu_only')}</span> : null}
                          </span>
                        </div>
                        <p className="m-0 text-[0.94rem] leading-[1.55] text-muted">{tl(t, `lf_${m.key}_p`)}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          <div className="flex flex-col gap-4" data-testid="coming-soon">
            <div data-reveal="" className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
              <h3 className="m-0 text-[1.45rem] font-extrabold tracking-[-0.03em]">{t('l2_soon_h')}</h3>
              <p className="m-0 max-w-[420px] text-[0.95rem] text-muted">{t('l2_soon_p')}</p>
            </div>
            <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-4">
              {soon.map((m, i) => {
                const Icon = MODULE_ICONS[m.key]!;
                return (
                  <li key={m.key} data-reveal="" style={stagger(i)} className="flex cursor-default select-none flex-col gap-2 rounded-[24px] border border-dashed border-border bg-surface2 p-6" data-testid={`soon-${m.key}`}>
                    <span className="self-start rounded-full border border-border bg-surface px-2.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-[0.06em] text-muted">{t('l2_soon_badge')}</span>
                    <h4 className="m-0 inline-flex items-center gap-2 text-[1.05rem] font-bold text-muted"><Icon aria-hidden="true" className="h-4 w-4" />{tl(t, `an_${m.key}`)}</h4>
                    <p className="m-0 text-[0.9rem] leading-normal text-muted">{tl(t, `lf_${m.key}_p`)}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </section>

      {/* ---------------- how an alarm looks ---------------- */}
      <section aria-labelledby="alarm-h" className={cn(section, 'flex flex-col gap-12 overflow-x-clip')}>
        <div data-reveal="" className="flex flex-col gap-4">
          <span className={kicker}><span className="h-px w-6 bg-primary" aria-hidden="true" />{t('an_alerts')}</span>
          <h2 id="alarm-h" tabIndex={-1} className={h2}>{t('la_h')}</h2>
        </div>
        <AlarmExample market={market} />
      </section>

      {/* ---------------- how it works: three steps on one line that fills in ---------------- */}
      <section aria-labelledby="how-h" className="border-y border-border bg-surface">
        <div className={cn(section, 'flex flex-col gap-12')}>
          <div data-reveal="" className="flex flex-wrap items-end justify-between gap-6">
            <div className="flex flex-col gap-4">
              <span className={kicker}><span className="h-px w-6 bg-primary" aria-hidden="true" />{t('nav_how')}</span>
              <h2 id="how-h" tabIndex={-1} className={h2}>{t('how_h')}</h2>
            </div>
            <p className="m-0 max-w-[380px] text-[1.05rem] text-muted">{t('how_p')}</p>
          </div>
          <div data-reveal="" className="relative">
            <span aria-hidden="true" className="absolute left-[16.66%] right-[16.66%] top-7 hidden h-0.5 overflow-hidden rounded-full bg-border md:block">
              <span className="lp-on-reveal lp-steps-line block h-full w-full bg-[linear-gradient(90deg,var(--primary),var(--info))]" />
            </span>
            <ol className="relative m-0 grid list-none gap-10 p-0 md:grid-cols-3 md:gap-5">
              {([1, 2, 3] as const).map((n) => (
                <li key={n} className="flex h-full flex-col items-start gap-4 md:items-center md:text-center">
                  <span aria-hidden="true" className="lp-on-reveal lp-pop grid h-14 w-14 place-items-center rounded-2xl bg-[linear-gradient(135deg,var(--primary),var(--info))] font-mono text-[1.1rem] font-bold text-white shadow-[0_14px_30px_-12px_var(--primary)] ring-8 ring-(--surface)" style={at(200 + n * 380)}>0{n}</span>
                  <h3 className="m-0 text-[1.3rem] font-extrabold tracking-[-0.02em]">{tl(t, `how${n}_h`)}</h3>
                  <p className="m-0 max-w-[340px] text-[0.97rem] leading-[1.6] text-muted">{tl(t, `how${n}_p`)}</p>
                  <span className="mt-auto inline-flex items-center gap-1.5 rounded-full bg-surface2 px-3 py-1 text-[0.85rem] font-semibold text-muted">
                    <Clock aria-hidden="true" className="h-4 w-4" />
                    {tl(t, `how${n}_t`)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      {/* ---------------- school section per market ---------------- */}
      <section aria-labelledby="school-h" className={cn(section, 'grid gap-12 overflow-x-clip lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-center')} data-testid="school-section" data-doc={market.schoolDoc}>
        <div data-reveal="" className="flex flex-col gap-5">
          <span className={kicker}><span className="h-px w-6 bg-primary" aria-hidden="true" />{t('ls_h')}</span>
          <h2 id="school-h" tabIndex={-1} className={cn(h2, 'max-w-[600px]')} {...legalReview(`ls_${market.schoolDoc}_h`)}>{tl(t, `ls_${market.schoolDoc}_h`)}</h2>
          <p className="m-0 max-w-[560px] text-[1.08rem] leading-[1.6] text-muted" {...legalReview(`ls_${market.schoolDoc}_p`)}>{tl(t, `ls_${market.schoolDoc}_p`)}</p>
          <a href="#feat-school" className={cn(buttonVariants({ variant: 'secondary' }), 'group self-start no-underline')}>
            {t('ls_cta')}
            <ArrowRight aria-hidden="true" className="lp-arrow h-4 w-4" />
          </a>
        </div>
        <div data-reveal="" style={stagger(2)} aria-hidden="true" className="relative mx-auto w-full max-w-[400px]">
          <span className="absolute -inset-8 -z-10 rounded-[48px] bg-[radial-gradient(55%_55%_at_60%_40%,var(--glow-1),transparent_70%)]" />
          <div className="lp-float-slow lp-loop rounded-[28px] border border-border bg-surface p-6 shadow-[0_40px_80px_-48px_rgba(20,32,30,0.6)]">
            <div className="flex items-center justify-between gap-3 border-b border-border pb-4">
              <span className="text-[0.8rem] font-bold uppercase tracking-[0.08em] text-muted">{t('an_school')}</span>
              <span className="relative h-16 w-16 overflow-hidden rounded-lg bg-surface p-1 text-foreground ring-1 ring-border">
                <QrArt />
                <span className="lp-scan lp-loop absolute inset-x-0 -top-0.5 block h-1/2">
                  <span className="absolute inset-x-0 bottom-0 h-[2px] bg-primary shadow-[0_0_10px_2px_var(--primary)]" />
                </span>
              </span>
            </div>
            <div className="flex items-end gap-2 pt-5">
              <span className="text-[3.4rem] font-extrabold leading-none tracking-[-0.05em] text-ok tabular-nums">{g(EX.zoe)}</span>
              <span className="pb-1.5 text-[0.85rem] font-bold text-muted">{unitLabel(market.units)} ↗</span>
            </div>
            <dl className="m-0 mt-5 grid grid-cols-2 gap-2 text-[0.82rem]">
              <div className="rounded-xl bg-bad-bg px-3 py-2.5"><dt className="font-bold text-bad">{'<'} {g(70)}</dt><dd className="m-0 text-muted">{t('th_bottom')}</dd></div>
              <div className="rounded-xl bg-warn-bg px-3 py-2.5"><dt className="font-bold text-warn">{'>'} {g(180)}</dt><dd className="m-0 text-muted">{t('th_top')}</dd></div>
            </dl>
          </div>
        </div>
      </section>

      {/* ---------------- pricing (cached GET /v1/plans, never an error instead of prices) ---------------- */}
      <section aria-labelledby="pr-h" className="relative overflow-hidden border-y border-border bg-surface">
        <span aria-hidden="true" className="pointer-events-none absolute left-1/2 top-0 h-[420px] w-[900px] max-w-[160%] -translate-x-1/2 bg-[radial-gradient(closest-side,var(--glow-1),transparent)]" />
        <div className={cn(section, 'relative flex flex-col gap-12')}>
          <div data-reveal="" className="flex flex-wrap items-end justify-between gap-6">
            <div className="flex flex-col gap-4">
              <span className={kicker}><span className="h-px w-6 bg-primary" aria-hidden="true" />{t('nav_pricing')}</span>
              <h2 id="pr-h" tabIndex={-1} className={cn(h2, 'max-w-[640px]')}>{t('pr_h')}</h2>
            </div>
            <p className="m-0 max-w-[360px] text-[1rem] text-muted">{t('pr_p')}</p>
          </div>
          <PricingSection catalog={catalog} market={market} chosen={chosen} onCountry={setCountry} full={full} />
        </div>
      </section>

      {/* ---------------- migration teaser (the SEO page) ---------------- */}
      <section aria-labelledby="mig-h" className="wrap py-16 sm:py-20" data-testid="migrate-teaser">
        <div data-reveal="" className="rounded-[30px] bg-[linear-gradient(120deg,var(--primary),var(--info),var(--accent))] p-[1.5px]">
          <div className="flex flex-wrap items-center justify-between gap-6 rounded-[29px] bg-surface px-6 py-8 sm:px-10 sm:py-10">
            <div className="flex max-w-[640px] flex-col gap-2">
              <h2 id="mig-h" tabIndex={-1} className="m-0 text-[clamp(1.5rem,3vw,2.2rem)] font-extrabold leading-[1.1] tracking-[-0.035em]">{t('mig_teaser_h')}</h2>
              <p className="m-0 text-base text-muted">{t('mig_teaser_p')}</p>
            </div>
            <Link to={langPath('/migrate')} className={cn(buttonVariants({ variant: 'secondary', size: 'lg' }), 'no-underline')}>
              {t('mig_teaser_cta')}
              <ArrowRight aria-hidden="true" className="lp-arrow h-5 w-5" />
            </Link>
          </div>
        </div>
      </section>

      {/* ---------------- trust (region of this market) ---------------- */}
      <section aria-label={t('l2_trust')} className="border-t border-border bg-surface">
        <div className="wrap grid gap-5 py-16 sm:py-20 md:grid-cols-3" data-testid="trust" data-region={market.region}>
          {trust.map((k, i) => {
            const Icon = TRUST_ICONS[i]!;
            return (
              <div key={k} data-reveal="" style={stagger(i)} className="flex flex-col gap-3 rounded-[24px] border border-border bg-background p-6">
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary-soft text-primary"><Icon aria-hidden="true" className="h-5 w-5" /></span>
                <h3 className="m-0 text-[1.1rem] font-bold" {...legalReview(`${k}_h`)}>{tl(t, `${k}_h`)}</h3>
                <p className="m-0 text-[0.92rem] leading-[1.6] text-muted" {...legalReview(`${k}_p`)}>{tl(t, `${k}_p`)}</p>
                {/* the US / Canada region is not open: the waiting list is the way in (approved regions model) */}
                {k === 'lm_region_us' ? <Link to="/waitlist" className="self-start text-[0.9rem] font-semibold" data-testid="trust-waitlist">{t('cta_waitlist')}</Link> : null}
              </div>
            );
          })}
        </div>
      </section>

      {/* ---------------- FAQ ---------------- */}
      <section aria-labelledby="faq-h" className="border-t border-border bg-surface">
        <div className="lp-faq mx-auto grid max-w-[1160px] gap-10 px-4 py-16 sm:px-5 sm:py-24 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)]">
          <div data-reveal="" className="flex flex-col gap-4 lg:sticky lg:top-28 lg:self-start">
            <span className={kicker}><span className="h-px w-6 bg-primary" aria-hidden="true" />{t('nav_faq')}</span>
            <h2 id="faq-h" tabIndex={-1} className={h2}>{t('faq_h')}</h2>
          </div>
          <div className="flex flex-col border-t border-border">
            {faq.map((i) => (
              <FaqItem
                key={i}
                i={i}
                q={tl(t, `faq_q${i}`)}
                a={i === 9 ? <><span {...legalReview('faq_a9')}>{t('faq_a9')}</span> <Link to={langPath('/migrate')}>{t('mig_teaser_cta')}</Link></> : tl(t, `faq_a${i}`, { brand: config.brand })}
              />
            ))}
          </div>
        </div>
      </section>

      {/* ---------------- closing band: the night panel again ---------------- */}
      <section aria-labelledby="band-h" className="lp-night mx-2 mb-2 rounded-[28px] sm:mx-3 sm:rounded-[40px]">
        <div className="lp-aurora" aria-hidden="true"><i /><i /><i /></div>
        <div className="lp-grid" aria-hidden="true" />
        <div className="wrap flex flex-col items-start gap-8 py-20 sm:py-24 lg:flex-row lg:items-center lg:justify-between">
          <div data-reveal="" className="flex max-w-[680px] flex-col gap-4">
            <h2 id="band-h" className="m-0 text-[clamp(2.1rem,4.4vw,3.6rem)] font-extrabold leading-[1.02] tracking-[-0.045em] text-(--n-text)">{t('l2_band_h')}</h2>
            <p className="m-0 text-[1rem] text-(--n-muted)" data-testid="band-seats">
              {t('slots_note')}
              {capacity && free !== null ? <> <span data-testid="seats-free">{free === 0 ? t('slots_none') : t('slots_free', { n: free, total: capacity.total })}</span>.</> : null}
            </p>
          </div>
          <div data-reveal="" style={stagger(2)}>{ctaPrimary('bottom', 'h-[60px] px-8 text-[1.05rem]')}</div>
        </div>
      </section>
    </div>
  );
}
