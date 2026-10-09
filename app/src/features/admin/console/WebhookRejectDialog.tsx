import { Loader2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminWebhookDto, AdminWebhookResolutionDto, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/format';
import { fill } from '@/features/account/live/text';
import { ReasonField, reasonOk } from './dialogParts';
import { mono, useConsole } from './shared';
import { reasonText } from './WebhookApproveDialog';

/*
 * "Reject" of an event in manual review (R2B-2): the event, why it waits and what rejecting does, then a reason of the admin for the audit log. The server wants the reason
 * for "reject" as for "approve" (3–500 characters after trimming), so the button stays off without it; a click on "Reject" in the list never sends anything by itself.
 * Unlike "Approve" it reads nothing from the server: everything it shows is in the row of the list. The answer is not interpreted (a rejection always closes the event),
 * and a refusal (409: somebody was first) stays in the dialog while the list is read again.
 */

export function WebhookRejectDialog({ event, onClose, onChanged }: { event: AdminWebhookDto; onClose: () => void; onChanged: (r?: AdminWebhookResolutionDto) => void }) {
  const { T, lang } = useConsole();
  const api = useApi();
  const { toast } = useLive();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // a second click before the first request is shown as busy is not a second request
  const inFlight = useRef(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const W = T.whReject;

  async function reject() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.resolveAdminWebhook(event.id, 'reject', note.trim());
      onChanged(r);
      toast(W.done);
      onClose();
    } catch (e) {
      setProblem(toProblem(e));
      onChanged(); // somebody may have been first (409): the list is read again
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={W.h} data-testid="adm-wh-reject-dialog">
        <div className="grid gap-3">
          <p className={`m-0 text-[0.75rem] text-muted ${mono}`} data-testid="adm-wh-reject-event">{fill(T.whApprove.event, { type: event.type, date: formatDateTime(event.receivedAt, lang) })}</p>
          {event.lastError ? (
            <dl className="m-0 text-[0.85rem]">
              <div className="flex flex-col gap-0.5">
                <dt className="text-[0.69rem] font-semibold text-muted">{T.whApprove.whyL}</dt>
                <dd className="m-0" data-testid="adm-wh-reject-why">{reasonText(T, event.lastError)}</dd>
              </div>
            </dl>
          ) : null}
          <p className="m-0 text-[0.85rem] text-muted" data-testid="adm-wh-reject-effect">{W.effect}</p>
        </div>
        <ReasonField
          id="adm-wh-reject-note"
          testId="adm-wh-reject-note"
          label={W.noteL}
          hint={T.confirm.reasonHint}
          placeholder={W.notePh}
          value={note}
          onChange={setNote}
          disabled={busy}
        />
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary" disabled={busy}>{T.cancel}</Button></DialogClose>
          <Button variant="danger" disabled={!reasonOk(note) || busy} onClick={() => void reject()} data-testid="adm-wh-reject-confirm">
            {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
            {W.confirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
