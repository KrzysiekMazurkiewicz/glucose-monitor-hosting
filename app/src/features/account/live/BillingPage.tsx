import { Clock3 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { useApi } from '@/api/context';
import type { Currency, PaymentDto, PaymentMethodType, PlansCatalogDto, SubscriptionDto } from '@/api/types';
import { LegacyHostNote } from '@/components/LegacyHostNote';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { paidOffered, tierOf, usePlans } from '@/features/plans/usePlans';
import { useAsync } from '@/lib/async';
import { formatDate, formatMoney, moneyCurrency } from '@/lib/format';
import { methodLabel } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { actionOf, isTrial, monthlyPlan, rowsOf, trialEndOf, type Row } from './billingModel';
import { useAccountMe, useNow } from './hooks';
import { personName } from './model';
import { PlanSwitch } from './StartPage';
import { YourPlanList } from './YourPlan';
import { fill, liveText, type LiveText } from './text';
import { usePayDialog } from './usePayDialog';

/*
 * Plan & invoices – the "Moje konto v4" billing screen on real data: the trial strip, the Hosting and Plus cards
 * (prices from GET /v1/plans; Plus is not sold yet, so it is greyed with "soon"), a payment card for every person
 * (instance) with its own plan / method / status / last payment and the matching action (upgrade, pay, restore),
 * and the payment history from GET /v1/me/payments.
 */

const DAY = 86_400_000;

function statusText(sub: SubscriptionDto, L: LiveText, lang: string): { text: string; tone: 'ok' | 'warn' | 'bad' | 'muted' } {
  const s = L.billing.status;
  const d = (iso: string | null) => (iso ? formatDate(iso, lang) : L.dash);
  if (sub.suspensionReason === 'admin') return { text: s.admin, tone: 'bad' };
  if (sub.deletionScheduled && sub.status !== 'suspended') return { text: s.deletion, tone: 'bad' };
  if (sub.status === 'pending') return { text: s.pending, tone: 'muted' };
  if (sub.grant && sub.status === 'active') return { text: fill(s.granted, { until: sub.grant.until ? fill(s.grantedUntil, { date: d(sub.grant.until) }) : s.grantedForever }), tone: 'ok' };
  if (sub.status === 'suspended') return { text: isTrial(sub) ? s.trialEnded : s.suspended, tone: 'bad' };
  if (sub.status === 'past_due') return { text: isTrial(sub) ? s.trialEnded : s.pastDue, tone: 'warn' };
  if (isTrial(sub)) return { text: fill(s.trial, { date: d(sub.currentPeriodEnd) }), tone: 'warn' };
  if (sub.cancelAtPeriodEnd) return { text: fill(s.cancels, { date: d(sub.currentPeriodEnd) }), tone: 'muted' };
  if (sub.nextBillingAt) return { text: fill(s.renews, { date: d(sub.nextBillingAt) }), tone: 'ok' };
  return { text: fill(s.paidUntil, { date: d(sub.currentPeriodEnd) }), tone: 'ok' };
}
const TONE = { ok: 'text-g-ok', warn: 'text-g-high', bad: 'text-g-low', muted: 'text-foreground' } as const;

export function BillingPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const L = liveText(lang);
  const b = L.billing;
  const api = useApi();
  const me = useAccountMe();
  const plans = usePlans();
  const now = useNow(60_000);
  const pay = usePayDialog();
  const { hash, state: locState } = useLocation();
  const upgradeTier = (locState as { upgradeTier?: string } | null)?.upgradeTier;
  const openedUpgrade = useRef(false);
  const payments = useAsync<PaymentDto[]>((signal) => (me.data ? api.listPayments({ signal }) : Promise.resolve([])), [api, !!me.data]);

  // the menu's upgrade prompt lands here and opens the existing pay dialog for the plan that has the feature
  useEffect(() => {
    if (openedUpgrade.current) return;
    if (upgradeTier !== 'standard' && upgradeTier !== 'plus') return;
    if (!me.data) return;
    const sub = rowsOf(me.data)[0]?.sub;
    if (!sub) return;
    openedUpgrade.current = true;
    pay.open(sub, 'upgrade', upgradeTier);
  }, [upgradeTier, me.data, pay]);

  // the Start screen links here with #your-plan / #osoby: scroll once the content is there
  useEffect(() => {
    if (hash && me.data) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [hash, me.data]);

  const heading = (
    <div className="flex flex-col gap-1">
      <span className="text-[0.8rem] text-muted">{b.kicker}</span>
      <PageHeading title={b.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
    </div>
  );
  if (me.status === 'loading' && !me.data) {
    return (
      <AccountShell current="billing">
        <div className="flex flex-col gap-5" aria-busy="true">{heading}<p role="status" className="m-0 text-muted">{L.loading}</p><Skeleton className="h-48 w-full" /></div>
      </AccountShell>
    );
  }
  if (me.status === 'error' && !me.data) {
    return (
      <AccountShell current="billing">
        <div className="flex flex-col gap-5">{heading}<ProblemAlert problem={me.error} onRetry={me.reload} /></div>
      </AccountShell>
    );
  }

  const rows = rowsOf(me.data);
  const offered = paidOffered(plans.data);
  const trialEnd = trialEndOf(rows);
  const days = trialEnd ? Math.max(0, Math.ceil((Date.parse(trialEnd) - now) / DAY)) : null;
  const allPaid = rows.length > 0 && rows.every((r) => !isTrial(r.sub) && r.sub.status === 'active');

  return (
    <AccountShell current="billing" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="billing">
        {heading}
        {trialEnd ? (
          <div className="flex flex-wrap justify-between gap-3 rounded-lg bg-[#14201E] px-[18px] py-3.5 text-[0.875rem] text-[#F6F4EF] dark:border dark:border-white/10" data-testid="billing-strip">
            <span>{fill(b.trialStrip, { date: formatDate(trialEnd, lang) })}</span>
            <span className="font-bold text-[#F2B45A]">{fill(b.left, { n: t('days_count', { count: days ?? 0 }) })}</span>
          </div>
        ) : allPaid ? (
          <div className="rounded-lg bg-g-ok-bg px-[18px] py-3.5 text-[0.875rem] font-semibold text-g-ok">{b.paidStrip}</div>
        ) : null}

        <YourPlanList
          rows={rows.map((r) => ({ sub: r.sub, name: personName(r.instance?.subdomain ?? r.sub.id.slice(0, 6)) }))}
          plans={plans.data}
          lang={lang}
          onPlus={(sub) => pay.open(sub, 'upgrade', 'plus')}
        />

        <section id="osoby" className="flex scroll-mt-24 flex-col gap-3" aria-labelledby="billing-people-h">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="billing-people-h" className="m-0 text-[1.1rem] font-bold tracking-[-0.01em]">{b.peopleH}</h2>
            <span className="text-[0.8rem] text-muted">{b.peopleP}</span>
          </div>
          {rows.map((r) => <PersonCard key={r.sub.id} r={r} payments={payments.data ?? []} plans={plans.data} paidOffered={offered} lang={lang} L={L} email={me.data?.email ?? ''} onAction={pay.open} />)}
        </section>

        <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5 sm:p-6" aria-labelledby="billing-history-h" data-testid="billing-history">
          <h2 id="billing-history-h" className="m-0 text-[1rem] font-bold">{b.historyH}</h2>
          {payments.status === 'error' && !payments.data ? (
            <ProblemAlert problem={payments.error} onRetry={payments.reload} className="mb-0!" />
          ) : !payments.data ? (
            <Skeleton className="h-16 w-full" />
          ) : payments.data.length === 0 ? (
            <p className="m-0 text-[0.875rem] text-muted">{b.historyEmpty}</p>
          ) : (
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-labelledby="billing-history-h" /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- a scroll region keyboard users can scroll */>
              <table className="w-full border-collapse text-[0.875rem]">
                <thead>
                  <tr className="text-left text-[0.75rem] text-muted">
                    {[b.col.date, b.col.person, b.col.amount, b.col.method, b.col.status].map((c, i) => <th key={c} scope="col" className={cn('border-b border-border px-3 py-2 font-semibold', i === 2 && 'text-right')}>{c}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {payments.data.map((p) => {
                    const row = rows.find((x) => x.sub.id === p.subscriptionId);
                    return (
                      <tr key={p.id}>
                        <td className="border-b border-border px-3 py-2.5 whitespace-nowrap">{formatDate(p.createdAt, lang)}</td>
                        <td className="border-b border-border px-3 py-2.5">{row?.instance ? personName(row.instance.subdomain) : L.dash}</td>
                        <td className="border-b border-border px-3 py-2.5 text-right tabular-nums">{formatMoney(p.amountMinor, moneyCurrency(p.currency), lang)}</td>
                        <td className="border-b border-border px-3 py-2.5">{p.method ? methodLabel(t, p.method as PaymentMethodType) : L.dash}</td>
                        <td className={cn('border-b border-border px-3 py-2.5 font-semibold', p.status === 'succeeded' ? 'text-g-ok' : p.status === 'failed' ? 'text-g-low' : 'text-muted')}>{b.pay[p.status]}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      {pay.node}
    </AccountShell>
  );
}

function PersonCard({ r, payments, plans, paidOffered, lang, L, email, onAction }: { r: Row; payments: PaymentDto[]; plans: PlansCatalogDto | undefined; paidOffered: boolean; lang: string; L: LiveText; email: string; onAction: ReturnType<typeof usePayDialog>['open'] }) {
  const { t } = useTranslation();
  const b = L.billing;
  const plan = monthlyPlan(r.sub, plans, lang);
  const name = personName(r.instance?.subdomain ?? r.sub.id.slice(0, 6));
  const host = r.instance ? r.instance.url.replace(/^https?:\/\//, '').replace(/\/$/, '') : L.dash;
  const method = r.sub.paymentMethod && r.sub.paymentMethod !== 'none' ? methodLabel(t, r.sub.paymentMethod) : null;
  const st = statusText(r.sub, L, lang);
  const last = payments.find((p) => p.subscriptionId === r.sub.id && p.status === 'succeeded');
  const action = actionOf(r.sub, paidOffered);
  const ctaLabel = action === 'upgrade' ? b.cta.trial : action === 'pay' ? b.cta.pay : action === 'resume' ? b.cta.resume : action === 'renew' ? b.cta.renew : null;
  const cell = 'flex flex-col gap-[3px] bg-surface px-3.5 py-3';
  return (
    <article className="flex flex-col gap-4 rounded-xl border border-border bg-surface px-[22px] py-5" aria-label={name} data-testid={`billing-person-${r.instance?.subdomain ?? r.sub.id}`}>
      <div className="flex flex-wrap items-center gap-3.5">
        <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-soft font-bold text-primary">{name.charAt(0)}</span>
        <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-0.5">
          <span className="text-[1rem] font-bold">{name}</span>
          <span className="truncate font-mono text-[0.7rem] text-muted">{host}</span>
          <LegacyHostNote host={r.instance?.legacyHost} until={r.instance?.legacyUntil} lang={lang} className="mt-1" />
        </div>
        <PlanSwitch tier={tierOf(r.sub.plan)} />
        <div className="flex min-w-[110px] items-baseline justify-end gap-1">
          <span className="text-[1.5rem] font-extrabold tracking-[-0.03em]">{plan ? formatMoney(plan.priceMinor, plan.currency as Currency, lang) : L.dash}</span>
          <span className="text-[0.8rem] text-muted">{plan?.interval === 'year' ? L.perYear : L.perMonth}</span>
        </div>
      </div>
      <dl className="m-0 grid grid-cols-1 gap-px overflow-hidden rounded-xl bg-border sm:grid-cols-2">
        <div className={cell}><dt className="text-[0.75rem] text-muted">{b.payerK}</dt><dd className="m-0 truncate text-[0.875rem] font-bold">{L.you}{email ? ` (${email})` : ''}</dd></div>
        <div className={cell}><dt className="text-[0.75rem] text-muted">{b.methodK}</dt><dd className={cn('m-0 text-[0.875rem] font-bold', !method && !isTrial(r.sub) && 'text-g-low')}>{method ?? L.noMethod}</dd></div>
        <div className={cell}><dt className="text-[0.75rem] text-muted">{b.statusK}</dt><dd className={cn('m-0 text-[0.875rem] font-bold', TONE[st.tone])} data-testid="billing-status">{st.text}</dd></div>
        <div className={cell}><dt className="text-[0.75rem] text-muted">{b.lastK}</dt><dd className="m-0 text-[0.875rem] font-bold">{last ? `${formatDate(last.createdAt, lang)} · ${formatMoney(last.amountMinor, moneyCurrency(last.currency), lang)}` : L.dash}</dd></div>
      </dl>
      <div className="flex flex-wrap items-center gap-2.5">
        {action && ctaLabel ? (
          <button type="button" onClick={() => onAction(r.sub, action)} data-testid="billing-cta" className="h-10 rounded-[11px] bg-primary px-4 text-[0.875rem] font-bold text-primary-foreground hover:bg-primary-hover">{ctaLabel}</button>
        ) : !isTrial(r.sub) && r.sub.billingMode === 'recurring' && r.sub.status === 'active' ? (
          <button type="button" disabled title={L.soonHint} className="h-10 cursor-not-allowed rounded-[11px] border border-border bg-surface px-4 text-[0.875rem] font-bold text-g-soon">{b.cta.card} ({L.soon})</button>
        ) : null}
        <button type="button" disabled title={L.soonHint} className="h-10 cursor-not-allowed rounded-[11px] border border-border bg-surface px-3.5 text-[0.875rem] font-semibold text-g-soon">{b.sendLink} ({L.soon})</button>
        <span title={L.soonHint} className="ml-auto flex items-center gap-1 text-[0.8rem] font-semibold text-g-soon"><Clock3 aria-hidden="true" className="h-3.5 w-3.5" />{b.invoices}</span>
      </div>
    </article>
  );
}
