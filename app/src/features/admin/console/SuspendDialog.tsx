import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminClientImpactDto, AdminCustomerDto, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { useAsync } from '@/lib/async';
import { formatDate } from '@/lib/format';
import { fill } from '@/features/account/live/text';
import { DialogLoading, ReasonField, reasonOk } from './dialogParts';
import { useConsole } from './shared';

/*
 * "Suspend" and "Resume" of the client drawer (AUD-174): the effects first, as the server counts them when the dialog opens (GET /v1/admin/clients/{id}/impact:
 * the date the data can be deleted, whether charging at the payment provider is paused or starts again), then a reason that goes to the audit log. The button that acts stays off until the
 * effects have been read and the reason has at least 3 characters (the server's own bound), so a click is never blind.
 */

export function SuspendDialog({ mode, c, onClose, onDone }: { mode: 'suspend' | 'resume'; c: AdminCustomerDto; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const { T, lang } = useConsole();
  const api = useApi();
  const { toast } = useLive();
  const impact = useAsync<AdminClientImpactDto>((signal) => api.getAdminClientImpact(c.id, { signal }), [api, c.id]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const who = c.subdomain ? `${c.email} (${c.subdomain})` : c.email;
  const data = impact.status === 'success' ? impact.data : undefined;
  const suspend = mode === 'suspend';

  async function confirm() {
    setBusy(true);
    setProblem(null);
    try {
      if (suspend) {
        const r = await api.suspendCustomer(c.id, reason.trim());
        toast(r.deleteAfter ? `${t('a_suspended', { n: who })}. ${fill(T.confirm.suspendedDate, { date: formatDate(r.deleteAfter, lang) })}` : t('a_suspended', { n: who }));
      } else {
        // a customer suspended by an admin is released with /unsuspend, one suspended for non-payment with /resume
        await api.resumeCustomer(c.id, c.suspendedByAdmin, reason.trim());
        toast(t('a_resumed', { n: who }));
      }
      onDone();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const effects: string[] = [];
  if (data && suspend) {
    effects.push(
      T.confirm.s.ns,
      T.confirm.s.mail,
      fill(T.confirm.s.delete, { date: formatDate(data.suspend.deleteAfter, lang), days: data.suspend.dataAfterSuspendDays, warn: data.suspend.warningDays }),
      T.confirm.s.pay,
    );
    if (data.suspend.billingPaused) effects.push(T.confirm.s.stripe);
  } else if (data) {
    effects.push(T.confirm.r.ns, T.confirm.r.clock, T.confirm.r.mail);
    if (data.resume.billingResumes) effects.push(T.confirm.r.stripe);
    if (!c.suspendedByAdmin) effects.push(T.confirm.r.paid);
    if (data.resume.periodEnded && data.resume.currentPeriodEnd) effects.push(fill(T.confirm.r.ended, { date: formatDate(data.resume.currentPeriodEnd, lang) }));
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={fill(suspend ? T.confirm.suspendH : T.confirm.resumeH, { who })} data-testid="adm-suspend-dialog">
        {impact.status === 'error' ? (
          <ProblemAlert problem={impact.error} onRetry={impact.reload} className="mb-0!" />
        ) : !data ? (
          <DialogLoading testId="adm-suspend-loading" className="h-32" />
        ) : (
          <section aria-labelledby="adm-suspend-effects-h" className="flex flex-col gap-2">
            <h3 id="adm-suspend-effects-h" className="m-0 text-[0.875rem] font-extrabold">{T.confirm.effectsH}</h3>
            <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-[0.85rem]" data-testid="adm-suspend-effects">
              {effects.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          </section>
        )}
        <ReasonField
          id="adm-suspend-reason"
          testId="adm-suspend-reason"
          label={T.confirm.reason}
          hint={T.confirm.reasonHint}
          placeholder={T.confirm.reasonPh}
          value={reason}
          onChange={setReason}
          disabled={busy}
        />
        {problem ? <ProblemAlert problem={problem} title={t('a_action_failed')} className="mb-0!" /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary" disabled={busy}>{T.cancel}</Button></DialogClose>
          <Button variant={suspend ? 'danger' : 'primary'} disabled={!data || !reasonOk(reason) || busy} onClick={() => void confirm()} data-testid="adm-suspend-confirm">
            {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
            {suspend ? T.confirm.suspendBtn : T.confirm.resumeBtn}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
