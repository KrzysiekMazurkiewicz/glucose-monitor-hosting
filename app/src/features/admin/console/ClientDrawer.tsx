import { Mail, Pause, Play, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminClientDto, AdminCustomerDto, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useAsync } from '@/lib/async';
import { countryName } from '@/lib/countries';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { fill } from '@/features/account/live/text';
import { initialsOf } from './Clients';
import { DeleteAccountDialog } from './DeleteAccountDialog';
import { useFocusReturn } from './dialogParts';
import { STATE_DOT } from './Resources';
import { agoText, btnGhost, mb, money, mono, Pill, plural, Problem, Section, STATUS_TONE, statusOf, useConsole } from './shared';
import { SuspendDialog } from './SuspendDialog';

/* the client drawer: facts, people and instances, logins 14 days, payments, the admin note and the account actions */

export function ClientDrawer({ subscriptionId, onClose }: { subscriptionId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { T, lang, grants, activity, epoch, openGrant, reloadAll } = useConsole();
  const api = useApi();
  const { toast } = useLive();
  // the row of this person, asked for by id: the list of the Clients screen is one page of a search, and the drawer opens from anywhere (?client= in the address)
  const row = useAsync<AdminCustomerDto | null>((signal) => api.listAdminCustomerPage({ subscriptionId, status: 'all', limit: 1 }, { signal }).then((p) => p.items[0] ?? null), [api, subscriptionId, epoch]);
  const c = row.data ?? undefined;
  const detail = useAsync<AdminClientDto>((signal) => api.getAdminClient(subscriptionId, { signal }), [api, subscriptionId]);
  const [note, setNote] = useState<{ sub: string; v: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const noteV = note?.sub === subscriptionId ? note.v : (detail.data?.note ?? '');
  const a = activity.data?.perSubscription[subscriptionId];
  const grant = grants.data?.find((g) => g.subscriptionId === subscriptionId);
  const [now] = useState(() => Date.now());
  // the confirmation dialogs, each for the subscription it was opened on; each reads what it will do from the server when it opens
  const [del, setDel] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ sub: string; mode: 'suspend' | 'resume' } | null>(null);
  const focus = useFocusReturn();

  async function act(fn: () => Promise<unknown>, msg: string) {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      toast(msg);
      reloadAll();
      detail.reload();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  /** POST /v1/admin/subscriptions/{id}/retry-provisioning: a set-up that failed (after a payment) starts again; reloads also when the server refuses (somebody was first) */
  async function retryProvisioning() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.retryAdminProvisioning(subscriptionId);
      toast(T.retryProvDone);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
      reloadAll();
      detail.reload();
    }
  }

  const title = c?.email ?? subscriptionId;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        title={<span className="flex min-w-0 items-center gap-3"><span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-surface2 text-[0.875rem] font-extrabold text-muted">{initialsOf(title)}</span><span className="min-w-0 truncate text-[1.15rem]">{title}</span></span>}
        data-testid="admin-client"
        className="bottom-0 left-auto right-0 top-0 h-dvh max-h-dvh w-full max-w-[560px] translate-x-0 translate-y-0 content-start gap-5 rounded-none sm:rounded-l-xl"
      >
        {!c ? (row.status === 'error' ? <Problem problem={row.error} onRetry={row.reload} T={T} /> : row.status === 'loading' ? <Skeleton className="h-32 w-full" /> : <p className="m-0 text-muted">{T.noClients}</p>) : (() => {
          const st = statusOf(c, grants.data);
          const susp = c.accountStatus === 'suspended';
          const refundSum = c.unrefundedPayments.reduce((s, p) => s + p.amountMinor, 0);
          const d = detail.data;
          const disk = d?.people.reduce((s, p) => s + (p.metrics?.diskMb ?? 0), 0) ?? 0;
          // the country the owner declared (read-only here: support changes it with PUT /v1/admin/clients/{id}/country) and the data regions of the people
          const country = d?.country ?? c.country;
          const regions = [...new Set((d?.people ?? []).map((p) => p.region).filter((r): r is string => !!r))];
          const facts: [string, string][] = [
            [T.facts.plan, grant ? T.plans[grant.plan] : T.plans[c.plan === 'trial' ? 'trial' : 'standard']],
            [T.facts.mrr, grant ? money(0, 'PLN', lang) : c.mrrMinorEur === null ? '—' : money(c.mrrMinorEur, 'EUR', lang)],
            [T.facts.since, d ? formatDate(d.createdAt, lang) : '—'],
            [T.facts.last, agoText(a?.lastSeenAt ?? null, now, T)],
            [T.facts.mode, c.billingMode ? T.mode[c.billingMode as keyof typeof T.mode] ?? c.billingMode : '—'],
            [T.facts.disk, d && disk ? mb(disk, lang) : '—'],
            [T.factCountry, country ? `${countryName(country, lang)} (${country})` : '—'],
            [T.factRegion, regions.length ? regions.join(', ') : (c.region ?? '—')],
          ];
          const logins = a?.logins14 ?? [];
          const maxL = Math.max(1, ...logins);
          return (
            <>
              <div className="-mt-2 flex flex-wrap items-center gap-2">
                <span className={cn('text-[0.8rem] text-muted', mono)}>{c.subdomain}</span>
                <Pill className={STATUS_TONE[st]}>{st === 'suspended' && c.suspendedByAdmin ? T.status.suspendedAdmin : T.status[st]}</Pill>
              </div>
              {grant ? (
                <p className="m-0 rounded-xl bg-[#EEEAF6] px-4 py-3 text-[0.8rem] text-[#3F3266]">
                  <b>{T.grantActive}</b> {fill(grant.until ? T.grantLine : T.grantLineForever, { plan: T.plans[grant.plan], people: plural(T.people, grant.people, lang), reason: T.reasons[grant.reason], until: grant.until ? formatDate(grant.until, lang) : '' })}
                </p>
              ) : null}
              {c.provisioningFailed ? (
                <p className="m-0 rounded-xl border border-[#EBC3C3] bg-[#FDF1F1] px-4 py-3 text-[0.8rem] text-[#8A2020] dark:border-[#6b2f2f] dark:bg-[#2a1717] dark:text-[#FF8A7A]" data-testid="adm-prov-failed">
                  <b>{T.status.provisionFailed}.</b> {T.provFailedP}
                </p>
              ) : null}
              {c.paidWhileAdminSuspended ? (
                <p className="m-0 rounded-xl border border-[#EBD3A6] bg-[#FDF8EE] px-4 py-3 text-[0.8rem] text-[#7A4A0C] dark:border-[#6b5428] dark:bg-[#2a2416] dark:text-[#F0C987]">
                  <b>{t('a_refund_badge')}</b>{refundSum ? ` · ${money(refundSum, c.unrefundedPayments[0]!.currency, lang)}` : ''} — {t('a_refund_p')}
                </p>
              ) : null}
              <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
                {facts.map(([k, v]) => <div key={k} className="flex flex-col gap-0.5"><dt className="text-[0.69rem] font-semibold text-muted">{k}</dt><dd className="m-0 text-[0.875rem] font-bold">{v}</dd></div>)}
              </dl>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => openGrant(c.id)} className={cn(btnGhost, 'border-[#C9BEE3] text-[#5B4A8A] dark:text-[#C9BEE3]')}>{T.grant}</button>
                {c.provisioningFailed ? (
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => void retryProvisioning()} data-testid="adm-retry-provisioning">
                    <RotateCw aria-hidden="true" className="h-4 w-4" />
                    {T.retryProv}
                  </Button>
                ) : null}
                <a href={`mailto:${c.email}`} className={cn(btnGhost, 'inline-flex items-center gap-1.5 text-foreground no-underline')}><Mail aria-hidden="true" className="h-4 w-4" />{T.sendMail}</a>
                <Button
                  size="sm"
                  variant={susp ? 'primary' : 'outlineDanger'}
                  disabled={busy}
                  onClick={(ev) => { focus.remember(ev.currentTarget); setConfirm({ sub: c.id, mode: susp ? 'resume' : 'suspend' }); }}
                  aria-label={`${susp ? t('a_resume') : t('a_suspend')}: ${c.email}${c.subdomain ? ` (${c.subdomain})` : ''}`}
                  data-testid={`adm-${c.subdomain}`}
                >
                  {susp ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}
                  {susp ? t('a_resume') : t('a_suspend')}
                </Button>
                <Button size="sm" variant="outlineDanger" disabled={busy} onClick={(ev) => { focus.remember(ev.currentTarget); setDel(c.id); }} data-testid="adm-delete-account">
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                  {T.del.btn}
                </Button>
              </div>
              {del === c.id ? <DeleteAccountDialog key={c.id} subscriptionId={c.id} email={c.email} onClose={() => { setDel(null); focus.restore(); }} onDone={() => { setDel(null); onClose(); }} /> : null}
              {confirm?.sub === c.id ? <SuspendDialog key={`${c.id}:${confirm.mode}`} mode={confirm.mode} c={c} onClose={() => { setConfirm(null); focus.restore(); }} onDone={() => { setConfirm(null); reloadAll(); detail.reload(); focus.restore(); }} /> : null}
              {problem ? <ProblemAlert problem={problem} title={t('a_action_failed')} className="mb-0!" /> : null}
              <section aria-labelledby="adm-c-people" className="flex flex-col gap-2">
                <h3 id="adm-c-people" className="m-0 text-[0.875rem] font-extrabold">{T.peopleH}</h3>
                <Section a={detail} T={T} h="h-16">
                  {(dd) => (
                    <ul className="m-0 list-none rounded-xl border border-border p-0">
                      {dd.people.map((p) => {
                        const live = p.state === 'running' ? 'running' : p.state === 'failed' ? 'failed' : p.state === 'provisioning' || p.state === 'pending' ? 'provisioning' : 'stopped';
                        return (
                          <li key={p.instanceId} className="flex flex-wrap items-center gap-3 border-b border-border px-3.5 py-2.5 text-[0.8rem] last:border-b-0">
                            <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: STATE_DOT[live] }} />
                            <span className="flex min-w-0 flex-1 flex-col"><b>{p.name}</b><span className={cn('truncate text-[0.69rem] text-muted', mono)}>{p.subdomain}{p.node ? ` · ${p.node}` : ''}{p.region ? ` · ${p.region}` : ''}</span></span>
                            {p.metrics ? <span className="text-[0.75rem] text-muted tabular-nums">CPU {p.metrics.cpuPct}% · {T.ram} {mb(p.metrics.ramMb, lang)} · {T.uptime} {p.metrics.uptimePct}%</span> : <span className="text-[0.75rem] text-muted">{T.state[live]}</span>}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Section>
              </section>
              {a ? (
                <section aria-labelledby="adm-c-logins" className="flex flex-col gap-2">
                  <div className="flex items-baseline justify-between gap-3"><h3 id="adm-c-logins" className="m-0 text-[0.875rem] font-extrabold">{T.loginsH}</h3><span className="text-[0.75rem] text-muted">{fill(T.loginsWeek, { n: a.logins7d })}</span></div>
                  <div aria-hidden="true" className="flex h-12 items-end gap-1">{logins.map((n, i) => <div key={i} className={cn('flex-1 rounded-t-[3px]', n ? 'bg-primary' : 'bg-surface2')} style={{ height: `${Math.max(8, (n / maxL) * 100)}%` }} />)}</div>
                </section>
              ) : null}
              <section aria-labelledby="adm-c-pays" className="flex flex-col gap-2">
                <h3 id="adm-c-pays" className="m-0 text-[0.875rem] font-extrabold">{T.paymentsH}</h3>
                <Section a={detail} T={T} h="h-16">
                  {(dd) => !dd.payments.length ? <p className="m-0 text-[0.8rem] text-muted">{T.noPays}</p> : (
                    <ul className="m-0 list-none p-0">
                      {dd.payments.map((p, i) => (
                        <li key={i} className="flex items-center justify-between gap-3 border-b border-border py-2 text-[0.8rem] last:border-b-0">
                          <span className="text-muted">{formatDate(p.at, lang)}</span>
                          <span className="ml-auto text-[0.75rem] text-muted">{T.payStatus[p.status]}</span>
                          <b className="w-[90px] text-right tabular-nums">{money(p.amountMinor, p.currency, lang)}</b>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
              </section>
              <div className="flex flex-col gap-2">
                <label htmlFor="adm-c-note-in" className="text-[0.875rem] font-extrabold">{T.noteH}</label>
                <textarea id="adm-c-note-in" rows={3} maxLength={2000} value={noteV} placeholder={T.notePh} onChange={(e) => setNote({ sub: subscriptionId, v: e.target.value })} className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-[0.875rem]" />
                <button type="button" disabled={busy || noteV === (detail.data?.note ?? '') || detail.status !== 'success'} onClick={() => void act(() => api.setAdminNote(subscriptionId, noteV.trim()), T.noteSaved)} className={cn(btnGhost, 'self-start')}>{T.noteSave}</button>
              </div>
            </>
          );
        })()}
      </DialogContent>
    </Dialog>
  );
}
