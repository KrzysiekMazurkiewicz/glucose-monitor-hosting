import { Clock3, Gift, Infinity as InfinityIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Currency, GlucoseItemDto } from '@/api/types';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { isScreenFeatureKey } from '@/features/entitlements/screenCatalog';
import { featureLabel, paidOffered, tierOf, usePlans } from '@/features/plans/usePlans';
import { formatDate, formatMoney } from '@/lib/format';
import { methodLabel } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { actionOf, isGranted, isTrial, monthlyPlan, rowsOf, trialEndOf, type Row } from './billingModel';
import { ShowFirstStepsLink } from '../onboarding/ShowFirstStepsLink';
import { useAccountMe, useGlucose, useNow } from './hooks';
import { personName, statusOf } from './model';
import { PushDeviceBanner } from './PushDeviceBanner';
import { fill, liveText, type LiveText } from './text';
import { usePayDialog } from './usePayDialog';

/*
 * Start – the first screen after signing in, as in the "Moje konto v4" mock-up: the trial / plan card, what the
 * account's instances recorded in the last 14 days, a plan and payment row for every person, what happens without
 * a plan, and the Plus teaser. Real data: GET /v1/me, /v1/me/glucose and /v1/plans.
 */

const DAY = 86_400_000;
type Hero = 'trial' | 'ending' | 'overdue' | 'suspended' | 'paid' | 'granted';
const HERO: Record<Hero, { bg: string; accent: string }> = {
  trial: { bg: '#14201E', accent: '#7FDCB5' },
  ending: { bg: '#2E2410', accent: '#F2B45A' },
  overdue: { bg: '#2E2410', accent: '#F2B45A' },
  suspended: { bg: '#3A1210', accent: '#FF8A7A' },
  paid: { bg: '#14201E', accent: '#7FDCB5' },
  granted: { bg: 'radial-gradient(120% 140% at 100% 0%, #3B2F6B 0%, #1E1838 45%, #14201E 100%)', accent: '#C9BEE3' },
};
const AVATAR: Record<string, string> = { ok: 'bg-g-ok-bg text-g-ok', high: 'bg-g-high-bg text-g-high', low: 'bg-g-low-bg text-g-low', stale: 'bg-g-stale-bg text-g-stale', none: 'bg-primary-soft text-primary' };

