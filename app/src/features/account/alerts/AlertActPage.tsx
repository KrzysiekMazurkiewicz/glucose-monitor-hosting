import { CircleCheck, CircleX } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AlertActResult, ProblemDetails } from '@/api/types';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { alertActText, type Act } from './alertActText';

/*
 * /alerts/act?action=ack#token=… – the link from the alarm e-mail (also /#/alerts/act?token=…, normalised in lib/hashRoute, which moves the token into the
 * URL fragment: a query token would travel in the Referer of later requests and into the access log). Opening the page changes
 * NOTHING: it shows what the link would do and one button. Only the click posts the action with the channel token (no sign-in: the recipient
 * may have no account), so a link scanner that opens the page and runs its script cannot acknowledge an alarm nobody looked at. After the answer
 * "Undo" (and "On it" again) are explicit buttons too.
 */
const ACTS: readonly Act[] = ['ack', 'snooze', 'undo'];

export function AlertActPage() {
  const { i18n } = useTranslation();
  const L = alertActText(i18n.language);
  const api = useApi();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  // the fragment first (where lib/hashRoute keeps it); a token still in the query (a link opened before it was moved) works too
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token') ?? params.get('token') ?? '';
  const asked = params.get('action');
  const first: Act = ACTS.includes(asked as Act) ? (asked as Act) : 'ack';
  const [result, setResult] = useState<AlertActResult | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  /** a second tap while the first request is on its way (a double click) saves nothing twice */
  const inFlight = useRef(false);

  async function act(action: Act) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    try {
      setResult(await api.actOnAlert({ token, action }));
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const dead = !token || problem?.code === 'invalid_token' || problem?.code === 'alert_not_found';
  return (
    <Page narrow>
      <section className="mx-auto flex max-w-[520px] flex-col gap-4 rounded-2xl border border-border bg-surface p-6" data-testid="alert-act">
        <h1 className="m-0 text-[1.4rem] font-extrabold tracking-[-0.02em]">{L.h}</h1>
        {!result && !dead ? (
          <div className="flex flex-col gap-3" data-testid="alert-act-ask" data-action={first}>
            <p className="m-0 text-[0.95rem]">{L.ask[first]}</p>
            <Button className="self-start" disabled={busy} onClick={() => void act(first)} data-testid="alert-act-confirm">{L.confirm[first]}</Button>
            <p className="m-0 text-[0.8rem] text-muted" data-testid="alert-act-nosave">{L.noSave}</p>
          </div>
        ) : null}
        {busy ? <p className="m-0 text-muted" role="status">{L.working}</p> : null}
        {dead ? <p className="m-0 flex items-start gap-2 text-[0.95rem]" data-testid="alert-act-dead"><CircleX aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-warn" />{L.dead}</p> : problem ? <ProblemAlert problem={problem} /> : null}
        {result ? (
          <p className="m-0 flex items-start gap-2 text-[1.05rem] font-semibold" role="status" data-testid="alert-act-result" data-ok={result.ok}>
            {result.ok ? <CircleCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-primary" /> : null}
            {result.message}
          </p>
        ) : null}
        {/* "On it" / snooze from an alarm that is already over (a new episode of the rule may be on): nothing changed, no buttons here */}
        {result?.reason === 'over' ? <p className="m-0 text-[0.9rem] text-muted" data-testid="alert-act-over">{L.overHint}</p> : null}
        {result && !dead ? (
          <div className="flex flex-wrap gap-2">
            {result.reason === 'acked' || result.reason === 'snoozed' ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act('undo')} data-testid="alert-act-undo">{L.undo}</Button> : null}
            {result.reason === 'undone' || (result.reason === 'already' && first !== 'ack') ? <Button size="sm" disabled={busy} onClick={() => void act('ack')} data-testid="alert-act-ack">{L.ack}</Button> : null}
          </div>
        ) : null}
        <Link to="/dashboard/alerts" className={cn(buttonVariants({ size: 'sm', variant: 'ghost' }), 'self-start no-underline')}>{L.panel}</Link>
        <p className="m-0 text-[0.8rem] text-muted">{L.note}</p>
      </section>
    </Page>
  );
}
