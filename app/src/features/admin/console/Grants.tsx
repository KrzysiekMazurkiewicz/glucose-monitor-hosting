import { useState } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminGrantDto, AdminGrantPlan, AdminGrantReason, AdminGrantRequest, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAsync } from '@/lib/async';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ConfirmDialog } from '@/features/dashboard/dialogs';
import { fill } from '@/features/account/live/text';
import { btnGhost, btnPrimary, card, Kpi, money, PageTitle, plural, Problem, Section, useConsole } from './shared';
import type { AdminClientDto } from '@/api/types';

/* Dostępy specjalne – grants of Hosting / Plus without payment, and the "Przyznaj dostęp" dialog */

const PRICE: Record<AdminGrantPlan, number> = { hosting: 2900, plus: 4200 };
const REASONS: AdminGrantReason[] = ['tester', 'foundation', 'family', 'compensation', 'other'];
const DURS = ['1', '3', '12', 'forever'] as const;
type Dur = (typeof DURS)[number];

export function Grants() {
  const { T, lang, grants, openClient, openGrant, reloadAll } = useConsole();
  const api = useApi();
  const { toast } = useLive();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [revoke, setRevoke] = useState<AdminGrantDto | null>(null);
  const list = grants.data ?? [];

  async function run(id: string, fn: () => Promise<unknown>, msg: string) {
    setBusy(id);
    setProblem(null);
    try {
      await fn();
      toast(msg);
      reloadAll();
      return true;
    } catch (e) {
      setProblem(toProblem(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageTitle title={T.grantsH} sub={T.grantsP}>
        <button type="button" onClick={() => openGrant()} className={cn(btnPrimary, 'h-[42px] px-[18px]')}>{T.grant}</button>
      </PageTitle>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
        <Kpi label={T.grantsActive} value={grants.data ? String(list.length) : '—'} />
        <Kpi label={T.grantsPeople} value={grants.data ? String(list.reduce((a, g) => a + g.people, 0)) : '—'} />
        <Kpi label={T.grantsValue} value={grants.data ? money(list.reduce((a, g) => a + g.valueMinor, 0), 'PLN', lang) : '—'} />
      </div>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <section className={cn(card, 'overflow-hidden')} data-testid="admin-grants">
        <Section a={grants} T={T}>
          {(gs) => (
            <>
              {!gs.length ? <p className="m-0 p-10 text-center text-[0.875rem] text-muted">{T.noGrants}</p> : null}
              <ul className="m-0 list-none p-0">
                {gs.map((g) => (
                  <li key={g.id} className="flex flex-wrap items-center gap-4 border-b border-border px-5 py-4 last:border-b-0" data-testid="admin-grant-row">
                    <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-[3px]">
                      <button type="button" onClick={() => openClient(g.subscriptionId)} className="self-start text-left text-[0.94rem] font-bold hover:text-primary">{g.name}</button>
                      <span className="text-[0.75rem] text-muted">{g.email}</span>
                    </div>
                    <span className={cn('rounded-full px-2.5 py-[3px] text-[0.75rem] font-extrabold text-white', g.plan === 'plus' ? 'bg-[#5B4A8A]' : 'bg-primary')}>{T.plans[g.plan]}</span>
                    <div className="flex flex-[1_1_160px] flex-col gap-0.5">
                      <span className="text-[0.8rem] font-semibold">{g.instanceIds === null ? `${T.wholeAccount} · ${plural(T.people, g.people, lang)}` : plural(T.people, g.people, lang)}</span>
                      <span className="text-[0.75rem] text-muted">{T.reasons[g.reason]} · {fill(T.grantedBy, { by: g.grantedBy, date: formatDate(g.grantedAt, lang) })}</span>
                    </div>
                    <div className="flex flex-[0_1_150px] flex-col gap-0.5"><span className="text-[0.75rem] text-muted">{T.until}</span><span className="text-[0.875rem] font-bold">{g.until ? formatDate(g.until, lang) : T.forever}</span></div>
                    <div className="ml-auto flex gap-1.5">
                      {g.until ? <button type="button" disabled={busy === g.id} onClick={() => void run(g.id, () => api.extendAdminGrant(g.id, 3), T.extend)} className={btnGhost}>{T.extend}</button> : null}
                      <button type="button" disabled={busy === g.id} onClick={() => setRevoke(g)} className={cn(btnGhost, 'border-[#E7B4B4] text-[#B42A2A] dark:text-[#FF8A7A]')}>{T.revoke}</button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>
      </section>
      <p className="m-0 max-w-[720px] text-[0.75rem] leading-relaxed text-muted">{T.grantsFoot}</p>
      <ConfirmDialog
        open={!!revoke}
        onOpenChange={(o) => { if (!o) setRevoke(null); }}
        title={T.revokeH}
        body={revoke ? <p className="m-0">{fill(T.revokeP, { email: revoke.email })}</p> : null}
        confirmLabel={T.revoke}
        danger
        busy={!!busy}
        onConfirm={() => { const g = revoke!; void run(g.id, () => api.revokeAdminGrant(g.id), T.revoke).then(() => setRevoke(null)); }}
        testId="admin-revoke"
      />
    </>
  );
}

export function GrantDialog({ initial, onClose }: { initial?: string; onClose: () => void }) {
  const { T, lang, reloadAll } = useConsole();
  const api = useApi();
  const { toast } = useLive();
  // the clients to pick from: every page of the server's answer (the list of the Clients screen is one page and follows the top search)
  const all = useAsync((signal) => api.listAdminCustomers({ status: 'all' }, { signal }), [api]);
  const rows = all.data ?? [];
  const [chosen, setSub] = useState<string | null>(initial ?? null);
  // until the admin picks a client: the first one who can get a grant (not a card subscription), also when the list arrives after the dialog opened
  const sub = chosen ?? (rows.find((r) => r.billingMode !== 'recurring') ?? rows[0])?.id ?? '';
  const [plan, setPlan] = useState<AdminGrantPlan>('plus');
  const [scope, setScope] = useState<'all' | 'people'>('all');
  const [picked, setPicked] = useState<string[]>([]);
  const [dur, setDur] = useState<Dur>('3');
  const [reason, setReason] = useState<AdminGrantReason>('tester');
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [now] = useState(() => Date.now());
  const client = useAsync<AdminClientDto | null>((signal) => (sub ? api.getAdminClient(sub, { signal }).catch(() => null) : Promise.resolve(null)), [api, sub]);
  // the list of clients is still coming (or failed): the form needs it to pick from
  if (!all.data) {
    return (
      <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
        <DialogContent title={T.gH} data-testid="admin-grant-loading">
          {all.status === 'error' ? <Problem problem={all.error} onRetry={all.reload} T={T} /> : <Skeleton className="h-40 w-full" />}
        </DialogContent>
      </Dialog>
    );
  }
  const c = rows.find((r) => r.id === sub);
  // a grant does not pause automatic card payments at the payment provider: the server refuses it (409 grant_recurring_not_supported, AUD-024)
  const card = c?.billingMode === 'recurring';
  const people = client.data?.people ?? (c ? [{ instanceId: `ins_${c.subdomain}`, name: c.subdomain, subdomain: c.subdomain, node: null, state: '', metrics: null }] : []);
  const nP = scope === 'all' ? people.length : picked.length;
  const end = dur === 'forever' ? null : new Date(now + Number(dur) * 30 * 86_400_000);
  const scopeTxt = scope === 'all' ? `${T.wholeAccount} (${plural(T.people, nP, lang)})` : plural(T.people, nP, lang);
  const summary = card ? T.gRecurring : !nP ? T.gPickPeople : fill(T.gSummary, { name: c?.email ?? '', plan: T.plans[plan], scope: scopeTxt, until: end ? fill(T.gUntil, { date: formatDate(end.toISOString(), lang) }) : T.gForever, value: money(PRICE[plan] * nP, 'PLN', lang) }) + (end ? T.gSummaryRemind : '');
  const seg = 'flex flex-wrap gap-0.5 self-start rounded-[10px] bg-surface2 p-[3px]';
  const segBtn = (on: boolean) => cn('rounded-lg px-3 py-[7px] text-[0.8rem] font-semibold', on ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted');
  const chip = (on: boolean) => cn('h-8 rounded-full border px-3 text-[0.8rem] font-semibold', on ? 'border-foreground bg-foreground text-surface' : 'border-border bg-surface text-muted');

  async function submit() {
    if (!sub || !nP || card) return;
    setBusy(true);
    setProblem(null);
    const body: AdminGrantRequest = { subscriptionId: sub, plan, instanceIds: scope === 'all' ? null : picked, months: dur === 'forever' ? null : (Number(dur) as 1 | 3 | 12), reason, note: note.trim() || undefined, notify };
    try {
      const g = await api.createAdminGrant(body);
      toast(fill(T.gDone, { email: g.email }));
      reloadAll();
      onClose();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const label = 'pt-2 text-[0.8rem] font-semibold text-muted sm:pt-0';
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={T.gH} data-testid="admin-grant-dialog" className="max-w-[640px]">
        <p className="m-0 -mt-2 text-[0.8rem] text-muted">{T.gP}</p>
        <div className="grid grid-cols-1 items-center gap-x-[18px] gap-y-3 text-[0.8rem] sm:grid-cols-[110px_minmax(0,1fr)] sm:gap-y-4">
          <label htmlFor="adm-g-client" className={label}>{T.gClient}</label>
          <Select id="adm-g-client" value={sub} onChange={(e) => { setSub(e.target.value); setPicked([]); }} data-testid="admin-grant-client">
            {rows.map((r) => <option key={r.id} value={r.id}>{r.email} · {r.subdomain}</option>)}
          </Select>
          <span className={label} id="adm-g-plan">{T.gPlan}</span>
          <div role="radiogroup" aria-labelledby="adm-g-plan" className="flex flex-wrap gap-2">
            {(['hosting', 'plus'] as const).map((p) => (
              <button key={p} type="button" role="radio" aria-checked={plan === p} onClick={() => setPlan(p)} className={cn('flex h-[52px] flex-[1_1_160px] items-center justify-between rounded-xl border-2 px-3.5 text-[0.875rem] font-bold', plan === p ? 'border-primary bg-[#F3F8F5] dark:bg-primary/10' : 'border-border bg-surface')}>
                {T.plans[p]}<span className="text-[0.75rem] font-semibold text-muted">{fill(T.gPerMonth, { v: money(PRICE[p], 'PLN', lang) })}</span>
              </button>
            ))}
          </div>
          <span className={cn(label, 'self-start sm:pt-2')} id="adm-g-scope">{T.gScope}</span>
          <div className="flex flex-col gap-2.5">
            <div role="radiogroup" aria-labelledby="adm-g-scope" className={seg}>
              {(['all', 'people'] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={scope === k} onClick={() => setScope(k)} className={segBtn(scope === k)}>{T.gScopes[k]}</button>)}
            </div>
            {scope === 'people' ? (
              <div className="flex flex-wrap gap-1.5">
                {people.map((p) => <button key={p.instanceId} type="button" aria-pressed={picked.includes(p.instanceId)} onClick={() => setPicked(picked.includes(p.instanceId) ? picked.filter((x) => x !== p.instanceId) : [...picked, p.instanceId])} className={chip(picked.includes(p.instanceId))}>{p.subdomain}</button>)}
              </div>
            ) : null}
          </div>
          <span className={label} id="adm-g-dur">{T.gTime}</span>
          <div role="radiogroup" aria-labelledby="adm-g-dur" className={seg}>
            {DURS.map((d) => <button key={d} type="button" role="radio" aria-checked={dur === d} onClick={() => setDur(d)} className={segBtn(dur === d)}>{T.gDur[d]}</button>)}
          </div>
          <span className={label} id="adm-g-reason">{T.gReason}</span>
          <div role="radiogroup" aria-labelledby="adm-g-reason" className="flex flex-wrap gap-1.5">
            {REASONS.map((r) => <button key={r} type="button" role="radio" aria-checked={reason === r} onClick={() => setReason(r)} className={chip(reason === r)}>{T.reasons[r]}</button>)}
          </div>
          <label htmlFor="adm-g-note" className={label}>{T.gNote}</label>
          <Input id="adm-g-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={T.gNotePh} maxLength={500} />
        </div>
        <p className="m-0 rounded-xl bg-[#EEEAF6] px-4 py-3.5 text-[0.8rem] leading-relaxed text-[#3F3266]" data-testid="admin-grant-summary">{summary}</p>
        <label className="flex cursor-pointer items-center gap-2.5 text-[0.8rem]"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="h-4 w-4 accent-(--primary)" />{T.gNotify}</label>
        {problem ? <Problem problem={problem} T={T} /> : null}
        <div className="flex flex-wrap justify-end gap-2.5">
          <DialogClose asChild><Button variant="secondary" disabled={busy}>{T.cancel}</Button></DialogClose>
          <Button disabled={!nP || busy || !sub || card} onClick={() => void submit()} data-testid="admin-grant-submit">{T.grant}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
