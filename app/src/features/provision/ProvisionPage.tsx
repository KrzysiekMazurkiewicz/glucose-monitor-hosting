import { Check, Copy, ExternalLink, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useApi } from '@/api/context';
import { isAbort, isSessionLost, toProblem } from '@/api/problem';
import type { MeDto, ProblemDetails, ProvisionStep } from '@/api/types';
import { Banner } from '@/components/Banner';
import { LegacyHostNote } from '@/components/LegacyHostNote';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Progress } from '@/components/ui/progress';
import { config } from '@/config';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';

/** the steps shown in the list; `rolling_back` / `rolled_back` are not steps of their own – they mark a failed run that the backend is cleaning up / has cleaned up */
type ListedStep = Exclude<ProvisionStep, 'rolling_back' | 'rolled_back'>;
const STEP_ORDER: ListedStep[] = ['capacity', 'mongo', 'container', 'probe', 'done'];

const STEP_KEYS: Record<ListedStep, string> = {
  capacity: 'pv_capacity',
  mongo: 'pv_db',
  container: 'pv_container',
  probe: 'pv_probe',
  done: 'pv_ready',
};

type StepStatus = 'waiting' | 'running' | 'done' | 'failed';
interface View {
  state: 'running' | 'ready' | 'failed';
  /** the backend is removing what the failed run had created (`provision_step = rolling_back`); polling goes on */
  rollingBack?: boolean;
  /** the backend already removed what the failed run had created (`provision_step = rolled_back`) */
  rolledBack?: boolean;
  steps: { code: ListedStep; status: StepStatus }[];
  url: string;
  legacyHost: string | null;
  legacyUntil: string | null;
}

/**
 * The step list during and after a rollback keeps what the customer has already seen (done steps stay done, the running one turns failed) instead of
 * resetting – the saga does not say which step broke, and a list that jumps around would flicker. Without history (page opened mid-rollback) all steps wait.
 */
function frozenSteps(prev: View | null): View['steps'] {
  if (!prev) return STEP_ORDER.map((code) => ({ code, status: 'waiting' as const }));
  return prev.steps.map((s) => ({ code: s.code, status: s.status === 'running' ? ('failed' as const) : s.status }));
}

/** The backend has no provisioning endpoint: progress is derived from GET /v1/me (instance.state + instance.provisioning.step). */
function toView(me: MeDto, prev: View | null): View {
  const ins = me.instance;
  const url = ins?.url ?? '';
  const legacyHost = ins?.legacyHost ?? null;
  const legacyUntil = ins?.legacyUntil ?? null;
  if (ins?.state === 'online') return { state: 'ready', url, legacyHost, legacyUntil, steps: STEP_ORDER.map((code) => ({ code, status: 'done' as const })) };
  const step = ins?.provisioning?.step;
  if (step === 'rolling_back') return { state: 'running', rollingBack: true, url, legacyHost, legacyUntil, steps: frozenSteps(prev) };
  if (step === 'rolled_back') return { state: 'failed', rolledBack: true, url, legacyHost, legacyUntil, steps: frozenSteps(prev) };
  const failed = ins?.state === 'failed' || !!ins?.provisioning?.failed;
  // an unknown / null step = not started (or a newer backend value): start of the list; `done` = the last item, finishing until the instance reports online
  const known = step ? STEP_ORDER.indexOf(step) : -1;
  const at = Math.max(0, known);
  return {
    state: failed ? 'failed' : 'running',
    url,
    legacyHost,
    legacyUntil,
    steps: STEP_ORDER.map((code, i) => ({
      code,
      status: i < at ? 'done' : i === at ? (failed ? 'failed' : 'running') : 'waiting',
    })),
  };
}

