import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminCustomerDto } from '@/api/types';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { fill } from '@/features/account/live/text';
import { agoText, btnGhost, card, money, mb, PageTitle, pct, Pill, STATUS_TONE, statusOf, useConsole, type ClientStatus } from './shared';

/* Klienci – filters with counts, the client table (email, people, plan, status, resources, activity, MRR); a row opens the drawer */

type Filter = 'all' | ClientStatus | 'refund';
const FILTERS: Filter[] = ['all', 'active', 'trial', 'failed', 'unpaid', 'granted', 'suspended', 'refund'];

export function initialsOf(email: string): string {
  const name = email.split('@')[0] ?? '';
  const parts = name.split(/[._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '')).toUpperCase();
}

function csv(rows: AdminCustomerDto[], status: (c: AdminCustomerDto) => string): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return ['email,subdomain,plan,status,billing', ...rows.map((c) => [c.email, c.subdomain, c.plan, status(c), c.billingMode ?? ''].map(esc).join(','))].join('\n');
}

export function Clients() {
  const { t } = useTranslation();
  const { T, lang, customers, instances, grants, activity, openClient } = useConsole();
  const [filter, setFilter] = useState<Filter>('all');
  const [now] = useState(() => Date.now());
  const all = customers.data ?? [];
  const match = (c: AdminCustomerDto, f: Filter) => (f === 'all' ? true : f === 'refund' ? c.paidWhileAdminSuspended : statusOf(c, grants.data) === f);
  const rows = all.filter((c) => match(c, filter));
  const items = instances.data?.items ?? [];
  const usage = (c: AdminCustomerDto) => {
    const own = items.filter((i) => i.subscriptionId === c.id || i.subdomain === c.subdomain);
    const m = own.filter((i) => i.metrics);
    return { n: Math.max(1, own.length), cpu: m.length ? m.reduce((a, i) => a + i.metrics!.cpuPct, 0) : null, disk: m.length ? m.reduce((a, i) => a + i.metrics!.diskMb, 0) : null, hosts: own.map((i) => i.subdomain) };
  };
  const maxCpu = Math.max(1, ...all.map((c) => usage(c).cpu ?? 0));

  function exportCsv() {
    const blob = new Blob([csv(rows, (c) => statusOf(c, grants.data))], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'glucarehub-clients.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <>
      <PageTitle title={T.clientsH} sub={T.clientsP}>
        <button type="button" onClick={exportCsv} className={cn(btnGhost, 'h-[38px] rounded-[10px] px-3.5')} disabled={!rows.length}>{T.exportCsv}</button>
      </PageTitle>
      <section className={cn(card, 'overflow-hidden')}>
        <div role="group" aria-label={t('filter')} className="flex flex-wrap gap-1.5 border-b border-border px-4 py-3.5">
          {FILTERS.map((f) => {
            const on = f === filter;
            const label = f === 'refund' ? t('a_refund_filter') : f === 'all' ? T.filters.all : T.filters[f];
            return (
              <button key={f} type="button" aria-pressed={on} onClick={() => setFilter(f)} className={cn('flex h-8 items-center gap-[7px] rounded-full border px-3 text-[0.8rem] font-semibold', on ? 'border-foreground bg-foreground text-surface' : 'border-border bg-surface text-muted hover:text-foreground')}>
                {label}
                <span aria-hidden="true" className="text-[0.69rem] font-bold tabular-nums opacity-70">{all.filter((c) => match(c, f)).length}</span>
              </button>
            );
          })}
        </div>
        <p className="sr-only" role="status" aria-live="polite" data-testid="admin-count">{customers.data ? t('a_results', { n: rows.length }) : ''}</p>
        {customers.status === 'error' ? <div className="p-4"><ProblemAlert problem={customers.error} onRetry={customers.reload} className="mb-0!" /></div> : null}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] border-collapse text-[0.875rem]" data-testid="customers">
            <caption className="sr-only">{T.clientsH}</caption>
            <thead>
              <tr className="bg-surface2/50 text-left text-[0.69rem] font-bold uppercase tracking-[0.07em] text-muted">
                <th scope="col" className="border-b border-border px-[18px] py-2.5">{T.col.client}</th>
                <th scope="col" className="border-b border-border px-2 py-2.5">{T.col.people}</th>
                <th scope="col" className="border-b border-border px-2 py-2.5">{T.col.plan}</th>
                <th scope="col" className="border-b border-border px-2 py-2.5">{T.col.status}</th>
                <th scope="col" className="border-b border-border px-2 py-2.5">{T.col.res}</th>
                <th scope="col" className="border-b border-border px-2 py-2.5">{T.col.activity}</th>
                <th scope="col" className="border-b border-border px-[18px] py-2.5 text-right">{T.col.mrr}</th>
              </tr>
            </thead>
            <tbody>
              {!customers.data && customers.status === 'loading' ? (
                <tr><td colSpan={7} className="p-4"><Skeleton className="h-40 w-full" /></td></tr>
              ) : null}
              {rows.map((c) => {
                const st = statusOf(c, grants.data);
                const u = usage(c);
                const a = activity.data?.perSubscription[c.id];
                const fresh = a?.lastSeenAt ? now - Date.parse(a.lastSeenAt) < 3_600_000 : false;
                const grant = grants.data?.find((g) => g.subscriptionId === c.id);
                const refundSum = c.unrefundedPayments.reduce((s, p) => s + p.amountMinor, 0);
                return (
                  <tr key={c.id} data-customer={c.subdomain} className="cursor-pointer border-b border-border hover:bg-surface2/50" onClick={() => openClient(c.id)}>
                    <td className="px-[18px] py-[13px]">
                      <div className="flex min-w-0 items-center gap-3">
                        <span aria-hidden="true" className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-surface2 text-[0.75rem] font-extrabold text-muted">{initialsOf(c.email)}</span>
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <button type="button" onClick={(e) => { e.stopPropagation(); openClient(c.id); }} className="truncate text-left text-[0.875rem] font-bold hover:underline" data-testid={`client-${c.subdomain}`}>{c.email}</button>
                          <span className="font-mono text-[0.69rem] text-muted">{u.hosts[0] ?? c.subdomain}{u.hosts.length > 1 ? ` +${u.hosts.length - 1}` : ''}</span>
                        </span>
                      </div>
                    </td>
                    <td className="px-2 py-[13px] font-bold tabular-nums">{u.n}</td>
                    <td className="px-2 py-[13px] text-[0.8rem] font-semibold">{grant ? T.plans[grant.plan] : T.plans[c.plan === 'trial' ? 'trial' : 'standard']}</td>
                    <td className="px-2 py-[13px]">
                      <div className="flex flex-col items-start gap-1">
                        <Pill className={STATUS_TONE[st]}>{st === 'suspended' && c.suspendedByAdmin ? T.status.suspendedAdmin : T.status[st]}</Pill>
                        {c.paidWhileAdminSuspended ? (
                          <span className="text-[0.69rem] font-bold text-[#9A5B10]">
                            <span data-testid="refund-badge">{t('a_refund_badge')}</span>
                            {refundSum ? <span aria-hidden="true"> · {money(refundSum, c.unrefundedPayments[0]!.currency, lang)}</span> : null}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-2 py-[13px]">
                      {u.cpu !== null ? (
                        <div className="flex min-w-[140px] flex-col gap-1">
                          <div className="flex justify-between gap-2 text-[0.75rem]"><span className="text-muted">{T.cpu} <b className="tabular-nums text-foreground">{pct(st === 'suspended' ? 0 : u.cpu, lang)}</b></span><span className="text-muted">{T.disk} <b className="tabular-nums text-foreground">{mb(u.disk ?? 0, lang)}</b></span></div>
                          <div aria-hidden="true" className="h-[5px] overflow-hidden rounded-[3px] bg-surface2"><div className="h-full bg-primary" style={{ width: `${((st === 'suspended' ? 0 : u.cpu) / maxCpu) * 100}%` }} /></div>
                        </div>
                      ) : <span className="text-muted">—</span>}
                    </td>
                    <td className="px-2 py-[13px]">
                      {a ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="flex items-center gap-1.5 text-[0.8rem] font-semibold"><span aria-hidden="true" className={cn('h-[7px] w-[7px] rounded-full', fresh ? 'bg-[#16A36E]' : 'bg-[#C9C3B6]')} />{agoText(a.lastSeenAt, now, T)}</span>
                          <span className="text-[0.75rem] text-muted">{fill(T.logins7, { n: a.logins7d })}</span>
                        </div>
                      ) : <span className="text-muted">—</span>}
                    </td>
                    <td className="px-[18px] py-[13px] text-right font-bold tabular-nums">{grant ? money(0, 'PLN', lang) : c.mrrMinorEur === null ? '—' : money(c.mrrMinorEur, 'EUR', lang)}</td>
                  </tr>
                );
              })}
              {customers.data && !rows.length ? <tr><td colSpan={7} className="px-4 py-10 text-center text-muted">{T.noClients}</td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
