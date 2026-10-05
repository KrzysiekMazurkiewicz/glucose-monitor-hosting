import { CircleCheck, CircleX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AlertActResult, ProblemDetails } from '@/api/types';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/*
 * /alerts/act?token=…&action=ack – the link from the alarm e-mail (also /#/alerts/act, normalised in lib/hashRoute). Posts the action
 * with the channel token (no sign-in: the recipient may have no account) and shows the backend's answer; "Undo" is one click away.
 */
const T = {
  pl: { h: 'Alarm GlucareHub', working: 'Zapisuję…', undo: 'Cofnij', ack: 'Zajmuję się', snooze: 'Drzemka', panel: 'Otwórz panel', dead: 'Ten link wygasł albo jest nieprawidłowy. Otwórz panel, żeby zobaczyć alarm.', note: 'To dodatkowe powiadomienie – alarmy aplikacji CGM zostaw włączone.' },
  en: { h: 'GlucareHub alarm', working: 'Saving…', undo: 'Undo', ack: 'On it', snooze: 'Snooze', panel: 'Open the panel', dead: 'This link has expired or is invalid. Open the panel to see the alarm.', note: 'This is an extra notification – keep your CGM app alarms on.' },
};

export function AlertActPage() {
  const { i18n } = useTranslation();
  const L = i18n.language.startsWith('pl') ? T.pl : T.en;
  const api = useApi();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const first = (params.get('action') ?? 'ack') as 'ack' | 'snooze' | 'undo';
  const [result, setResult] = useState<AlertActResult | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  async function act(action: 'ack' | 'snooze' | 'undo') {
    setBusy(true);
    setProblem(null);
    try {
      setResult(await api.actOnAlert({ token, action }));
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (started.current || !token) return;
    started.current = true;
    void act(['ack', 'snooze', 'undo'].includes(first) ? first : 'ack');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const dead = !token || problem?.code === 'invalid_token' || problem?.code === 'alert_not_found';
  return (
    <Page narrow>
      <section className="mx-auto flex max-w-[520px] flex-col gap-4 rounded-2xl border border-border bg-surface p-6" data-testid="alert-act">
        <h1 className="m-0 text-[1.4rem] font-extrabold tracking-[-0.02em]">{L.h}</h1>
        {busy && !result ? <p className="m-0 text-muted" role="status">{L.working}</p> : null}
        {dead ? <p className="m-0 flex items-start gap-2 text-[0.95rem]" data-testid="alert-act-dead"><CircleX aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-warn" />{L.dead}</p> : problem ? <ProblemAlert problem={problem} /> : null}
        {result ? (
          <p className="m-0 flex items-start gap-2 text-[1.05rem] font-semibold" role="status" data-testid="alert-act-result" data-ok={result.ok}>
            {result.ok ? <CircleCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-primary" /> : null}
            {result.message}
          </p>
        ) : null}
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
