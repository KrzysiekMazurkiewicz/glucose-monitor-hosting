import { Check, ChevronDown, ChevronUp, CircleCheck, Minus } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useApi } from '@/api/context';
import type { MeDto, OnboardingStepDto, OnboardingStepKey } from '@/api/types';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/features/auth/AuthContext';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { formatDate } from '@/lib/format';
import { currentPushSubscription } from '@/lib/push';
import { cn } from '@/lib/utils';
import { firstStepsNavText } from './firstStepsNavText';
import { firstStepsText, type FirstStepsText } from './firstStepsText';
import { personName } from './live/model';
import { fill } from './live/text';
import { useNow } from './live/hooks';
import { InstallDialog } from './onboarding/InstallDialog';
import { InvitePanel } from './onboarding/InvitePanel';
import { useOnboarding } from './onboarding/useOnboarding';

/** "X ago" for the last reading of a person whose readings stopped (same wording as Źródła danych) */
function agoText(iso: string, now: number, F: FirstStepsText): string {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return F.source.ago.now;
  if (m < 60) return fill(F.source.ago.min, { n: m });
  if (m < 48 * 60) return fill(F.source.ago.h, { n: Math.round(m / 60) });
  return fill(F.source.ago.d, { n: Math.round(m / 1440) });
}

/*
 * `/dashboard/steps` – "Pierwsze kroki". Every step is computed by the server from real data (GET /v1/me/onboarding, P3): a person exists,
 * a reading arrived in the last 24 h, the "no data" alarm is on AND reaches a recipient ("almost done" when it is on but reaches nobody),
 * at least two people receive alarms (any channel), push notifications are turned on for a device (or the app was opened from the home screen
 * when the server has no push keys), the on-call schedule is on (family plans). The push texts say only what is true: "turned on for a device" is
 * what the account holds, "alarms will arrive" is promised only when the server really sends them (`channels.push`), and a server without keys
 * never mentions push alarms. Every step has a button to the place where it is done; nothing is
 * "coming soon". Optional steps can be skipped; the whole list can be collapsed and hidden from the menu (the way back sits under Help).
 */

const DAY = 86_400_000;
const COLLAPSE_KEY = 'gh-first-steps-collapsed';

/** per-device convenience only: whether the list is folded (storage may be blocked, then the list stays open) */
function useCollapsed(): [boolean, (v: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try { return window.localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; }
  });
  return [
    collapsed,
    (v) => {
      setCollapsed(v);
      try { window.localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); } catch { /* storage unavailable */ }
    },
  ];
}

export function FirstStepsPage() {
  const api = useApi();
  const { session } = useAuth();
  const nav = useNavigate();
  useEffect(() => {
    if (session && !session.authenticated) nav('/login', { replace: true });
  }, [session, nav]);
  const me = useAsync((signal) => (session?.authenticated && session.role === 'customer' ? api.getMe({ signal }) : Promise.resolve(null)), [api, session?.authenticated, session?.role]);
  return (
    <AccountShell current="steps" me={me.data}>
      <FirstStepsBody me={me.data} />
    </AccountShell>
  );
}

function Mark({ state, n, F }: { state: OnboardingStepDto['state']; n: number; F: FirstStepsText }) {
  if (state === 'done') {
    return (
      <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
        <Check aria-hidden="true" className="h-4 w-4" strokeWidth={3} />
        <span className="sr-only">{F.stateDone}</span>
      </span>
    );
  }
  if (state === 'skipped') {
    return (
      <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full border-2 border-border text-muted">
        <Minus aria-hidden="true" className="h-4 w-4" strokeWidth={3} />
        <span className="sr-only">{F.skipped}</span>
      </span>
    );
  }
  return <span aria-hidden="true" className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full border-2 border-primary text-[0.8rem] font-bold text-primary">{n}</span>;
}

