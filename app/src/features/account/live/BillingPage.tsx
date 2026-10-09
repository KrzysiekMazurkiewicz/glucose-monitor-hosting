import { Gift } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { Currency, PaymentDto, PaymentMethodType, PlansCatalogDto, ProblemDetails, SubscriptionDto } from '@/api/types';
import { LegacyHostNote } from '@/components/LegacyHostNote';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { config } from '@/config';
import { ConfirmDialog } from '@/features/dashboard/dialogs';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { paidOffered, reminderDaysOf, usePaymentCapabilities, usePlans } from '@/features/plans/usePlans';
import { useAsync } from '@/lib/async';
import { formatDate, formatMoney, moneyCurrency } from '@/lib/format';
import { methodLabel } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { actionOf, isGranted, isTrial, monthlyPlan, rowsOf, shownTier, trialEndOf, withSubscription, type Row } from './billingModel';
import { useAccountMe, useNow } from './hooks';
import { personName } from './model';
import { PlanSwitch } from './StartPage';
import { YourPlanList } from './YourPlan';
import { fill, liveText, type LiveText } from './text';
import { usePayDialog } from './usePayDialog';

/*
 * Plan & invoices – the "Moje konto v4" billing screen on real data: the trial strip, the Hosting and Plus cards
 * (prices from GET /v1/plans; Plus is not sold yet, so it is greyed with "soon"), a payment card for every person
 * (instance) with its own plan / method / status / renewal / last payment and the matching actions (upgrade, pay, restore,
 * cancel and resume the renewal), and the payment history from GET /v1/me/payments with the Stripe invoice of each payment.
 *
 * Rule of the page: nothing is taken away before the end of the paid period, and nothing that does not work is shown as a button.
 */

const DAY = 86_400_000;

/** the access of this person was granted by GlucareHub and is running: no trial, no price, no payment, no renewal */
const grantedNow = (sub: SubscriptionDto) => isGranted(sub) && sub.status === 'active';

function statusText(sub: SubscriptionDto, L: LiveText, lang: string): { text: string; tone: 'ok' | 'warn' | 'bad' | 'muted' } {
  const s = L.billing.status;
  const d = (iso: string | null) => (iso ? formatDate(iso, lang) : L.dash);
  if (sub.suspensionReason === 'admin') return { text: s.admin, tone: 'bad' };
  if (sub.deletionScheduled && sub.status !== 'suspended') return { text: s.deletion, tone: 'bad' };
  if (sub.status === 'pending') return { text: s.pending, tone: 'muted' };
  if (grantedNow(sub)) return { text: fill(s.granted, { until: sub.grant!.until ? fill(s.grantedUntil, { date: d(sub.grant!.until) }) : s.grantedForever }), tone: 'ok' };
  if (sub.status === 'suspended') return { text: isTrial(sub) ? s.trialEnded : sub.dataRetainedUntil ? fill(s.suspendedKept, { date: d(sub.dataRetainedUntil) }) : s.suspended, tone: 'bad' };
  if (sub.status === 'past_due') return { text: isTrial(sub) ? s.trialEnded : sub.graceUntil ? fill(s.pastDueUntil, { date: d(sub.graceUntil) }) : s.pastDue, tone: 'warn' };
  if (isTrial(sub)) return { text: fill(s.trial, { date: d(sub.currentPeriodEnd) }), tone: 'warn' };
  if (sub.cancelAtPeriodEnd) return { text: fill(s.cancels, { date: d(sub.currentPeriodEnd) }), tone: 'muted' };
  if (sub.nextBillingAt) return { text: fill(s.renews, { date: d(sub.nextBillingAt) }), tone: 'ok' };
  return { text: fill(s.paidUntil, { date: d(sub.currentPeriodEnd) }), tone: 'ok' };
}
const TONE = { ok: 'text-g-ok', warn: 'text-g-high', bad: 'text-g-low', muted: 'text-foreground' } as const;

/** how this person's subscription renews, in a sentence: automatic (card), manual (BLIK, Przelewy24: a reminder with a link), switched off, or not at all */
function renewalText(sub: SubscriptionDto, L: LiveText, lang: string, reminderDays: number[]): string {
  const r = L.billing.renewal;
  if (grantedNow(sub)) return r.grant;
  if (isTrial(sub)) return r.trial;
  if (sub.status === 'pending' || sub.suspensionReason === 'admin') return L.dash;
  if (sub.status === 'past_due' || sub.status === 'suspended') return r.paused;
  if (sub.cancelAtPeriodEnd) return fill(r.off, { date: sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, lang) : L.dash });
  if (sub.billingMode === 'recurring') return r.auto;
  return fill(r.manual, { days: reminderDays.join(', ') });
}