export function StartPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const L = liveText(lang);
  const me = useAccountMe();
  const glucose = useGlucose(!!me.data);
  const plans = usePlans();
  const now = useNow(60_000);
  const pay = usePayDialog();

  const date = new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  const greeting = new Date(now).getHours() < 18 ? L.home.morning : L.home.evening;
  const heading = (
    <div className="flex flex-col gap-1">
      <span className="text-[0.8rem] text-muted">{date.charAt(0).toUpperCase() + date.slice(1)}</span>
      <PageHeading title={greeting} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
    </div>
  );

  if (me.status === 'loading' && !me.data) {
    return (
      <AccountShell current="start">
        <div className="flex flex-col gap-5" aria-busy="true" data-testid="start-loading">
          {heading}
          <p role="status" className="m-0 text-muted">{L.loading}</p>
          <Skeleton className="h-52 w-full rounded-[22px]" />
          <Skeleton className="h-28 w-full" />
        </div>
      </AccountShell>
    );
  }
  if (me.status === 'error' && !me.data) {
    return (
      <AccountShell current="start">
        <div className="flex flex-col gap-5">{heading}<ProblemAlert problem={me.error} onRetry={me.reload} /></div>
      </AccountShell>
    );
  }

  const rows = rowsOf(me.data);
  const offered = paidOffered(plans.data);
  const byId = new Map((glucose.data ?? []).map((g) => [g.subscriptionId, g]));

  return (
    <AccountShell current="start" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="start">
        {heading}
        <PushDeviceBanner />
        {rows.length === 0 ? (
          <section className="flex flex-col items-start gap-3 rounded-[22px] bg-[#14201E] p-7 text-[#F6F4EF] dark:border dark:border-white/10" data-testid="start-empty">
            <span className="text-[clamp(1.6rem,3vw,2.25rem)] font-extrabold leading-[1.08] tracking-[-0.035em]">{L.home.emptyH}</span>
            <span className="max-w-[560px] text-[0.95rem] leading-relaxed text-[#C9D1CF]">{L.home.emptyP}</span>
            <Link to="/order/1" className="flex h-12 items-center rounded-[13px] bg-[#7FDCB5] px-[22px] text-[0.95rem] font-extrabold text-[#14201E] no-underline hover:text-[#14201E] hover:opacity-90">{L.home.emptyCta}</Link>
          </section>
        ) : (
          <>
            <HeroCard rows={rows} now={now} lang={lang} L={L} daysLabel={(n) => t('days_count', { count: n })} />
            <Tiles rows={rows} glucose={glucose.data ?? []} lang={lang} L={L} />
            <section className="flex flex-col rounded-xl border border-border bg-surface" aria-labelledby="start-plan-h" data-testid="start-plans">
              <div className="flex flex-wrap items-baseline justify-between gap-3 px-[22px] pb-3 pt-5">
                <h2 id="start-plan-h" className="m-0 text-[1.05rem] font-bold">{L.home.planH}</h2>
                <span className="text-[0.8rem] text-muted">{offered ? L.home.planP : L.home.planTestMode}</span>
              </div>
              <ul className="m-0 list-none p-0">
                {rows.map((r) => {
                  const g = byId.get(r.sub.id);
                  const action = actionOf(r.sub, offered);
                  const plan = monthlyPlan(r.sub, plans.data, lang);
                  const method = r.sub.paymentMethod && r.sub.paymentMethod !== 'none' ? methodLabel(t, r.sub.paymentMethod) : L.noMethod;
                  const grant = isGranted(r.sub) ? r.sub.grant! : null;
                  const name = personName(r.instance?.subdomain ?? r.sub.id.slice(0, 6));
                  const label =
                    action === 'upgrade' ? L.home.rowCta.trial : action === 'pay' ? L.home.rowCta.pay : action === 'resume' ? L.home.rowCta.resume
                    : r.sub.status === 'pending' ? L.home.rowCta.pending : r.sub.suspensionReason === 'admin' ? L.home.rowCta.admin : L.home.rowCta.paid;
                  return (
                    <li key={r.sub.id} className="flex flex-wrap items-center gap-3.5 border-t border-border px-[22px] py-3.5" data-testid={`start-row-${r.instance?.subdomain ?? r.sub.id}`}>
                      <span aria-hidden="true" className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-full font-bold', AVATAR[g ? statusOf(g, now) : 'none'])}>{name.charAt(0)}</span>
                      <span className="flex min-w-0 flex-[1_1_160px] flex-col gap-0.5">
                        <span className="text-[0.95rem] font-bold">{name}</span>
                        <span className="truncate text-[0.75rem] text-muted">{grant ? `${L.home.grantKicker} · ${grant.plan === 'plus' ? L.plus : L.hosting}` : `${L.home.payer} · ${method}`}</span>
                      </span>
                      {grant ? (
                        <span className="ml-auto flex flex-wrap items-center justify-end gap-3" data-testid="start-row-grant">
                          <span className="flex flex-col items-end leading-tight">
                            <span className="text-[1.1rem] font-extrabold">{formatMoney(0, (plan?.currency ?? 'PLN') as Currency, lang)}</span>
                            <span className="text-[0.7rem] font-semibold text-[#5B4A8A] dark:text-[#C9BEE3]">{L.home.grantFree}</span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[#EEEAF6] px-3 py-1.5 text-[0.75rem] font-bold text-[#5B4A8A] dark:bg-[#2A2346] dark:text-[#C9BEE3]">
                            <Gift aria-hidden="true" className="h-3.5 w-3.5" />{L.home.grantRow}
                          </span>
                        </span>
                      ) : (
                      <span className="ml-auto flex flex-wrap items-center justify-end gap-3">
                        <PlanSwitch tier={tierOf(r.sub.plan)} />
                        <span className="min-w-[60px] text-right text-[1.1rem] font-extrabold">{plan ? <>{formatMoney(plan.priceMinor, plan.currency as Currency, lang)} <span className="text-[0.7rem] font-semibold text-muted">{plan.interval === 'year' ? L.perYear : L.perMonth}</span></> : L.dash}</span>
                        {action === 'upgrade' || action === 'pay' || action === 'resume' ? (
                          <button type="button" onClick={() => pay.open(r.sub, action)} data-testid="start-row-cta" className="h-[38px] whitespace-nowrap rounded-[10px] bg-primary px-3.5 text-[0.8rem] font-bold text-primary-foreground hover:bg-primary-hover">{label}</button>
                        ) : (
                          <span className={cn('whitespace-nowrap rounded-full px-3 py-1.5 text-[0.75rem] font-bold', r.sub.status === 'active' && !isTrial(r.sub) ? 'bg-g-ok-bg text-g-ok' : 'bg-surface2 text-muted')}>{label}</span>
                        )}
                      </span>
                      )}
                    </li>
                  );
                })}
              </ul>
              {rows.every((r) => isGranted(r.sub)) ? null : <Total rows={rows} plans={plans.data} lang={lang} L={L} />}
            </section>
            <div className="flex flex-wrap gap-4">
              {rows.some((r) => isTrial(r.sub)) ? <Without rows={rows} lang={lang} L={L} /> : null}
              {plans.data?.items.some((p) => p.tier === 'plus') ? (
                <section className="flex flex-[1_1_320px] flex-col gap-2.5 rounded-xl bg-primary-soft p-[22px]" data-testid="start-plus">
                  <h2 className="m-0 text-[0.95rem] font-bold text-primary">{L.plus}</h2>
                  <ul className="m-0 list-none p-0 text-[0.875rem]">
                    {(plans.data.items.find((p) => p.tier === 'plus')?.features ?? []).filter((f) => !isScreenFeatureKey(f.key)).map((f) => <li key={f.key}>{featureLabel(f, lang)}</li>)}
                  </ul>
                  <Link to="/dashboard/billing#your-plan" className="text-[0.875rem] font-bold text-primary">{L.home.toBilling}</Link>
                </section>
              ) : null}
            </div>
          </>
        )}
        {/* "Pokaż pierwsze kroki": only while the list is hidden (the way back to it) */}
        <ShowFirstStepsLink variant="inline" />
      </div>
      {pay.node}
    </AccountShell>
  );
}

