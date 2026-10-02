import { Loader2, ShieldAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { InstancePrefsDto, InstancePrefsUpdate, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useAsync } from '@/lib/async';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { nsText } from './nsText';
import { fill } from './text';

/*
 * Person settings (Osoby): the journal in Nightscout (on by default – meals and insulin as text notes), carbs and
 * insulin as values (off by default; an explicit confirmation; unavailable while the person uses a loop) and reading
 * the therapy (profile, temp basals – read-only). GET / PUT /v1/me/instance/preferences.
 */

function Switch({ checked, disabled, onChange, label, describedBy, testId }: { checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string; describedBy: string; testId: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      data-testid={testId}
      className={cn(
        'relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-primary' : 'bg-border',
      )}
    >
      <span aria-hidden="true" className={cn('absolute top-1 h-5 w-5 rounded-full bg-surface shadow transition-[left]', checked ? 'left-6' : 'left-1')} />
    </button>
  );
}

export function NightscoutPrefs({ subscriptionId }: { subscriptionId: string }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const T = nsText(lang).prefs;
  const api = useApi();
  const { toast } = useLive();
  const uid = useId();
  const prefs = useAsync<InstancePrefsDto>((signal) => api.getInstancePrefs(subscriptionId, { signal }), [api, subscriptionId]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [ack, setAck] = useState(false);

  async function save(body: InstancePrefsUpdate) {
    setBusy(true);
    setProblem(null);
    try {
      prefs.setData(await api.updateInstancePrefs(body, subscriptionId));
      toast(T.saved);
      return true;
    } catch (e) {
      setProblem(toProblem(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const p = prefs.data;
  const row = 'flex items-start justify-between gap-4 border-t border-border py-4 first:border-t-0 first:pt-0';
  return (
    <Card className="min-w-0" data-testid="ns-prefs">
      <CardTitle>{T.title}</CardTitle>
      <p className="mb-4 mt-1 text-[0.92rem] text-muted">{T.intro}</p>
      {problem ? <ProblemAlert problem={problem} className="!mb-3" /> : null}
      {prefs.status === 'error' && !p ? (
        <ProblemAlert problem={prefs.error} onRetry={prefs.reload} className="!mb-0" />
      ) : !p ? (
        <div className="grid gap-3" aria-busy="true"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
      ) : (
        <div className="flex flex-col">
          <div className={row}>
            <div className="min-w-0">
              <b className="block">{T.journalH}</b>
              <p id={`${uid}-j`} className="m-0 text-[0.88rem] text-muted">{T.journalP}</p>
              {p.journalToNightscout ? (
                <p className="m-0 mt-1.5 text-[0.8rem] text-muted" data-testid="ns-sync-state">
                  {p.sync.failing ? <span className="font-semibold text-g-high">{fill(T.syncFailing, { n: p.sync.failing })} </span> : p.sync.pending ? `${fill(T.syncPending, { n: p.sync.pending })} ` : null}
                  {p.sync.lastSyncedAt ? fill(T.syncLast, { time: formatDateTime(p.sync.lastSyncedAt, lang) }) : null}
                </p>
              ) : null}
            </div>
            <Switch checked={p.journalToNightscout} disabled={busy} onChange={(v) => void save({ journalToNightscout: v })} label={T.journalH} describedBy={`${uid}-j`} testId="ns-journal" />
          </div>
          <div className={row}>
            <div className="min-w-0">
              <b className="block">{T.valuesH}</b>
              <p id={`${uid}-v`} className="m-0 text-[0.88rem] text-muted">{T.valuesP}</p>
              {p.loop.detected && !p.valuesToNightscout ? (
                <p className="m-0 mt-2 flex items-start gap-2 rounded-lg bg-g-high-bg px-3 py-2 text-[0.85rem] font-semibold text-g-high" data-testid="ns-values-loop">
                  <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{fill(T.valuesLoop, { app: p.loop.app ?? 'AAPS' })}
                </p>
              ) : p.valuesToNightscout && !p.valuesActive ? (
                <p className="m-0 mt-2 flex items-start gap-2 rounded-lg bg-g-high-bg px-3 py-2 text-[0.85rem] font-semibold text-g-high" data-testid="ns-values-paused">
                  <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{fill(T.valuesLoopPaused, { app: p.loop.app ?? 'AAPS' })}
                </p>
              ) : !p.journalToNightscout ? (
                <p className="m-0 mt-1.5 text-[0.8rem] text-muted">{T.valuesNeedsJournal}</p>
              ) : null}
            </div>
            <Switch
              checked={p.valuesToNightscout}
              disabled={busy || !p.journalToNightscout || (p.loop.detected && !p.valuesToNightscout)}
              onChange={(v) => {
                if (v) {
                  setAck(false);
                  setConfirm(true);
                } else void save({ valuesToNightscout: false });
              }}
              label={T.valuesH}
              describedBy={`${uid}-v`}
              testId="ns-values"
            />
          </div>
          <div className={row}>
            <div className="min-w-0">
              <b className="block">{T.therapyH}</b>
              <p id={`${uid}-t`} className="m-0 text-[0.88rem] text-muted">{T.therapyP}</p>
            </div>
            <Switch checked={p.readTherapy} disabled={busy} onChange={(v) => void save({ readTherapy: v })} label={T.therapyH} describedBy={`${uid}-t`} testId="ns-therapy" />
          </div>
        </div>
      )}
      {confirm ? (
        <Dialog open onOpenChange={(o) => { if (!busy) setConfirm(o); }}>
          <DialogContent title={T.confirmTitle} data-testid="ns-values-confirm">
            <p className="m-0">{T.confirmP1}</p>
            <p className="m-0 text-muted">{T.confirmP2}</p>
            <label className="flex items-start gap-2.5 rounded-xl border-2 border-border p-3">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1 h-4 w-4 accent-[var(--primary)]" data-testid="ns-values-ack" />
              <span className="font-semibold">{T.confirmCheck}</span>
            </label>
            {problem ? <ProblemAlert problem={problem} className="!mb-0" /> : null}
            <div className="flex flex-wrap justify-end gap-3">
              <DialogClose asChild><Button variant="secondary" disabled={busy}>{T.cancel}</Button></DialogClose>
              <Button
                disabled={!ack || busy}
                data-testid="ns-values-yes"
                onClick={() => void save({ valuesToNightscout: true, confirmValues: true }).then((ok) => { if (ok) setConfirm(false); })}
              >
                {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
                {T.confirmYes}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </Card>
  );
}
