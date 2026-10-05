import { useState } from 'react';
import { useApi } from '@/api/context';
import type { AdminInstanceDto, AdminServersDto } from '@/api/types';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { fill } from '@/features/account/live/text';
import { card, linePath, mb, mono, PageTitle, pct, Pill, REGION_PILL, REGISTRY_TONE, Section, useConsole } from './shared';

/* Zasoby serwera – a card per node (CPU / RAM / disk, CPU 24 h), what the disks hold, and every instance sortable */

type Sort = 'cpu' | 'ram' | 'disk' | 'req';
const STORAGE_COLOR = { mongo: 'var(--primary)', backups: '#3FA372', apk: '#4F72B8', system: '#8A9492', free: 'var(--border)' } as const;
const lvl = (v: number) => (v >= 85 ? '#B42A2A' : v >= 70 ? '#C77A12' : 'var(--primary)');

export function stateKey(i: AdminInstanceDto): 'running' | 'stopped' | 'provisioning' | 'failed' | 'unhealthy' {
  if (i.status === 'running' && i.healthy === false) return 'unhealthy';
  if (i.status === 'running') return 'running';
  if (i.status === 'failed') return 'failed';
  if (i.status === 'provisioning' || i.status === 'pending') return 'provisioning';
  return 'stopped';
}
export const STATE_DOT = { running: '#16A36E', stopped: '#8A9492', provisioning: '#4F72B8', failed: '#B42A2A', unhealthy: '#B42A2A' } as const;

