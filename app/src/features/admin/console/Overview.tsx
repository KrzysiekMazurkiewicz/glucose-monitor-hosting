import { useState } from 'react';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import type { AdminRegionsDto, AdminRevenueDto, AdminServersDto } from '@/api/types';
import { ProblemAlert } from '@/components/ProblemAlert';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { fill } from '@/features/account/live/text';
import { backupAttention, type BackupAttentionItem } from './backupAlerts';
import { card, linePath, mono, money, PageTitle, pct, Pill, REGION_TONE, Kpi, Section, statusOf, useConsole, type Screen } from './shared';

/* Przegląd – KPIs, servers now, what needs attention, client activity, most CPU, beta seats */

/** `n` = how many cases the row stands for (a summary row counts the rest of a source); the counters add them up, a row without it is one case */
export interface AttentionItem { key: string; dot: string; t: string; d: string; act: string; go: () => void; n?: number }

/** the number of cases behind the rows (the counter in the top bar and the card of the overview) */
export const attentionCount = (items: AttentionItem[]): number => items.reduce((a, i) => a + (i.n ?? 1), 0);

/** where a summary row of a source of the server leads (the source's own screen; anything this console does not know yet goes to Payments) */
const SOURCE_SCREEN: Record<string, Screen> = { manualReview: 'payments', failedWebhooks: 'payments', failedProvisioning: 'clients', failedCancellations: 'logs', reconcileFailed: 'resources' };

/** the first rows of the list are shown; "Show the other" opens the rest (an incident can bring dozens of cases) */
const ATTENTION_ROWS = 8;

/**
 * the "needs attention" list: failed / unpaid payments, clients whose set-up failed, refunds, unhealthy instances, billing events that wait for a human, hot nodes,
 * and the alerts of the backup manifest (critical ones first of all, warnings last; a server without the backup panel, or one older than `alerts[]`, adds none).
 * The billing events are read by status (manual_review, failed), never cut out of the latest 50 (AUD-020). Whatever the server counts beyond the rows listed here
 * (a page that is not the whole queue, a client the loaded list does not hold, a source this console has no rows for, e.g. failed provider orders) is one summary
 * row per source, so a case that waits for a human does not disappear from the list.
 */