/** Hosting / Plus switch of a person; Plus does not exist yet, so it is greyed with "soon" */
export function PlanSwitch({ tier }: { L?: LiveText; tier?: 'trial' | 'standard' | 'plus' }) {
  const { t } = useTranslation();
  const label = tier === 'plus' ? t('p_plus') : tier === 'trial' ? t('p_trial') : t('p_standard');
  return (
    <span className="rounded-lg bg-surface px-3 py-1.5 text-[0.8rem] font-semibold text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]">{label}</span>
  );
}

function HeroCard({ rows, now, lang, L, daysLabel }: { rows: Row[]; now: number; lang: string; L: LiveText; daysLabel: (n: number) => string }) {
  const h = L.home;
  const suspended = rows.find((r) => r.sub.status === 'suspended' && r.sub.suspensionReason !== 'admin');
  const overdue = rows.find((r) => r.sub.status === 'past_due');
  const trialEnd = trialEndOf(rows);
  const days = trialEnd ? Math.max(0, Math.ceil((Date.parse(trialEnd) - now) / DAY)) : null;
  const granted = rows.filter((r) => isGranted(r.sub) && r.sub.status === 'active');
  const kind: Hero = suspended ? 'suspended' : overdue ? 'overdue' : days !== null ? (days <= 3 ? 'ending' : 'trial') : granted.length && granted.length === rows.filter((r) => r.sub.status === 'active').length ? 'granted' : 'paid';
  if (kind === 'granted') return <GrantHero rows={granted} now={now} lang={lang} L={L} daysLabel={daysLabel} />;
  const c = HERO[kind];
  const d = (iso: string) => formatDate(iso, lang);
  const trialRow = rows.find((r) => isTrial(r.sub) && r.sub.currentPeriodEnd === trialEnd);
  const total = trialRow ? (trialRow.sub.plan.interval === 'day' ? trialRow.sub.plan.intervalCount : 14) * DAY : 14 * DAY;
  const start = trialEnd ? Date.parse(trialEnd) - total : now;
  const pct = trialEnd ? Math.min(100, Math.max(0, ((now - start) / total) * 100)) : 100;
  const next = rows.map((r) => r.sub.nextBillingAt ?? r.sub.currentPeriodEnd).filter((x): x is string => !!x).sort()[0] ?? null;
  const recurringNext = rows.some((r) => r.sub.nextBillingAt);
  const copy =
    kind === 'suspended' ? { kicker: h.suspendedKicker, title: h.suspendedTitle, desc: suspended!.sub.dataRetainedUntil ? fill(h.suspendedDesc, { date: d(suspended!.sub.dataRetainedUntil) }) : h.suspendedDescNoDate, cta: h.restoreCta }
    : kind === 'overdue' ? { kicker: h.overdueKicker, title: h.overdueTitle, desc: h.overdueDesc, cta: h.restoreCta }
    : kind === 'ending' ? { kicker: fill(h.endingKicker, { date: d(trialEnd!) }), title: fill(h.endingTitle, { n: daysLabel(days!) }), desc: h.endingDesc, cta: h.endingCta }
    : kind === 'trial' ? { kicker: fill(h.trialKicker, { date: d(trialEnd!) }), title: h.trialTitle, desc: fill(h.trialDesc, { date: d(trialEnd!) }), cta: h.trialCta }
    : { kicker: h.paidKicker, title: h.paidTitle, desc: next ? fill(recurringNext ? h.paidDescNext : h.paidDescUntil, { date: d(next) }) : '', cta: h.paidCta };
  return (
    <section className="flex flex-wrap items-center gap-7 rounded-[22px] p-7 text-[#F6F4EF] dark:border dark:border-white/10" style={{ background: c.bg }} data-testid={`start-hero-${kind}`}>
      <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-3.5">
        <span className="self-start rounded-full bg-white/8 px-2.5 py-[5px] text-[0.75rem] font-bold uppercase tracking-[0.06em]" style={{ color: c.accent }}>{copy.kicker}</span>
        <span className="text-[clamp(1.6rem,3vw,2.25rem)] font-extrabold leading-[1.08] tracking-[-0.035em] text-balance">{copy.title}</span>
        {copy.desc ? <span className="max-w-[560px] text-[0.95rem] leading-relaxed text-[#C9D1CF] text-pretty">{copy.desc}</span> : null}
        <div className="flex flex-wrap gap-2.5 pt-1">
          <Link to="/dashboard/billing" className="flex h-12 items-center rounded-[13px] px-[22px] text-[0.95rem] font-extrabold text-[#14201E] no-underline hover:text-[#14201E] hover:opacity-90" style={{ background: c.accent }}>{copy.cta}</Link>
          <Link to="/dashboard/billing#your-plan" className="flex h-12 items-center rounded-[13px] border border-white/20 px-[18px] text-[0.95rem] font-semibold text-[#F6F4EF] no-underline hover:bg-white/6 hover:text-white">{h.compare}</Link>
        </div>
      </div>
      {days !== null && kind !== 'suspended' && kind !== 'overdue' ? (
        <div className="flex flex-[0_1_260px] flex-col gap-2.5" data-testid="start-days">
          <div className="flex items-baseline gap-2">
            <span className="text-[4.5rem] font-extrabold leading-[0.9] tracking-[-0.06em]" style={{ color: c.accent }}>{days}</span>
            <span className="text-[1rem] text-[#C9D1CF]">{daysLabel(days).replace(/^\d+\s*/, '')} {h.daysLeft}</span>
          </div>
          <div aria-hidden="true" className="h-1.5 overflow-hidden rounded bg-white/12"><div className="h-full" style={{ width: `${pct}%`, background: c.accent }} /></div>
          <div className="flex justify-between text-[0.75rem] text-[#A9B3B1]"><span>{formatDate(new Date(start), lang)}</span><span>{d(trialEnd!)}</span></div>
        </div>
      ) : null}
    </section>
  );
}

