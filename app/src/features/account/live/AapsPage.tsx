import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApi, useMockControl } from '@/api/context';
import type { AapsDemoStage } from '@/api/ports';
import { toProblem } from '@/api/problem';
import type { AapsAndroid, AapsBuilderDto, AapsBuildDto, AapsDownloadDto, AapsKeyDto, AapsStateDto, AapsVariant, AapsVersionDto, AapsVersionsDto, ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { useLive } from '@/components/Live';
import { LegacyHostNote } from '@/components/LegacyHostNote';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { config } from '@/config';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { regionOffers } from '@/features/entitlements/regionAccess';
import { AAPS_FEATURE_KEY } from '@/features/entitlements/screenCatalog';
import { useAsync } from '@/lib/async';
import { formatDate, formatDateTime } from '@/lib/format';
import { formatWait } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { buildStatusLabel, hasBuildableVersion, isAapsVersionUnavailable, isBuilderAvailable, newestBuildableStable, screenForBuildStatus, versionUnavailableDetail, waitingStatusLines } from './aapsAvailability';
import { aapsText, type AapsText } from './aapsText';
import { useAccountMe } from './hooks';
import { ago, personName } from './model';
import { usePerson } from './PersonPicker';
import { fill } from './text';

/*
 * Konfiguracja › Aplikacja AAPS – 1:1 the "Moje konto v4" mock-up: AAPS built from the official code and signed with
 * the person's key, separately for every person (wizard, queue, build progress, download with QR, history, keys and
 * files, daily limit). Contract: src/api/AAPS-API.md (GET /v1/me/aaps, builds, keys, files).
 */

type View = 'gate' | 'empty' | 'overview' | 'wizard' | 'queue' | 'waiting' | 'building' | 'done' | 'error' | 'history' | 'keys' | 'limit';
type Local = { k: Exclude<View, 'gate' | 'queue' | 'waiting' | 'building'>; buildId?: string; retry?: AapsBuildDto } | null;

const DAY = 86_400_000;
/** the backend keeps a key file up to 256 KiB (the whole multipart body up to 320 KB) – only POST /keys/upload takes multipart */
const MAX_KEY_BYTES = 256 * 1024;
const RECENT = DAY;
const card = 'flex min-w-0 flex-col rounded-[22px] border border-border bg-surface';
const btnGhost = 'h-11 rounded-xl border border-border bg-surface px-4 text-[0.875rem] font-semibold hover:bg-surface2';
const btnPrimary = 'h-11 rounded-xl bg-primary px-[18px] text-[0.875rem] font-bold text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[#B9C7C3] disabled:opacity-100';
const btnDanger = 'h-[42px] rounded-[11px] border border-[#E7B4B4] bg-surface px-4 text-[0.875rem] font-bold text-[#B42A2A] hover:bg-[#FBE4E4] dark:text-[#FF8A7A]';
const note = { warn: 'bg-[#FBF0DE] text-[#6B4210]', info: 'bg-[#E3ECF8] text-[#1F3F73]', ok: 'bg-[#E4F4EC] text-[#0A4F45]', bad: 'bg-[#FBE4E4] text-[#6E1515]' };
const mono = "font-['JetBrains_Mono',ui-monospace,monospace]";

/** what the screen shows when the user has not picked a sub-view */
export function derivedView(s: AapsStateDto, now: number): View {
  if (!s.eligible) return 'gate';
  if (s.active) return screenForBuildStatus(s.active.status);
  const fin = (b: AapsBuildDto | null) => (b?.finishedAt ? Date.parse(b.finishedAt) : 0);
  if (s.last?.status === 'error' && now - fin(s.last) < RECENT && fin(s.last) >= fin(s.lastDone)) return 'error';
  if (s.lastDone && now - fin(s.lastDone) < RECENT && s.last?.id === s.lastDone.id) return 'done';
  return s.lastDone || s.installed ? 'overview' : 'empty';
}

const minutesUntil = (iso: string | null, now: number) => (iso ? Math.max(0, Math.round((Date.parse(iso) - now) / 60_000)) : 0);
const daysUntil = (iso: string, now: number) => Math.max(0, Math.ceil((Date.parse(iso) - now) / DAY));

function channelsLabel(s: AapsStateDto, T: AapsText): string {
  return s.notify.map((c) => T.channels[c]).join(T.and);
}

/* ---------------------------------------------------------------- shared */

function Dot({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={cn('grid h-5 w-5 shrink-0 place-items-center rounded-full border-2', on ? 'border-primary' : 'border-[#C9C3B6]')}>
      <span className={cn('h-2.5 w-2.5 rounded-full', on ? 'bg-primary' : 'bg-transparent')} />
    </span>
  );
}

function Box({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={cn('grid h-5 w-5 shrink-0 place-items-center rounded-md border-2 text-[0.75rem] font-extrabold text-white', on ? 'border-primary bg-primary' : 'border-[#C9C3B6] bg-surface')}>
      {on ? '✓' : ''}
    </span>
  );
}

/** a radio choice drawn as a card; the native input keeps keyboard and screen readers working */
function RadioCard({ name, checked, onChange, children, className, testId }: { name: string; checked: boolean; onChange: () => void; children: React.ReactNode; className?: string; testId?: string }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-3 rounded-lg border-2 px-4 py-3.5 text-left has-focus-visible:outline-solid has-focus-visible:outline-[3px] has-focus-visible:outline-primary', checked ? 'border-primary bg-[#F3F8F5] dark:bg-primary/10' : 'border-border bg-surface', className)} data-testid={testId}>
      <input type="radio" name={name} checked={checked} onChange={onChange} className="sr-only" />
      <Dot on={checked} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</span>
    </label>
  );
}

function CheckRow({ checked, onChange, children, testId, boxed = true }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; testId?: string; boxed?: boolean }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-3 text-left text-[0.875rem] leading-relaxed has-focus-visible:outline-solid has-focus-visible:outline-[3px] has-focus-visible:outline-primary', boxed && 'rounded-xl border border-border bg-surface px-4 py-3.5 hover:bg-surface2')}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="sr-only" data-testid={testId} />
      <Box on={checked} />
      <span>{children}</span>
    </label>
  );
}