export function useAttention(servers: AdminServersDto | null | undefined): AttentionItem[] {
  const { T, lang, pastDue, failedSetup, refunds, instances, grants, backups, attention, openClient, go } = useConsole();
  const out: AttentionItem[] = [];
  /** rows listed per source of the server, to see what is left over */
  const listed: Record<string, number> = { manualReview: 0, failedWebhooks: 0, failedProvisioning: 0 };
  // the clients to chase (past_due) and those whose set-up failed after a payment: two lists of the server, every page (PR-20); a client once
  const chase = new Map([...(pastDue.data ?? []), ...(failedSetup.data ?? [])].map((c) => [c.id, c]));
  for (const c of chase.values()) {
    const st = statusOf(c, grants.data);
    if (st === 'failed') out.push({ key: `f${c.id}`, dot: '#B42A2A', t: T.att.failed, d: fill(T.att.failedD, { email: c.email }), act: T.open, go: () => openClient(c.id) });
    if (st === 'unpaid') out.push({ key: `u${c.id}`, dot: '#C77A12', t: T.att.unpaid, d: fill(T.att.unpaidD, { email: c.email }), act: T.open, go: () => openClient(c.id) });
    if (st === 'provisionFailed') {
      listed.failedProvisioning! += 1;
      out.push({ key: `pf${c.id}`, dot: '#B42A2A', t: T.att.provisionFailed, d: fill(T.att.provisionFailedD, { email: c.email }), act: T.open, go: () => openClient(c.id) });
    }
  }
  for (const c of refunds.data ?? []) {
    for (const p of c.unrefundedPayments) out.push({ key: `r${p.id}`, dot: '#C77A12', t: fill(T.att.refund, { amount: money(p.amountMinor, p.currency, lang) }), d: fill(T.att.refundD, { email: c.email }), act: T.nav.payments, go: () => go('payments') });
  }
  // the subscriptions whose set-up failed (complete list of the server; null until it is read)
  const failedSubs = failedSetup.data ? new Set(failedSetup.data.map((c) => c.id)) : null;
  for (const i of instances.data?.items ?? []) {
    if (i.status === 'running' && i.healthy === false) out.push({ key: `i${i.id}`, dot: '#B42A2A', t: T.att.down, d: fill(T.att.downD, { host: i.subdomain }), act: T.nav.resources, go: () => go('resources') });
    // an instance that was not created while its subscription is not a failed set-up (a failed set-up has its own row above)
    if (i.status === 'failed' && failedSubs && i.subscriptionId && !failedSubs.has(i.subscriptionId)) out.push({ key: `if${i.id}`, dot: '#B42A2A', t: T.att.instanceFailed, d: fill(T.att.instanceFailedD, { host: i.subdomain }), act: T.nav.resources, go: () => go('resources') });
  }
  const events = (page: typeof attention.review.data, failed: boolean, source: string) => {
    for (const w of page?.items ?? []) {
      listed[source]! += 1;
      out.push({ key: `w${w.id}`, dot: failed ? '#B42A2A' : '#C77A12', t: failed ? T.att.webhookFailed : T.att.webhook, d: fill(T.att.webhookD, { type: w.type, error: w.lastError ?? w.status }), act: T.nav.payments, go: () => go('payments') });
    }
  };
  events(attention.review.data, false, 'manualReview');
  events(attention.failed.data, true, 'failedWebhooks');
  // what the server counts beyond the rows above: the queues' totals first (they need no /attention), then the server's own counts, which win when larger
  const counted = new Map<string, number>([['manualReview', attention.review.data?.total ?? 0], ['failedWebhooks', attention.failed.data?.total ?? 0]]);
  for (const s of attention.counts.data?.sources ?? []) counted.set(s.key, Math.max(s.count, counted.get(s.key) ?? 0));
  for (const [key, count] of counted) {
    const rest = count - (listed[key] ?? 0);
    if (rest <= 0) continue;
    const src = T.att.source[key] ?? T.att.source.other!;
    const screen = SOURCE_SCREEN[key] ?? 'payments';
    out.push({ key: `s:${key}`, dot: key === 'manualReview' ? '#C77A12' : '#B42A2A', t: fill(src.t, { n: rest }), d: fill(src.d, { key, n: rest }), act: T.nav[screen], go: () => go(screen), n: rest });
  }
  for (const n of servers?.nodes ?? []) {
    if (n.status !== 'ok') out.push({ key: `n${n.name}`, dot: '#C77A12', t: fill(T.att.node, { node: n.name, pct: n.cpuPct }), d: T.att.nodeD, act: T.nav.resources, go: () => go('resources') });
  }
  const backupRows = backupAttention(backups.data?.alerts, T, lang);
  const toItem = (b: BackupAttentionItem): AttentionItem => ({
    key: b.key, dot: b.severity === 'critical' ? '#B42A2A' : '#C77A12', t: b.t, d: b.d, act: T.open, go: () => go(b.screen),
  });
  return [...backupRows.filter((b) => b.severity === 'critical').map(toItem), ...out, ...backupRows.filter((b) => b.severity !== 'critical').map(toItem)];
}