const httpsOnly = (u: string | null | undefined): u is string => typeof u === 'string' && /^https:\/\//i.test(u);

export function BillingPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const L = liveText(lang);
  const b = L.billing;
  const api = useApi();
  const { toast } = useLive();
  const me = useAccountMe();
  const plans = usePlans();
  const caps = usePaymentCapabilities();
  const now = useNow(60_000);
  const pay = usePayDialog();
  const { hash, state: locState } = useLocation();
  const upgradeTier = (locState as { upgradeTier?: string } | null)?.upgradeTier;
  const openedUpgrade = useRef(false);
  const payments = useAsync<PaymentDto[]>((signal) => (me.data ? api.listPayments({ signal }) : Promise.resolve([])), [api, !!me.data]);
  const [cancelTarget, setCancelTarget] = useState<SubscriptionDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ProblemDetails | null>(null);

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

  /** cancel / resume the renewal of one person: the answer is the fresh subscription, which replaces the old one on the page */
  async function change(fn: () => Promise<SubscriptionDto>, done: string, after?: () => void) {
    setBusy(true);
    setActionError(null);
    try {
      const s = await fn();
      if (me.data) me.setData(withSubscription(me.data, s));
      toast(done);
      after?.();
    } catch (e) {
      setActionError(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const rows = rowsOf(me.data);
  const offered = paidOffered(plans.data);
  const reminderDays = reminderDaysOf(caps.data);
  const trialEnd = trialEndOf(rows);
  const days = trialEnd ? Math.max(0, Math.ceil((Date.parse(trialEnd) - now) / DAY)) : null;
  // "paid" = every person pays; "covered" = every person has a working plan, some of them given by GlucareHub
  const allCovered = rows.length > 0 && rows.every((r) => r.sub.status === 'active' && (isGranted(r.sub) || !isTrial(r.sub)));
  const allPaid = allCovered && rows.every((r) => !isGranted(r.sub));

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
          <div className="rounded-lg bg-g-ok-bg px-[18px] py-3.5 text-[0.875rem] font-semibold text-g-ok" data-testid="billing-paid-strip">{b.paidStrip}</div>
        ) : allCovered ? (
          <div className="rounded-lg bg-g-ok-bg px-[18px] py-3.5 text-[0.875rem] font-semibold text-g-ok" data-testid="billing-covered-strip">{b.coveredStrip}</div>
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
          {actionError ? <ProblemAlert problem={actionError} className="mb-0!" /> : null}
          {rows.map((r) => (
            <PersonCard
              key={r.sub.id}
              r={r}
              payments={payments.data ?? []}
              plans={plans.data}
              paidOffered={offered}
              lang={lang}
              L={L}
              email={me.data?.email ?? ''}
              reminderDays={reminderDays}
              busy={busy}
              onAction={pay.open}
              onCancel={(sub) => { setActionError(null); setCancelTarget(sub); }}
              onResume={(sub) => void change(() => api.resumeSubscription(sub.id), t('canc_undone'))}
            />
          ))}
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
            <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-labelledby="billing-history-h" /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- a scroll region keyboard users can scroll */>
              <table className="w-full border-collapse text-[0.875rem]">
                <thead>
                  <tr className="text-left text-[0.75rem] text-muted">
                    {[b.col.date, b.col.person, b.col.period, b.col.amount, b.col.method, b.col.status, b.col.invoice].map((c, i) => <th key={c} scope="col" className={cn('border-b border-border px-3 py-2 font-semibold', i === 3 && 'text-right')}>{c}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {payments.data.map((p) => {
                    const row = rows.find((x) => x.sub.id === p.subscriptionId);
                    return (
                      <tr key={p.id}>
                        <td className="border-b border-border px-3 py-2.5 whitespace-nowrap">{formatDate(p.createdAt, lang)}</td>
                        <td className="border-b border-border px-3 py-2.5">{row?.instance ? personName(row.instance.subdomain) : L.dash}</td>
                        <td className="border-b border-border px-3 py-2.5 whitespace-nowrap text-muted">{p.periodStart && p.periodEnd ? `${formatDate(p.periodStart, lang)} – ${formatDate(p.periodEnd, lang)}` : L.dash}</td>
                        <td className="border-b border-border px-3 py-2.5 text-right tabular-nums">{formatMoney(p.amountMinor, moneyCurrency(p.currency), lang)}</td>
                        <td className="border-b border-border px-3 py-2.5">{p.method ? methodLabel(t, p.method as PaymentMethodType) : L.dash}</td>
                        <td className={cn('border-b border-border px-3 py-2.5 font-semibold', p.status === 'succeeded' ? 'text-g-ok' : p.status === 'failed' ? 'text-g-low' : 'text-muted')}>{b.pay[p.status]}</td>
                        <td className="border-b border-border px-3 py-2.5 whitespace-nowrap">
                          {httpsOnly(p.invoiceUrl) ? (
                            <a
                              href={p.invoiceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`${b.col.invoice}, ${formatDate(p.createdAt, lang)}`}
                              className="font-semibold text-primary underline underline-offset-2"
                              data-testid="billing-invoice-link"
                            >
                              {b.invoiceOpen}<span className="sr-only"> {t('new_tab')}</span>
                            </a>
                          ) : L.dash}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="m-0 text-[0.8rem] text-muted" data-testid="billing-vat-note">{fill(b.vatNote, { email: config.supportEmail })}</p>
        </section>
      </div>
      {pay.node}
      <ConfirmDialog
        open={!!cancelTarget}
        onOpenChange={(o) => { if (!o) setCancelTarget(null); }}
        title={t('cancel_h')}
        danger
        body={<><p className="m-0 mb-2">{t('cancel_p', { d: cancelTarget?.currentPeriodEnd ? formatDate(cancelTarget.currentPeriodEnd, lang) : L.dash })}</p><p className="m-0">{t('cancel_p2', { email: config.contactEmails.privacy })}</p></>}
        confirmLabel={t('cancel_confirm')}
        busy={busy}
        testId="billing-cancel-dialog"
        onConfirm={() => {
          const target = cancelTarget;
          if (!target) return;
          void change(() => api.cancelSubscription(target.id), t('cancel_done'), () => setCancelTarget(null));
        }}
      />
    </AccountShell>
  );
}

function PersonCard({ r, payments, plans, paidOffered, lang, L, email, reminderDays, busy, onAction, onCancel, onResume }: {
  r: Row;
  payments: PaymentDto[];
  plans: PlansCatalogDto | undefined;
  paidOffered: boolean;
  lang: string;
  L: LiveText;
  email: string;
  reminderDays: number[];
  busy: boolean;
  onAction: ReturnType<typeof usePayDialog>['open'];
  onCancel: (sub: SubscriptionDto) => void;
  onResume: (sub: SubscriptionDto) => void;
}) {
  const { t } = useTranslation();
  const b = L.billing;
  const sub = r.sub;
  const granted = grantedNow(sub);
  const trial = isTrial(sub);
  // the price this person is locked on (a trial: the monthly price it would move to); a granted access has no price
  const plan = granted ? undefined : monthlyPlan(sub, plans, lang);
  const name = personName(r.instance?.subdomain ?? sub.id.slice(0, 6));
  const host = r.instance ? r.instance.url.replace(/^https?:\/\//, '').replace(/\/$/, '') : L.dash;
  const method = granted ? b.na : sub.paymentMethod && sub.paymentMethod !== 'none' ? methodLabel(t, sub.paymentMethod) : null;
  const st = statusText(sub, L, lang);
  const last = payments.find((p) => p.subscriptionId === sub.id && p.status === 'succeeded');
  const action = actionOf(sub, paidOffered);
  const ctaLabel = action === 'upgrade' ? b.cta.trial : action === 'pay' ? b.cta.pay : action === 'resume' ? b.cta.resume : action === 'renew' ? b.cta.renew : null;
  // nothing is taken before the end of the paid period: cancelling only switches the next renewal off, and can be undone until then
  const canCancel = sub.status === 'active' && !trial && !granted && !sub.cancelAtPeriodEnd && sub.suspensionReason !== 'admin';
  const canResumeRenewal = sub.status === 'active' && sub.cancelAtPeriodEnd && !granted && !trial;
  // automatic renewal (card): change the card in the provider's payment portal; a person paid by hand picks the method at "Renew now"
  const canChangeMethod = sub.status === 'active' && sub.billingMode === 'recurring' && !trial && !granted && !sub.cancelAtPeriodEnd && sub.suspensionReason !== 'admin';
  const cell = 'flex flex-col gap-[3px] bg-surface px-3.5 py-3';
  return (
    <article className="flex flex-col gap-4 rounded-xl border border-border bg-surface px-[22px] py-5" aria-label={name} data-testid={`billing-person-${r.instance?.subdomain ?? sub.id}`}>
      <div className="flex flex-wrap items-center gap-3.5">
        <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-soft font-bold text-primary">{name.charAt(0)}</span>
        <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-0.5">
          <span className="text-[1rem] font-bold">{name}</span>
          <span className="truncate font-mono text-[0.7rem] text-muted">{host}</span>
          <LegacyHostNote host={r.instance?.legacyHost} until={r.instance?.legacyUntil} lang={lang} className="mt-1" />
        </div>
        <PlanSwitch tier={shownTier(sub)} />
        <div className="flex min-w-[110px] flex-col items-end justify-center gap-0.5">
          {granted ? (
            <span
              data-testid="billing-grant-pill"
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[#EEEAF6] px-3 py-1.5 text-[0.75rem] font-bold text-[#5B4A8A] dark:bg-[#2A2346] dark:text-[#C9BEE3]"
            >
              <Gift aria-hidden="true" className="h-3.5 w-3.5" />{L.home.grantRow}
            </span>
          ) : (
            <>
              <div className="flex items-baseline justify-end gap-1">
                <span className="text-[1.5rem] font-extrabold tracking-[-0.03em]">{plan ? formatMoney(plan.priceMinor, plan.currency as Currency, lang) : L.dash}</span>
                <span className="text-[0.8rem] text-muted">{plan?.interval === 'year' ? L.perYear : L.perMonth}</span>
              </div>
              {trial && plan ? <span className="text-[0.7rem] font-semibold text-muted" data-testid="billing-price-note">{b.afterTrial}</span> : null}
            </>
          )}
        </div>
      </div>
      <dl className="m-0 grid grid-cols-1 gap-px overflow-hidden rounded-xl bg-border sm:grid-cols-2">
        <div className={cell}><dt className="text-[0.75rem] text-muted">{b.payerK}</dt><dd className="m-0 truncate text-[0.875rem] font-bold">{L.you}{email ? ` (${email})` : ''}</dd></div>
        <div className={cell}><dt className="text-[0.75rem] text-muted">{b.methodK}</dt><dd className={cn('m-0 text-[0.875rem] font-bold', !method && !trial && 'text-g-low')} data-testid="billing-method">{method ?? L.noMethod}</dd></div>
        <div className={cell}><dt className="text-[0.75rem] text-muted">{b.statusK}</dt><dd className={cn('m-0 text-[0.875rem] font-bold', TONE[st.tone])} data-testid="billing-status">{st.text}</dd></div>
        <div className={cell}><dt className="text-[0.75rem] text-muted">{b.lastK}</dt><dd className="m-0 text-[0.875rem] font-bold">{last ? `${formatDate(last.createdAt, lang)} · ${formatMoney(last.amountMinor, moneyCurrency(last.currency), lang)}` : L.dash}</dd></div>
        <div className={cn(cell, 'sm:col-span-2')}><dt className="text-[0.75rem] text-muted">{b.renewalK}</dt><dd className="m-0 text-[0.875rem] font-semibold" data-testid="billing-renewal">{renewalText(sub, L, lang, reminderDays)}</dd></div>
      </dl>
      {action && ctaLabel || canCancel || canResumeRenewal || canChangeMethod ? (
        <div className="flex flex-wrap items-center gap-2.5">
          {action && ctaLabel ? (
            <button type="button" onClick={() => onAction(sub, action)} data-testid="billing-cta" className="min-h-11 rounded-[11px] bg-primary px-4 text-[0.875rem] font-bold text-primary-foreground hover:bg-primary-hover">{ctaLabel}</button>
          ) : null}
          {canChangeMethod ? (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => onAction(sub, 'method')} data-testid="billing-change-method">{b.cta.method}</Button>
          ) : null}
          {canResumeRenewal ? (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => onResume(sub)} data-testid="billing-resume-renewal">{b.cta.resumeRenewal}</Button>
          ) : null}
          {canCancel ? (
            <Button type="button" variant="outlineDanger" disabled={busy} onClick={() => onCancel(sub)} data-testid="billing-cancel">{b.cta.cancel}</Button>
          ) : null}
        </div>
      ) : null}
      {sub.suspensionReason === 'admin' ? (
        <p className="m-0 text-[0.85rem] text-muted" data-testid="billing-admin-hint">{fill(b.adminHint, { email: config.supportEmail })}</p>
      ) : null}
    </article>
  );
}
