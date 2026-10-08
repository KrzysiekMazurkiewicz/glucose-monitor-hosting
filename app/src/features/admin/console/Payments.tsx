import { RotateCcw } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminPaymentDto, AdminRevenueDto, AdminWebhookDto, ProblemDetails, UnrefundedPaymentDto } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAsync } from '@/lib/async';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ConfirmDialog } from '@/features/dashboard/dialogs';
import { fill } from '@/features/account/live/text';
import { btnGhost, card, Kpi, money, mono, PageTitle, Pill, Section, useConsole } from './shared';
import { useFocusReturn } from './dialogParts';
import { WebhookApproveDialog } from './WebhookApproveDialog';

/* Płatności – revenue KPIs, MRR 6 months, refunds to do (mark refunded), recent payments and the billing webhooks */

const PAY_TONE: Record<AdminPaymentDto['status'], string> = {
  paid: 'bg-[#E4F4EC] text-[#0B7A52]',
  failed: 'bg-[#FBE4E4] text-[#B42A2A]',
  refunded: 'bg-[#ECE8DF] text-[#4A5654]',
  pending: 'bg-[#E3ECF8] text-[#2A5DA8]',
};
const WH_TONE: Record<string, string> = {
  processed: 'bg-[#E4F4EC] text-[#0B7A52]',
  received: 'bg-[#E3ECF8] text-[#2A5DA8]',
  failed: 'bg-[#FBE4E4] text-[#B42A2A]',
  manual_review: 'bg-[#FBF0DE] text-[#9A5B10]',
};

interface RefundTarget {
  payment: UnrefundedPaymentDto;
  email: string;
}

