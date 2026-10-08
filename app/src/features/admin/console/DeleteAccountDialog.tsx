import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminClientImpactDto, AdminPersonStatus, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useAsync } from '@/lib/async';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { fill } from '@/features/account/live/text';
import { DialogLoading } from './dialogParts';
import { mono, Pill, STATUS_TONE, useConsole } from './shared';

/*
 * "Delete account" of the client drawer (AUD-023). The people of the account come from the server when the dialog opens (GET /v1/admin/clients/{id}/impact), not from
 * the rows a search left on the list, so the dialog lists every subdomain that goes with the account. Next to deleting the whole account there is "Delete only this
 * person": the customer's own removal path (one person, the 72 h window, an e-mail to the customer), the rest of the account stays. Both need the typed e-mail of the
 * account and neither is possible before the list has been read (a dialog that could not show the people must not delete them).
 */

const PERSON_TONE: Record<AdminPersonStatus, string> = {
  active: STATUS_TONE.active,
  trial: STATUS_TONE.trial,
  granted: STATUS_TONE.granted,
  unpaid: STATUS_TONE.unpaid,
  payment_failed: STATUS_TONE.failed,
  suspended: STATUS_TONE.suspended,
  failed: STATUS_TONE.failed,
  pending: STATUS_TONE.trial,
};

export function DeleteAccountDialog({ subscriptionId, email, onClose, onDone }: { subscriptionId: string; email: string; onClose: () => void; onDone: () => void }) {
  const { T, lang, reloadAll } = useConsole();
  const api = useApi();
  const { toast } = useLive();
  const impact = useAsync<AdminClientImpactDto>((signal) => api.getAdminClientImpact(subscriptionId, { signal }), [api, subscriptionId]);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<'account' | 'person' | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const data = impact.status === 'success' ? impact.data : undefined;
  const me = data?.people.find((p) => p.current);
  const who = me?.subdomain ?? T.del.noInstance;
  const matches = typed.trim().toLowerCase() === email.toLowerCase();
  const enabled = !!data && matches && !busy;

  async function run(kind: 'account' | 'person') {
    setBusy(kind);
    setProblem(null);
    try {
      if (kind === 'account') {
        await api.deleteCustomerAccount(subscriptionId, typed);
        toast(fill(T.del.done, { email }));
      } else {
        await api.deleteCustomerPerson(subscriptionId, typed);
        toast(fill(T.del.personDone, { who }));
      }
      reloadAll();
      onDone();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={fill(T.del.h, { email })} data-testid="adm-delete-dialog">
        {impact.status === 'error' ? (
          <ProblemAlert problem={impact.error} onRetry={impact.reload} className="mb-0!" />
        ) : !data ? (
          <DialogLoading testId="adm-delete-loading" />
        ) : (
          <>
            <p className="m-0 text-[0.875rem]">{fill(T.del.p, { people: String(data.people.length) })}</p>
            <section aria-labelledby="adm-delete-people-h" className="flex flex-col gap-2">
              <h3 id="adm-delete-people-h" className="m-0 text-[0.875rem] font-extrabold">{fill(T.del.listH, { n: data.people.length })}</h3>
              <ul className="m-0 list-none rounded-xl border border-border p-0" data-testid="adm-delete-people">
                {data.people.map((p) => (
                  <li key={p.subscriptionId} data-current={p.current ? 'true' : undefined} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2 text-[0.8rem] last:border-b-0', p.current && 'bg-surface2')}>
                    <span className={cn('font-semibold', mono)}>{p.subdomain ?? T.del.noInstance}</span>
                    <span className="text-muted">{T.plans[p.tier]}</span>
                    <Pill className={PERSON_TONE[p.status] ?? STATUS_TONE.trial}>{T.del.st[p.status] ?? p.status}</Pill>
                    {p.current ? <b className="ml-auto text-[0.75rem]">{T.del.here}</b> : null}
                  </li>
                ))}
              </ul>
            </section>
            <p className="m-0 text-[0.8rem] text-muted" data-testid="adm-delete-person-text">
              {fill(T.del.personP, { who, left: String(data.people.length - 1), date: formatDate(data.removePerson.deleteAfter, lang), hours: String(data.removePerson.windowHours) })}
            </p>
          </>
        )}
        <label className="flex flex-col gap-1.5 text-[0.8rem] font-semibold">
          {T.del.type}
          <Input value={typed} autoComplete="off" spellCheck={false} placeholder={email} onChange={(e) => setTyped(e.target.value)} data-testid="adm-delete-email" />
        </label>
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary" disabled={!!busy}>{T.cancel}</Button></DialogClose>
          <Button variant="outlineDanger" disabled={!enabled} onClick={() => void run('person')} data-testid="adm-delete-person">
            {busy === 'person' ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
            {T.del.personBtn}
          </Button>
          <Button variant="danger" disabled={!enabled} onClick={() => void run('account')} data-testid="adm-delete-confirm">
            {busy === 'account' ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
            {T.del.confirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