export function Overview() {
  const { T, lang, stats, instances, grants, activity, attention, openClient, go } = useConsole();
  const api = useApi();
  const servers = useAsync<AdminServersDto>((signal) => api.getAdminServers({ signal }), [api]);
  const regions = useAsync<AdminRegionsDto>((signal) => api.getAdminRegions({ signal }), [api]);
  const revenue = useAsync<AdminRevenueDto>((signal) => api.getAdminRevenue({ signal }), [api]);
  const att = useAttention(servers.data);
  const cases = attentionCount(att);
  const [allRows, setAllRows] = useState(false);
  // a read of the cases that failed is said aloud: the list may then miss a case that waits for a human
  const attError = [attention.review, attention.failed, attention.counts].find((a) => a.status === 'error');
  const counts = stats.data?.counts;
  const items = instances.data?.items ?? [];
  const cap = instances.data?.capacity;
  const nf = new Intl.NumberFormat(lang);
  // the tiles show the sums the server counted over all clients (accounts), not the length of a page of rows;
  // a client GlucareHub granted access to is not on trial any more (the server counts "granted" before "trial", like statusOf)
  const trial = counts?.trial ?? 0;
  const grantValue = (grants.data ?? []).reduce((a, g) => a + g.valueMinor, 0);
  const atRisk = revenue.data && counts ? counts.past_due : 0;
  const nodes = new Set(items.map((i) => i.hostId).filter(Boolean)).size || servers.data?.nodes.length || 1;
  const top = [...items].filter((i) => i.metrics).sort((a, b) => (b.metrics!.cpuPct - a.metrics!.cpuPct)).slice(0, 5);
  const maxTop = Math.max(1, ...top.map((i) => i.metrics!.cpuPct));

  return (
    <>
      <PageTitle title={T.overviewH} sub={T.overviewP} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3" data-testid="admin-kpis">
        <Kpi label={T.kpi.clients} value={counts ? String(counts.all) : '…'} sub={fill(T.kpi.clientsSub, { n: trial })} subClass="text-[#0B7A52]" onClick={() => go('clients')} />
        <Kpi label={T.kpi.people} value={instances.data ? String(instances.data.total) : '…'} sub={fill(T.kpi.peopleSub, { n: nodes })} onClick={() => go('resources')} />
        <Kpi label={T.kpi.mrr} value={revenue.data ? money(revenue.data.mrrMinor, revenue.data.currency, lang) : '—'} sub={revenue.data ? fill(T.kpi.mrrSub, { v: nf.format(atRisk) }) : T.kpi.mrrNone} subClass={revenue.data && atRisk ? 'text-[#B42A2A]' : undefined} onClick={() => go('payments')} />
        <Kpi label={T.kpi.trial} value={String(trial)} sub={T.kpi.trialSub} subClass="text-[#2A5DA8]" onClick={() => go('clients')} />
        <Kpi label={T.kpi.grants} value={grants.data ? String(grants.data.length) : '—'} sub={grants.data ? fill(T.kpi.grantsSub, { v: money(grantValue, 'PLN', lang) }) : T.kpi.mrrNone} subClass="text-[#5B4A8A]" onClick={() => go('grants')} />
        <Kpi label={T.kpi.attention} value={String(cases)} sub={T.kpi.attentionSub} subClass="text-[#9A5B10]" />
      </div>

      <div className="flex flex-wrap items-stretch gap-4">
        <section className={cn(card, 'flex-[2_1_520px] gap-[18px] p-[22px]')} aria-labelledby="adm-srv-h">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="adm-srv-h" className="m-0 text-[1rem] font-extrabold">{T.serversNow}</h2>
            <button type="button" onClick={() => go('resources')} className="text-[0.8rem] font-semibold text-primary hover:underline">{fill(T.serversLink, { nodes, n: instances.data?.total ?? items.length })}</button>
          </div>
          <Section a={servers} T={T} h="h-40">
            {(s) => {
              const ramUsed = s.nodes.reduce((a, n) => a + n.ramUsedGb, 0);
              const ramTotal = s.nodes.reduce((a, n) => a + n.ramTotalGb, 0);
              const diskUsed = s.nodes.reduce((a, n) => a + n.diskUsedGb, 0);
              const diskTotal = s.nodes.reduce((a, n) => a + n.diskTotalGb, 0);
              const cpu = Math.round(s.nodes.reduce((a, n) => a + n.cpuPct, 0) / Math.max(1, s.nodes.length));
              const gauges = [
                { k: 'cpu', label: T.gauge.cpu, v: cpu, d: s.nodes.map((n) => `${n.name} ${n.cpuPct}%`).join(' · ') },
                { k: 'ram', label: T.gauge.ram, v: Math.round((ramUsed / ramTotal) * 100), d: fill(T.ofGb, { v: nf.format(Math.round(ramUsed)), max: ramTotal }) },
                { k: 'disk', label: T.gauge.disk, v: Math.round((diskUsed / diskTotal) * 100), d: fill(T.ofGb, { v: diskUsed, max: diskTotal }) },
                { k: 'inst', label: T.gauge.inst, v: cap?.total ? Math.round((cap.taken / cap.total) * 100) : 0, d: cap ? fill(T.gaugeInst, { n: cap.taken, max: cap.total }) : '' },
              ];
              const { line, area } = linePath(s.cpu24h, 600, 120);
              return (
                <>
                  <div className="flex flex-wrap gap-6" data-testid="admin-gauges">
                    {gauges.map((g) => {
                      const c = g.v >= 85 ? '#B42A2A' : g.v >= 70 ? '#C77A12' : 'var(--primary)';
                      return (
                        <div key={g.k} className="flex flex-[1_1_150px] items-center gap-3">
                          <div aria-hidden="true" className="grid h-[62px] w-[62px] shrink-0 place-items-center rounded-full" style={{ background: `conic-gradient(${c} 0 ${g.v}%, var(--border) ${g.v}% 100%)` }}>
                            <div className="grid h-12 w-12 place-items-center rounded-full bg-surface text-[0.8rem] font-extrabold tabular-nums">{g.v}%</div>
                          </div>
                          <div className="flex min-w-0 flex-col gap-0.5"><span className="text-[0.875rem] font-bold">{g.label} <span className="sr-only">{g.v}%</span></span><span className="text-[0.75rem] text-muted">{g.d}</span></div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <div className="flex justify-between text-[0.75rem] text-muted"><span>{T.cpu24}</span><span>{T.cpuAvg}</span></div>
                    <svg viewBox="0 0 600 120" preserveAspectRatio="none" role="img" aria-label={T.cpuAlt} className="block h-[120px] w-full">
                      <defs><linearGradient id="adm-cpu" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--primary)" stopOpacity=".22" /><stop offset="1" stopColor="var(--primary)" stopOpacity="0" /></linearGradient></defs>
                      <line x1="0" y1="18" x2="600" y2="18" stroke="#F1C3C3" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />
                      <path d={area} fill="url(#adm-cpu)" />
                      <path d={line} fill="none" stroke="var(--primary)" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                    </svg>
                    <div aria-hidden="true" className="flex justify-between text-[0.69rem] text-muted">{T.ticks.map((t) => <span key={t}>{t}</span>)}</div>
                  </div>
                </>
              );
            }}
          </Section>
        </section>
        <section className={cn(card, 'flex-[1_1_320px]')} aria-labelledby="adm-att-h" data-testid="admin-attention">
          <div className="flex items-center justify-between px-5 pb-2.5 pt-5">
            <h2 id="adm-att-h" className="m-0 text-[1rem] font-extrabold">{T.attentionH}</h2>
            <span className="rounded-full bg-[#FBE4E4] px-[9px] py-0.5 text-[0.75rem] font-bold text-[#B42A2A]">{cases}</span>
          </div>
          {attError ? <div className="border-t border-border px-5 py-3" data-testid="admin-attention-error"><ProblemAlert problem={attError.error!} onRetry={attention.reload} title={T.att.error} className="mb-0!" /></div> : null}
          {!att.length && !attError ? <p className="m-0 border-t border-border px-5 py-4 text-[0.875rem] text-muted">{T.attentionNone}</p> : null}
          <ul className="m-0 list-none p-0">
            {att.slice(0, allRows ? att.length : ATTENTION_ROWS).map((a) => (
              <li key={a.key} className="flex items-center gap-3 border-t border-border px-5 py-3" data-testid="admin-attention-item" data-key={a.key}>
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: a.dot }} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="text-[0.875rem] font-bold">{a.t}</span><span className="truncate text-[0.75rem] text-muted">{a.d}</span></div>
                <button type="button" onClick={a.go} className="h-[30px] shrink-0 rounded-lg border border-border bg-surface px-2.5 text-[0.75rem] font-semibold hover:bg-surface2">{a.act}</button>
              </li>
            ))}
          </ul>
          {att.length > ATTENTION_ROWS ? (
            <button type="button" onClick={() => setAllRows((v) => !v)} aria-expanded={allRows} className="border-t border-border px-5 py-3 text-left text-[0.8rem] font-semibold text-primary hover:underline" data-testid="admin-attention-more">
              {allRows ? T.att.less : fill(T.att.more, { n: att.length - ATTENTION_ROWS })}
            </button>
          ) : null}
        </section>
      </div>

      <section className={cn(card, 'gap-4 p-[22px]')} aria-labelledby="adm-reg-card-h" data-testid="admin-regions">
        <div className="flex flex-col gap-0.5">
          <h2 id="adm-reg-card-h" className="m-0 text-[1rem] font-extrabold">{T.regionsH}</h2>
          <span className="text-[0.8rem] text-muted">{T.regionsP}</span>
        </div>
        <Section a={regions} T={T} h="h-24">
          {(r) => (!r.items.length ? <p className="m-0 text-[0.875rem] text-muted">{T.regionsNone}</p> : (
            <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-3 p-0">
              {r.items.map((x) => (
                <li key={x.key} className="flex min-w-0 flex-col gap-3 rounded-xl border border-border p-4" data-testid={`admin-region-${x.key}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 flex-col"><b className="text-[0.94rem]">{x.name}</b><span className={cn('text-[0.75rem] text-muted', mono)}>{x.key}</span></span>
                    <Pill className={REGION_TONE[x.status]}>{T.regionState[x.status]}</Pill>
                  </div>
                  <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2.5">
                    {[
                      [T.regionPeople, fill(T.regionPeopleV, { running: x.people.running, total: x.people.total })],
                      [T.regionClients, String(x.clients)],
                      [T.regionServers, fill(T.regionServersV, { active: x.servers.active, total: x.servers.total })],
                      [T.regionSeats, x.seats.total === null ? fill(T.regionSeatsGlobal, { taken: x.seats.taken }) : fill(T.regionSeatsV, { taken: x.seats.taken, total: x.seats.total })],
                    ].map(([k, v]) => <div key={k} className="flex min-w-0 flex-col gap-0.5"><dt className="text-[0.69rem] font-semibold text-muted">{k}</dt><dd className="m-0 text-[0.8rem] font-bold tabular-nums">{v}</dd></div>)}
                  </dl>
                  {x.status === 'preparing' ? <p className="m-0 text-[0.75rem] text-muted">{T.regionPreparing}</p> : null}
                  <Link to={`/admin/clients?region=${encodeURIComponent(x.key)}`} className="self-start text-[0.8rem] font-semibold text-primary hover:underline" data-testid={`admin-region-link-${x.key}`}>{T.regionClientsLink}</Link>
                </li>
              ))}
            </ul>
          ))}
        </Section>
      </section>

      <div className="flex flex-wrap items-stretch gap-4">
        <section className={cn(card, 'flex-[2_1_520px] gap-4 p-[22px]')} aria-labelledby="adm-act-h">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="adm-act-h" className="m-0 text-[1rem] font-extrabold">{T.activityH}</h2>
            <button type="button" onClick={() => go('logs')} className="text-[0.8rem] font-semibold text-primary hover:underline">{T.logsLink}</button>
          </div>
          <Section a={activity} T={T}>
            {(a) => {
              const max = Math.max(1, ...a.daily.map((d) => d.active));
              return (
                <>
                  <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-3">
                    {[[T.act.today, fill(T.act.todayV, { n: a.activeToday, total: a.accounts })], [T.act.logins, nf.format(a.logins7d)], [T.act.links, nf.format(a.linkOpens7d)], [T.act.alerts, nf.format(a.alertsSent7d)]].map(([k, v]) => (
                      <div key={k} className="flex flex-col gap-0.5"><dt className="text-[0.75rem] text-muted">{k}</dt><dd className="m-0 text-[1.375rem] font-extrabold tabular-nums">{v}</dd></div>
                    ))}
                  </dl>
                  <div className="flex flex-col gap-1.5">
                    <div className="flex h-[110px] items-end gap-1" role="img" aria-label={T.actDaily}>
                      {a.daily.map((d, i) => <div key={d.date} title={`${d.date}: ${d.active}`} className="min-h-1 flex-1 rounded-t-[4px] rounded-b-[2px]" style={{ height: `${(d.active / max) * 100}%`, background: i === a.daily.length - 1 ? 'var(--primary)' : '#9CCBB8' }} />)}
                    </div>
                    <div aria-hidden="true" className="flex justify-between text-[0.69rem] text-muted"><span>{a.daily[0]?.date.slice(5)}</span><span>{T.actDaily}</span><span>{T.actToday}</span></div>
                  </div>
                </>
              );
            }}
          </Section>
        </section>
        <section className={cn(card, 'flex-[1_1_320px] gap-3 p-5')} aria-labelledby="adm-top-h">
          <div className="flex items-baseline justify-between"><h2 id="adm-top-h" className="m-0 text-[1rem] font-extrabold">{T.topCpu}</h2><button type="button" onClick={() => go('resources')} className="text-[0.8rem] font-semibold text-primary hover:underline">{T.all}</button></div>
          {top.length ? top.map((i) => (
            <button key={i.id} type="button" onClick={() => i.subscriptionId && openClient(i.subscriptionId)} className="flex flex-col gap-[5px] text-left hover:opacity-80">
              <span className="flex w-full justify-between gap-2.5 text-[0.8rem]"><span className={cn('truncate text-[0.75rem]', mono)}>{i.subdomain}</span><span className="shrink-0 font-bold tabular-nums">{pct(i.metrics!.cpuPct, lang)}</span></span>
              <span aria-hidden="true" className="block h-1.5 w-full overflow-hidden rounded-[3px] bg-surface2"><span className="block h-full rounded-[3px] bg-primary" style={{ width: `${(i.metrics!.cpuPct / maxTop) * 100}%` }} /></span>
              <span className="text-[0.69rem] text-muted">{i.email ?? ''}</span>
            </button>
          )) : <p className="m-0 text-[0.8rem] text-muted">{T.noMetrics}</p>}
        </section>
      </div>

      {cap ? (
        <section className={cn(card, 'flex-row flex-wrap items-center gap-5 px-[22px] py-[18px]')} aria-labelledby="adm-seats-h" data-testid="admin-seats">
          <div className="flex flex-[0_1_220px] flex-col gap-0.5"><h2 id="adm-seats-h" className="m-0 text-[0.94rem] font-extrabold">{T.seatsH}</h2><span className="text-[0.8rem] text-muted">{fill(T.seatsP, { taken: cap.taken, total: cap.total, free: Math.max(0, cap.total - cap.taken) })}</span></div>
          <div aria-hidden="true" className="flex flex-[1_1_260px] gap-1">{Array.from({ length: Math.min(60, cap.total) }, (_, i) => <div key={i} className="h-2.5 flex-1 rounded-[3px]" style={{ background: i < Math.round((cap.taken / cap.total) * Math.min(60, cap.total)) ? 'var(--primary)' : 'var(--border)' }} />)}</div>
          <button type="button" onClick={() => go('settings')} className="text-[0.8rem] font-semibold text-primary hover:underline">{T.seatsChange}</button>
        </section>
      ) : null}
    </>
  );
}
