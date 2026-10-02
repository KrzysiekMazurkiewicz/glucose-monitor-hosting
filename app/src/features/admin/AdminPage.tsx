import { LogOut, Pause, Play, RotateCcw, Server, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminCustomerDto, AdminStatusFilter, Currency, ProblemDetails, UnrefundedPaymentDto } from '@/api/types';
import { Banner } from '@/components/Banner';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { BuildWindowCard } from './BuildWindowCard';
import { ConfirmDialog } from '@/features/dashboard/dialogs';
import { Segmented } from '@/features/pricing/PricingSection';
import { useAuth } from '@/features/auth/AuthContext';
import { useAsync } from '@/lib/async';
import { agoParts, formatDate, formatMoney } from '@/lib/format';
import { planLabel } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';

const EVENT_LABEL_MAX = 40;

interface RefundTarget {
  payment: UnrefundedPaymentDto;
  email: string;
}

const money = (p: UnrefundedPaymentDto, lang: string) => formatMoney(p.amountMinor, (p.currency === 'PLN' ? 'PLN' : 'EUR') as Currency, lang);

export function AdminPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const api = useApi();
  const { session, signOut } = useAuth();
  const { toast } = useLive();
  const nav = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  const owner = session?.role === 'admin';
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<AdminStatusFilter>('all');
  const [actionError, setActionError] = useState<ProblemDetails | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refund, setRefund] = useState<RefundTarget | null>(null);
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState<ProblemDetails | null>(null);
  // payments marked in this session: hidden at once, so the stale row (until refunds.reload lands) cannot be marked again
  const [markedIds, setMarkedIds] = useState<ReadonlySet<string>>(() => new Set());
  // the dialog is opened from code (no Radix trigger), so focus goes back to the button that opened it explicitly
  const refundOpener = useRef<HTMLElement | null>(null);
  const closeRefund = () => {
    setRefund(null);
    const el = refundOpener.current;
    refundOpener.current = null;
    window.setTimeout(() => el?.isConnected && el.focus(), 0);
  };

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q), 250);
    return () => window.clearTimeout(id);
  }, [q]);

  // MRR / capacity / events are "brak w backendzie" (mock only): the http adapter rejects with `not_in_backend`, the page then
  // derives the counters from GET /v1/admin/accounts and hides the rest
  const metrics = useAsync((s) => (owner ? api.getAdminMetrics({ signal: s }).catch((e: unknown) => (toProblem(e).code === 'not_in_backend' ? null : Promise.reject(e))) : Promise.resolve(null)), [api, owner]);
  const status = useAsync((s) => (owner ? api.getStatus({ signal: s }) : Promise.resolve(null)), [api, owner]);
  const customers = useAsync((s) => (owner ? api.listAdminCustomers({ q: debounced, status: filter }, { signal: s }) : Promise.resolve([] as AdminCustomerDto[])), [api, owner, debounced, filter]);
  // payments received while the account was suspended by an admin and not yet refunded (GET /v1/admin/accounts → unrefundedPayments)
  const refunds = useAsync((s) => (owner ? api.listAdminCustomers({ status: 'refund' }, { signal: s }) : Promise.resolve([] as AdminCustomerDto[])), [api, owner]);
  const events = useAsync((s) => (owner ? api.listAdminEvents({ signal: s }).catch((e: unknown) => (toProblem(e).code === 'not_in_backend' ? [] : Promise.reject(e))) : Promise.resolve([])), [api, owner, customers.data]);

  if (session === null) return <Page><Skeleton className="h-40" /></Page>;
  if (!owner) {
    const customer = session.authenticated;
    return (
      <Page narrow>
        <PageHeading title={t('a_forbidden_h')} />
        <Banner tone="warn" role="alert" title={t('a_forbidden_h')} data-testid="admin-forbidden">
          <p>{customer ? t('a_customer_forbidden_p') : t('a_forbidden_p')}</p>
          <div className="mt-2 flex flex-wrap gap-3">
            {customer ? <Link to="/dashboard" className={cn(buttonVariants({ size: 'sm' }), 'no-underline')}>{t('nav_dash')}</Link> : null}
            <Link to="/admin/login" className={cn(buttonVariants({ size: 'sm', variant: customer ? 'secondary' : 'primary' }), 'no-underline')}>{t('a_signin_admin')}</Link>
          </div>
        </Banner>
      </Page>
    );
  }
  // the session has no 2FA claim (admin-no-2fa): every /v1/admin/* answers 403 admin_2fa_required → sign in again through /admin/login
  const need2fa = [customers.error, metrics.error, status.error].some((e) => e?.code === 'admin_2fa_required');
  if (need2fa) {
    return (
      <Page narrow>
        <PageHeading title={t('a_2fa_h')} />
        <Banner tone="warn" role="alert" title={t('a_2fa_h')} data-testid="admin-2fa-required">
          <p>{t('a_2fa_p')}</p>
          <Link to="/admin/login" className={cn(buttonVariants({ size: 'sm' }), 'mt-2 no-underline')}>{t('a_signin_admin')}</Link>
        </Banner>
      </Page>
    );
  }

  const payBadge = (c: AdminCustomerDto): { tone: BadgeTone; label: string } =>
    c.accountStatus === 'suspended' ? { tone: 'bad', label: c.suspendedByAdmin ? t('susp_badge_admin') : t('pay_unpaid') }
    : c.accountStatus === 'past_due' ? { tone: 'warn', label: t('pay_failed') }
    : c.plan === 'trial' ? { tone: 'info', label: t('p_trial') }
    : { tone: 'ok', label: t('pay_active') };
  const instBadge = (c: AdminCustomerDto): { tone: BadgeTone; label: string } =>
    c.instanceState === 'online' ? { tone: 'ok', label: t('inst_online') }
    : c.instanceState === 'stopped' || c.instanceState === 'suspended' ? { tone: 'bad', label: t('inst_susp') }
    : c.instanceState === 'failed' ? { tone: 'bad', label: t('inst_failed') }
    : c.instanceState === null ? { tone: 'neutral', label: '—' }
    : { tone: 'info', label: t('inst_provisioning') };

  async function toggle(c: AdminCustomerDto) {
    setBusyId(c.id);
    setActionError(null);
    try {
      const suspended = c.accountStatus === 'suspended';
      // a customer suspended by an admin is released with /unsuspend, one suspended for non-payment with /resume
      if (suspended) await api.resumeCustomer(c.id, c.suspendedByAdmin);
      else await api.suspendCustomer(c.id);
      // one account may hold several instances (one row each): name the instance, not just the e-mail
      const who = c.subdomain ? `${c.email} (${c.subdomain})` : c.email;
      toast(suspended ? t('a_resumed', { n: who }) : t('a_suspended', { n: who }));
      customers.reload();
      refunds.reload();
      metrics.reload();
    } catch (e) {
      setActionError(toProblem(e));
    } finally {
      setBusyId(null);
    }
  }

  async function markRefunded() {
    if (!refund) return;
    setRefundBusy(true);
    setRefundError(null);
    try {
      // the 2FA requirement = the admin session (login with TOTP); the backend has no extra step-up for this action
      const res = await api.markPaymentRefunded(refund.payment.id);
      const id = refund.payment.id;
      setMarkedIds((s) => new Set(s).add(id));
      toast(res.alreadyMarked ? t('a_refund_already') : t('a_refund_done', { amount: money(refund.payment, lang), email: refund.email }));
      closeRefund();
      customers.reload();
      refunds.reload();
    } catch (e) {
      const p = toProblem(e);
      if (p.code === 'payment_not_found' || p.code === 'payment_not_received_on_admin_suspended') {
        // the list is stale: show the reason in the dialog and refresh the list behind it
        customers.reload();
        refunds.reload();
      }
      setRefundError(p);
    } finally {
      setRefundBusy(false);
    }
  }

  // POST /v1/auth/logout (admin too: it bumps token_version, so the admin token is dead everywhere), then the local session is cleared
  async function adminSignOut() {
    setSigningOut(true);
    const revoked = await signOut();
    toast(revoked ? t('a_signout_done') : t('a_signout_failed'));
    nav('/admin/login', { replace: true });
  }

  const list = customers.data ?? [];
  const refundRows = (refunds.data ?? []).flatMap((c) => c.unrefundedPayments.filter((payment) => !markedIds.has(payment.id)).map((payment) => ({ payment, email: c.email, subdomain: c.subdomain })));
  const kpis: { v: string; l: string }[] = [
    ...(metrics.data ? [{ v: formatMoney(metrics.data.mrrMinorEur, 'EUR', lang), l: t('k_mrr') }] : []),
    { v: String(list.length), l: t('k_cust') },
    { v: String(list.filter((c) => c.plan === 'trial').length), l: t('k_trial') },
    { v: String(list.filter((c) => c.accountStatus === 'past_due').length), l: t('k_pastdue') },
    { v: String(list.filter((c) => c.accountStatus === 'suspended').length), l: t('k_susp') },
  ];
  const cap = status.data?.capacity;
  const pct = cap && cap.total ? Math.round((cap.taken / cap.total) * 100) : 0;

  return (
    <Page>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <PageHeading title={t('admin_h')} className="!mb-1" />
          <p className="m-0 text-muted">{t('admin_p')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone="info">{t('owner_only')}</Badge>
          <Button variant="secondary" size="sm" disabled={signingOut} onClick={() => void adminSignOut()} title={t('signout_hint')} data-testid="admin-signout">
            <LogOut aria-hidden="true" className="h-4 w-4" />
            {t('signout')}
          </Button>
        </div>
      </div>
      {actionError ? <ProblemAlert problem={actionError} title={t('a_action_failed')} /> : null}
      {metrics.status === 'error' ? <ProblemAlert problem={metrics.error} onRetry={metrics.reload} /> : null}
      {metrics.status === 'success' && !metrics.data ? <Banner tone="info" role="note"><p data-testid="admin-metrics-missing">{t('a_metrics_missing')}</p></Banner> : null}

      <section aria-label={t('admin_h')} className="mb-5 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5" data-testid="kpis">
        {customers.data
          ? kpis.map((k) => (
              <Card key={k.l}>
                <div className="text-[clamp(1.4rem,3vw,2rem)] font-extrabold leading-[1.1] tracking-tight">{k.v}</div>
                <div className="text-[0.9rem] text-muted">{k.l}</div>
              </Card>
            ))
          : [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[92px]" />)}
      </section>

      {cap ? (
        <Card className="mb-5">
          <CardTitle><span className="inline-flex items-center gap-2"><Server aria-hidden="true" className="h-5 w-5" />{t('k_seats')}</span></CardTitle>
          <div className="mb-2 flex flex-wrap justify-between gap-3 font-semibold">
            <span>{t('slots_free', { n: cap.total - cap.taken, total: cap.total })}</span>
          </div>
          <Progress value={pct} aria-label={t('k_seats')} />
        </Card>
      ) : null}

      <BuildWindowCard />

      <Card className="mb-5" data-testid="refunds" role="region" aria-labelledby="adm-refund-h">
        <CardTitle><span id="adm-refund-h" className="inline-flex items-center gap-2"><RotateCcw aria-hidden="true" className="h-5 w-5" />{t('a_refund_h')}{refundRows.length ? <Badge tone="warn">{t('a_refund_total', { n: refundRows.length })}</Badge> : null}</span></CardTitle>
        <p className="mt-0 text-[0.92rem] text-muted">{t('a_refund_p')}</p>
        {refunds.status === 'error' ? <ProblemAlert problem={refunds.error} onRetry={refunds.reload} /> : null}
        {refunds.data && refundRows.length === 0 ? <p className="m-0 text-muted" data-testid="refunds-none">{t('a_refund_none')}</p> : null}
        {refundRows.length ? (
          <ul className="m-0 grid list-none gap-2 p-0">
            {refundRows.map((r) => (
              <li key={r.payment.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5" data-payment={r.payment.id}>
                <span className="min-w-0">
                  <b className="tabular-nums" data-testid="refund-amount">{money(r.payment, lang)}</b>{' '}
                  <span className="text-muted">{r.payment.currency}</span>
                  <span className="block text-[0.88rem] text-muted [overflow-wrap:anywhere]">{r.email} · {t('a_refund_received', { date: formatDate(r.payment.receivedAt, lang) })}</span>
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={(ev) => { refundOpener.current = ev.currentTarget; setRefundError(null); setRefund({ payment: r.payment, email: r.email }); }}
                  aria-label={t('a_refund_mark_aria', { amount: money(r.payment, lang), email: r.email })}
                  data-testid={`refund-${r.subdomain}`}
                >
                  {t('a_refund_mark')}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </Card>

      <ConfirmDialog
        open={!!refund}
        onOpenChange={(o) => { if (!o && !refundBusy) closeRefund(); }}
        title={t('a_refund_confirm_h')}
        body={refund ? <p className="m-0">{t('a_refund_confirm_p', { amount: money(refund.payment, lang), email: refund.email })}</p> : null}
        confirmLabel={t('a_refund_confirm_btn')}
        busy={refundBusy}
        error={refundError}
        onConfirm={() => void markRefunded()}
        testId="refund-dialog"
      />

      <Card>
        <div className="mb-3.5 flex flex-wrap gap-3">
          <div className="grid min-w-[200px] max-w-[280px] flex-1 gap-1.5">
            <label htmlFor="adm-q" className="sr-only">{t('search')}</label>
            <Input id="adm-q" type="search" placeholder={t('search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Segmented<AdminStatusFilter>
            label={t('filter')}
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: t('f_all') },
              { value: 'active', label: t('pay_active') },
              { value: 'past_due', label: t('pay_failed') },
              { value: 'suspended', label: t('pay_unpaid') },
              { value: 'trial', label: t('p_trial') },
              { value: 'refund', label: t('a_refund_filter') },
            ]}
          />
        </div>
        <p className="sr-only" role="status" aria-live="polite" data-testid="admin-count">{customers.data ? t('a_results', { n: customers.data.length }) : ''}</p>
        {customers.status === 'error' ? <ProblemAlert problem={customers.error} onRetry={customers.reload} /> : null}
        <div className="relative overflow-x-auto">
          <table className="w-full border-collapse text-[0.95rem]" data-testid="customers">
            <caption className="sr-only">{t('admin_h')}</caption>
            <thead>
              <tr className="text-left text-[0.82rem] uppercase tracking-[0.04em] text-muted">
                <th scope="col" className="border-b-2 border-border px-3 py-2.5">{t('a_cust')}</th>
                <th scope="col" className="border-b-2 border-border px-3 py-2.5">{t('plan')}</th>
                <th scope="col" className="border-b-2 border-border px-3 py-2.5">{t('a_pay')}</th>
                <th scope="col" className="border-b-2 border-border px-3 py-2.5">{t('a_inst')}</th>
                <th scope="col" className="border-b-2 border-border px-3 py-2.5 text-right">MRR</th>
                <th scope="col" className="border-b-2 border-border px-3 py-2.5"><span className="sr-only">{t('actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {(customers.data ?? []).map((c) => {
                const susp = c.accountStatus === 'suspended';
                const pb = payBadge(c);
                const ib = instBadge(c);
                return (
                  <tr key={c.id} data-customer={c.subdomain}>
                    <td className="min-w-[14rem] border-b border-border px-3 py-3">
                      <b className="[overflow-wrap:anywhere]">{c.email}</b>
                      <div className="font-mono text-[0.85rem] text-muted [overflow-wrap:anywhere]">{c.subdomain}{c.country ? ` · ${c.country}` : ''}</div>
                    </td>
                    <td className="border-b border-border px-3 py-3">
                      {planLabel(t, c.plan)}
                      <div className="text-[0.85rem] text-muted">{c.plan === 'trial' ? '—' : c.billingMode === 'manual_renewal' ? t('renewal_manual_short') : t('renewal_auto')}</div>
                    </td>
                    <td className="border-b border-border px-3 py-3">
                      <Badge tone={pb.tone}>{pb.label}</Badge>
                      {c.paidWhileAdminSuspended ? <Badge tone="warn" className="ml-1.5" data-testid="refund-badge">{t('a_refund_badge')}</Badge> : null}
                    </td>
                    <td className="border-b border-border px-3 py-3"><Badge tone={ib.tone}>{ib.label}</Badge></td>
                    <td className="border-b border-border px-3 py-3 text-right tabular-nums">{c.mrrMinorEur === null ? '—' : formatMoney(c.mrrMinorEur, 'EUR', lang)}</td>
                    <td className="border-b border-border px-3 py-3 text-right">
                      <Button
                        size="sm"
                        variant={susp ? 'primary' : 'outlineDanger'}
                        disabled={busyId === c.id}
                        onClick={() => void toggle(c)}
                        aria-label={`${susp ? t('a_resume') : t('a_suspend')}: ${c.email}${c.subdomain ? ` (${c.subdomain})` : ''}`}
                        data-testid={`adm-${c.subdomain}`}
                      >
                        {susp ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}
                        {susp ? t('a_resume') : t('a_suspend')}
                      </Button>
                    </td>
                  </tr>
                );
              })}
              {customers.data && customers.data.length === 0 ? (
                <tr><td colSpan={6} className="px-3 py-8 text-center text-muted">{t('a_none')}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="mt-5">
        <CardTitle><span className="inline-flex items-center gap-2"><Zap aria-hidden="true" className="h-5 w-5" />{t('a_events')}</span></CardTitle>
        {events.data && events.data.length ? (
          <ul className="m-0 grid list-none gap-2 p-0 text-[0.92rem]">
            {events.data.map((e) => {
              const a = agoParts(e.occurredAt);
              return (
                <li key={e.id} className="flex flex-wrap items-baseline gap-2.5">
                  <code className="rounded-md bg-surface2 px-1.5 py-px font-mono [overflow-wrap:anywhere]">{e.type.slice(0, EVENT_LABEL_MAX)}</code>
                  <span className="text-muted">{e.subject} · {t(a.key, { n: a.n })}</span>
                </li>
              );
            })}
          </ul>
        ) : events.status === 'loading' ? <Skeleton className="h-20" /> : <p className="m-0 text-muted">{t('a_events_none')}</p>}
      </Card>
    </Page>
  );
}
