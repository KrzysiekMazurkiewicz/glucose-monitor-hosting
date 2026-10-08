import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminWebhookDto, AdminWebhookResolutionDto, AdminWebhookReviewDto, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { useAsync } from '@/lib/async';
import { formatDateTime } from '@/lib/format';
import { fill } from '@/features/account/live/text';
import type { ConsoleText } from '../consoleText';
import { DialogLoading, ReasonField, reasonOk } from './dialogParts';
import { mono, money, useConsole } from './shared';

/*
 * "Approve" of an event in manual review (AUD-179): who paid, what the server expected and what arrived (GET /v1/admin/webhooks/{id}/review), why the event waits, and a
 * reason of the admin for the audit log. The answer of the server is shown as it is: an approval that left the event in manual review says that nothing changed
 * and the event stays on the list (the backend does not mark it approved either).
 */

/** a reason code in words; `transition_denied:<why>` carries its detail, an unknown code stays as the server sent it */
export function reasonText(T: ConsoleText, code: string | null): string {
  if (!code) return '';
  const known = T.whApprove.reasons[code];
  if (known) return known;
  const [head, detail] = code.split(':', 2);
  const byHead = head ? T.whApprove.reasons[head] : undefined;
  return byHead ? fill(byHead, { code: detail ?? '' }) : code;
}

export function WebhookApproveDialog({ event, onClose, onChanged }: { event: AdminWebhookDto; onClose: () => void; onChanged: (r?: AdminWebhookResolutionDto) => void }) {
  const { T, lang } = useConsole();
  const api = useApi();
  const { toast } = useLive();
  const review = useAsync<AdminWebhookReviewDto>((signal) => api.getAdminWebhookReview(event.id, { signal }), [api, event.id]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  // an approval that changed nothing: the dialog stays and says so
  const [waiting, setWaiting] = useState<AdminWebhookResolutionDto | null>(null);
  const data = review.status === 'success' ? review.data : undefined;
  const waits = !data || data.status === 'manual_review';
  const W = T.whApprove;

  async function approve() {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.resolveAdminWebhook(event.id, 'approve', note.trim());
      onChanged(r);
      if (r.status === 'manual_review') {
        setWaiting(r);
      } else {
        toast(W.results[r.status] ?? T.whResolved);
        onClose();
      }
    } catch (e) {
      setProblem(toProblem(e));
      onChanged(); // somebody may have been first (409): the list is read again
    } finally {
      setBusy(false);
    }
  }

  // the label of the status of the list; a status the console has no label for stays as the server sent it (a lookup in a record of strings, so the cast only widens the keys)
  const statusText = data ? (T.whStatus as Record<string, string | undefined>)[data.status] ?? data.status : '';
  const received = data?.received;
  const expected = data?.expected ?? [];
  const same = received ? expected.find((x) => x.currency === received.currency) : undefined;
  const diff = received && same ? received.amountMinor - same.amountMinor : null;

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={W.h} data-testid="adm-wh-dialog">
        {review.status === 'error' ? (
          <ProblemAlert problem={review.error} onRetry={review.reload} className="mb-0!" />
        ) : !data ? (
          <DialogLoading testId="adm-wh-loading" className="h-32" />
        ) : (
          <div className="grid gap-3" data-testid="adm-wh-review">
            <p className={`m-0 text-[0.75rem] text-muted ${mono}`} data-testid="adm-wh-event">{fill(W.event, { type: data.type, date: formatDateTime(data.receivedAt, lang) })}</p>
            <dl className="m-0 grid gap-3 text-[0.85rem]">
              <div className="flex flex-col gap-0.5">
                <dt className="text-[0.69rem] font-semibold text-muted">{W.customerL}</dt>
                <dd className="m-0 font-bold" data-testid="adm-wh-customer">
                  {data.customer ? <>{data.customer.email}{data.customer.subdomain ? <span className={`font-normal text-muted ${mono}`}> · {data.customer.subdomain}</span> : null}</> : <span className="font-normal text-muted">{W.noCustomer}</span>}
                </dd>
              </div>
              {data.reason ? (
                <div className="flex flex-col gap-0.5">
                  <dt className="text-[0.69rem] font-semibold text-muted">{W.whyL}</dt>
                  <dd className="m-0" data-testid="adm-wh-reason-code" data-code={data.reason}>{reasonText(T, data.reason)}</dd>
                </div>
              ) : null}
              {received ? (
                <div className="grid grid-cols-2 gap-3" data-testid="adm-wh-amounts">
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-[0.69rem] font-semibold text-muted">{W.expectedL}</dt>
                    <dd className="m-0 font-bold tabular-nums" data-testid="adm-wh-expected">{expected.length ? expected.map((x) => money(x.amountMinor, x.currency, lang)).join(W.or) : '—'}</dd>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-[0.69rem] font-semibold text-muted">{W.receivedL}</dt>
                    <dd className="m-0 font-bold tabular-nums text-bad" data-testid="adm-wh-received">{money(received.amountMinor, received.currency, lang)}</dd>
                  </div>
                  {diff !== null && diff !== 0 ? (
                    <div className="col-span-2 flex flex-col gap-0.5">
                      <dt className="text-[0.69rem] font-semibold text-muted">{W.diffL}</dt>
                      <dd className="m-0 tabular-nums" data-testid="adm-wh-diff">{`${diff > 0 ? '+' : '−'}${money(Math.abs(diff), received.currency, lang)}`}</dd>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </dl>
            {!waits ? <p className="m-0 text-[0.85rem] text-muted" role="status" data-testid="adm-wh-gone">{fill(W.gone, { status: statusText })}</p> : null}
            {waits && !waiting ? <p className="m-0 text-[0.85rem] text-muted" data-testid="adm-wh-effect">{received && data.reason === 'amount_or_currency_mismatch' ? W.effect : W.mayNotApply}</p> : null}
          </div>
        )}
        {waiting ? (
          <div className="rounded-xl border border-[#EBD3A6] bg-[#FDF8EE] px-4 py-3 text-[0.85rem] text-[#7A4A0C] dark:border-[#6b5428] dark:bg-[#2a2416] dark:text-[#F0C987]" role="status" data-testid="adm-wh-waiting">
            <p className="m-0 font-bold">{W.waiting}</p>
            {waiting.lastError ? <p className="m-0 mt-1">{fill(W.waitingWhy, { why: reasonText(T, waiting.lastError) })}</p> : null}
          </div>
        ) : (
          <ReasonField
            id="adm-wh-note"
            testId="adm-wh-note"
            label={W.noteL}
            hint={T.confirm.reasonHint}
            placeholder={W.notePh}
            value={note}
            onChange={setNote}
            disabled={busy}
          />
        )}
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          {waiting ? (
            <DialogClose asChild><Button variant="secondary" data-testid="adm-wh-close">{W.close}</Button></DialogClose>
          ) : (
            <>
              <DialogClose asChild><Button variant="secondary" disabled={busy}>{T.cancel}</Button></DialogClose>
              <Button disabled={!data || !waits || !reasonOk(note) || busy} onClick={() => void approve()} data-testid="adm-wh-confirm">
                {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
                {W.confirm}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
