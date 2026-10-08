import { Clock3, Menu } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import type { MeDto } from '@/api/types';
import { useLive } from '@/components/Live';
import { config } from '@/config';
import { personSub } from '@/features/account/live/billingModel';
import { useAuth } from '@/features/auth/AuthContext';
import { firstStepsNavText } from '@/features/account/firstStepsNavText';
import { OnboardingProvider, useOnboarding } from '@/features/account/onboarding/useOnboarding';
import { ShowFirstStepsLink } from '@/features/account/onboarding/ShowFirstStepsLink';
import { useEntitlements } from '@/features/entitlements/useEntitlements';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';

/**
 * Side menu of the customer account – 1:1 the "Moje konto v4" mock-up: the "First steps" card on top (until the list is finished or
 * hidden; then a "Show first steps" link under Help brings it back), five groups, Help and Sign out at the bottom. Screens that do not work yet open a preview (/dashboard/:screen) and are greyed
 * with a clock icon ("soon"). A screen missing from the subscription snapshot stays in the menu, greyed, with the
 * name of the lowest plan that includes it. Nothing here decides which plan that is.
 */
type Item = { k: string; to: string; soon?: boolean; beta?: boolean };
export const NAV_GROUPS: { g: string; items: Item[] }[] = [
  { g: 'monitoring', items: [{ k: 'start', to: '/dashboard' }, { k: 'today', to: '/dashboard/today' }, { k: 'journal', to: '/dashboard/journal' }, { k: 'reports', to: '/dashboard/reports' }, { k: 'meals', to: '/dashboard/meals' }] },
  { g: 'care', items: [{ k: 'alerts', to: '/dashboard/alerts' }, { k: 'shifts', to: '/dashboard/shifts' }, { k: 'share', to: '/dashboard/share' }, { k: 'school', to: '/dashboard/school' }, { k: 'ice', to: '/dashboard/ice' }] },
  { g: 'health', items: [{ k: 'therapy', to: '/dashboard/therapy' }, { k: 'meds', to: '/dashboard/meds' }, { k: 'modes', to: '/dashboard/modes' }] },
  { g: 'config', items: [{ k: 'people', to: '/dashboard/people' }, { k: 'sources', to: '/dashboard/sources' }, { k: 'aaps', to: '/dashboard/aaps', beta: true }, { k: 'gear', to: '/dashboard/gear' }, { k: 'integrations', to: '/dashboard/integrations', soon: true }] },
  { g: 'account', items: [{ k: 'billing', to: '/dashboard/billing' }] },
];

/** group of a menu item (the small grey kicker above a screen's title) */
export function groupOf(k: string): string | undefined {
  return NAV_GROUPS.find((g) => g.items.some((i) => i.k === k))?.g;
}

/** days left of the free trial of the account's main instance, null when it is not a running trial */
export function trialDaysLeft(me: MeDto | null | undefined, now = Date.now()): number | null {
  // a grant limited to other people does not cover the main instance: for it the trial runs on (personSub drops the grant)
  const sub = me?.subscription ? personSub(me.subscription, me.instance) : null;
  if (!sub || sub.plan.priceMinor !== 0 || !sub.currentPeriodEnd || sub.status !== 'active' || sub.grant) return null;
  return Math.max(0, Math.ceil((Date.parse(sub.currentPeriodEnd) - now) / 86_400_000));
}

const row = 'flex items-center justify-between gap-2 rounded-[9px] px-3 py-2 text-[0.875rem] no-underline';