export function Resources() {
  const { T, lang, instances, customers, openClient } = useConsole();
  const api = useApi();
  const servers = useAsync<AdminServersDto>((signal) => api.getAdminServers({ signal }), [api]);
  const [sort, setSort] = useState<Sort>('cpu');
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const items = [...(instances.data?.items ?? [])].sort((a, b) => {
    const k = { cpu: 'cpuPct', ram: 'ramMb', disk: 'diskMb', req: 'reqPerMin' } as const;
    return (b.metrics?.[k[sort]] ?? -1) - (a.metrics?.[k[sort]] ?? -1);
  });
  const emailOf = (i: AdminInstanceDto) => customers.data?.find((c) => c.id === i.subscriptionId || c.subdomain === i.subdomain.replace(/-\d$/, ''))?.email ?? '—';
  const measured = items.some((i) => i.metrics);

  return (
    <>
      <PageTitle title={T.resourcesH} sub={T.resourcesP} />
      <Section a={servers} T={T} h="h-56">
        {(s) => {
          const total = s.storage.reduce((a, d) => a + d.gb, 0);
          const used = total - (s.storage.find((d) => d.key === 'free')?.gb ?? 0);
          return (
            <>
              <div className="flex flex-wrap gap-4" data-testid="admin-nodes">
                {s.nodes.map((n) => (
                  <section key={n.name} className={cn(card, 'flex-[1_1_360px] gap-3.5 p-5')} aria-label={n.name}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-col gap-[3px]">
                        <h2 className={cn('m-0 text-[0.94rem] font-semibold', mono)}>{n.name}</h2>
                        <span className="text-[0.75rem] text-muted">{n.spec} · {n.location}</span>
                        {n.id ? (
                          <span className="flex flex-wrap items-center gap-1.5 text-[0.75rem] text-muted" data-testid={`node-id-${n.id}`}>
                            {T.nodeId} <b className={cn('break-all text-foreground', mono)}>{n.id}</b>
                            {n.region ? <Pill className={REGION_PILL} testId={`node-region-${n.id}`}>{n.region}</Pill> : null}
                          </span>
                        ) : null}
                      </div>
                      <span className={cn('whitespace-nowrap rounded-full px-2.5 py-[3px] text-[0.75rem] font-bold', n.status === 'ok' ? 'bg-[#E4F4EC] text-[#0B7A52]' : n.status === 'warn' ? 'bg-[#FBF0DE] text-[#9A5B10]' : 'bg-[#FBE4E4] text-[#B42A2A]')}>{n.status === 'ok' ? T.nodeOk : n.status === 'warn' ? T.nodeWarn : T.nodeDown}</span>
                    </div>
                    {[
                      { l: T.bar.cpu, txt: `${n.cpuPct}%`, v: n.cpuPct },
                      { l: T.bar.ram, txt: fill(T.ofGb, { v: nf.format(n.ramUsedGb), max: n.ramTotalGb }), v: (n.ramUsedGb / n.ramTotalGb) * 100 },
                      { l: T.bar.disk, txt: fill(T.ofGb, { v: n.diskUsedGb, max: n.diskTotalGb }), v: (n.diskUsedGb / n.diskTotalGb) * 100 },
                    ].map((b) => (
                      <div key={b.l} className="flex flex-col gap-[5px]">
                        <div className="flex justify-between text-[0.8rem]"><span className="text-muted">{b.l}</span><span className="font-bold tabular-nums">{b.txt}</span></div>
                        <div aria-hidden="true" className="h-2 overflow-hidden rounded bg-surface2"><div className="h-full rounded" style={{ width: `${Math.min(100, b.v)}%`, background: lvl(b.v) }} /></div>
                      </div>
                    ))}
                    <div className="flex flex-col gap-1 pt-1">
                      <span className="text-[0.69rem] text-muted">{T.cpu24short}</span>
                      <svg viewBox="0 0 300 50" preserveAspectRatio="none" aria-hidden="true" className="block h-[50px] w-full"><path d={linePath(n.cpu24h, 300, 50).line} fill="none" stroke={lvl(n.cpuPct)} strokeWidth="2" vectorEffect="non-scaling-stroke" /></svg>
                    </div>
                    <span className="text-[0.75rem] text-muted">{fill(T.nodeFoot, { n: n.instances, req: n.reqPerMin })}</span>
                  </section>
                ))}
              </div>
              <section className={cn(card, 'gap-3 px-[22px] py-5')} aria-labelledby="adm-disk-h">
                <div className="flex flex-wrap items-baseline justify-between gap-3"><h2 id="adm-disk-h" className="m-0 text-[1rem] font-extrabold">{T.diskAll}</h2><span className="text-[0.875rem] font-bold">{fill(T.ofGb, { v: used, max: total })}</span></div>
                <div aria-hidden="true" className="flex h-3.5 gap-0.5 overflow-hidden rounded-[7px]">{s.storage.map((d) => <div key={d.key} style={{ width: `${Math.max(0.6, (d.gb / total) * 100)}%`, background: STORAGE_COLOR[d.key] }} />)}</div>
                <ul className="m-0 flex list-none flex-wrap gap-[18px] p-0">{s.storage.map((d) => <li key={d.key} className="flex items-center gap-[7px] text-[0.8rem] text-muted"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px]" style={{ background: STORAGE_COLOR[d.key] }} />{T.storage[d.key]} <b className="text-foreground">{nf.format(d.gb)} GB</b></li>)}</ul>
              </section>
              {s.registry?.length ? (
                <section className={cn(card, 'overflow-hidden')} aria-labelledby="adm-reg-h" data-testid="admin-registry">
                  <div className="flex flex-col gap-0.5 px-[18px] py-4">
                    <h2 id="adm-reg-h" className="m-0 text-[1rem] font-extrabold">{T.registryH}</h2>
                    <span className="text-[0.8rem] text-muted">{T.registryP}</span>
                  </div>
                  {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard access to the scrollport when the table is wider than the card */}
                  <div className="overflow-x-auto" tabIndex={0} role="region" aria-labelledby="adm-reg-h">
                    <table className="w-full min-w-[720px] border-collapse text-[0.8rem]" data-testid="admin-registry-table">
                      <caption className="sr-only">{T.registryH}</caption>
                      <thead>
                        <tr className="bg-surface2/50 text-left text-[0.69rem] font-bold uppercase tracking-[0.07em] text-muted">
                          {[T.registryCol.id, T.registryCol.region, T.registryCol.status, T.registryCol.label, T.registryCol.location, T.registryCol.limit, T.registryCol.instances].map((h) => <th key={h} scope="col" className="border-y border-border px-[18px] py-2.5">{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {s.registry.map((r) => (
                          <tr key={r.id} className="border-b border-border" data-testid={`registry-${r.id}`}>
                            <td className={cn('px-[18px] py-[11px] text-[0.75rem]', mono)}>{r.id}</td>
                            <td className="px-[18px] py-[11px]"><Pill className={REGION_PILL}>{r.region}</Pill></td>
                            <td className="px-[18px] py-[11px]"><Pill className={REGISTRY_TONE[r.status]}>{T.registryState[r.status]}</Pill></td>
                            <td className="px-[18px] py-[11px]">{r.label ?? '—'}</td>
                            <td className="px-[18px] py-[11px]">{r.location ?? '—'}</td>
                            <td className="px-[18px] py-[11px] tabular-nums">{r.maxInstances ?? <span className="text-muted">{T.registryNoLimit}</span>}</td>
                            <td className="px-[18px] py-[11px] tabular-nums">{r.instances}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
            </>
          );
        }}
      </Section>
      <section className={cn(card, 'overflow-hidden')} aria-labelledby="adm-inst-h">
        <div className="flex flex-wrap items-center justify-between gap-3 px-[18px] py-4">
          <h2 id="adm-inst-h" className="m-0 text-[1rem] font-extrabold">{fill(T.instancesH, { n: items.length })}</h2>
          <div className="flex items-center gap-2">
            <span className="text-[0.75rem] text-muted" id="adm-sort-l">{T.sort}</span>
            <div role="group" aria-labelledby="adm-sort-l" className="flex gap-0.5 rounded-[10px] bg-surface2 p-[3px]">
              {(['cpu', 'ram', 'disk', 'req'] as const).map((k) => <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)} className={cn('rounded-[7px] px-2.5 py-1.5 text-[0.75rem] font-semibold', sort === k ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted')}>{T.sorts[k]}</button>)}
            </div>
          </div>
        </div>
        {!measured && instances.data ? <p className="m-0 border-t border-border px-[18px] py-3 text-[0.8rem] text-muted">{T.noMetrics}</p> : null}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1040px] border-collapse text-[0.8rem]" data-testid="admin-instances">
            <thead>
              <tr className="bg-surface2/50 text-left text-[0.69rem] font-bold uppercase tracking-[0.07em] text-muted">
                {[T.icol.inst, T.icol.client, T.icol.node, T.icolRegion, T.icol.cpu, T.icol.ram, T.icol.disk, T.icol.req, T.icol.up].map((h) => <th key={h} scope="col" className="border-y border-border px-[18px] py-2.5 first:pl-[18px]">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {items.map((i) => {
                const st = stateKey(i);
                const m = i.metrics;
                return (
                  <tr key={i.id} className="border-b border-border hover:bg-surface2/50">
                    <td className="px-[18px] py-[11px]">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATE_DOT[st] }} />
                        <span className="flex min-w-0 flex-col gap-px">
                          {i.subscriptionId ? <button type="button" onClick={() => openClient(i.subscriptionId!)} className={cn('truncate text-left text-[0.75rem] hover:underline', mono)}>{i.subdomain}</button> : <span className={cn('truncate text-[0.75rem]', mono)}>{i.subdomain}</span>}
                          <span className="text-[0.69rem] text-muted">{T.state[st]}</span>
                        </span>
                      </div>
                    </td>
                    <td className="max-w-[220px] truncate px-[18px] py-[11px] text-muted">{emailOf(i)}</td>
                    <td className={cn('px-[18px] py-[11px] text-[0.75rem] text-muted', mono)}>{i.hostId ?? '—'}</td>
                    <td className={cn('px-[18px] py-[11px] text-[0.75rem] text-muted', mono)} data-testid={`instance-region-${i.subdomain}`}>{i.region ?? '—'}</td>
                    <td className="px-[18px] py-[11px]">{m ? <div className="flex items-center gap-2"><div aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-[3px] bg-surface2"><div className="h-full bg-primary" style={{ width: `${Math.min(100, m.cpuPct * 10)}%` }} /></div><span className="w-[42px] text-right font-bold tabular-nums">{pct(m.cpuPct, lang)}</span></div> : '—'}</td>
                    <td className="px-[18px] py-[11px] tabular-nums">{m ? mb(m.ramMb, lang) : i.memLimitMb ? `≤ ${i.memLimitMb} MB` : '—'}</td>
                    <td className="px-[18px] py-[11px] tabular-nums">{m ? mb(m.diskMb, lang) : '—'}</td>
                    <td className="px-[18px] py-[11px] tabular-nums">{m ? fill(T.perMin, { n: m.reqPerMin }) : '—'}</td>
                    <td className={cn('px-[18px] py-[11px] tabular-nums', m && m.uptimePct < 99.5 ? 'text-[#9A5B10]' : '')}>{m ? (st === 'running' ? `${nf.format(m.uptimePct)}%` : '—') : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {instances.status === 'error' ? <div className="p-4"><Section a={instances} T={T}>{() => null}</Section></div> : null}
      </section>
    </>
  );
}