function StepRow({ step, n, F, title, body, actions, panel }: { step: OnboardingStepDto; n: number; F: FirstStepsText; title: string; body: ReactNode; actions?: ReactNode; panel?: ReactNode }) {
  const quiet = step.state !== 'todo';
  return (
    <li data-testid={`first-step-${step.key}`} data-state={step.state} data-almost={step.almost ? 'true' : undefined} className="border-b border-border last:border-0">
      <div className="grid grid-cols-[30px_minmax(0,1fr)] items-start gap-x-4 gap-y-3 px-[22px] py-[18px] sm:grid-cols-[30px_minmax(0,1fr)_auto]">
        <Mark state={step.state} n={n} F={F} />
        <div className="flex min-w-0 flex-col gap-0.5 pt-[3px]">
          <span className="flex flex-wrap items-center gap-2 text-[0.95rem] font-bold">
            <span className={cn(quiet && 'text-muted', step.state === 'done' && 'line-through')}>{title}</span>
            {step.almost && step.state === 'todo' ? <span className="rounded-full bg-warn-bg px-2 py-px text-[0.65rem] font-bold uppercase tracking-[0.04em] text-foreground" data-testid="first-step-almost">{F.alarm.almostBadge}</span> : null}
            {step.optional && step.state === 'todo' ? <span className="rounded-full border border-border px-2 py-px text-[0.65rem] font-bold uppercase tracking-[0.04em] text-muted">{F.optional}</span> : null}
            {step.state === 'skipped' ? <span className="rounded-full border border-border px-2 py-px text-[0.65rem] font-bold uppercase tracking-[0.04em] text-muted">{F.skipped}</span> : null}
          </span>
          <span className="text-[0.8rem] text-muted">{body}</span>
        </div>
        {actions ? <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:row-start-1 sm:self-center">{actions}</div> : null}
      </div>
      {panel}
    </li>
  );
}

function FirstStepsBody({ me }: { me: MeDto | null | undefined }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const F = firstStepsText(lang);
  const ob = useOnboarding();
  const { toast } = useLive();
  const listId = useId();
  const hintId = useId();
  const [collapsed, setCollapsed] = useCollapsed();
  /** recipients the account had when the invite panel opened; null = closed */
  const [invite, setInvite] = useState<number | null>(null);
  const [installOpen, setInstallOpen] = useState(false);
  const [pushNote, setPushNote] = useState<string | null>(null);
  /** this browser holds a push subscription (decides whether "turn off on this device" is offered); the account's count says when to look again */
  const [here, setHere] = useState(false);
  const accountDevices = ob.state?.steps.find((x) => x.key === 'app')?.pushDevices ?? 0;
  useEffect(() => {
    let alive = true;
    void currentPushSubscription().then((sub) => { if (alive) setHere(!!sub); });
    return () => { alive = false; };
  }, [accountDevices]);
  /** "last reading X ago" ticks every half minute, like Źródła danych */
  const now = useNow(30_000);
  const st = ob.state;

  const heading = (
    <div className="flex flex-col gap-1">
      <span className="text-[0.8rem] text-muted">{F.kicker}</span>
      <PageHeading title={F.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
    </div>
  );
  if (!st) {
    return (
      <div className="flex flex-col gap-5" aria-busy={ob.loading} data-testid="first-steps-loading">
        {heading}
        {ob.loadError ? (
          <ProblemAlert problem={ob.loadError} onRetry={ob.reload} />
        ) : (
          <>
            <p role="status" className="m-0 text-muted">{F.loading}</p>
            <Skeleton className="h-48 w-full rounded-xl" />
          </>
        )}
      </div>
    );
  }

  const stepName = (key: OnboardingStepKey): string => ({ person: F.person.h, source: F.source.h, no_data_alarm: F.alarm.h, second_caregiver: F.caregiver.h, app: F.app.h, shifts: F.shifts.h })[key];
  const names = (me?.instances ?? (me?.instance ? [{ instance: me.instance }] : [])).map((x) => x.instance?.subdomain).filter((x): x is string => !!x).map(personName);
  const people = names.length ? new Intl.ListFormat(lang, { type: 'conjunction' }).format(names) : '';
  const pillLeaves = st.completedAt ? formatDate(new Date(Date.parse(st.completedAt) + 3 * DAY), lang) : '';

  async function skip(step: OnboardingStepDto, skipped: boolean) {
    if (step.key !== 'second_caregiver' && step.key !== 'app' && step.key !== 'shifts') return;
    const next = await ob.update({ skip: { step: step.key, skipped } });
    if (next) toast(fill(skipped ? F.skippedToast : F.restoredToast, { step: stepName(step.key) }));
    if (skipped && step.key === 'second_caregiver') setInvite(null);
  }
  async function hide() {
    const next = await ob.update({ dismissed: true });
    if (next) toast(F.hiddenToast);
  }
  async function showAgain() {
    const next = await ob.update({ dismissed: false });
    if (next) toast(firstStepsNavText(lang).shownToast);
  }
  async function turnOnAlarm() {
    const next = await ob.enableAlarm();
    if (next) toast(F.alarm.enabledToast);
  }
  /** push on this device: the server state refreshes on success; the other outcomes are explained under the step */
  async function turnOnPush() {
    setPushNote(null);
    const outcome = await ob.enablePush();
    if (outcome === 'ok') {
      setHere(true);
      toast(F.app.pushToast);
    } else {
      setPushNote(outcome === 'denied' ? F.app.pushDenied : outcome === 'dismissed' ? F.app.pushDismissed : outcome === 'unsupported' ? F.app.pushUnsupported : F.app.pushFailed);
    }
  }
  /** push off on this device: the device leaves the account and the browser unsubscribes (a shared computer must not keep receiving the alarms) */
  async function turnOffPush() {
    setPushNote(null);
    const had = await ob.disablePush();
    setHere(false);
    if (had) toast(F.app.pushOffToast);
  }

  const skipButton = (step: OnboardingStepDto) =>
    step.state === 'skipped' ? (
      <Button size="sm" variant="ghost" disabled={ob.busy} onClick={() => void skip(step, false)} data-testid={`first-step-restore-${step.key}`}>{F.restore}</Button>
    ) : step.state === 'todo' ? (
      <Button size="sm" variant="ghost" disabled={ob.busy} onClick={() => void skip(step, true)} data-testid={`first-step-skip-${step.key}`}>{F.skip}</Button>
    ) : null;

  const rows = st.steps.map((step, i) => {
    const n = i + 1;
    const title = stepName(step.key);
    const p = step.people;
    const many = !!p && p.total > 1;
    const next = step.next;

    if (step.key === 'person') {
      return (
        <StepRow key={step.key} step={step} n={n} F={F} title={title} body={step.state === 'done' ? people : F.person.p}
          actions={step.state === 'done' ? null : <Link to="/order/1?new=1" className={cn(buttonVariants({ size: 'sm' }), 'no-underline')}>{F.person.cta}</Link>} />
      );
    }

    if (step.key === 'source') {
      const S = F.source;
      const health = next?.source?.health;
      const last = next?.source?.lastReadingAt ?? null;
      // the last reading is older than 24 h: say when it was, instead of "waiting for the first reading"
      const base = health === 'error' ? S.error : last ? fill(S.stale, { ago: agoText(last, now, F) }) : next?.source?.configured ? S.waiting : S.p;
      const body = step.state === 'done'
        ? many ? fill(S.doneMany, { total: p!.total }) : S.done
        : [base, many && next ? fill(S.many, { done: p!.done, total: p!.total, name: personName(next.subdomain) }) : ''].filter(Boolean).join(' ');
      const cta = health === 'error' ? S.ctaError : last || next?.source?.configured ? S.ctaWaiting : S.cta;
      return (
        <StepRow key={step.key} step={step} n={n} F={F} title={title} body={body}
          actions={step.state === 'todo' && next ? (
            <Link to={`/dashboard/sources?i=${encodeURIComponent(next.subscriptionId)}`} aria-label={many ? fill(S.ctaFor, { cta, name: personName(next.subdomain) }) : undefined} className={cn(buttonVariants({ size: 'sm' }), 'no-underline')} data-testid="first-step-source-cta">{cta}</Link>
          ) : null} />
      );
    }

    if (step.key === 'no_data_alarm') {
      const A = F.alarm;
      const n20 = step.thresholdMin ?? 20;
      const ch = step.channels;
      const kinds = (['push', 'telegram', 'sms', 'email'] as const).filter((k) => ch?.[k]);
      const body = step.state === 'done'
        ? kinds.some((k) => k === 'sms' || k === 'push')
          ? fill(A.doneChannels, { n: n20, channels: kinds.map((k) => A.channelNames[k] ?? k).join(', ') })
          : fill(ch?.email && ch.telegram ? A.doneBoth : ch?.telegram ? A.doneTelegram : A.doneEmail, { n: n20 })
        : step.almost ? [A.almost, many && next ? fill(A.many, { done: p!.done, total: p!.total, name: personName(next.subdomain), n: n20 }) : ''].filter(Boolean).join(' ')
          : many && next ? fill(A.many, { done: p!.done, total: p!.total, name: personName(next.subdomain), n: n20 }) : p && p.total ? fill(A.todo, { n: n20 }) : A.p;
      return (
        <StepRow key={step.key} step={step} n={n} F={F} title={title} body={body}
          actions={step.state === 'todo' ? (
            step.almost ? (
              // the rule is on, nobody would get it: the fix is a recipient (e-mail, SMS, push or Telegram), set in Notifications
              <Link to="/dashboard/alerts" className={cn(buttonVariants({ size: 'sm' }), 'no-underline')} data-testid="first-step-alarm-recipient">{A.ctaAlmost}</Link>
            ) : p && p.total > 0 ? <Button size="sm" disabled={ob.busy} onClick={() => void turnOnAlarm()} aria-label={A.ctaFor} data-testid="first-step-alarm-on">{ob.busy ? A.busy : A.cta}</Button> : null
          ) : (
            <Link to="/dashboard/alerts" className={cn(buttonVariants({ size: 'sm', variant: 'ghost' }), 'no-underline')}>{A.change}</Link>
          )} />
      );
    }

    if (step.key === 'second_caregiver') {
      const C = F.caregiver;
      const count = step.recipients ?? 0;
      const body = step.state === 'done'
        ? fill(C.done, { n: count })
        : [C.p, fill(C.status, { n: count }), step.pendingInvite ? C.pending : ''].filter(Boolean).join(' ');
      return (
        <StepRow key={step.key} step={step} n={n} F={F} title={title} body={body}
          actions={
            <>
              {step.state === 'todo' && st.telegramAvailable ? <Button size="sm" disabled={ob.busy || invite !== null} onClick={() => setInvite(count)} data-testid="first-step-invite">{C.cta}</Button> : null}
              {step.state === 'todo' ? <Link to="/dashboard/alerts" className={cn(buttonVariants({ size: 'sm', variant: st.telegramAvailable ? 'ghost' : 'primary' }), 'no-underline')} data-testid="first-step-add-recipient">{C.add}</Link> : null}
              {step.state === 'done' ? <Link to="/dashboard/shifts" className={cn(buttonVariants({ size: 'sm', variant: 'ghost' }), 'no-underline')}>{C.shifts}</Link> : null}
              {skipButton(step)}
            </>
          }
          panel={invite !== null && step.state !== 'skipped' ? <InvitePanel before={invite} onClose={() => setInvite(null)} /> : null} />
      );
    }

    if (step.key === 'shifts') {
      const H = F.shifts;
      const count = step.recipients ?? 0;
      const body = step.state === 'done' ? H.done : [H.p, count < 2 ? fill(H.needTwo, { n: count }) : ''].filter(Boolean).join(' ');
      return (
        <StepRow key={step.key} step={step} n={n} F={F} title={title} body={body}
          actions={
            <>
              <Link to="/dashboard/shifts" className={cn(buttonVariants({ size: 'sm', variant: step.state === 'todo' ? 'primary' : 'ghost' }), 'no-underline')} data-testid="first-step-shifts-cta">{step.state === 'done' ? H.change : H.cta}</Link>
              {skipButton(step)}
            </>
          } />
      );
    }

    // app: push notifications on a device (the server has VAPID keys), otherwise the home-screen app reported by the browser.
    // `sends`: the server really sends the alarms (complete VAPID set); a backend that does not say (older) is treated as not sending
    const push = st.pushPublicKey !== null;
    const sends = push && st.channels?.push === true;
    const devices = step.pushDevices ?? 0;
    const appBody = step.state === 'done'
      ? push ? (sends ? (devices === 1 ? F.app.pushDoneOne : fill(F.app.pushDoneMany, { n: devices })) : fill(F.app.pushDoneNoSend, { n: devices })) : F.app.done
      : push ? (sends ? F.app.push : F.app.pushNoSend) : F.app.p;
    return (
      <StepRow key={step.key} step={step} n={n} F={F} title={title}
        body={<>{appBody}{pushNote ? <span role="alert" className="mt-1 block text-foreground" data-testid="first-step-push-note">{pushNote}</span> : null}</>}
        actions={
          <>
            {push && step.state !== 'skipped' ? (
              here && devices > 0 ? (
                <Button size="sm" variant="ghost" disabled={ob.busy} onClick={() => void turnOffPush()} data-testid="first-step-push-off">{F.app.pushOff}</Button>
              ) : (
                <Button size="sm" variant={step.state === 'done' ? 'ghost' : 'primary'} disabled={ob.busy} onClick={() => void turnOnPush()} data-testid="first-step-push">
                  {ob.busy ? F.app.pushBusy : step.state === 'done' ? F.app.pushMore : F.app.pushCta}
                </Button>
              )
            ) : null}
            {sends && step.state === 'done' ? <Link to="/dashboard/alerts" className={cn(buttonVariants({ size: 'sm', variant: 'ghost' }), 'no-underline')} data-testid="first-step-push-check">{F.app.pushCheck}</Link> : null}
            {step.state === 'todo' ? <Button size="sm" variant={push ? 'secondary' : 'primary'} onClick={() => setInstallOpen(true)} data-testid="first-step-install">{F.app.cta}</Button> : null}
            {skipButton(step)}
          </>
        } />
    );
  });

  return (
    <div className="flex flex-col gap-5" data-testid="first-steps">
      {heading}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div
          role="progressbar"
          aria-label={F.progressLabel}
          aria-valuemin={0}
          aria-valuemax={st.total}
          aria-valuenow={st.done}
          aria-valuetext={fill(F.progress, { done: st.done, total: st.total })}
          className="h-2 min-w-[140px] max-w-[520px] flex-1 overflow-hidden rounded-[5px] bg-surface2"
        >
          <div className="h-full bg-primary" style={{ width: `${(st.done / Math.max(1, st.total)) * 100}%` }} />
        </div>
        <span className="whitespace-nowrap text-[0.875rem] font-bold" data-testid="first-steps-done">{fill(F.progress, { done: st.done, total: st.total })}</span>
        <span className="ml-auto flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" aria-expanded={!collapsed} aria-controls={listId} onClick={() => setCollapsed(!collapsed)} data-testid="first-steps-collapse">
            {collapsed ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : <ChevronUp aria-hidden="true" className="h-4 w-4" />}
            {collapsed ? F.expand : F.collapse}
          </Button>
          {st.visible ? (
            <>
              <Button size="sm" variant="ghost" disabled={ob.busy} aria-describedby={hintId} onClick={() => void hide()} data-testid="first-steps-hide">{F.hide}</Button>
              <span id={hintId} className="sr-only">{F.hideHint}</span>
            </>
          ) : null}
        </span>
      </div>

      {ob.actionError ? <ProblemAlert problem={ob.actionError} /> : null}

      {!st.visible ? (
        <section role="note" className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface2 px-4 py-3" data-testid="first-steps-hidden">
          <span className="min-w-0 flex-[1_1_240px]">
            <b className="block text-[0.9rem]">{F.hiddenH}</b>
            <span className="text-[0.85rem] text-muted">{F.hiddenP}</span>
          </span>
          <Button size="sm" variant="secondary" disabled={ob.busy} onClick={() => void showAgain()} data-testid="first-steps-restore">{F.showInMenu}</Button>
        </section>
      ) : null}

      {st.allDone && !st.doneSeenAt ? (
        <section role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/30 bg-primary-soft px-4 py-3" data-testid="first-steps-allset">
          <CircleCheck aria-hidden="true" className="h-6 w-6 shrink-0 text-primary" />
          <span className="min-w-0 flex-[1_1_240px]">
            <b className="block text-[0.95rem]">{F.doneH}</b>
            <span className="text-[0.85rem] text-muted">{fill(F.doneP, { date: pillLeaves })}</span>
          </span>
          <Button size="sm" variant="secondary" disabled={ob.busy} onClick={() => void ob.update({ doneSeen: true })} data-testid="first-steps-allset-ok">{F.doneOk}</Button>
        </section>
      ) : null}

      <ol id={listId} hidden={collapsed} aria-label={F.listLabel} data-testid="first-steps-list" className="m-0 flex list-none flex-col rounded-xl border border-border bg-surface p-0">
        {rows}
      </ol>
      <InstallDialog open={installOpen} onOpenChange={setInstallOpen} push={st.pushPublicKey !== null} />
    </div>
  );
}