function NavBody({ current, me, idPrefix }: { current: string; me?: MeDto | null; idPrefix: string }) {
  const { t, i18n } = useTranslation();
  const { signOut } = useAuth();
  const { toast } = useLive();
  const nav = useNavigate();
  const ent = useEntitlements(me);
  // the progress comes from the server (real data); hidden by the owner or 3 days after "all done" = no pill, a quiet link instead
  const { state: steps } = useOnboarding();
  const F = firstStepsNavText(i18n.language);
  const pill = !steps || steps.visible;
  const days = trialDaysLeft(me);
  async function doSignOut() {
    const revoked = await signOut();
    if (revoked === null) return; // the push question was closed: still signed in (AUD-026)
    toast(revoked ? t('signout_done') : t('signout_failed'));
    // same place the account pages send a signed-out visitor to
    nav('/login', { replace: true });
  }
  return (
    <div className="flex flex-col">
      {pill ? (
        <Link
          to="/dashboard/steps"
          aria-current={current === 'steps' ? 'page' : undefined}
          data-testid="first-steps-card"
          className="mb-2 flex flex-col gap-2 rounded-xl border border-transparent bg-[#14201E] p-3 text-[#F6F4EF] no-underline hover:bg-[#1E2D2A] hover:text-[#F6F4EF] dark:border-white/10"
        >
          <span className="flex justify-between gap-2 text-[0.8rem]">
            <span className="font-bold">{t('an_steps')}</span>
            {steps ? <span className="text-[#A9B3B1]">{steps.allDone ? F.navDone : t('an_steps_n', { done: steps.done, total: steps.total })}</span> : null}
          </span>
          <span aria-hidden="true" className="h-1 overflow-hidden rounded-[3px] bg-white/15">
            <span className="block h-full bg-[#7FDCB5]" style={{ width: `${steps ? (steps.done / Math.max(1, steps.total)) * 100 : 0}%` }} />
          </span>
        </Link>
      ) : null}
      {NAV_GROUPS.map(({ g, items }) => (
        <div key={g} className="flex flex-col">
          {/* a group label, not a heading: the page keeps its own <h1> first */}
          <div aria-hidden="true" className="px-3 pb-1.5 pt-3.5 text-[0.69rem] font-bold uppercase tracking-[0.08em] text-muted">{tl(t, `an_g_${g}`)}</div>
          <ul aria-label={tl(t, `an_g_${g}`)} className="m-0 flex list-none flex-col gap-0.5 p-0">
            {items.map((it) => {
              const label = tl(t, `an_${it.k}`);
              const active = current === it.k;
              const access = ent.screen(it.k);
              // the region of the person's data does not offer the feature: no row at all (not greyed, no plan badge)
              if (access.hiddenByRegion) return null;
              const locked = !access.pending && !access.allowed;
              const planName = access.plan?.name;
              const descId = `${idPrefix}-plan-${it.k}`;
              const lockedText = planName ? t('an_locked_desc', { plan: planName }) : t('an_locked_unknown');
              const badge = locked && planName ? (
                <span className="whitespace-nowrap rounded-full bg-primary-soft px-[7px] py-0.5 text-[0.62rem] font-bold tracking-[0.03em] text-primary" data-testid={`nav-plan-badge-${it.k}`}>{planName}</span>
              ) : !locked && it.beta ? (
                <span className="whitespace-nowrap rounded-full bg-[#E3ECF8] px-[7px] py-0.5 text-[0.62rem] font-bold tracking-[0.03em] text-[#2A5DA8] dark:bg-[#1E3358] dark:text-[#C5D8F5]">BETA</span>
              ) : it.k === 'billing' && days !== null ? (
                <span className="whitespace-nowrap rounded-full bg-g-high-bg px-[7px] py-0.5 text-[0.62rem] font-bold tracking-[0.03em] text-g-high">{t('days_count', { count: days })}</span>
              ) : null;
              return (
                <li key={it.k}>
                  <Link
                    to={it.to}
                    aria-current={active ? 'page' : undefined}
                    aria-describedby={locked ? descId : undefined}
                    data-soon={it.soon ? it.k : undefined}
                    data-locked={locked ? 'true' : undefined}
                    data-testid={`nav-${it.k}`}
                    title={it.soon ? t('an_soon_hint') : undefined}
                    onClick={() => {
                      // same page: react-router does not scroll to a #hash on its own
                      const id = it.to.split('#')[1];
                      if (id) document.getElementById(id)?.scrollIntoView({ block: 'start' });
                      else window.scrollTo(0, 0);
                    }}
                    className={cn(
                      row,
                      'hover:bg-surface2 hover:text-foreground',
                      active ? 'bg-surface font-bold text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.06)]' : locked || it.soon ? 'font-medium text-g-soon' : 'font-medium text-muted',
                    )}
                  >
                    <span className="min-w-0">
                      {label}
                      {it.soon ? <span className="sr-only"> ({t('l2_soon_badge')})</span> : null}
                      {locked ? <span id={descId} className="sr-only"> {lockedText}</span> : null}
                    </span>
                    {badge || it.soon ? (
                      <span className="flex shrink-0 items-center gap-1.5">
                        {badge}
                        {it.soon ? <Clock3 aria-hidden="true" className="h-3.5 w-3.5" /> : null}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div className="mt-4 flex flex-col gap-0.5 border-t border-border pt-3">
        {/* the account's password (AUD-001) is not a plan screen: it sits with Help and Sign out, outside the menu groups */}
        <Link
          to="/dashboard/password"
          aria-current={current === 'password' ? 'page' : undefined}
          data-testid="account-password"
          className={cn(row, 'hover:bg-surface2 hover:text-foreground', current === 'password' ? 'bg-surface font-bold text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.06)]' : 'text-muted')}
        >
          {t('an_password')}
        </Link>
        <a href={`mailto:${config.supportEmail}`} className={cn(row, 'text-muted hover:bg-surface2 hover:text-foreground')}>{t('an_help')}</a>
        {/* the way back to a hidden or finished list lives under Help, where the owner looks for it later */}
        {!pill ? <ShowFirstStepsLink variant="nav" /> : null}
        <button type="button" onClick={() => void doSignOut()} title={t('signout_hint')} data-testid="account-signout" className={cn(row, 'w-full text-left text-muted hover:bg-surface2 hover:text-accent')}>
          {t('signout')}
        </button>
        <p className="m-0 flex items-center gap-1.5 px-3 pt-2 text-[0.75rem] text-muted">
          <Clock3 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          {t('an_soon_legend')}
        </p>
      </div>
    </div>
  );
}

export function AccountNav({ current = 'start', me }: { current?: string; me?: MeDto | null }) {
  const { t } = useTranslation();
  return (
    <>
      <details className="mb-5 rounded-xl border border-border bg-surface lg:hidden" data-testid="account-nav-mobile">
        <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-2 px-4 font-semibold [&::-webkit-details-marker]:hidden">
          <Menu aria-hidden="true" className="h-5 w-5" />
          {t('an_menu')}
        </summary>
        <nav aria-label={t('an_menu')} className="border-t border-border p-2">
          <NavBody current={current} me={me} idPrefix="nav-m" />
        </nav>
      </details>
      <nav aria-label={t('an_menu')} className="hidden lg:block" data-testid="account-nav">
        <NavBody current={current} me={me} idPrefix="nav-d" />
      </nav>
    </>
  );
}

/** Layout of every account screen (mock-up: 1320 px, 220 px menu, 28 px gutter). */
export function AccountShell({ current, me, children }: { current?: string; me?: MeDto | null; children: React.ReactNode }) {
  return (
    <OnboardingProvider me={me}>
      <div className="mx-auto flex w-full max-w-[1320px] flex-col px-4 sm:px-7 lg:flex-row lg:items-start lg:gap-7">
        <aside className="no-print min-w-0 pt-6 lg:w-[220px] lg:flex-none lg:pb-6">
          <AccountNav current={current} me={me} />
        </aside>
        <div className="min-w-0 flex-1 pb-[72px] pt-2 lg:pt-8">{children}</div>
      </div>
    </OnboardingProvider>
  );
}