function Pill({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted' | 'violet' | 'primary'; children: React.ReactNode }) {
  const c = {
    ok: 'bg-[#E4F4EC] text-[#0B7A52]', warn: 'bg-[#FBF0DE] text-[#9A5B10]', bad: 'bg-[#FBE4E4] text-[#B42A2A]', info: 'bg-[#E3ECF8] text-[#2A5DA8]',
    muted: 'bg-surface2 text-muted', violet: 'bg-[#EEEAF6] text-[#5B4A8A]', primary: 'bg-primary-soft text-primary',
  }[tone];
  return <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-[0.66rem] font-bold', c)}>{children}</span>;
}

function StepCircle({ state, n }: { state: 'done' | 'on' | 'todo' | 'fail'; n: number }) {
  if (state === 'done') return <span aria-hidden="true" className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full bg-primary text-[0.75rem] font-extrabold text-white">✓</span>;
  if (state === 'fail') return <span aria-hidden="true" className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full bg-[#B42A2A] text-[0.8rem] font-extrabold text-white">×</span>;
  if (state === 'on') return <span aria-hidden="true" className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full border-[3px] border-primary"><span className="h-2.5 w-2.5 rounded-full bg-primary" /></span>;
  return <span aria-hidden="true" className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full border-2 border-[#D9D3C6] text-[0.75rem] font-bold text-muted">{n}</span>;
}

function Logs({ build, className }: { build: AapsBuildDto; className?: string }) {
  const time = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
  return (
    <div className={cn('flex flex-col overflow-x-auto rounded-xl bg-[#0F1716] px-4 py-3.5 text-[0.75rem] leading-[1.7] text-[#B8C6C3]', mono, className)} data-testid="aaps-logs">
      {build.logs.map((l, i) => (
        <span key={i} className={cn(l.level === 'ok' && 'text-[#7FDCB5]', l.level === 'error' && 'text-[#FF8A7A]')}>[{time(l.at)}] {l.text}</span>
      ))}
    </div>
  );
}

const STAGES = ['queued', 'fetch', 'compile', 'sign', 'done'] as const;

function stageMark(status: AapsBuildDto['status']): 'failed' | 'done' | 'open' {
  switch (status) {
    case 'error': return 'failed';
    case 'done': return 'done';
    case 'queued':
    case 'waiting_resources':
    case 'building':
    case 'canceled': return 'open';
    default: return status satisfies never;
  }
}

function StageList({ build, T, compact }: { build: AapsBuildDto; T: AapsText; compact?: boolean }) {
  const at = STAGES.indexOf(build.stage);
  const mark = stageMark(build.status);
  return (
    <ol className="m-0 flex list-none flex-col p-0" data-testid="aaps-stages">
      {STAGES.map((st, i) => {
        const state = mark === 'failed' ? (i < at ? 'done' : i === at ? 'fail' : 'todo') : mark === 'done' || i < at ? 'done' : i === at ? 'on' : 'todo';
        const detail = fill(T.stageDetail[st], { m: build.waitedMin ?? 0, tag: build.source?.tag ?? build.version, commit: build.source?.commit ?? '…', key: build.keyName });
        return (
          <li key={st} className={cn('flex gap-3.5', compact ? 'items-center py-[9px]' : 'py-2.5')}>
            <StepCircle state={state} n={i + 1} />
            <span className="flex flex-col gap-0.5">
              <span className={cn('text-[0.875rem]', state === 'on' && 'font-extrabold text-primary', state === 'done' && 'font-bold', state === 'fail' && 'font-bold text-[#B42A2A]', state === 'todo' && 'font-semibold text-muted')}>
                {state === 'fail' ? fill(T.failedAt, { stage: T.stageNames[st] }) : T.stageNames[st]}
              </span>
              {!compact ? <span className="text-[0.75rem] text-muted">{detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------------------------------------- the views */

function Gate({ s, name, T }: { s: AapsStateDto; name: string; T: AapsText }) {
  return (
    <section className={cn(card, 'items-center gap-3.5 px-7 py-10 text-center')} data-testid="aaps-gate">
      <h2 className="m-0 text-[1.375rem] font-extrabold tracking-[-0.02em]">{fill(T.gateH, { name })}</h2>
      <p className="m-0 max-w-[520px] text-[0.94rem] leading-relaxed text-muted text-pretty">{fill(T.gateP, { therapy: s.therapy ?? '—' })}</p>
      <Link to="/dashboard/people" className={cn(btnPrimary, 'grid place-items-center no-underline hover:text-primary-foreground')}>{T.gateCta}</Link>
    </section>
  );
}

function Empty({ name, versions, onStart, T, lang, disabled }: { name: string; versions: AapsVersionsDto | null; onStart: () => void; T: AapsText; lang: string; disabled?: boolean }) {
  const latest = newestBuildableStable(versions?.versions ?? []);
  return (
    <section className={cn(card, 'items-center gap-5 px-7 py-12 text-center')} data-testid="aaps-empty">
      <div aria-hidden="true" className="box-border flex h-[76px] w-[46px] items-end justify-center rounded-xl border-[3px] border-primary bg-primary-soft pb-1.5"><span className="h-[3px] w-3.5 rounded-xs bg-primary" /></div>
      <div className="flex flex-col items-center gap-2">
        <h2 className="m-0 text-[1.5rem] font-extrabold tracking-[-0.03em]">{fill(T.emptyH, { name })}</h2>
        <p className="m-0 max-w-[540px] text-[0.94rem] leading-relaxed text-muted text-pretty">{T.emptyP}</p>
      </div>
      <ol className="m-0 flex list-none flex-wrap justify-center gap-2 p-0">
        {T.emptySteps.map((st, i) => (
          <li key={st} className="flex items-center gap-2 rounded-full border border-border bg-surface2/60 px-3 py-2 text-[0.8rem] font-semibold text-muted"><b className="text-primary">{i + 1}</b>{st}</li>
        ))}
      </ol>
      <button type="button" onClick={onStart} disabled={disabled} className="h-[50px] rounded-[13px] bg-primary px-6 text-[0.94rem] font-bold text-primary-foreground shadow-[0_10px_24px_-12px_rgba(14,107,94,.6)] hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[#B9C7C3] disabled:opacity-100" data-testid="aaps-start">{T.emptyCta}</button>
      {latest && versions ? <span className="text-[0.75rem] text-muted">{fill(T.emptyFoot, { v: latest.version, time: formatDateTime(versions.fetchedAt, lang) })}</span> : null}
    </section>
  );
}

function Tiles({ s, T }: { s: AapsStateDto; T: AapsText }) {
  const l = s.limits;
  const tile = 'flex flex-col gap-2 rounded-2xl border border-border bg-surface p-4';
  const bar = (p: number) => <div aria-hidden="true" className="h-[5px] overflow-hidden rounded-[3px] bg-surface2"><div className="h-full bg-primary" style={{ width: `${Math.min(100, p)}%` }} /></div>;
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3" data-testid="aaps-tiles">
      <div className={tile}><span className="text-[0.75rem] text-muted">{T.limitTile}</span><span className="text-[1.25rem] font-extrabold">{fill(T.limitVal, { n: l.buildsToday, max: l.buildsPerDay })}</span>{bar((l.buildsToday / l.buildsPerDay) * 100)}</div>
      <div className={tile}><span className="text-[0.75rem] text-muted">{T.storageTile}</span><span className="text-[1.25rem] font-extrabold">{fill(T.storageVal, { n: Math.round(l.storageUsedMb), max: l.storageLimitMb })}</span>{bar((l.storageUsedMb / l.storageLimitMb) * 100)}</div>
      <div className={tile}><span className="text-[0.75rem] text-muted">{T.notifyTile}</span><span className="text-[1.25rem] font-extrabold">{s.notify.length ? channelsLabel(s, T) : T.notifyNone}</span><Link to="/dashboard/alerts" className="text-[0.75rem] text-muted">{T.notifyHint}</Link></div>
    </div>
  );
}

function Overview({ s, name, now, T, lang, go }: { s: AapsStateDto; name: string; now: number; T: AapsText; lang: string; go: (l: Local) => void }) {
  const latest = s.latest && isBuilderAvailable(s.latest) ? s.latest.version : null;
  const shown = s.installed?.version ?? s.lastDone?.version ?? '—';
  const newer = !!latest && shown !== latest;
  const ld = s.lastDone;
  const dark = 'h-[46px] rounded-xl border border-white/20 bg-transparent px-4 text-[0.875rem] font-semibold text-[#F6F4EF] hover:bg-white/5';
  return (
    <>
      <div className="flex flex-wrap items-stretch gap-5" data-testid="aaps-overview">
        <section className="flex min-w-0 flex-[2_1_420px] flex-col gap-5 rounded-[22px] bg-[#14201E] p-[26px] text-[#F6F4EF] dark:border dark:border-white/10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#8FA09C]">{fill(T.phone, { name })}</span>
            {s.installed ? <span className="flex items-center gap-[7px] text-[0.75rem] text-[#7FDCB5]"><span aria-hidden="true" className="h-[7px] w-[7px] rounded-full bg-[#3FB68B]" />{fill(T.sent, { ago: ago(Date.parse(s.installed.seenAt), now, lang) })}</span> : null}
          </div>
          <div className="flex flex-wrap items-end gap-[18px]">
            <div className="flex flex-col gap-1"><span className="text-[0.75rem] text-[#8FA09C]">{s.installed ? T.installed : T.lastBuilt}</span><span className="text-[2.75rem] font-extrabold leading-none tracking-[-0.04em]" data-testid="aaps-installed">{shown}</span></div>
            {newer ? (
              <>
                <span aria-hidden="true" className="pb-1.5 text-[1.75rem] text-[#8FA09C]">→</span>
                <div className="flex flex-col gap-1"><span className="text-[0.75rem] text-[#7FDCB5]">{T.available}</span><span className="text-[2.75rem] font-extrabold leading-none tracking-[-0.04em] text-[#7FDCB5]">{latest}</span></div>
              </>
            ) : null}
          </div>
          <p className="m-0 max-w-[560px] text-[0.875rem] leading-relaxed text-[#C9D1CF] text-pretty">{!newer ? `${T.upToDate} ` : ''}{s.installed ? T.overviewP : T.overviewPNoNs}</p>
          <div className="flex flex-wrap gap-2.5">
            <button type="button" onClick={() => go({ k: 'wizard' })} className="h-[46px] rounded-xl bg-[#7FDCB5] px-5 text-[0.875rem] font-extrabold text-[#14201E] hover:bg-[#9BE6C6] focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary" data-testid="aaps-start">{latest ? fill(T.build, { v: latest }) : T.buildApk}</button>
            <button type="button" onClick={() => go({ k: 'history' })} className={dark}>{T.history}</button>
            <button type="button" onClick={() => go({ k: 'keys' })} className={dark}>{T.keys}</button>
          </div>
        </section>
        {ld ? (
          <section className={cn(card, 'flex-[1_1_280px] p-[22px]')} data-testid="aaps-last">
            <h2 className="m-0 pb-2 text-[0.69rem] font-bold uppercase tracking-[0.08em] text-muted">{T.lastH}</h2>
            <dl className="m-0 flex flex-col text-[0.875rem]">
              <div className="flex items-center justify-between gap-2.5 border-b border-border py-[11px]"><dt className="text-muted">{T.version}</dt><dd className="m-0 flex items-center gap-1.5 whitespace-nowrap font-bold">{ld.version}{latest && ld.version !== latest ? <Pill tone="warn">{T.older}</Pill> : null}</dd></div>
              <div className="flex justify-between gap-2.5 border-b border-border py-[11px]"><dt className="text-muted">{T.builtAt}</dt><dd className="m-0 whitespace-nowrap font-bold">{ld.finishedAt ? formatDate(ld.finishedAt, lang) : '—'}</dd></div>
              <div className="flex justify-between gap-2.5 border-b border-border py-[11px]"><dt className="text-muted">{T.key}</dt><dd className="m-0 truncate font-bold">{ld.keyName}</dd></div>
              <div className="flex justify-between gap-2.5 py-[11px]">
                <dt className="text-muted">{T.fileUntil}</dt>
                <dd className={cn('m-0 whitespace-nowrap font-bold', ld.file && daysUntil(ld.file.expiresAt, now) <= 14 && 'text-g-high')}>{ld.file && Date.parse(ld.file.expiresAt) > now ? fill(T.fileIn, { date: formatDate(ld.file.expiresAt, lang), n: daysUntil(ld.file.expiresAt, now) }) : T.fileGone}</dd>
              </div>
            </dl>
            {ld.file && Date.parse(ld.file.expiresAt) > now ? <button type="button" onClick={() => go({ k: 'done', buildId: ld.id })} className={cn(btnGhost, 'mt-auto h-[42px]')}>{T.redownload}</button> : null}
          </section>
        ) : null}
      </div>
      <Tiles s={s} T={T} />
    </>
  );
}

/* wizard */

/** POST /v1/me/aaps/versions/refresh: re-reads the tag list from GitHub; the backend throttles it (429 `refresh_throttled` + Retry-After) */
function RefreshVersions({ T, onData }: { T: AapsText; onData: (v: AapsVersionsDto) => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const waiting = until > now;
  useEffect(() => {
    if (!waiting) return undefined;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [waiting]);
  async function run() {
    setBusy(true);
    setProblem(null);
    try {
      onData(await api.refreshAapsVersions());
      toast(T.refreshed);
    } catch (e) {
      const p = toProblem(e);
      if (p.code === 'refresh_throttled') {
        const t = Date.now();
        setNow(t);
        setUntil(t + (p.retryAfterSeconds && p.retryAfterSeconds > 0 ? p.retryAfterSeconds : 60) * 1000);
      } else setProblem(p);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="aaps-refresh">
      <button type="button" disabled={busy || waiting} onClick={() => void run()} className="h-9 rounded-[9px] border border-border bg-surface px-3 text-[0.8rem] font-semibold hover:bg-surface2 disabled:cursor-not-allowed disabled:opacity-60" aria-busy={busy}>
        {busy ? T.refreshing : T.refreshBtn}
      </button>
      {waiting ? <span className="text-[0.75rem] text-muted" data-testid="aaps-refresh-wait">{fill(T.refreshWait, { t: formatWait((until - now) / 1000) })}</span> : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0! basis-full" /> : null}
    </div>
  );
}

interface Draft {
  android: AapsAndroid;
  version: string;
  showTest: boolean;
  variant: AapsVariant;
  installed: 'no' | 'here' | 'other';
  key: string; // key id | 'new' | 'upload'
  newName: string;
  newPw: string;
  file: File | null;
  filePw: string;
  consents: [boolean, boolean, boolean];
  notify: boolean;
}

const PHONES = ['12+', '11', '9-10', '8', '7', 'unknown'] as const satisfies readonly AapsAndroid[];

/** Every listed version lacks a builder image: explain that, and do not offer a build. */
function NoBuilder({ T, onCancel, onVersions }: { T: AapsText; onCancel: () => void; onVersions: (v: AapsVersionsDto) => void }) {
  return (
    <section className={cn(card, 'items-center gap-4 px-5 py-10 text-center sm:px-7 sm:py-14')} data-testid="aaps-wizard">
      <div className="flex w-full max-w-[36rem] flex-col items-center gap-4" data-testid="aaps-no-builder">
        <h2 className="m-0 text-[1.35rem] font-extrabold tracking-[-0.02em] text-foreground sm:text-[1.5rem]">{T.noBuilderH}</h2>
        <p className="m-0 text-[0.94rem] leading-relaxed text-foreground text-pretty">{T.noBuilderP}</p>
        <RefreshVersions T={T} onData={onVersions} />
        <button type="button" onClick={onCancel} className={btnGhost}>{T.cancel}</button>
      </div>
    </section>
  );
}

/** Wersje, które instalują się na wybranym telefonie i mają obraz buildera. 12+ i „nie wiem” = linia bieżąca; reszta = jeden tag z release notes AAPS. */
function versionsForPhone(android: AapsAndroid, all: AapsVersionDto[], showTest: boolean): AapsVersionDto[] {
  const visible = all.filter((v) => isBuilderAvailable(v) && (showTest || v.channel !== 'test'));
  if (android === '12+' || android === 'unknown') return visible.filter((v) => v.minAndroid >= 12);
  const pin: Record<string, string> = { '11': '3.3.2.1', '9-10': '3.2.0.4', '8': '2.8.2.1', '7': '2.6.2' };
  return visible.filter((v) => v.version === pin[android]);
}

function Wizard({ s, name, versions, T, lang, subId, retry, builderDown, onVersions, onStale, onDone, onCancel }: { s: AapsStateDto; name: string; versions: AapsVersionsDto | null; T: AapsText; lang: string; subId: string; retry?: AapsBuildDto; builderDown: boolean; onVersions: (v: AapsVersionsDto) => void; onStale: () => void; onDone: () => void; onCancel: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const uid = useId();
  const inUse = s.keys.find((k) => k.inUse) ?? s.keys[0];
  const hasApp = !!(s.installed || s.lastDone);
  const [step, setStep] = useState(retry ? 3 : 1);
  const [d, setD] = useState<Draft>(() => ({
    android: '12+',
    version: retry?.version ?? newestBuildableStable(versions?.versions ?? [])?.version ?? '',
    showTest: false,
    variant: retry?.variant ?? 'full',
    installed: hasApp ? 'here' : 'no',
    key: retry?.keyId ?? (hasApp && inUse ? inUse.id : 'new'),
    newName: fill(T.keyNameDefault, { name }),
    newPw: '',
    file: null,
    filePw: '',
    consents: [false, false, false],
    notify: true,
  }));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  // the server refused something chosen in step 1: tell the person what changed
  const [gone, setGone] = useState<'version' | 'variant' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  // a retry of the same attempt repeats the same Idempotency-Key (the server then returns the stored build instead of a second one);
  // a changed request gets a new key. A key created in the first attempt is remembered, so a retry never makes a second key.
  const idem = useRef<{ fp: string; key: string } | null>(null);
  const made = useRef<{ fp: string; id: string } | null>(null);
  const versionAlertRef = useRef<HTMLDivElement>(null);
  const [versionDetail, setVersionDetail] = useState<string | null>(null);
  useEffect(() => {
    if (!versionDetail) return;
    const node = versionAlertRef.current;
    node?.focus();
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [versionDetail]);

  // a version that disappeared, or one the builder cannot build, falls back to the newest buildable stable
  const catalog = versions?.versions ?? [];
  const none = versions !== null && !hasBuildableVersion(catalog);
  const list = versionsForPhone(d.android, catalog, d.showTest);
  if (!none && versions) {
    let next = d.version;
    const chosen = catalog.find((v) => v.version === next);
    if (!chosen || !isBuilderAvailable(chosen)) next = newestBuildableStable(catalog)?.version ?? '';
    if (list.length && !list.some((v) => v.version === next)) next = newestBuildableStable(list)?.version ?? list[0]!.version;
    if (next !== d.version) setD((x) => ({ ...x, version: next }));
  }
  if (none) return <NoBuilder T={T} onCancel={onCancel} onVersions={onVersions} />;
  const sel = list.find((v) => v.version === d.version);
  const nOk = d.consents.filter(Boolean).length;
  const fileBig = !!d.file && d.file.size > MAX_KEY_BYTES;
  const keyOk = d.key === 'new' ? d.newName.trim().length > 0 && d.newPw.length >= 8 : d.key === 'upload' ? !!d.file && !fileBig && d.filePw.length > 0 : s.keys.some((k) => k.id === d.key);
  const canNext = step === 1 ? !!sel : step === 2 ? keyOk : step === 3 ? nOk === 3 : true;
  const keyFits = (k: 'existing' | 'new' | 'upload') => ({ here: 'existing', no: 'new', other: 'upload' } as const)[d.installed] === k;
  const keyTitle = d.key === 'new' ? T.keyNew : d.key === 'upload' ? T.keyUpload : s.keys.find((k) => k.id === d.key)?.name ?? '';

  async function submit() {
    setBusy(true);
    setProblem(null);
    setVersionDetail(null);
    try {
      let keyId = d.key;
      if (d.key === 'new' || d.key === 'upload') {
        const kfp = d.key === 'new' ? `new|${d.newName.trim()}|${d.newPw}` : `upload|${d.file?.name}|${d.file?.size}|${d.filePw}`;
        if (made.current?.fp === kfp) keyId = made.current.id;
        else {
          keyId = d.key === 'new'
            ? (await api.createAapsKey({ subscriptionId: subId, name: d.newName.trim(), password: d.newPw })).id
            : (await api.uploadAapsKey({ subscriptionId: subId, name: d.file!.name.replace(/\.[^.]+$/, ''), password: d.filePw, file: d.file! })).id;
          made.current = { fp: kfp, id: keyId };
        }
      }
      const req = { subscriptionId: subId, version: d.version, variant: d.variant, android: d.android, keyId, consents: { version: s.consentVersion, accepted: [true, true, true] as [true, true, true] }, notify: d.notify };
      const fp = JSON.stringify(req);
      if (idem.current?.fp !== fp) idem.current = { fp, key: crypto.randomUUID() };
      await api.createAapsBuild(req, idem.current.key);
      toast(T.queuedToast);
      onDone();
    } catch (e) {
      const p = toProblem(e);
      if (isAapsVersionUnavailable(p)) setVersionDetail(versionUnavailableDetail(p));
      else if (p.code === 'version_not_allowed') {
        // 400: the tag is not on the allowed list (any more) – back to the choice, with a fresh list
        setGone('version');
        setStep(1);
        onStale();
      } else if (p.code === 'validation_error' && p.errors?.some((x) => x.field === 'variant')) {
        setGone('variant');
        setStep(1);
        set({ variant: 'full' });
      } else setProblem(p);
    } finally {
      setBusy(false);
    }
  }

  const label = 'text-[0.8rem] font-bold';
  return (
    <section className={cn(card, 'overflow-hidden')} data-testid="aaps-wizard">
      <ol className="m-0 flex list-none flex-wrap gap-y-3 border-b border-border px-6 py-[18px]">
        {T.steps.map((l, i) => {
          const n = i + 1;
          const done = n < step;
          const on = n === step;
          return (
            <li key={l} className="flex flex-[1_1_150px] items-center gap-2.5" aria-current={on ? 'step' : undefined}>
              <span aria-hidden="true" className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-full border-2 text-[0.75rem] font-extrabold', done ? 'border-primary bg-primary text-white' : on ? 'border-foreground bg-foreground text-surface' : 'border-[#D9D3C6] bg-surface text-muted')}>{done ? '✓' : n}</span>
              <span className={cn('whitespace-nowrap text-[0.875rem]', on ? 'font-extrabold' : 'font-semibold', !on && !done && 'text-muted')}>{l}</span>
              {n < 4 ? <span aria-hidden="true" className={cn('mr-2.5 h-0.5 min-w-3 flex-1 rounded-xs', done ? 'bg-primary' : 'bg-border')} /> : null}
            </li>
          );
        })}
      </ol>
      <div className="flex flex-col gap-[22px] px-6 py-[26px]">
        {step === 1 ? (
          <>
            <div className="flex flex-col gap-1.5">
              <h2 className="m-0 text-[1.25rem] font-extrabold tracking-[-0.02em]">{T.s1H}</h2>
              <span className="text-[0.875rem] text-muted">{versions ? fill(T.s1P, { time: formatDateTime(versions.fetchedAt, lang) }) : null}</span>
              <RefreshVersions T={T} onData={onVersions} />
            </div>
            {gone ? <p role="status" className={cn('m-0 rounded-xl px-3.5 py-3 text-[0.8rem] leading-normal', note.warn)} data-testid="aaps-gone">{gone === 'version' ? T.versionGone : T.variantGone}</p> : null}
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className={cn(label, 'mb-2 p-0')}>{T.androidQ}</legend>
              <div role="radiogroup" aria-label={T.androidQ} className="flex flex-wrap gap-0.5 self-start rounded-[10px] bg-surface2 p-[3px]">
                {PHONES.map((a) => (
                  <button key={a} type="button" role="radio" aria-checked={d.android === a} onClick={() => {
                    const next = versionsForPhone(a, versions?.versions ?? [], d.showTest);
                    const keep = next.some((v) => v.version === d.version);
                    const pick = newestBuildableStable(next) ?? next[0];
                    set({ android: a, ...(keep || !pick ? {} : { version: pick.version }) });
                  }} className={cn('rounded-lg px-3 py-[7px] text-[0.8rem] font-semibold', d.android === a ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}>
                    {T.android[a]}
                  </button>
                ))}
              </div>
              <span className="text-[0.75rem] text-muted">{T.androidHint[d.android]}</span>
            </fieldset>
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" data-testid="aaps-versions">
              <legend className={cn(label, 'mb-2 p-0')}>{T.versionL}</legend>
              {!versions ? <Skeleton className="h-16 w-full" /> : null}
              {list.map((v) => (
                <RadioCard key={v.version} name={`${uid}-ver`} checked={d.version === v.version} onChange={() => { set({ version: v.version }); setGone(null); setVersionDetail(null); }} className="items-center">
                  <span className="flex flex-wrap items-center gap-2"><span className="text-[1rem] font-extrabold">{v.version}</span><Pill tone={v.channel === 'stable' ? 'ok' : v.channel === 'old' ? 'warn' : 'bad'}>{T.channel[v.channel]}</Pill></span>
                  <span className="text-[0.8rem] text-muted">{v.note}</span>
                </RadioCard>
              ))}
              {versions && !list.length ? <p className="m-0 text-[0.875rem] leading-relaxed text-foreground" data-testid="aaps-phone-none">{T.phoneNoImage}</p> : null}
              {(d.android === '12+' || d.android === 'unknown') ? (
                <CheckRow checked={d.showTest} boxed={false} onChange={(v) => {
                  const next = versionsForPhone(d.android, versions?.versions ?? [], v);
                  const keep = next.some((x) => x.version === d.version);
                  const pick = newestBuildableStable(next) ?? next[0];
                  set({ showTest: v, ...(keep || !pick ? {} : { version: pick.version }) });
                }} testId="aaps-show-test">
                  <span className="text-[0.8rem] text-muted">{T.showTest}</span>
                </CheckRow>
              ) : null}
            </fieldset>
            {sel?.channel === 'old' && list.some((v) => v.channel === 'stable') ? <p className={cn('m-0 rounded-xl px-3.5 py-3 text-[0.8rem] leading-normal', note.warn)}>{T.warnOld}</p> : null}
            {sel?.channel === 'test' ? <p className={cn('m-0 rounded-xl px-3.5 py-3 text-[0.8rem] leading-normal', note.bad)}>{T.warnTest}</p> : null}
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className={cn(label, 'mb-2 p-0')}>{T.variantL}</legend>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-2.5">
                {(['full', 'client'] as const).map((v) => (
                  <RadioCard key={v} name={`${uid}-var`} checked={d.variant === v} onChange={() => set({ variant: v })}>
                    <span className="text-[0.94rem] font-bold">{T.variants[v][0]}</span>
                    <span className="text-[0.8rem] leading-snug text-muted">{T.variants[v][1]}</span>
                  </RadioCard>
                ))}
              </div>
            </fieldset>
          </>
        ) : null}

        {step === 2 ? (
          <>
            <div className="flex flex-col gap-1.5">
              <h2 className="m-0 text-[1.25rem] font-extrabold tracking-[-0.02em]">{T.s2H}</h2>
              <span className="text-[0.875rem] leading-normal text-muted">{T.s2P}</span>
            </div>
            <p className={cn('m-0 rounded-xl px-3.5 py-3 text-[0.8rem] leading-normal', note.warn)}><b>{T.s2Warn}</b> {T.s2WarnP}</p>
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" data-testid="aaps-installed-q">
              <legend className={cn(label, 'mb-2 p-0')}>{T.instQ}</legend>
              {(['no', 'here', 'other'] as const).map((o) => (
                <RadioCard
                  key={o}
                  name={`${uid}-inst`}
                  checked={d.installed === o}
                  onChange={() => set({ installed: o, key: o === 'here' ? inUse?.id ?? 'new' : o === 'no' ? 'new' : 'upload' })}
                  className="items-center rounded-xl px-3.5 py-3"
                >
                  <span className="text-[0.875rem] font-semibold">{T.inst[o]}</span>
                </RadioCard>
              ))}
              <p className={cn('m-0 rounded-xl px-3.5 py-3 text-[0.8rem] leading-normal', d.installed === 'no' ? note.info : d.installed === 'here' ? note.ok : note.warn)}>{T.instHint[d.installed]}</p>
            </fieldset>
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" data-testid="aaps-keys-q">
              <legend className={cn(label, 'mb-2 p-0')}>{T.keyL}</legend>
              {s.keys.map((k) => (
                <RadioCard key={k.id} name={`${uid}-key`} checked={d.key === k.id} onChange={() => set({ key: k.id })}>
                  <span className="flex flex-wrap items-center gap-2"><span className="text-[0.94rem] font-bold">{k.name}</span>{keyFits('existing') && k.id === inUse?.id ? <Pill tone="ok">{T.fits}</Pill> : null}</span>
                  <span className="text-[0.8rem] leading-snug text-muted">{fill(T.keyExistingDesc, { date: formatDate(k.createdAt, lang), n: k.usedInBuilds })}</span>
                </RadioCard>
              ))}
              <RadioCard name={`${uid}-key`} checked={d.key === 'new'} onChange={() => set({ key: 'new' })} testId="aaps-key-new">
                <span className="flex flex-wrap items-center gap-2"><span className="text-[0.94rem] font-bold">{T.keyNew}</span>{keyFits('new') ? <Pill tone="ok">{T.fits}</Pill> : null}</span>
                <span className="text-[0.8rem] leading-snug text-muted">{T.keyNewDesc}</span>
              </RadioCard>
              <RadioCard name={`${uid}-key`} checked={d.key === 'upload'} onChange={() => set({ key: 'upload' })} testId="aaps-key-upload">
                <span className="flex flex-wrap items-center gap-2"><span className="text-[0.94rem] font-bold">{T.keyUpload}</span>{keyFits('upload') ? <Pill tone="ok">{T.fits}</Pill> : null}</span>
                <span className="text-[0.8rem] leading-snug text-muted">{T.keyUploadDesc}</span>
              </RadioCard>
            </fieldset>
            {d.key === 'new' ? (
              <>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3">
                  <label className="flex flex-col gap-1.5 text-[0.8rem] font-bold">{T.keyName}<Input value={d.newName} maxLength={60} onChange={(e) => set({ newName: e.target.value })} data-testid="aaps-key-name" /></label>
                  <label className="flex flex-col gap-1.5 text-[0.8rem] font-bold">{T.keyPw}<Input type="password" autoComplete="new-password" placeholder={T.keyPwPh} value={d.newPw} onChange={(e) => set({ newPw: e.target.value })} data-testid="aaps-key-pw" /></label>
                </div>
                <span className="text-[0.75rem] text-muted">{T.keyPwNote}</span>
              </>
            ) : null}
            {d.key === 'upload' ? (
              <>
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files[0];
                    if (f) set({ file: f });
                  }}
                  className="flex flex-col items-center gap-1.5 rounded-lg border-2 border-dashed border-[#D3CCBE] bg-surface2/50 p-[26px] text-center"
                >
                  <span className="text-[0.94rem] font-bold">{d.file ? fill(T.dropPicked, { file: d.file.name }) : T.drop}</span>
                  <span className="text-[0.75rem] text-muted">{T.dropNote}</span>
                </button>
                {fileBig ? <p role="alert" className={cn('m-0 rounded-xl px-3.5 py-3 text-[0.8rem] leading-normal', note.bad)} data-testid="aaps-key-big">{fill(T.keyTooBig, { kb: MAX_KEY_BYTES / 1024 })}</p> : null}
                <input ref={fileRef} type="file" accept=".jks,.keystore" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => set({ file: e.target.files?.[0] ?? null })} data-testid="aaps-key-file" />
                <label className="flex max-w-[360px] flex-col gap-1.5 text-[0.8rem] font-bold">{T.keyPw}<Input type="password" autoComplete="off" placeholder={T.jksPw} value={d.filePw} onChange={(e) => set({ filePw: e.target.value })} data-testid="aaps-key-file-pw" /></label>
              </>
            ) : null}
          </>
        ) : null}

        {step === 3 ? (
          <>
            <h2 className="m-0 text-[1.25rem] font-extrabold tracking-[-0.02em]">{T.s3H}</h2>
            <div className={cn('flex flex-col gap-1.5 rounded-lg px-[18px] py-4', note.bad)}>
              <span className="text-[0.94rem] font-extrabold">{T.dangerH}</span>
              <span className="text-[0.8rem] leading-relaxed text-pretty">{T.dangerP}</span>
            </div>
            <div className="flex flex-col gap-2" data-testid="aaps-consents">
              {T.consents.map((c, i) => (
                <CheckRow key={i} checked={d.consents[i]!} onChange={(v) => set({ consents: d.consents.map((x, j) => (j === i ? v : x)) as Draft['consents'] })} testId={`aaps-consent-${i}`}>{c}</CheckRow>
              ))}
            </div>
            <span className="text-[0.75rem] text-muted">{fill(T.consentVer, { v: s.consentVersion })}</span>
          </>
        ) : null}

        {step === 4 ? (
          <>
            <h2 className="m-0 text-[1.25rem] font-extrabold tracking-[-0.02em]">{T.s4H}</h2>
            <dl className="m-0 flex flex-col border-t border-border" data-testid="aaps-summary">
              {[
                [T.sum.person, name],
                [T.sum.version, `${d.version} · ${sel ? T.channel[sel.channel].toLowerCase() : ''}`],
                [T.sum.variant, T.variants[d.variant][0]],
                [T.sum.phone, T.android[d.android]],
                [T.sum.key, d.key === 'new' ? `${T.keyNew}: ${d.newName}` : keyTitle],
                [T.sum.consents, fill(T.sumConsents, { n: nOk })],
                [T.sum.source, fill(T.sumSource, { v: d.version })],
              ].map(([k, v]) => (
                <div key={k} className="grid grid-cols-[110px_minmax(0,1fr)] gap-3 border-b border-border py-3 text-[0.875rem]"><dt className="text-muted">{k}</dt><dd className="m-0 font-bold wrap-anywhere">{v}</dd></div>
              ))}
            </dl>
            <p className={cn('m-0 rounded-xl px-4 py-3.5 text-[0.8rem] leading-relaxed', note.info)}>
              <b>{T.sumQueue}</b> {fill(T.sumLimit, { n: s.limits.buildsToday + 1, max: s.limits.buildsPerDay })}
            </p>
            <CheckRow checked={d.notify} boxed={false} onChange={(v) => set({ notify: v })} testId="aaps-notify">
              {s.notify.length ? fill(T.notifyCb, { channels: channelsLabel(s, T) }) : T.notifyCbPanel}
            </CheckRow>
            {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
          </>
        ) : null}
      </div>
      {versionDetail ? (
        <div className="px-5 pb-1 sm:px-6">
          <div
            ref={versionAlertRef}
            role="alert"
            tabIndex={-1}
            data-testid="aaps-version-unavailable"
            className="rounded-xl outline-none focus:shadow-[0_0_0_3px_var(--primary)]"
          >
            <Banner tone="bad" className="mb-0!">
              <p className="m-0 text-[0.94rem] leading-relaxed">{versionDetail}</p>
            </Banner>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface2/50 px-5 py-4 sm:px-6">
        <button type="button" onClick={() => { setProblem(null); if (step > 1) setStep(step - 1); else onCancel(); }} className={btnGhost} disabled={busy}>{step > 1 ? T.prev : T.cancel}</button>
        <div className="flex flex-wrap items-center gap-3">
          {step === 3 && nOk < 3 ? <span className="text-[0.75rem] text-g-high">{T.consentMissing}</span> : null}
          <button type="button" disabled={!canNext || busy || (step === 4 && builderDown)} onClick={() => { if (step < 4) { setProblem(null); setStep(step + 1); } else void submit(); }} className={btnPrimary} data-testid="aaps-next">
            {T.next[step - 1]}
          </button>
        </div>
      </div>
    </section>
  );
}

function Waiting({ b, T, lang, onCancel }: { b: AapsBuildDto; T: AapsText; lang: string; onCancel: () => void }) {
  const lines = waitingStatusLines(b, { lead: T.waitLead, reasonLine: T.waitReasonLine, next: T.waitNext, attempt: T.waitAttempt, reason: T.waitReason }, lang);
  return (
    <section className={cn(card, 'gap-4 p-5 sm:p-[26px]')} data-testid="aaps-waiting">
      <Banner tone="warn" role="status" aria-live="polite" aria-atomic="true" data-testid="aaps-waiting-status" className="mb-0!">
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-[1.05rem] font-extrabold leading-snug text-pretty text-foreground sm:text-[1.15rem]" data-testid="aaps-waiting-lead">{lines.lead}</p>
          {lines.reason ? <p className="m-0 text-[0.94rem] font-semibold leading-relaxed text-foreground" data-testid="aaps-waiting-reason">{lines.reason}</p> : null}
          {lines.next ? <p className="m-0 text-[0.94rem] leading-relaxed text-foreground" data-testid="aaps-waiting-next">{lines.next}</p> : null}
        </div>
      </Banner>
      {b.queue ? <p className="m-0 text-[0.875rem] leading-relaxed text-muted">{b.queue.position}. {T.inQueue}</p> : null}
      <div className="flex flex-wrap gap-2.5">
        <button type="button" onClick={onCancel} className={cn(btnDanger, 'focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary')} data-testid="aaps-cancel">{T.cancelJob}</button>
      </div>
    </section>
  );
}

function Queue({ b, s, name, now, T, lang, builder, onCancel }: { b: AapsBuildDto; s: AapsStateDto; name: string; now: number; T: AapsText; lang: string; builder: AapsBuilderDto | null; onCancel: () => void }) {
  const q = b.queue ?? { position: 1, running: 0, waiting: 0, etaStartAt: new Date(now).toISOString() };
  const mins = minutesUntil(q.etaStartAt, now);
  // "Start o 02:00" (GET /v1/me/aaps/builder): the window is on and closed right now (`inWindow` false) → the build starts at the later of the
  // queue ETA (it is window-aware and can be after the opening) and `next_window_start`; inside the window the plain "in N min" is right.
  const win = builder?.window.enabled ? builder : null;
  const nextAt = win?.next_window_start ? Date.parse(win.next_window_start) : NaN;
  const etaAt = Date.parse(q.etaStartAt);
  const iw: boolean | undefined = win?.inWindow;
  // an older backend without `inWindow`: the ETA is at the opening when it is not earlier than next_window_start (minus a quarter of an hour)
  const waitWin = win !== null && !Number.isNaN(nextAt) && (iw === false || (iw === undefined && etaAt >= nextAt - 15 * 60_000));
  const startAt = waitWin ? (Number.isNaN(etaAt) ? nextAt : Math.max(nextAt, etaAt)) : etaAt;
  const inWindow = waitWin;
  const clock = (at: number) => (win ? new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: win.window.timezone }).format(at) : '');
  const when = (at: number) => (win ? new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: win.window.timezone }).format(at) : '');
  const total = q.running + q.waiting + 1;
  const pct = Math.round((1 / Math.max(1, q.position)) * 100);
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });
  const rows: { k: string; label: string; right: string; mine?: boolean; running?: boolean }[] = [];
  for (let i = 0; i < q.running; i += 1) rows.push({ k: `r${i}`, label: fill(T.jobRunning, { n: i + 1 }), right: '', running: true });
  for (let i = 0; i < q.waiting; i += 1) rows.push({ k: `w${i}`, label: fill(T.jobWaiting, { n: q.running + i + 1 }), right: '' });
  rows.push({ k: 'me', label: fill(T.jobMine, { v: b.version, name }), right: inWindow ? fill(T.startAtWindow, { time: clock(startAt) }) : fill(T.startAt, { time: time.format(etaAt) }), mine: true });
  return (
    <section className={cn(card, 'gap-[22px] p-[26px]')} data-testid="aaps-queue">
      <div className="flex flex-wrap items-center gap-6">
        <div aria-hidden="true" className="grid h-28 w-28 shrink-0 place-items-center rounded-full" style={{ background: `conic-gradient(var(--primary) 0 ${pct}%, var(--border) ${pct}% 100%)` }}>
          <div className="flex h-[88px] w-[88px] flex-col items-center justify-center rounded-full bg-surface"><span className="text-[2.25rem] font-extrabold leading-none tracking-[-0.04em] text-primary">{q.position}.</span><span className="text-[0.69rem] text-muted">{T.inQueue}</span></div>
        </div>
        <div className="flex flex-[1_1_280px] flex-col gap-1.5">
          <h2 className="m-0 text-[1.5rem] font-extrabold tracking-[-0.03em]" data-testid="aaps-queue-start">{inWindow ? fill(T.startWindow, { time: clock(startAt) }) : mins > 0 ? fill(T.startIn, { n: mins }) : T.startSoon}</h2>
          <p className="m-0 text-[0.875rem] leading-relaxed text-muted">{fill(T.queueP, { running: q.running, waiting: q.waiting })}</p>
          {inWindow && win ? <p className="m-0 text-[0.875rem] leading-relaxed text-muted" data-testid="aaps-queue-window">{fill(T.windowNote, { start: win.window.start, end: win.window.end, tz: win.window.timezone, when: when(startAt) })}</p> : null}
        </div>
      </div>
      <ol className="m-0 flex list-none flex-col overflow-hidden rounded-lg border border-border p-0" aria-label={`${total}`}>
        {rows.map((r, i) => (
          <li key={r.k} className={cn('flex flex-wrap items-center gap-3 border-b border-border px-4 py-3.5 last:border-b-0', r.mine && 'bg-primary-soft')}>
            <span aria-hidden="true" className={cn('grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full text-[0.75rem] font-bold', r.running ? 'bg-primary text-[0.62rem] text-white' : r.mine ? 'bg-foreground text-surface' : 'border-2 border-[#C9C3B6] text-muted')}>{r.running ? '▶' : i + 1}</span>
            <span className={cn('flex-1 text-[0.875rem]', r.mine || r.running ? 'font-bold' : 'text-muted')}>{r.label}</span>
            {r.right ? <span className="text-[0.8rem] font-semibold text-primary">{r.right}</span> : null}
          </li>
        ))}
      </ol>
      <p className={cn('m-0 rounded-xl px-4 py-3.5 text-[0.8rem] leading-relaxed', note.info)}>{s.notify.length ? fill(T.queueNote, { channels: channelsLabel(s, T) }) : T.queueNotePanel}</p>
      <div className="flex flex-wrap gap-2.5"><button type="button" onClick={onCancel} className={btnDanger} data-testid="aaps-cancel">{T.cancelJob}</button></div>
    </section>
  );
}

function Building({ b, name, now, T, onCancel }: { b: AapsBuildDto; name: string; now: number; T: AapsText; onCancel: () => void }) {
  const [logs, setLogs] = useState(false);
  const idx = STAGES.indexOf(b.stage);
  return (
    <section className={cn(card, 'gap-5 p-[26px]')} data-testid="aaps-building">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="m-0 text-[1.375rem] font-extrabold tracking-[-0.03em]">{fill(T.buildingH, { v: b.version, name })}</h2>
          <span className="text-[0.875rem] text-muted">{fill(T.buildingP, { n: idx + 1, stage: T.stageNames[b.stage].toLowerCase(), m: minutesUntil(b.etaFinishAt, now) })}</span>
        </div>
        <span className="text-[2.5rem] font-extrabold leading-none tracking-tighter text-primary" data-testid="aaps-progress">{b.progress}%</span>
      </div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={b.progress} aria-label={T.stageNames[b.stage]} className="h-2.5 overflow-hidden rounded-md bg-border">
        <div className="h-full rounded-md bg-[linear-gradient(90deg,var(--primary),#3FA372)]" style={{ width: `${b.progress}%` }} />
      </div>
      <StageList build={b} T={T} />
      <button type="button" aria-expanded={logs} onClick={() => setLogs(!logs)} className="h-[34px] self-start rounded-[9px] border border-border bg-surface2/60 px-3 text-[0.8rem] font-semibold">{logs ? T.logsHide : T.logsShow}</button>
      {logs ? <Logs build={b} /> : null}
      <div className="flex flex-wrap gap-2.5 border-t border-border pt-3.5"><button type="button" onClick={onCancel} className={btnDanger} data-testid="aaps-cancel">{T.cancelBuild}</button></div>
    </section>
  );
}

function Done({ b, s, subId, name, now, T, lang, host, legacyHost, legacyUntil, go, autoLink, onAutoLink }: { b: AapsBuildDto; s: AapsStateDto; subId: string; name: string; now: number; T: AapsText; lang: string; host: string | null; legacyHost: string | null; legacyUntil: string | null; go: (l: Local) => void; autoLink?: boolean; onAutoLink?: () => void }) {
  const api = useApi();
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [link, setLink] = useState<AapsDownloadDto | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(() => Date.now());
  const file = b.file;
  // the one-time link (10 min) is checked against its own clock: once it runs out the person gets a new one, never a dead link
  const leftMs = link ? Date.parse(link.expiresAt) - tick : 0;
  const expired = (!!link && leftMs <= 0) || problem?.code === 'download_expired';
  const live = !!link && !expired;
  useEffect(() => {
    if (!live) return undefined;
    const t = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [live]);
  async function getLink(open: boolean) {
    setBusy(true);
    setProblem(null);
    try {
      const l = await api.aapsDownload(b.id, subId);
      setTick(Date.now());
      setLink(l);
      if (open) window.location.assign(l.url);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  // arriving from a dead link (?download=expired): the new link is requested once, right away
  const auto = useRef(false);
  useEffect(() => {
    if (!autoLink || auto.current || !file) return;
    auto.current = true;
    onAutoLink?.();
    void getLink(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLink, file]);
  const qr = link?.qrPng && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(link.qrPng) ? link.qrPng : null;
  const cell = 'flex flex-col gap-[3px] bg-surface2/70 px-3.5 py-3';
  const step = (n: number, body: React.ReactNode) => (
    <li className="flex gap-3.5"><span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary-soft text-[0.8rem] font-extrabold text-primary">{n}</span><div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-1 text-[0.875rem] leading-relaxed">{body}</div></li>
  );
  return (
    <>
      <div className={cn('flex flex-wrap items-center gap-3.5 rounded-2xl px-5 py-4', note.ok)} data-testid="aaps-done">
        <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#0B7A52] font-extrabold text-white">✓</span>
        <div className="flex flex-col gap-0.5"><h2 className="m-0 text-[1rem] font-extrabold">{fill(T.doneH, { v: b.version, name })}</h2><span className="text-[0.8rem]">{s.notify.length ? fill(T.doneP, { channels: channelsLabel(s, T) }) : T.donePPanel}</span></div>
      </div>
      <div className="flex flex-wrap items-stretch gap-5">
        <section className={cn(card, 'flex-[2_1_420px] gap-[18px] p-6')}>
          <div className="flex flex-col gap-2">
            <button type="button" disabled={!file || busy} onClick={() => void getLink(true)} className="h-[54px] self-start rounded-lg bg-primary px-6 text-[1rem] font-extrabold text-primary-foreground shadow-[0_10px_24px_-12px_rgba(14,107,94,.6)] hover:opacity-90 disabled:opacity-60" data-testid="aaps-download">
              {fill(T.download, { mb: file?.sizeMb ?? 0 })}
            </button>
            <span className="text-[0.75rem] text-muted">{T.downloadNote}</span>
            {problem && problem.code !== 'download_expired' ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
            {expired ? (
              <div className={cn('flex flex-wrap items-center gap-3 rounded-xl px-3.5 py-3 text-[0.8rem]', note.warn)} role="status" data-testid="aaps-link-expired">
                <span className="flex-1">{T.linkExpired}</span>
                <button type="button" disabled={!file || busy} onClick={() => void getLink(false)} className="h-9 rounded-[10px] bg-primary px-3.5 text-[0.8rem] font-bold text-primary-foreground disabled:opacity-60" data-testid="aaps-new-link">{T.newLink}</button>
              </div>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-border">
            <div className={cell}><span className="text-[0.75rem] text-muted">{T.version}</span><span className="text-[0.875rem] font-bold">{b.version} · {T.variantName[b.variant]}</span></div>
            <div className={cell}><span className="text-[0.75rem] text-muted">{T.key}</span><span className="text-[0.875rem] font-bold">{b.keyName}</span></div>
            <div className={cell}><span className="text-[0.75rem] text-muted">{T.source}</span><span className="text-[0.875rem] font-bold">{b.source ? <>tag {b.source.tag} · {b.source.commit} · <a href={b.source.url} target="_blank" rel="noreferrer">{T.github}</a></> : '—'}</span></div>
            <div className={cell}><span className="text-[0.75rem] text-muted">{T.savedUntil}</span><span className="text-[0.875rem] font-bold">{file ? fill(T.savedDays, { date: formatDate(file.expiresAt, lang), n: daysUntil(file.expiresAt, now) }) : T.fileGone}</span></div>
          </div>
          {file ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <span className="text-[0.75rem] text-muted">{T.sha}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(file.sha256);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1500);
                  }}
                  className="h-8 rounded-[9px] border border-border bg-surface px-3 text-[0.75rem] font-semibold"
                >
                  {copied ? T.copied : T.copySha}
                </button>
              </div>
              <span className={cn('rounded-[10px] bg-surface2/70 px-3 py-2.5 text-[0.75rem] leading-relaxed wrap-anywhere', mono)} data-testid="aaps-sha">{file.sha256}</span>
              <span className="text-[0.75rem] text-muted">{T.shaCompare} <span className={mono}>sha256sum {file.fileName}</span></span>
            </div>
          ) : null}
        </section>
        <section className="flex min-w-0 flex-[1_1_260px] flex-col items-center gap-3.5 rounded-[22px] bg-[#14201E] p-6 text-center text-[#F6F4EF] dark:border dark:border-white/10" data-testid="aaps-qr">
          <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#8FA09C]">{T.qrH}</span>
          {qr && live ? (
            <>
              <div className="box-border h-[180px] w-[180px] rounded-lg bg-white p-3"><img src={qr} alt={T.qrAlt} className="h-full w-full" /></div>
              <span className="text-[0.75rem] font-semibold text-[#7FDCB5]">{T.linkReady}</span>
              <span className="text-[0.875rem] font-bold">{T.qrScan}</span>
            </>
          ) : null}
          {/* the backend sends `qrPng: null` for now: a plain one-time link for the phone instead of a code */}
          {!qr && live && link ? (
            <div className="flex w-full flex-col gap-2.5" data-testid="aaps-phone-link">
              <span className={cn('rounded-[10px] bg-white/10 px-3 py-2.5 text-left text-[0.75rem] leading-relaxed wrap-anywhere', mono)} data-testid="aaps-link-url">{link.url}</span>
              <span className="flex flex-wrap justify-center gap-2">
                <a href={link.url} target="_blank" rel="noreferrer" className="grid h-9 place-items-center rounded-[10px] bg-[#7FDCB5] px-4 text-[0.8rem] font-bold text-[#14201E] no-underline hover:text-[#14201E]">{T.linkOpen}</a>
                <button type="button" onClick={() => { void navigator.clipboard?.writeText(link.url); setLinkCopied(true); window.setTimeout(() => setLinkCopied(false), 1500); }} className="h-9 rounded-[10px] border border-white/25 bg-transparent px-4 text-[0.8rem] font-semibold text-[#F6F4EF]">{linkCopied ? T.copied : T.linkCopy}</button>
              </span>
              <span className="text-[0.8rem] font-semibold text-[#7FDCB5]" data-testid="aaps-link-left">{fill(T.linkLeft, { t: formatWait(leftMs / 1000) })}</span>
            </div>
          ) : null}
          {!live ? <button type="button" disabled={!file || busy} onClick={() => void getLink(false)} className="h-9 rounded-[10px] bg-[#7FDCB5] px-4 text-[0.8rem] font-bold text-[#14201E] disabled:opacity-60" data-testid="aaps-phone-show">{T.phoneShow}</button> : null}
          <span className="text-[0.75rem] leading-normal text-[#A9B3B1]">{T.phoneNote}</span>
        </section>
      </div>
      <p className={cn('m-0 rounded-2xl px-[18px] py-4 text-[0.8rem] leading-relaxed text-pretty', note.warn)}><b>{T.sameKeyH}</b> {fill(T.sameKeyP, { key: b.keyName })}</p>
      <section className={cn(card, 'gap-4 p-6')}>
        <h2 className="m-0 text-[1.06rem] font-extrabold">{T.installH}</h2>
        <ol className="m-0 flex list-none flex-col gap-4 p-0">
          {step(1, <span>{T.install1}</span>)}
          {step(2, <span>{T.install2} <span className={cn('rounded-[5px] bg-surface2 px-1.5 py-0.5 text-[0.75rem]', mono)}>adb install -r {file?.fileName ?? 'app-full-release-signed.apk'}</span> {T.install2b}</span>)}
          {step(3, (
            <>
              <span>{T.install3}</span>
              <span className="flex flex-wrap items-center gap-2.5">
                {host ? <span className={cn('rounded-[9px] border border-border bg-surface2/60 px-3 py-2 text-[0.8rem] wrap-anywhere', mono)}>{host}</span> : null}
                <LegacyHostNote host={legacyHost} until={legacyUntil} lang={lang} className="mt-0 w-full" />
                <Link to="/dashboard/sources" className="text-[0.8rem] font-semibold">{T.tokenLink}</Link>
              </span>
            </>
          ))}
        </ol>
      </section>
      <div className="flex flex-wrap gap-2.5">
        <button type="button" onClick={() => go({ k: 'wizard' })} className={btnPrimary}>{T.buildNew}</button>
        <button type="button" onClick={() => go({ k: 'keys' })} className={btnGhost}>{T.keys}</button>
        <button type="button" onClick={() => go({ k: 'history' })} className={btnGhost}>{T.history}</button>
      </div>
    </>
  );
}

function ErrorView({ b, T, go }: { b: AapsBuildDto; T: AapsText; go: (l: Local) => void }) {
  const e = b.error;
  const ref = e?.ref ?? b.id.slice(0, 8);
  // the server message is English: known codes are translated here (`aaps_builder_busy` = no free build slot after the retries; it does not count to the limit)
  const known = e ? T.errorCodes[e.code] : undefined;
  return (
    <>
      <div className={cn('flex items-start gap-3.5 rounded-2xl px-5 py-4', note.bad)} data-testid="aaps-error">
        <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#B42A2A] font-extrabold text-white">!</span>
        <div className="flex flex-col gap-[3px]">
          <h2 className="m-0 text-[1rem] font-extrabold">{known ? known.h : e?.message ?? T.status.error}</h2>
          <span className="text-[0.8rem] leading-normal" data-testid="aaps-error-p">{known ? fill(known.p, { ref }) : fill(e && !e.countsToLimit ? T.errorP : T.errorPCounts, { ref })}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-5">
        <section className={cn(card, 'flex-[1_1_260px] p-[22px]')}><StageList build={b} T={T} compact /></section>
        <section className="flex min-w-0 flex-[2_1_420px] flex-col gap-2">
          <h3 className="m-0 text-[0.8rem] font-bold">{T.logsH}</h3>
          <Logs build={b} className="rounded-lg px-[18px] py-4 leading-[1.75]" />
        </section>
      </div>
      <div className="flex flex-wrap gap-2.5">
        <button type="button" onClick={() => go({ k: 'wizard', retry: b })} className={btnPrimary} data-testid="aaps-retry">{T.retry}</button>
        <button type="button" onClick={() => go({ k: 'history' })} className={btnGhost}>{T.toHistory}</button>
      </div>
    </>
  );
}

const HISTORY_TONE = {
  queued: 'info',
  waiting_resources: 'warn',
  building: 'info',
  done: 'ok',
  error: 'bad',
  canceled: 'muted',
} as const satisfies Record<AapsBuildDto['status'], 'ok' | 'warn' | 'bad' | 'info' | 'muted'>;

function historyDetail(b: AapsBuildDto, fileIds: Set<string>, T: AapsText, lang: string): string {
  switch (b.status) {
    case 'done': return fileIds.has(b.id) && b.file ? fill(T.hDone, { mb: b.file.sizeMb + 1, date: formatDate(b.file.expiresAt, lang) }) : T.hDoneGone;
    case 'error': return `${(b.error && T.errorCodes[b.error.code]?.h) || b.error?.message || ''}${b.error && !b.error.countsToLimit ? T.hErrorFree : ''}`;
    case 'canceled': return T.hCanceled;
    case 'waiting_resources': return T.status.waiting_resources;
    case 'queued':
    case 'building': return fill(T.hRunning, { v: b.version, p: b.progress });
    default: return b.status satisfies never;
  }
}

function historyShowsLogs(status: AapsBuildDto['status']): boolean {
  switch (status) {
    case 'error': return true;
    case 'queued':
    case 'waiting_resources':
    case 'building':
    case 'done':
    case 'canceled': return false;
    default: return status satisfies never;
  }
}

function History({ s, subId, name, T, lang, go }: { s: AapsStateDto; subId: string; name: string; T: AapsText; lang: string; go: (l: Local) => void }) {
  const api = useApi();
  const builds = useAsync<AapsBuildDto[]>((signal) => api.listAapsBuilds(subId, { signal }), [api, subId]);
  const fileIds = new Set(s.files.map((f) => f.buildId));
  return (
    <section className={cn(card, 'overflow-hidden')} data-testid="aaps-history">
      <div className="flex flex-wrap items-center justify-between gap-3 px-[22px] py-[18px]">
        <div className="flex flex-col gap-0.5"><h2 className="m-0 text-[1.06rem] font-extrabold">{fill(T.historyH, { name })}</h2><span className="text-[0.8rem] text-muted">{fill(T.historyP, { n: s.limits.buildsToday, max: s.limits.buildsPerDay })}</span></div>
        <button type="button" onClick={() => go({ k: 'wizard' })} className={cn(btnPrimary, 'h-10')}>{T.buildApk}</button>
      </div>
      {builds.status === 'error' && !builds.data ? <div className="px-[22px] pb-4"><ProblemAlert problem={builds.error} onRetry={builds.reload} className="mb-0!" /></div> : null}
      {!builds.data && builds.status !== 'error' ? <div className="px-[22px] pb-4"><Skeleton className="h-24 w-full" /></div> : null}
      {builds.data && !builds.data.length ? <p className="m-0 border-t border-border px-[22px] py-4 text-[0.875rem] text-muted">{T.hEmpty}</p> : null}
      <ul className="m-0 list-none p-0">
        {builds.data?.map((b) => {
          const hasFile = b.status === 'done' && fileIds.has(b.id);
          return (
            <li key={b.id} className="flex flex-wrap items-center gap-3.5 border-t border-border px-[22px] py-3.5" data-testid="aaps-history-row">
              <span className="w-[140px] text-[0.8rem] tabular-nums text-muted">{formatDateTime(b.createdAt, lang)}</span>
              <span className="w-[70px] text-[0.94rem] font-extrabold">{b.version}</span>
              <Pill tone={HISTORY_TONE[b.status]}>{buildStatusLabel(T.status, b.status)}</Pill>
              <span className="flex-[1_1_140px] text-[0.8rem] text-muted">{historyDetail(b, fileIds, T, lang)}</span>
              {hasFile ? <button type="button" onClick={() => go({ k: 'done', buildId: b.id })} className="ml-auto h-[34px] rounded-[9px] border border-border bg-surface px-3 text-[0.8rem] font-semibold">{T.hDownload}</button> : null}
              {historyShowsLogs(b.status) ? <button type="button" onClick={() => go({ k: 'error', buildId: b.id })} className="ml-auto h-[34px] rounded-[9px] border border-border bg-surface px-3 text-[0.8rem] font-semibold">{T.hLogs}</button> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type Confirm = { title: string; text: string; run: () => Promise<void> } | null;

function Keys({ s, subId, name, now, T, lang, go, reload }: { s: AapsStateDto; subId: string; name: string; now: number; T: AapsText; lang: string; go: (l: Local) => void; reload: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [upload, setUpload] = useState(false);
  const [pwFor, setPwFor] = useState<AapsKeyDto | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const l = s.limits;
  async function run(fn: () => Promise<unknown>, msg?: string) {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      if (msg) toast(msg);
      reload();
      return true;
    } catch (e) {
      setProblem(toProblem(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  // POST /keys/{id}/backup has no body; a server that requires the key password (AAPS_BACKUP_REQUIRE_PASSWORD) answers 422 `validation_error` on `password` → ask for it
  async function backup(k: AapsKeyDto, password?: string) {
    setBusy(true);
    setProblem(null);
    try {
      window.location.assign((await api.aapsKeyBackup(k.id, subId, password)).url);
      setPwFor(null);
    } catch (e) {
      const p = toProblem(e);
      if (p.code === 'validation_error' && p.errors?.some((x) => x.field === 'password') && !password) setPwFor(k);
      else setProblem(p);
    } finally {
      setBusy(false);
    }
  }
  const small = 'h-9 rounded-[9px] border border-border bg-surface px-3 text-[0.8rem] font-semibold';
  const del = 'h-9 rounded-[9px] px-2.5 text-[0.8rem] font-semibold text-[#B42A2A] hover:bg-[#FBE4E4] dark:text-[#FF8A7A]';
  return (
    <>
      <p className={cn('m-0 rounded-2xl px-[18px] py-3.5 text-[0.8rem] leading-relaxed text-pretty', note.warn)} data-testid="aaps-keys"><b>{T.keysWarn}</b> {T.keysWarnP}</p>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <section className={cn(card, 'gap-2.5 p-[22px]')}>
        <div className="flex flex-wrap items-baseline justify-between gap-3"><h2 className="m-0 text-[0.94rem] font-extrabold">{T.storageH}</h2><span className="text-[0.875rem] font-bold">{fill(T.storageVal, { n: Math.round(l.storageUsedMb), max: l.storageLimitMb })}</span></div>
        <div aria-hidden="true" className="h-2 overflow-hidden rounded-[5px] bg-border"><div className="h-full bg-primary" style={{ width: `${Math.min(100, (l.storageUsedMb / l.storageLimitMb) * 100)}%` }} /></div>
        <span className="text-[0.75rem] text-muted">{fill(T.storageP, { files: l.filesMax, days: l.fileDays })}</span>
      </section>
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-[22px] py-[18px]">
          <h2 className="m-0 text-[0.94rem] font-extrabold">{fill(T.keysH, { name })}</h2>
          <button type="button" onClick={() => setUpload(true)} className={small} data-testid="aaps-upload-open">{T.uploadKey}</button>
        </div>
        {!s.keys.length ? <p className="m-0 border-t border-border px-[22px] py-4 text-[0.875rem] text-muted">{T.noKeys}</p> : null}
        <ul className="m-0 list-none p-0">
          {s.keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-4 border-t border-border px-[22px] py-4" data-testid="aaps-key-row">
              <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-[5px]">
                <span className="flex flex-wrap items-center gap-2 text-[0.94rem] font-bold">
                  <span>{k.name}</span>
                  <Pill tone={k.origin === 'generated' ? 'primary' : 'violet'}>{T.origin[k.origin]}</Pill>
                  {k.inUse ? <Pill tone="ok">{T.inUse}</Pill> : null}
                </span>
                <span className="text-[0.8rem] text-muted">{fill(T.keyMeta, { origin: k.origin === 'generated' ? T.createdW : T.uploadedW, date: formatDate(k.createdAt, lang), uses: k.usedInBuilds ? fill(T.uses.some, { n: k.usedInBuilds }) : T.uses.zero })}</span>
                <span className={cn('text-[0.69rem] text-muted wrap-anywhere', mono)}>SHA-256: {k.fingerprint}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void backup(k)} className={small}>{T.backup}</button>
                <button type="button" onClick={() => setConfirm({ title: fill(T.confirmDeleteKey, { key: k.name }), text: T.confirmDeleteKeyP, run: async () => { await run(() => api.deleteAapsKey(k.id, subId), T.deleted); } })} className={del}>{T.remove}</button>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section className={card}>
        <h2 className="m-0 px-[22px] pb-2.5 pt-[18px] text-[0.94rem] font-extrabold">{T.filesH}</h2>
        {!s.files.length ? <p className="m-0 border-t border-border px-[22px] py-4 text-[0.875rem] text-muted">{T.noFiles}</p> : null}
        <ul className="m-0 list-none p-0">
          {s.files.map((f) => {
            const soon = daysUntil(f.expiresAt, now) <= 14;
            return (
              <li key={f.buildId} className="flex flex-wrap items-center gap-3.5 border-t border-border px-[22px] py-[13px] text-[0.875rem]" data-testid="aaps-file-row">
                <span className="w-[70px] font-extrabold">{f.version}</span>
                <span className="flex-[1_1_180px] text-muted">
                  {formatDate(f.createdAt, lang)} · {f.sizeMb} MB · <span className={cn(soon && 'font-bold text-g-high')}>{fill(T.fileExp, { exp: formatDate(f.expiresAt, lang) })}</span>
                </span>
                <button type="button" onClick={() => go({ k: 'done', buildId: f.buildId })} className="h-[34px] rounded-[9px] border border-border bg-surface px-3 text-[0.8rem] font-semibold">{T.hDownload}</button>
                <button type="button" onClick={() => setConfirm({ title: fill(T.confirmDeleteFile, { v: f.version }), text: T.confirmDeleteFileP, run: async () => { await run(() => api.deleteAapsFile(f.buildId, subId), T.deleted); } })} className={del}>{T.remove}</button>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="flex flex-wrap items-center justify-between gap-3.5 rounded-[22px] border border-[#E7B4B4] px-[22px] py-5">
        <div className="flex flex-col gap-[3px]"><h2 className="m-0 text-[0.94rem] font-extrabold text-[#B42A2A] dark:text-[#FF8A7A]">{T.dangerZone}</h2><span className="text-[0.8rem] text-muted">{T.dangerZoneP}</span></div>
        <button type="button" disabled={!s.files.length} onClick={() => setConfirm({ title: T.confirmDeleteFiles, text: T.confirmDeleteFilesP, run: async () => { await run(() => api.deleteAllAapsFiles(subId), T.deleted); } })} className={cn(btnDanger, 'h-10 text-[0.8rem] disabled:opacity-50')} data-testid="aaps-delete-all">{T.deleteAll}</button>
      </section>
      {confirm ? (
        <Dialog open onOpenChange={(o) => { if (!o && !busy) setConfirm(null); }}>
          <DialogContent title={confirm.title} data-testid="aaps-confirm">
            <p className="m-0">{confirm.text}</p>
            <div className="flex flex-wrap justify-end gap-3">
              <DialogClose asChild><Button variant="secondary" disabled={busy}>{T.cancel}</Button></DialogClose>
              <Button variant="danger" disabled={busy} onClick={() => void confirm.run().then(() => setConfirm(null))} data-testid="aaps-confirm-yes">{T.confirmYes}</Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {pwFor ? <BackupPassword key={pwFor.id} k={pwFor} T={T} busy={busy} problem={problem} onClose={() => setPwFor(null)} onGo={(pw) => void backup(pwFor, pw)} /> : null}
      {upload ? <UploadKey subId={subId} T={T} onClose={() => setUpload(false)} onDone={() => { setUpload(false); reload(); }} /> : null}
    </>
  );
}

function BackupPassword({ k, T, busy, problem, onClose, onGo }: { k: AapsKeyDto; T: AapsText; busy: boolean; problem: ProblemDetails | null; onClose: () => void; onGo: (pw: string) => void }) {
  const [pw, setPw] = useState('');
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={`${T.backupPwH}: ${k.name}`} data-testid="aaps-backup-pw">
        <p className="m-0 text-muted">{T.backupPwP}</p>
        <label className="flex flex-col gap-1.5 text-[0.8rem] font-bold">{T.keyPw}<Input type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} data-testid="aaps-backup-pw-input" /></label>
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary" disabled={busy}>{T.cancel}</Button></DialogClose>
          <Button disabled={!pw || busy} onClick={() => onGo(pw)} data-testid="aaps-backup-pw-go">{T.backupPwGo}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function UploadKey({ subId, T, onClose, onDone }: { subId: string; T: AapsText; onClose: () => void; onDone: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const big = !!file && file.size > MAX_KEY_BYTES;
  async function save() {
    if (!file || big) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.uploadAapsKey({ subscriptionId: subId, name: name.trim() || file.name.replace(/\.[^.]+$/, ''), password: pw, file });
      toast(T.saved);
      onDone();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={T.uploadH} data-testid="aaps-upload">
        <p className="m-0 text-muted">{T.uploadP}</p>
        <label className="flex flex-col gap-1.5 text-[0.8rem] font-bold">.jks<input type="file" accept=".jks,.keystore" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-[0.875rem] font-normal" data-testid="aaps-upload-file" /></label>
        <label className="flex flex-col gap-1.5 text-[0.8rem] font-bold">{T.keyName}<Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={file?.name.replace(/\.[^.]+$/, '') ?? ''} /></label>
        <label className="flex flex-col gap-1.5 text-[0.8rem] font-bold">{T.keyPw}<Input type="password" autoComplete="off" placeholder={T.jksPw} value={pw} onChange={(e) => setPw(e.target.value)} data-testid="aaps-upload-pw" /></label>
        {big ? <p role="alert" className="m-0 text-[0.8rem] font-semibold text-[#B42A2A] dark:text-[#FF8A7A]" data-testid="aaps-upload-big">{fill(T.keyTooBig, { kb: MAX_KEY_BYTES / 1024 })}</p> : null}
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary" disabled={busy}>{T.cancel}</Button></DialogClose>
          <Button disabled={!file || big || !pw || busy} onClick={() => void save()} data-testid="aaps-upload-save">{T.uploadSave}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Limit({ s, now, T, go }: { s: AapsStateDto; now: number; T: AapsText; go: (l: Local) => void }) {
  const left = Math.max(0, Date.parse(s.limits.resetsAt) - now);
  return (
    <>
      <div className={cn('flex flex-wrap items-center gap-4 rounded-2xl px-5 py-4', note.warn)} data-testid="aaps-limit">
        <span className="text-[2.25rem] font-extrabold leading-none tracking-[-0.04em] text-[#9A5B10]">{s.limits.buildsToday}/{s.limits.buildsPerDay}</span>
        <div className="flex flex-[1_1_260px] flex-col gap-[3px]"><h2 className="m-0 text-[1rem] font-extrabold">{T.limitH}</h2><span className="text-[0.8rem]">{fill(T.limitP, { h: Math.floor(left / 3_600_000), m: Math.floor((left % 3_600_000) / 60_000) })}</span></div>
      </div>
      <section className={cn(card, 'gap-4 p-6')}>
        <p className="m-0 max-w-[620px] text-[0.875rem] leading-relaxed text-muted text-pretty">{T.limitText}</p>
        <div className="flex flex-wrap gap-2.5">
          <button type="button" disabled className={btnPrimary}>{T.limitBtn}</button>
          <button type="button" onClick={() => go({ k: 'keys' })} className={btnGhost}>{T.keys}</button>
          <button type="button" onClick={() => go({ k: 'history' })} className={btnGhost}>{T.history}</button>
        </div>
        <span className="text-[0.75rem] text-muted">{T.limitMore} <a href={`mailto:${config.supportEmail}`}>{T.contact}</a></span>
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ page */

/** person card pill: what the AAPS of this person needs */
function pillOf(s: AapsStateDto | undefined, T: AapsText): { label: string; line: string; tone: 'muted' | 'warn' | 'info' | 'ok' | 'bad' } {
  if (!s) return { label: '…', line: '', tone: 'muted' };
  if (!s.eligible) return { label: T.pill.na, line: fill(T.pill.naLine, { therapy: s.therapy ?? '—' }), tone: 'muted' };
  if (s.active) {
    const b = s.active;
    switch (b.status) {
      case 'waiting_resources': return { label: T.pill.waiting, line: `AAPS ${b.version}`, tone: 'warn' };
      case 'queued': return { label: T.pill.queued, line: `AAPS ${b.version}`, tone: 'info' };
      case 'building': return { label: T.pill.building, line: fill(T.pill.buildingLine, { v: b.version, p: b.progress }), tone: 'info' };
      case 'done': return { label: T.pill.ready, line: `AAPS ${b.version}`, tone: 'ok' };
      case 'error': return { label: T.pill.error, line: `AAPS ${b.version}`, tone: 'bad' };
      case 'canceled': return { label: T.status.canceled, line: `AAPS ${b.version}`, tone: 'muted' };
      default: return b.status satisfies never;
    }
  }
  const have = s.installed?.version ?? s.lastDone?.version;
  if (have && s.latest && have !== s.latest.version) return { label: T.pill.update, line: fill(T.pill.updateLine, { from: have, to: s.latest.version }), tone: 'warn' };
  if (have) return { label: T.pill.current, line: fill(T.pill.currentLine, { v: have }), tone: 'ok' };
  return { label: T.pill.none, line: `${s.therapy ? `${s.therapy} · ` : ''}${T.pill.noneLine}`, tone: 'info' };
}

const DEMO: { k: View; demo?: AapsDemoStage }[] = [
  { k: 'empty', demo: 'empty' }, { k: 'overview', demo: 'overview' }, { k: 'wizard' }, { k: 'queue', demo: 'queue' }, { k: 'waiting', demo: 'waiting' }, { k: 'building', demo: 'building' },
  { k: 'done', demo: 'done' }, { k: 'error', demo: 'error' }, { k: 'history' }, { k: 'keys' }, { k: 'limit', demo: 'limit' }, { k: 'gate', demo: 'gate' },
];

export function AapsPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const T = aapsText(lang);
  const api = useApi();
  const control = useMockControl();
  const me = useAccountMe();
  // a person whose region does not offer AAPS is not listed and never asked: GET /v1/me/aaps would answer 403 `feature_not_in_region` and take the whole screen down
  const person = usePerson(me.data, (r) => regionOffers(r.instance, AAPS_FEATURE_KEY));
  const subId = person.picked?.sub.id;
  const ids = person.rows.map((r) => r.sub.id).join(',');
  const states = useAsync<Record<string, AapsStateDto>>(
    async (signal) => Object.fromEntries(await Promise.all(person.rows.map(async (r) => [r.sub.id, await api.getAaps(r.sub.id, { signal })] as const))),
    [api, ids],
  );
  const versions = useAsync<AapsVersionsDto>((signal) => api.getAapsVersions({ signal }), [api]);
  // GET /v1/me/aaps/builder: build window, queue and whether the builder is on / reachable; not essential, so a failure just hides the extras
  const builder = useAsync<AapsBuilderDto | null>((signal) => api.getAapsBuilder({ signal }).catch(() => null), [api]);
  const builderDown = builder.data ? !builder.data.builderEnabled || !builder.data.available : false;
  // the sub-view belongs to one person: switching people goes back to what that person's state says
  const [localOf, setLocalOf] = useState<{ sub: string | undefined; l: Local }>({ sub: undefined, l: null });
  const local = localOf.sub === subId ? localOf.l : null;
  const setLocal = (l: Local) => setLocalOf({ sub: subId, l });
  const [now, setNow] = useState(() => Date.now());
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const s = subId ? states.data?.[subId] : undefined;
  // coming back from a dead one-time link: the backend redirects /aaps?download=expired here; closing the notice removes the parameter
  const [params, setParams] = useSearchParams();
  const expiredNotice = params.get('download') === 'expired';
  const [fresh, setFresh] = useState<string | null>(null);
  const closeNotice = () => setParams((p) => { const n = new URLSearchParams(p); n.delete('download'); return n; }, { replace: true });
  const reloadStates = states.reload;
  const reloadBuilder = builder.reload;

  // a queued / running build moves on its own: refresh while one is active
  const active = Object.values(states.data ?? {}).some((x) => x.active);
  useEffect(() => {
    if (!active) return undefined;
    const t = window.setInterval(() => {
      setNow(Date.now());
      reloadStates();
      reloadBuilder();
    }, config.apiMode === 'mock' ? 3000 : 10_000);
    return () => window.clearInterval(t);
  }, [active, reloadStates, reloadBuilder]);

  const go = (l: Local) => {
    setProblem(null);
    setNow(Date.now());
    if (l?.k === 'wizard' && s && s.limits.buildsToday >= s.limits.buildsPerDay) setLocal({ k: 'limit' });
    else setLocal(l);
    window.scrollTo?.(0, 0);
  };
  const view: View = !s ? 'empty' : !s.eligible ? 'gate' : s.active && (!local || local.k === 'wizard') ? screenForBuildStatus(s.active.status) : local?.k ?? derivedView(s, now);
  const buildFor = (id?: string): AapsBuildDto | null => (!s ? null : id ? [s.lastDone, s.last].find((b) => b?.id === id) ?? null : view === 'error' ? s.last : s.lastDone);
  // an older build (from the history) is not in the state: fetch it
  const wantId = local?.buildId;
  const known = !wantId || !!buildFor(wantId);
  const extra = useAsync<AapsBuildDto | null>((signal) => (known || !subId ? Promise.resolve(null) : api.getAapsBuild(wantId!, subId, { signal })), [api, wantId, known, subId]);
  const shownBuild = wantId ? buildFor(wantId) ?? extra.data ?? null : buildFor();

  async function cancel(b: AapsBuildDto) {
    setProblem(null);
    if (!subId) return;
    try {
      await api.cancelAapsBuild(b.id, subId);
      setLocal({ k: 'overview' });
      reloadStates();
    } catch (e) {
      setProblem(toProblem(e));
    }
  }

  const instance = person.picked?.instance ?? null;
  const name = person.name;
  const header = (
    <div className="flex flex-col gap-1">
      <span className="text-[0.8rem] text-muted">{T.kicker}</span>
      <div className="flex flex-wrap items-center gap-2.5">
        <PageHeading title={T.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
        <span className="rounded-md bg-[#E3ECF8] px-2 py-1 text-[0.69rem] font-bold tracking-[0.06em] text-[#2A5DA8]">{T.beta}</span>
      </div>
      <p className="m-0 mt-1 max-w-[680px] text-[0.94rem] leading-relaxed text-muted text-pretty">{T.intro}</p>
    </div>
  );

  let body: React.ReactNode = null;
  if ((me.status === 'loading' && !me.data) || (states.status === 'loading' && !states.data)) {
    body = <div aria-busy="true" className="grid gap-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-64 w-full" /></div>;
  } else if (me.status === 'error' && !me.data) {
    body = <ProblemAlert problem={me.error} onRetry={me.reload} />;
  } else if (states.status === 'error' && !states.data) {
    body = <ProblemAlert problem={states.error} onRetry={states.reload} />;
  } else if (s && subId) {
    const back = view !== 'overview' && view !== 'empty' && view !== 'gate' && view !== 'queue' && view !== 'waiting' && view !== 'building' && (s.lastDone || s.installed) ? (
      <button type="button" onClick={() => go({ k: 'overview' })} className="self-start text-[0.875rem] font-semibold text-primary hover:underline" data-testid="aaps-back">{T.back}</button>
    ) : null;
    body = (
      <>
        {back}
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        {builderDown && view !== 'gate' ? (
          <div role="status" className={cn('flex flex-col gap-[3px] rounded-2xl px-5 py-4', note.warn)} data-testid="aaps-unavailable">
            <h2 className="m-0 text-[1rem] font-extrabold">{T.unavailableH}</h2>
            <span className="text-[0.8rem] leading-normal">{T.unavailableP}</span>
          </div>
        ) : null}
        {view === 'gate' ? <Gate s={s} name={name} T={T} /> : null}
        {view === 'empty' ? <Empty name={name} versions={versions.data ?? null} onStart={() => go({ k: 'wizard' })} T={T} lang={lang} disabled={builderDown} /> : null}
        {view === 'overview' ? <Overview s={s} name={name} now={now} T={T} lang={lang} go={go} /> : null}
        {view === 'wizard' ? <Wizard key={`${subId}-${local?.retry?.id ?? ''}`} s={s} name={name} versions={versions.data ?? null} T={T} lang={lang} subId={subId} retry={local?.retry} builderDown={builderDown} onVersions={versions.setData} onStale={versions.reload} onCancel={() => go(null)} onDone={() => { setLocal(null); setNow(Date.now()); reloadStates(); }} /> : null}
        {view === 'queue' && s.active ? <Queue b={s.active} s={s} name={name} now={now} T={T} lang={lang} builder={builder.data ?? null} onCancel={() => void cancel(s.active!)} /> : null}
        {view === 'waiting' && s.active ? <Waiting b={s.active} T={T} lang={lang} onCancel={() => void cancel(s.active!)} /> : null}
        {view === 'building' && s.active ? <Building b={s.active} name={name} now={now} T={T} onCancel={() => void cancel(s.active!)} /> : null}
        {view === 'done' && shownBuild ? <Done b={shownBuild} s={s} subId={subId} autoLink={!!fresh && fresh === shownBuild.id} onAutoLink={() => setFresh(null)} name={name} now={now} T={T} lang={lang} host={instance?.url ?? null} legacyHost={instance?.legacyHost ?? null} legacyUntil={instance?.legacyUntil ?? null} go={go} /> : null}
        {view === 'error' && shownBuild ? <ErrorView b={shownBuild} T={T} go={go} /> : null}
        {(view === 'done' || view === 'error') && !shownBuild ? (extra.status === 'error' ? <ProblemAlert problem={extra.error} onRetry={extra.reload} /> : <Skeleton className="h-64 w-full" />) : null}
        {view === 'history' ? <History s={s} subId={subId} name={name} T={T} lang={lang} go={go} /> : null}
        {view === 'keys' ? <Keys s={s} subId={subId} name={name} now={now} T={T} lang={lang} go={go} reload={reloadStates} /> : null}
        {view === 'limit' ? <Limit s={s} now={now} T={T} go={go} /> : null}
      </>
    );
  }

  return (
    <AccountShell current="aaps" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="aaps">
        {header}
        {person.rows.length ? (
          <div role="group" aria-label={T.people} className="flex flex-wrap gap-3">
            {person.rows.map((r) => {
              const on = r.sub.id === subId;
              const p = pillOf(states.data?.[r.sub.id], T);
              const n = personName(r.instance!.subdomain);
              return (
                <button key={r.sub.id} type="button" aria-pressed={on} onClick={() => person.pick(r.sub.id)} data-testid="aaps-person" className={cn('flex min-w-0 flex-[1_1_220px] items-center gap-3 rounded-2xl border-2 bg-surface px-4 py-3.5 text-left', on ? 'border-foreground' : 'border-border')}>
                  <span aria-hidden="true" className="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-full bg-primary-soft font-bold text-primary">{n.charAt(0).toUpperCase()}</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="truncate text-[0.94rem] font-bold">{n}</span><span className="truncate text-[0.75rem] text-muted">{p.line}</span></span>
                  <Pill tone={p.tone}>{p.label}</Pill>
                </button>
              );
            })}
          </div>
        ) : null}
        {expiredNotice ? (
          <ExpiredNotice
            T={T}
            canRenew={!!s?.lastDone?.file}
            loaded={!!s}
            onRenew={() => { if (s?.lastDone) { setFresh(s.lastDone.id); setLocal({ k: 'done', buildId: s.lastDone.id }); } closeNotice(); }}
            onClose={closeNotice}
          />
        ) : null}
        {control && subId ? <DemoBar view={view} onPick={(st) => {
          if (st.demo) {
            control.aapsDemo(subId, st.demo);
            setLocal(st.k === 'limit' || st.k === 'gate' ? (st.k === 'limit' ? { k: 'limit' } : null) : null);
            setNow(Date.now());
            reloadStates();
          } else go({ k: st.k as Exclude<View, 'gate' | 'queue' | 'waiting' | 'building'> });
        }} T={T} /> : null}
        {body}
      </div>
    </AccountShell>
  );
}

/** `?download=expired`: the one-time link was dead (used, older than 10 min or unknown) – a clear alert and a way to a new one */
function ExpiredNotice({ T, canRenew, loaded, onRenew, onClose }: { T: AapsText; canRenew: boolean; loaded: boolean; onRenew: () => void; onClose: () => void }) {
  return (
    <div role="alert" className={cn('flex flex-wrap items-center gap-3 rounded-2xl px-5 py-4', note.warn)} data-testid="aaps-expired-notice">
      <div className="flex min-w-0 flex-1 basis-[260px] flex-col gap-0.5">
        <span className="text-[0.94rem] font-bold">{T.expiredH}</span>
        {canRenew || !loaded ? null : <span className="text-[0.8rem]">{T.expiredNoFile}</span>}
      </div>
      <div className="flex flex-wrap gap-2">
        {canRenew ? <button type="button" onClick={onRenew} className="h-10 rounded-[10px] bg-primary px-4 text-[0.875rem] font-bold text-primary-foreground hover:opacity-90" data-testid="aaps-expired-new">{T.expiredNew}</button> : null}
        <button type="button" onClick={onClose} className="h-10 rounded-[10px] border border-[#D8B97F] bg-transparent px-4 text-[0.875rem] font-semibold" data-testid="aaps-expired-close">{T.expiredClose}</button>
      </div>
    </div>
  );
}

/** demo mode only: jump to any state of the screen (the mock-up's "PODGLĄD STANU") */
function DemoBar({ view, onPick, T }: { view: View; onPick: (st: (typeof DEMO)[number]) => void; T: AapsText }) {
  const list = useMemo(() => DEMO, []);
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-[#D3CCBE] px-3 py-2.5" role="group" aria-label={T.preview} data-testid="aaps-demo">
      <span className="pr-1.5 text-[0.69rem] font-bold tracking-[0.08em] text-muted">{T.preview}</span>
      {list.map((st) => (
        <button key={st.k} type="button" aria-pressed={view === st.k} onClick={() => onPick(st)} className={cn('h-[30px] rounded-full border px-[11px] text-[0.75rem] font-semibold', view === st.k ? 'border-foreground bg-foreground text-surface' : 'border-border bg-surface text-muted')}>
          {T.stages[st.k]}
        </button>
      ))}
    </div>
  );
}