export function Payments() {
  const { T, lang } = useConsole();
  const api = useApi();
  const revenue = useAsync<AdminRevenueDto>((signal) => api.getAdminRevenue({ signal }), [api]);
  const payments = useAsync<AdminPaymentDto[]>((signal) => api.listAdminPayments({ signal }), [api]);
  const refundCount = useRefundCount();
  const r = revenue.data;
  const dt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  return (
    <>
      <PageTitle title={T.paymentsPageH} sub={T.paymentsPageP} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3" data-testid="admin-pay-kpis">
        <Kpi label={T.pk.mrr} value={r ? money(r.mrrMinor, r.currency, lang) : '—'} sub={r?.mrrDeltaPct != null ? fill(T.pk.mrrSub, { v: `${r.mrrDeltaPct > 0 ? '+' : ''}${r.mrrDeltaPct}%` }) : undefined} subClass={r?.mrrDeltaPct != null && r.mrrDeltaPct < 0 ? 'text-[#B42A2A]' : 'text-[#0B7A52]'} />
        <Kpi label={T.pk.paid} value={r ? money(r.paid30dMinor, r.currency, lang) : '—'} sub={r ? fill(T.pk.paidSub, { n: r.paid30dCount }) : undefined} />
        <Kpi label={T.pk.failed} value={r ? String(r.failed30d) : '—'} sub={r ? fill(T.pk.failedSub, { n: r.failedOpen }) : undefined} subClass={r?.failedOpen ? 'text-[#B42A2A]' : undefined} />
        <Kpi label={T.pk.refund} value={String(refundCount ?? '—')} sub={refundCount != null ? fill(T.pk.refundSub, { n: refundCount }) : undefined} subClass={refundCount ? 'text-[#9A5B10]' : undefined} />
      </div>
      {revenue.status === 'error' ? <Section a={revenue} T={T}>{() => null}</Section> : null}
      <div className="flex flex-wrap gap-4">
        <section className={cn(card, 'flex-[1_1_380px] gap-3 px-[22px] py-5')} aria-labelledby="adm-mrr6-h">
          <h2 id="adm-mrr6-h" className="m-0 text-[1rem] font-extrabold">{T.mrr6}</h2>
          <Section a={revenue} T={T} h="h-40">
            {(rv) => {
              const max = Math.max(1, ...rv.mrr6.map((m) => m.minor));
              const mf = new Intl.DateTimeFormat(lang, { month: 'short' });
              return (
                <div role="img" aria-label={`${T.mrr6Alt}: ${rv.mrr6.map((m) => `${mf.format(new Date(`${m.month}-01T12:00:00Z`))} ${money(m.minor, rv.currency, lang)}`).join(', ')}`} className="flex h-[170px] min-w-0 items-end gap-1.5 pt-2 sm:gap-3">
                  {rv.mrr6.map((m, i) => (
                    <div key={m.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5">
                      <span className="hidden text-[0.69rem] font-bold tabular-nums text-muted sm:block">{money(m.minor, rv.currency, lang)}</span>
                      <div className={cn('w-full max-w-[56px] rounded-t-md', 'bg-primary', i === rv.mrr6.length - 1 ? '' : 'opacity-40')} style={{ height: `${Math.max(3, (m.minor / max) * 120)}px` }} />
                      <span className="text-[0.69rem] text-muted">{mf.format(new Date(`${m.month}-01T12:00:00Z`))}</span>
                    </div>
                  ))}
                </div>
              );
            }}
          </Section>
        </section>
        <Refunds />
      </div>
      <section className={cn(card, 'overflow-hidden')} aria-labelledby="adm-pays-h">
        <h2 id="adm-pays-h" className="m-0 px-[22px] py-4 text-[1rem] font-extrabold">{T.recentPays}</h2>
        <div className="border-t border-border">
          <Section a={payments} T={T}>
            {(ps) => (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-[0.8rem]" data-testid="admin-payments">
                  <tbody>
                    {ps.map((p) => (
                      <tr key={p.id} className="border-b border-border last:border-b-0">
                        <td className="whitespace-nowrap px-[22px] py-3 text-muted tabular-nums">{dt.format(new Date(p.at))}</td>
                        <td className="px-2 py-3"><b className="block">{p.email}</b><span className="text-[0.75rem] text-muted">{p.description}</span></td>
                        <td className="px-2 py-3"><Pill className={PAY_TONE[p.status]}>{T.payStatus[p.status]}</Pill></td>
                        <td className="px-[22px] py-3 text-right font-bold tabular-nums">{money(p.amountMinor, p.currency, lang)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </div>
      </section>
      <Webhooks />
    </>
  );
}

/** the number of payments still to refund (shared with the KPI) */
function useRefundCount(): number | null {
  const { refunds } = useConsole();
  return refunds.data ? refunds.data.reduce((a, c) => a + c.unrefundedPayments.length, 0) : null;
}

/** payments received while the account was suspended by an admin and not yet refunded (GET /v1/admin/accounts?status=refund) */
function Refunds() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const api = useApi();
  const { toast } = useLive();
  const { refunds, stats } = useConsole();
  const [refund, setRefund] = useState<RefundTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ProblemDetails | null>(null);
  // payments marked in this session: hidden at once, so the stale row (until refunds.reload lands) cannot be marked again
  const [markedIds, setMarkedIds] = useState<ReadonlySet<string>>(() => new Set());
  // the dialog is opened from code (no Radix trigger), so focus goes back to the button that opened it explicitly
  const opener = useRef<HTMLElement | null>(null);
  const amount = (p: UnrefundedPaymentDto) => money(p.amountMinor, p.currency, lang);
  const close = () => {
    setRefund(null);
    const el = opener.current;
    opener.current = null;
    window.setTimeout(() => el?.isConnected && el.focus(), 0);
  };

  async function markRefunded() {
    if (!refund) return;
    setBusy(true);
    setError(null);
    try {
      // the 2FA requirement = the admin session (login with TOTP); the backend has no extra step-up for this action
      const res = await api.markPaymentRefunded(refund.payment.id);
      const id = refund.payment.id;
      setMarkedIds((s) => new Set(s).add(id));
      toast(res.alreadyMarked ? t('a_refund_already') : t('a_refund_done', { amount: amount(refund.payment), email: refund.email }));
      close();
      stats.reload();
      refunds.reload();
    } catch (e) {
      const p = toProblem(e);
      if (p.code === 'payment_not_found' || p.code === 'payment_not_received_on_admin_suspended') {
        // the list is stale: show the reason in the dialog and refresh the list behind it
        stats.reload();
        refunds.reload();
      }
      setError(p);
    } finally {
      setBusy(false);
    }
  }

  const rows = (refunds.data ?? []).flatMap((c) => c.unrefundedPayments.filter((payment) => !markedIds.has(payment.id)).map((payment) => ({ payment, email: c.email, subdomain: c.subdomain })));
  return (
    <section className={cn(card, 'flex-[1_1_380px] gap-3 px-[22px] py-5')} data-testid="refunds" aria-labelledby="adm-refund-h">
      <h2 id="adm-refund-h" className="m-0 flex flex-wrap items-center gap-2 text-[1rem] font-extrabold">
        <RotateCcw aria-hidden="true" className="h-[18px] w-[18px]" />{t('a_refund_h')}
        {rows.length ? <Badge tone="warn">{t('a_refund_total', { n: rows.length })}</Badge> : null}
      </h2>
      <p className="m-0 text-[0.8rem] text-muted">{t('a_refund_p')}</p>
      {refunds.status === 'error' ? <ProblemAlert problem={refunds.error} onRetry={refunds.reload} className="mb-0!" /> : null}
      {refunds.data && rows.length === 0 ? <p className="m-0 text-[0.875rem] text-muted" data-testid="refunds-none">{t('a_refund_none')}</p> : null}
      {rows.length ? (
        <ul className="m-0 grid list-none gap-2 p-0">
          {rows.map((r) => (
            <li key={r.payment.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#EBD3A6] bg-[#FDF8EE] px-3 py-2.5 dark:border-[#6b5428] dark:bg-[#2a2416]" data-payment={r.payment.id}>
              <span className="min-w-0">
                <b className="tabular-nums" data-testid="refund-amount">{amount(r.payment)}</b>{' '}
                <span className="text-muted">{r.payment.currency}</span>
                <span className="block text-[0.8rem] text-muted wrap-anywhere">{r.email} · {t('a_refund_received', { date: formatDate(r.payment.receivedAt, lang) })}</span>
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={(ev) => { opener.current = ev.currentTarget; setError(null); setRefund({ payment: r.payment, email: r.email }); }}
                aria-label={t('a_refund_mark_aria', { amount: amount(r.payment), email: r.email })}
                data-testid={`refund-${r.subdomain}`}
              >
                {t('a_refund_mark')}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <ConfirmDialog
        open={!!refund}
        onOpenChange={(o) => { if (!o && !busy) close(); }}
        title={t('a_refund_confirm_h')}
        body={refund ? <p className="m-0">{t('a_refund_confirm_p', { amount: amount(refund.payment), email: refund.email })}</p> : null}
        confirmLabel={t('a_refund_confirm_btn')}
        busy={busy}
        error={error}
        onConfirm={() => void markRefunded()}
        testId="refund-dialog"
      />
    </section>
  );
}

/** GET /v1/admin/webhooks, with approve / reject for events in manual_review (POST /v1/admin/webhooks/{id}/resolve) */
function Webhooks() {
  const { T, lang } = useConsole();
  const api = useApi();
  const { toast } = useLive();
  const hooks = useAsync<AdminWebhookDto[]>((signal) => api.listAdminWebhooks({ signal }), [api]);
  const [busy, setBusy] = useState<number | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  // "Approve" opens a dialog with the customer, the amounts and a reason (AUD-179); "Reject" stays one click
  const [approving, setApproving] = useState<AdminWebhookDto | null>(null);
  const focus = useFocusReturn();
  const dt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  async function resolve(w: AdminWebhookDto, resolution: 'approve' | 'reject') {
    setBusy(w.id);
    setProblem(null);
    try {
      await api.resolveAdminWebhook(w.id, resolution, T.whReason);
      toast(T.whResolved);
      hooks.reload();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className={cn(card, 'overflow-hidden')} aria-labelledby="adm-wh-h" data-testid="admin-webhooks">
      <div className="flex flex-col gap-0.5 px-[22px] py-4"><h2 id="adm-wh-h" className="m-0 text-[1rem] font-extrabold">{T.webhooksH}</h2><span className="text-[0.75rem] text-muted">{T.webhooksP}</span></div>
      {problem ? <div className="px-[22px] pb-3"><ProblemAlert problem={problem} className="mb-0!" /></div> : null}
      <div className="border-t border-border">
        <Section a={hooks} T={T}>
          {(ws) => (
            <>
              {!ws.length ? <p className="m-0 p-8 text-center text-[0.875rem] text-muted">{T.noWebhooks}</p> : null}
              <ul className="m-0 list-none p-0">
                {ws.map((w) => (
                  <li key={w.id} className="flex flex-wrap items-center gap-3 border-b border-border px-[22px] py-3 text-[0.8rem] last:border-b-0">
                    <span className="w-[110px] shrink-0 tabular-nums text-muted">{dt.format(new Date(w.receivedAt))}</span>
                    <span className={cn('min-w-0 flex-[1_1_220px] truncate', mono)}>{w.type}</span>
                    <span className="flex-[1_1_160px] truncate text-muted" title={w.lastError ?? undefined}>{w.lastError ?? w.provider}</span>
                    <Pill className={WH_TONE[w.status] ?? 'bg-surface2 text-muted'}>{T.whStatus[w.status as keyof typeof T.whStatus] ?? w.status}</Pill>
                    {w.status === 'manual_review' ? (
                      <span className="flex gap-1.5">
                        <button type="button" disabled={busy === w.id} onClick={(ev) => { focus.remember(ev.currentTarget); setApproving(w); }} className={btnGhost}>{T.approve}</button>
                        <button type="button" disabled={busy === w.id} onClick={() => void resolve(w, 'reject')} className={cn(btnGhost, 'text-[#B42A2A] dark:text-[#FF8A7A]')}>{T.reject}</button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>
      </div>
      {approving ? <WebhookApproveDialog key={approving.id} event={approving} onClose={() => { setApproving(null); focus.restore(); }} onChanged={() => hooks.reload()} /> : null}
    </section>
  );
}