/** Instance set-up with live progress. Polls GET /v1/me; announces each step politely. */
export function ProvisionPage() {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const nav = useNavigate();
  const { announce, toast } = useLive();
  const [data, setData] = useState<View | null>(null);
  const [error, setError] = useState<ProblemDetails | null>(null);
  const [tick, setTick] = useState(0);
  const lastAnnounced = useRef('');
  const last = useRef<View | null>(null);
  const readyRef = useRef<HTMLDivElement>(null);
  const failRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctl = new AbortController();
    let timer: number | undefined;
    let errors = 0;
    const run = async () => {
      try {
        const me = await api.getMe({ signal: ctl.signal });
        if (ctl.signal.aborted) return;
        errors = 0;
        setError(null);
        const v = toView(me, last.current);
        last.current = v;
        setData(v);
        if (v.state === 'running') timer = window.setTimeout(() => void run(), config.pollMs);
      } catch (e) {
        if (isAbort(e) || ctl.signal.aborted) return;
        const p = toProblem(e);
        if (isSessionLost(p)) {
          nav('/login', { replace: true, state: { reason: 'expired' } });
          return;
        }
        errors += 1;
        if (p.code === 'network_error' && errors < 5) {
          timer = window.setTimeout(() => void run(), config.pollMs * 2);
          return;
        }
        setError(p);
      }
    };
    void run();
    return () => {
      ctl.abort();
      window.clearTimeout(timer);
    };
  }, [api, nav, tick]);

  // announce progress (one polite message per change) and move focus on the terminal states
  useEffect(() => {
    if (!data) return;
    const done = data.steps.filter((s) => s.status === 'done').length;
    const running = data.steps.find((s) => s.status === 'running' || s.status === 'failed');
    const msg =
      data.state === 'ready'
        ? t('pv_ready_h')
        : data.state === 'failed'
          ? t('pv_failed_h')
          : data.rollingBack
            ? t('pv_rolling_back')
            : `${t('pv_steps_done', { done, total: data.steps.length })}${running ? ` – ${tl(t, STEP_KEYS[running.code])}` : ''}`;
    if (msg !== lastAnnounced.current) {
      lastAnnounced.current = msg;
      announce(msg);
    }
  }, [data, announce, t]);

  useEffect(() => {
    if (data?.state === 'ready') readyRef.current?.focus();
    if (data?.state === 'failed') failRef.current?.focus();
  }, [data?.state]);

  const total = data?.steps.length ?? 5;
  const done = data?.steps.filter((s) => s.status === 'done').length ?? 0;
  const pct = data?.state === 'ready' ? 100 : Math.min(99, Math.round(((done + 0.5) / total) * 100));

  return (
    <Page narrow={760}>
      <Card className="p-6 sm:p-8">
        <PageHeading title={t('pv_h')} announceTitle={false} />
        <p className="text-muted">{t('pv_p')}</p>
        {error ? (
          <ProblemAlert
            problem={error}
            onRetry={() => {
              setError(null);
              setTick((n) => n + 1);
            }}
          />
        ) : null}
        <Progress value={data ? pct : 0} aria-label={t('pv_h')} aria-valuetext={t('pv_steps_done', { done, total })} data-testid="prov-progress" />
        {/* until the first status arrives: placeholders, not an all-"waiting" list (that would claim nothing has happened yet) */}
        {!data ? (
          <div className="my-5 grid gap-2.5" aria-busy="true" data-testid="prov-steps-loading">
            {STEP_ORDER.map((code) => <Skeleton key={code} className="h-[58px] rounded-xl" />)}
          </div>
        ) : null}
        {data ? <ol className="my-5 grid list-none gap-2.5 p-0" data-testid="prov-steps">
          {data.steps.map((s) => {
            const name = tl(t, STEP_KEYS[s.code]);
            const statusText = s.status === 'done' ? t('pv_done') : s.status === 'running' ? t('pv_running') : s.status === 'failed' ? t('pv_failed_badge') : t('pv_waiting');
            return (
              <li
                key={s.code}
                data-status={s.status}
                className={cn(
                  'flex min-h-[60px] items-center gap-3.5 rounded-xl border-2 border-border bg-surface px-4 py-3',
                  s.status === 'running' && 'border-primary bg-primary-soft',
                  s.status === 'failed' && 'border-bad bg-bad-bg',
                  s.status === 'waiting' && 'text-muted',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'grid h-8 w-8 shrink-0 place-items-center rounded-full border-2 border-input-border bg-surface2 text-muted',
                    s.status === 'done' && 'border-ok bg-ok text-surface dark:text-[#0d191c]',
                    s.status === 'running' && 'border-primary bg-transparent text-primary',
                    s.status === 'failed' && 'border-bad bg-bad text-surface dark:text-[#3a0a12]',
                  )}
                >
                  {s.status === 'done' ? <Check className="h-4 w-4" strokeWidth={3} /> : s.status === 'running' ? <Loader2 className="h-4 w-4 animate-spin" /> : s.status === 'failed' ? <X className="h-4 w-4" strokeWidth={3} /> : null}
                </span>
                <span className="min-w-0 flex-1 font-semibold">
                  {name}
                  <span className="block text-[0.88rem] font-normal text-muted">{tl(t, `${STEP_KEYS[s.code]}_d`)}</span>
                </span>
                <Badge tone={s.status === 'done' ? 'ok' : s.status === 'running' ? 'info' : s.status === 'failed' ? 'bad' : 'neutral'}>{statusText}</Badge>
              </li>
            );
          })}
        </ol> : null}

        {data?.rollingBack ? (
          <Banner tone="warn" role="status" title={t('pv_rolling_back')} data-testid="prov-rolling-back">
            <p>{t('pv_rolling_back_p')}</p>
          </Banner>
        ) : null}

        {data?.state === 'failed' ? (
          <div ref={failRef} tabIndex={-1} className="outline-hidden">
            <Banner tone="bad" role="alert" title={t('pv_failed_h')} data-testid="prov-failed">
              <p>{data.rolledBack ? t('pv_rolled_back_p') : t('pv_failed_p')}</p>
              <a href={`mailto:${config.supportEmail}`} className={cn(buttonVariants({ variant: 'secondary' }), 'mt-2 no-underline')} data-testid="contact-support">{t('susp_contact')}</a>
            </Banner>
          </div>
        ) : null}

        {data?.state === 'ready' ? (
          <div ref={readyRef} tabIndex={-1} className="rounded-lg border-2 border-ok bg-ok-bg p-[22px] outline-hidden" data-testid="prov-ready">
            <h2 className="mb-1.5 flex items-center gap-2 text-[1.5rem]"><Check aria-hidden="true" className="h-6 w-6" />{t('pv_ready_h')}</h2>
            <p className="m-0">{t('pv_ready_p')}</p>
            <div className="my-3 flex flex-wrap items-center gap-2 rounded-[10px] border border-border bg-surface px-3.5 py-3 font-mono wrap-anywhere">
              <span className="min-w-0 flex-1" data-testid="instance-url">{data.url}</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  void navigator.clipboard?.writeText(data.url).catch(() => undefined);
                  toast(t('copied'));
                }}
              >
                <Copy aria-hidden="true" className="h-4 w-4" />
                {t('copy')}
              </Button>
            </div>
            <div className="flex flex-wrap gap-3">
              <a href={data.url} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants(), 'no-underline')}>
                <ExternalLink aria-hidden="true" className="h-4 w-4" />
                {t('open_ns')}
                <span className="sr-only"> {t('new_tab')}</span>
              </a>
              <Link to="/dashboard" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('go_dash')}</Link>
            </div>
            <LegacyHostNote host={data.legacyHost} until={data.legacyUntil} lang={i18n.language} />
            <p className="mb-0 mt-3.5 text-[0.9rem] text-muted">{t('pv_next')}</p>
          </div>
        ) : null}
      </Card>
    </Page>
  );
}