/** a person GlucareHub gave the plan for free (admin › Special access): no countdown, no "choose a plan" – a calm "you are covered" card */
function GrantHero({ rows, now, lang, L, daysLabel }: { rows: Row[]; now: number; lang: string; L: LiveText; daysLabel: (n: number) => string }) {
  const h = L.home;
  const c = HERO.granted;
  const d = (iso: string) => formatDate(iso, lang);
  const names = rows.map((r) => personName(r.instance?.subdomain ?? '')).filter(Boolean);
  const who = names.length ? (names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')}…`) : L.dash;
  // the earliest end among the granted people; none = all without an end date
  const ends = rows.map((r) => r.sub.grant!.until).filter((x): x is string => !!x).sort();
  const until = ends[0] ?? null;
  const g = (until ? rows.find((r) => r.sub.grant!.until === until) : rows[0])!.sub.grant!;
  const plan = g.plan === 'plus' ? L.plus : L.hosting;
  const days = until ? Math.max(0, Math.ceil((Date.parse(until) - now) / DAY)) : null;
  const start = Date.parse(g.grantedAt);
  const pct = until ? Math.min(100, Math.max(0, ((now - start) / Math.max(DAY, Date.parse(until) - start)) * 100)) : 0;
  return (
    <section className="relative flex flex-wrap items-center gap-7 overflow-hidden rounded-[22px] p-7 text-[#F6F4EF] dark:border dark:border-white/10" style={{ background: c.bg }} data-testid="start-hero-granted">
      <div aria-hidden="true" className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-[#7FDCB5]/10 blur-3xl" />
      <div className="relative flex min-w-0 flex-[1_1_380px] flex-col gap-3.5">
        <span className="inline-flex items-center gap-1.5 self-start rounded-full bg-white/8 px-2.5 py-[5px] text-[0.75rem] font-bold uppercase tracking-[0.06em] ring-1 ring-white/10" style={{ color: c.accent }}>
          <Gift aria-hidden="true" className="h-3.5 w-3.5" />{h.grantKicker} · {plan}
        </span>
        <span className="text-[clamp(1.6rem,3vw,2.25rem)] font-extrabold leading-[1.08] tracking-[-0.035em] text-balance">
          {until ? fill(h.grantTitleUntil, { who, date: d(until) }) : fill(h.grantTitleForever, { who })}
        </span>
        <span className="max-w-[560px] text-[0.95rem] leading-relaxed text-[#C9D1CF] text-pretty">{fill(until ? h.grantDescUntil : h.grantDesc, { plan })}</span>
        <div className="flex flex-wrap gap-2.5 pt-1">
          <Link to="/dashboard/billing" className="flex h-12 items-center rounded-[13px] px-[22px] text-[0.95rem] font-extrabold text-[#1E1838] no-underline hover:text-[#1E1838] hover:opacity-90" style={{ background: c.accent }}>{h.grantCta}</Link>
        </div>
      </div>
      <div className="relative flex flex-[0_1_260px] flex-col gap-2.5 rounded-2xl bg-white/6 p-5 ring-1 ring-white/10 backdrop-blur-xs" data-testid="start-grant-term">
        {days === null ? (
          <>
            <InfinityIcon aria-hidden="true" className="h-14 w-14" style={{ color: c.accent }} strokeWidth={2.2} />
            <span className="text-[1.15rem] font-extrabold">{h.grantForever}</span>
            <span className="text-[0.8rem] text-[#A9B3B1]">{h.grantForeverP} · {fill(h.grantSince, { date: d(g.grantedAt) })}</span>
          </>
        ) : (
          <>
            <div className="flex items-baseline gap-2">
              <span className="text-[4rem] font-extrabold leading-[0.9] tracking-[-0.06em]" style={{ color: c.accent }}>{days}</span>
              <span className="text-[0.95rem] text-[#C9D1CF]">{daysLabel(days).replace(/^\d+\s*/, '')} {h.grantLeft}</span>
            </div>
            <div aria-hidden="true" className="h-1.5 overflow-hidden rounded bg-white/12"><div className="h-full" style={{ width: `${pct}%`, background: c.accent }} /></div>
            <div className="flex justify-between text-[0.75rem] text-[#A9B3B1]"><span>{d(g.grantedAt)}</span><span>{d(until!)}</span></div>
          </>
        )}
      </div>
    </section>
  );
}

function Tiles({ rows, glucose, lang, L }: { rows: Row[]; glucose: GlucoseItemDto[]; lang: string; L: LiveText }) {
  const h = L.home;
  const n = new Intl.NumberFormat(lang);
  const readings = glucose.reduce((a, g) => a + (g.stats14?.readings ?? 0), 0);
  const nights = glucose.reduce((a, g) => a + (g.stats14?.nights.total ?? 0), 0);
  const calm = glucose.reduce((a, g) => a + (g.stats14?.nights.calm ?? 0), 0);
  const alarms = glucose.reduce((a, g) => a + (g.alerts14?.delivered ?? 0), 0);
  const acked = glucose.reduce((a, g) => a + (g.alerts14?.acknowledged ?? 0), 0);
  const names = rows.map((r) => personName(r.instance?.subdomain ?? '')).filter(Boolean);
  const who = names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')}…`;
  const trial = rows.some((r) => isTrial(r.sub));
  const tile = 'flex flex-col gap-1 rounded-2xl border border-border bg-surface p-[18px]';
  return (
    <section className="flex flex-col gap-3" aria-labelledby="start-tiles-h">
      <h2 id="start-tiles-h" className="m-0 text-[0.75rem] font-bold uppercase tracking-[0.08em] text-muted">{trial ? h.tilesTrial : rows.length && rows.every((r) => isGranted(r.sub)) ? h.tilesGranted : h.tiles14}</h2>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3">
        <div className={tile} data-testid="start-tile-readings"><span className="text-[1.75rem] font-extrabold tracking-[-0.03em]">{n.format(readings)}</span><span className="text-[0.8rem] text-muted">{fill(h.tileReadings, { who })}</span></div>
        <div className={tile} data-testid="start-tile-nights"><span className="text-[1.75rem] font-extrabold tracking-[-0.03em]">{n.format(nights)}</span><span className="text-[0.8rem] text-muted">{fill(h.tileNights, { calm: n.format(calm) })}</span></div>
        <div className={tile} data-testid="start-tile-alarms"><span className="text-[1.75rem] font-extrabold tracking-[-0.03em]">{n.format(alarms)}</span><span className="text-[0.8rem] text-muted">{fill(h.tileAlarms, { acked: n.format(acked) })}</span></div>
        {[h.tileAccess].map((label) => (
          <div key={label} className={cn(tile, 'bg-surface2/60')} title={L.soonHint} data-soon="tile">
            <span className="flex items-center gap-1.5 text-[1.75rem] font-extrabold tracking-[-0.03em] text-g-soon">{L.dash}<Clock3 aria-hidden="true" className="h-4 w-4" /></span>
            <span className="text-[0.8rem] text-g-soon">{label} · {L.soon}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Total({ rows, plans, lang, L }: { rows: Row[]; plans: Parameters<typeof monthlyPlan>[1]; lang: string; L: LiveText }) {
  const sums = new Map<string, { currency: Currency; interval: 'month' | 'year'; minor: number }>();
  for (const r of rows) {
    if (r.sub.status === 'pending' || isGranted(r.sub)) continue;
    const p = monthlyPlan(r.sub, plans, lang);
    if (!p) continue;
    const interval = p.interval === 'year' ? 'year' : 'month';
    const key = `${p.currency}|${interval}`;
    const cur = sums.get(key) ?? { currency: p.currency as Currency, interval, minor: 0 };
    cur.minor += p.priceMinor;
    sums.set(key, cur);
  }
  const sum = [...sums.values()].map((s) => `${formatMoney(s.minor, s.currency, lang)} ${s.interval === 'year' ? L.perYear : L.perMonth}`).join(' + ');
  const first = trialEndOf(rows);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-border bg-surface2/50 px-[22px] py-4">
      <span className="text-[0.875rem] text-muted" data-testid="start-total">
        {sum ? (
          <>
            {L.home.total} <b className="text-[1.1rem] text-foreground">{sum}</b>
            {first ? <span className="whitespace-nowrap"> · {fill(L.home.firstPayment, { date: formatDate(first, lang) })}</span> : null}
          </>
        ) : L.dash}
      </span>
      <Link to="/dashboard/billing" className="flex h-11 items-center rounded-xl bg-[#14201E] px-5 text-[0.875rem] font-bold text-white no-underline hover:bg-[#24332F] hover:text-white dark:border dark:border-white/15">{L.home.toBilling}</Link>
    </div>
  );
}

function Without({ rows, lang, L }: { rows: Row[]; lang: string; L: LiveText }) {
  const h = L.home;
  const end = trialEndOf(rows);
  const del = rows.find((r) => isTrial(r.sub) && r.sub.dataRetainedUntil)?.sub.dataRetainedUntil ?? null;
  return (
    <section className="flex flex-[1_1_320px] flex-col gap-3.5 rounded-xl border border-border bg-surface p-[22px]" data-testid="start-without">
      <h2 className="m-0 text-[0.95rem] font-bold">{h.withoutH}</h2>
      {end ? (
        <div className="flex gap-3">
          <span aria-hidden="true" className="mt-[5px] h-2.5 w-2.5 shrink-0 rounded-full bg-[#E39A2E]" />
          <div className="flex flex-col gap-0.5"><span className="text-[0.875rem] font-bold">{fill(h.withoutEnd, { date: formatDate(end, lang) })}</span><span className="text-[0.8rem] text-muted">{h.withoutEndP}</span></div>
        </div>
      ) : null}
      <div className="flex gap-3">
        <span aria-hidden="true" className="mt-[5px] h-2.5 w-2.5 shrink-0 rounded-full bg-[#B42A2A]" />
        <div className="flex flex-col gap-0.5">
          <span className="text-[0.875rem] font-bold">{del ? fill(h.withoutDelete, { date: formatDate(del, lang) }) : h.withoutData}</span>
          <span className="text-[0.8rem] text-muted">{del ? h.withoutDeleteP : h.withoutDataP}</span>
        </div>
      </div>
    </section>
  );
}
