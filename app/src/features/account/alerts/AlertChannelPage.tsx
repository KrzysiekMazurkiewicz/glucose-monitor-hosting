import { CircleCheck, CircleX } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { alertChannelText, type Mode } from './alertChannelText';

/*
 * /alerts/confirm#token=… and /alerts/unsubscribe#token=… – the links a recipient of alarms gets by e-mail (AUD-006; also /#/alerts/…?token=…, normalised in lib/hashRoute,
 * which keeps the token in the URL fragment). The recipient may have no account, so no sign-in. Like /alerts/act, opening the page changes NOTHING: one button posts
 * the token (POST /v1/alerts/confirm or /v1/alerts/unsubscribe), so a link scanner that opens the page cannot confirm or unsubscribe anybody. No data of the person
 * on the page – only what the link does.
 */
export function AlertChannelPage({ mode }: { mode: Mode }) {
  const { i18n } = useTranslation();
  const L = alertChannelText(i18n.language);
  const api = useApi();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token') ?? params.get('token') ?? '';
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  /** a double click posts once */
  const inFlight = useRef(false);

  async function go() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    try {
      if (mode === 'confirm') await api.confirmAlertChannel({ token });
      else await api.unsubscribeAlertChannel({ token });
      setDone(true);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const code = problem?.code;
  const dead = !token || code === 'invalid_token' || code === 'token_expired' || code === 'token_used';
  const deadText = code === 'token_used' ? L.used : code === 'token_expired' ? L.expired : L.dead;
  return (
    <Page narrow>
      <section className="mx-auto flex max-w-[520px] flex-col gap-4 rounded-2xl border border-border bg-surface p-6" data-testid="alert-channel" data-mode={mode}>
        <h1 className="m-0 text-[1.4rem] font-extrabold tracking-[-0.02em]">{L.h}</h1>
        {!done && !dead ? (
          <div className="flex flex-col gap-3" data-testid="alert-channel-ask">
            <p className="m-0 text-[0.95rem]">{L.ask[mode]}</p>
            <Button className="self-start" variant={mode === 'unsubscribe' ? 'secondary' : 'primary'} disabled={busy} onClick={() => void go()} data-testid="alert-channel-confirm">{L.button[mode]}</Button>
            <p className="m-0 text-[0.8rem] text-muted">{L.noSave}</p>
          </div>
        ) : null}
        {busy ? <p className="m-0 text-muted" role="status">{L.working}</p> : null}
        {dead ? (
          <p className="m-0 flex items-start gap-2 text-[0.95rem]" data-testid="alert-channel-dead" data-code={code ?? 'no_token'}>
            {code === 'token_used' ? <CircleCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-primary" /> : <CircleX aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-warn" />}{deadText}
          </p>
        ) : problem ? <ProblemAlert problem={problem} /> : null}
        {done ? (
          <div className="flex flex-col gap-2" role="status" data-testid="alert-channel-done">
            <p className="m-0 flex items-start gap-2 text-[1.05rem] font-semibold"><CircleCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-primary" />{L.done[mode]}</p>
            <p className="m-0 text-[0.9rem] text-muted">{L.doneHint[mode]}</p>
          </div>
        ) : null}
        <p className="m-0 text-[0.8rem] text-muted">{L.note}</p>
      </section>
    </Page>
  );
}

export function AlertConfirmPage() {
  return <AlertChannelPage mode="confirm" />;
}

export function AlertUnsubscribePage() {
  return <AlertChannelPage mode="unsubscribe" />;
}
