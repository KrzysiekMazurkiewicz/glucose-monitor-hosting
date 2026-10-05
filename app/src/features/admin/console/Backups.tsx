import { useEffect, useState } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { HostBackupDto, HostBackupPanelDto, HostBackupTargetStatus, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { fill } from '@/features/account/live/text';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { BackupReadiness } from './BackupReadiness';
import { drillCause, formatBytes, formatDuration, restoreState } from './backupFormat';
import { backupReadinessText } from './backupReadinessText';
import { btnGhost, btnPrimary, card, mono, PageTitle, Pill, useConsole } from './shared';

/*
 * System › Kopie zapasowe – GET /v1/admin/backups, POST /v1/admin/backups/run, DELETE /v1/admin/backups/:id.
 * The nightly copy itself is made by the backup container on the server: Postgres, the Nightscout Mongo databases and the config,
 * encrypted with restic to the external disk and to the off-device store (`offsite`, named by `offsite.label`: no store is written into the copy).
 * It writes manifest.json; the API only reads it and leaves "run now" / "delete" requests for the script (it checks every minute).
 * The "restore readiness" card (BackupReadiness) shows `components` and `disasterRecovery` of the same response; the restore-test tile
 * shows the last conclusive drill (`last_restore_test`) and, when a newer attempt was inconclusive, that attempt.
 */

const pl = {
  title: 'Kopie zapasowe',
  sub: 'Nocna kopia baz (Postgres, Mongo Nightscoutów) i konfiguracji. Robi ją skrypt na serwerze – szyfrowana, na dysk zewnętrzny i do magazynu poza urządzeniem.',
  runNow: 'Zrób kopię teraz',
  running: 'Zlecanie…',
  runQueued: 'Kopia zlecona – skrypt zacznie w ciągu minuty',
  refresh: 'Odśwież',
  lastH: 'Ostatnia kopia',
  never: 'jeszcze nie było',
  freshH: 'Aktualność',
  fresh: 'Aktualna',
  stale: 'Nieaktualna – brak udanej kopii od ponad 26 h',
  restoreH: 'Test odtworzenia',
  restoreOk: 'OK',
  restoreFail: 'Nieudany',
  restoreNone: 'Jeszcze nie było',
  // shown under "not run yet" while the off-device copy is not connected (the test reads from it, so nothing can run before)
  restoreNoneHint: 'pierwszy test po połączeniu {label}',
  restoreNoneHintNoLabel: 'pierwszy test po połączeniu kopii poza urządzeniem',
  restoreInconclusive: 'Niejednoznaczny',
  restoreStale: 'Nieaktualny',
  // an old manifest entry has no verdict word: the screen keeps the old wording for it
  restoreLegacyOk: 'Udany',
  restoreLegacyFail: 'Nieudany',
  restoreFrom: 'z {src}',
  restoreFromNone: 'z magazynu poza urządzeniem',
  restoreCause: 'przyczyna: {cause}',
  restoreLast: 'Ostatni wynik rozstrzygający: {state} · {when}',
  restoreNotOffsite: 'Test nie czytał z kopii poza urządzeniem, więc nie liczy się do gotowości.',
  whereH: 'Miejsca',
  disk: 'Dysk zewnętrzny',
  offsite: 'Kopia poza urządzeniem',
  storage: { ok: 'działa', error: 'błąd', not_configured: 'niepołączony' } as Record<string, string>,
  runStatus: { ok: 'udana', partial: 'częściowa', error: 'nieudana', running: 'trwa' } as Record<string, string>,
  pendingRun: 'Zlecona kopia ({when}) – czeka na skrypt.',
  pendingDelete: 'Zlecone usunięcie {id} ({when}).',
  lastReq: 'Ostatnie zlecenie: {type} – {status}{msg}',
  reqStatus: { ok: 'wykonane', rejected: 'odrzucone', error: 'błąd' } as Record<string, string>,
  reqType: { run_now: 'kopia teraz', delete: 'usunięcie' } as Record<string, string>,
  listH: 'Kopie',
  empty: 'Nie ma jeszcze żadnej kopii.',
  colWhen: 'Data',
  colKind: 'Rodzaj',
  colSize: 'Rozmiar',
  colStatus: 'Status',
  kind: { daily: 'dzienna', weekly: 'tygodniowa', monthly: 'miesięczna', manual: 'ręczna', unknown: '—' } as Record<string, string>,
  // `unverified` is the off-device target while no off-device copy is connected
  target: { ok: 'jest', missing: 'brak', error: 'błąd', unverified: 'niepołączony' } as Record<HostBackupTargetStatus, string>,
  // "partial" is only a configured off-device copy that is missing or failed; a copy that exists on the disk alone says so
  status: { ok: 'OK', partial: 'częściowa', error: 'błąd' } as Record<string, string>,
  statusDiskOnly: 'tylko dysk',
  del: 'Usuń',
  delConfirm: 'Usunąć kopię {id}? Skrypt usunie ją z dysku zewnętrznego; kopia poza urządzeniem wygasa sama.',
  delYes: 'Tak, usuń',
  cancel: 'Anuluj',
  delQueued: 'Usunięcie zlecone',
  delPending: 'usuwanie zlecone',
  updated: 'Manifest z {when}',
  offH: 'Panel kopii nie jest jeszcze podłączony',
  offP: 'Kopię robi skrypt na serwerze, a panel czyta jego plik manifest.json. Żeby panel działał:',
  offSteps: [
    'Zainstaluj skrypt z repozytorium: backend/ops/backup/glucohost-backup.sh (instrukcja w backend/ops/backup/README.md) i dodaj go do crona.',
    'W .env.staging ustaw BACKUP_MANIFEST_PATH=/backup/state/manifest.json i BACKUP_REQUESTS_DIR=/backup/requests.',
    'Ustaw BACKUP_HOST_DIR na katalog skryptu na serwerze i uruchom docker compose ponownie (katalogi są montowane do API).',
    'Opcjonalnie BACKUP_ALERT_EMAIL – mail, gdy kopia jest nieaktualna albo test odtworzenia się nie udał.',
  ],
};
type T = typeof pl;
const en: T = {
  ...pl,
  title: 'Backups',
  sub: 'The nightly copy of the databases (Postgres, the Nightscout Mongo databases) and the config. Made by the script on the server – encrypted, to the external disk and to the off-device store.',
  runNow: 'Back up now',
  running: 'Requesting…',
  runQueued: 'Backup requested – the script starts within a minute',
  refresh: 'Refresh',
  lastH: 'Last backup',
  never: 'none yet',
  freshH: 'Freshness',
  fresh: 'Up to date',
  stale: 'Stale – no successful backup for over 26 h',
  restoreH: 'Restore test',
  restoreOk: 'OK',
  restoreFail: 'Failed',
  restoreNone: 'Not run yet',
  restoreNoneHint: 'first test once {label} is connected',
  restoreNoneHintNoLabel: 'first test once the off-device copy is connected',
  restoreInconclusive: 'Inconclusive',
  restoreStale: 'Out of date',
  restoreLegacyOk: 'Passed',
  restoreLegacyFail: 'Failed',
  restoreFrom: 'from {src}',
  restoreFromNone: 'from the off-device store',
  restoreCause: 'reason: {cause}',
  restoreLast: 'Last conclusive result: {state} · {when}',
  restoreNotOffsite: 'The test did not read from the off-device copy, so it does not count towards readiness.',
  whereH: 'Destinations',
  disk: 'External disk',
  offsite: 'Off-device copy',
  storage: { ok: 'working', error: 'error', not_configured: 'not connected' },
  runStatus: { ok: 'succeeded', partial: 'partial', error: 'failed', running: 'running' },
  pendingRun: 'Backup requested ({when}) – waiting for the script.',
  pendingDelete: 'Deletion of {id} requested ({when}).',
  lastReq: 'Last request: {type} – {status}{msg}',
  reqStatus: { ok: 'done', rejected: 'rejected', error: 'error' },
  reqType: { run_now: 'back up now', delete: 'delete' },
  listH: 'Backups',
  empty: 'No backups yet.',
  colWhen: 'Date',
  colKind: 'Kind',
  colSize: 'Size',
  kind: { daily: 'daily', weekly: 'weekly', monthly: 'monthly', manual: 'manual', unknown: '—' },
  target: { ok: 'present', missing: 'missing', error: 'error', unverified: 'not connected' },
  status: { ok: 'OK', partial: 'partial', error: 'error' },
  statusDiskOnly: 'disk only',
  del: 'Delete',
  delConfirm: 'Delete backup {id}? The script removes it from the external disk; the off-device copy expires on its own.',
  delYes: 'Yes, delete',
  cancel: 'Cancel',
  delQueued: 'Deletion requested',
  delPending: 'deletion requested',
  updated: 'Manifest from {when}',
  offH: 'The backup panel is not connected yet',
  offP: 'The copy is made by the script on the server and the panel reads its manifest.json. To make it work:',
  offSteps: [
    'Install the script from the repository: backend/ops/backup/glucohost-backup.sh (see backend/ops/backup/README.md) and add it to cron.',
    'In .env.staging set BACKUP_MANIFEST_PATH=/backup/state/manifest.json and BACKUP_REQUESTS_DIR=/backup/requests.',
    'Set BACKUP_HOST_DIR to the script directory on the server and restart docker compose (the directories are mounted into the API).',
    'Optionally BACKUP_ALERT_EMAIL – an e-mail when the backup is stale or the restore test failed.',
  ],
};
const TEXT: Record<string, T> = { pl, en, de: en };

const tone = { ok: 'bg-[#E4F4EC] text-[#0B7A52]', partial: 'bg-[#FBF0DE] text-[#9A5B10]', error: 'bg-[#FBE4E4] text-[#B42A2A]', muted: 'bg-[#ECE8DF] text-[#4A5654]' };
/**
 * The status pill of a backup: a copy that is only on the disk because no off-device copy is connected is a neutral "disk only", never "partial".
 * The API now says `ok` for it; an older API said `partial`, so anything but `error` with an `unverified` off-device target reads as disk only too.
 */
function statusPill(b: HostBackupDto, S: T): { text: string; cls: string } {
  const diskOnly = b.status !== 'error' && b.targets.some((t) => t.name === 'offsite' && t.status === 'unverified');
  return diskOnly ? { text: S.statusDiskOnly, cls: tone.muted } : { text: S.status[b.status] ?? b.status, cls: tone[b.status] };
}
const targetTone = (s: HostBackupTargetStatus) => (s === 'ok' ? tone.ok : s === 'error' ? tone.error : s === 'missing' ? tone.partial : tone.muted);

export function Backups() {
  const { lang } = useConsole();
  const S = TEXT[lang.slice(0, 2)] ?? en;
  const api = useApi();
  const { toast } = useLive();
  const data = useAsync<HostBackupPanelDto>((signal) => api.getHostBackups({ signal }), [api]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const d = data.data;
  const pending = !!d?.pending_requests.length || d?.last_run?.status === 'running';
  const reload = data.reload;
  useEffect(() => {
    // while the script has work to do, look again every 30 s
    if (!pending) return undefined;
    const id = window.setInterval(reload, 30_000);
    return () => window.clearInterval(id);
  }, [pending, reload]);
  const when = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fmt = (iso: string | null | undefined) => (iso ? when.format(Date.parse(iso)) : '—');

  async function run(fn: () => Promise<unknown>, msg: string) {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      toast(msg);
      reload();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const off = data.status === 'error' && data.error?.code === 'backup_not_configured';
  return (
    <div className="flex flex-col gap-5" data-testid="admin-backups">
      <PageTitle title={S.title} sub={S.sub}>
        {d ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnGhost} onClick={reload}>{S.refresh}</button>
            <button type="button" className={btnPrimary} disabled={busy} onClick={() => void run(() => api.runHostBackup(), S.runQueued)} data-testid="backups-run">{busy ? S.running : S.runNow}</button>
          </div>
        ) : null}
      </PageTitle>
      {off ? (
        <section className={cn(card, 'gap-2 p-6')} data-testid="backups-off">
          <h2 className="m-0 text-[1.05rem] font-bold">{S.offH}</h2>
          <p className="m-0 text-[0.9rem] text-muted">{S.offP}</p>
          <ol className="m-0 grid gap-1.5 pl-5 text-[0.9rem]">{S.offSteps.map((x) => <li key={x}>{x}</li>)}</ol>
        </section>
      ) : null}
      {data.status === 'error' && !off && !d ? <ProblemAlert problem={data.error} onRetry={reload} /> : null}
      {!d && data.status === 'loading' ? <Skeleton className="h-80 w-full rounded-xl" /> : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      {d ? <Panel d={d} S={S} lang={lang} fmt={fmt} busy={busy} onDelete={(id) => run(() => api.deleteHostBackup(id), S.delQueued)} /> : null}
    </div>
  );
}

function Panel({ d, S, lang, fmt, busy, onDelete }: { d: HostBackupPanelDto; S: T; lang: string; fmt: (iso: string | null | undefined) => string; busy: boolean; onDelete: (id: string) => Promise<void> }) {
  const last = d.backups[0];
  const lastPill = last ? statusPill(last, S) : null;
  const lr = d.last_request;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Tile h={S.lastH} testId="backups-last">
          {last && lastPill ? <><b className="block text-[1.05rem]">{fmt(last.created_at)}</b><Pill className={lastPill.cls} testId="backups-last-status">{lastPill.text}</Pill></> : <span className="text-muted">{S.never}</span>}
          {d.last_run?.status === 'running' ? <span className="mt-1 block text-[0.8rem] text-muted">{S.runStatus.running}…</span> : null}
        </Tile>
        <Tile h={S.freshH} testId="backups-fresh">
          <Pill className={d.stale ? tone.error : tone.ok}>{d.stale ? S.stale : S.fresh}</Pill>
          {d.updated_at ? <span className="mt-1 block text-[0.8rem] text-muted">{fill(S.updated, { when: fmt(d.updated_at) })}</span> : null}
        </Tile>
        <RestoreTile d={d} S={S} lang={lang} />
        <Tile h={S.whereH} testId="backups-storage">
          {(['external_disk', 'offsite'] as const).map((k) => {
            const v = d.storage?.[k];
            return (
              <span key={k} className="flex items-center justify-between gap-2 self-stretch text-[0.85rem]">
                <span className="min-w-0 break-words">{k === 'external_disk' ? S.disk : (d.offsite?.label ?? S.offsite)}</span>
                <Pill className={v === 'ok' ? tone.ok : v === 'error' ? tone.error : tone.muted}>{v ? S.storage[v] : '—'}</Pill>
              </span>
            );
          })}
        </Tile>
      </div>
      <BackupReadiness d={d} lang={lang} />
      {d.pending_requests.length || lr ? (
        <section className="flex flex-col gap-1 rounded-xl bg-[#E3ECF8] px-4 py-3 text-[0.85rem] text-[#1F3F6E] dark:bg-[#1A2B44] dark:text-[#BFD3F2]" role="status" data-testid="backups-requests">
          {d.pending_requests.map((p) => (
            <span key={`${p.type}${p.backup_id ?? ''}`}>{p.type === 'run_now' ? fill(S.pendingRun, { when: fmt(p.requested_at) }) : fill(S.pendingDelete, { id: p.backup_id ?? '', when: fmt(p.requested_at) })}</span>
          ))}
          {lr && lr.type ? <span>{fill(S.lastReq, { type: S.reqType[lr.type] ?? lr.type, status: lr.status ? S.reqStatus[lr.status] ?? lr.status : '—', msg: lr.message ? ` (${lr.message})` : '' })}</span> : null}
        </section>
      ) : null}
      <section className={cn(card, 'p-5')} aria-labelledby="backups-list-h">
        <h2 id="backups-list-h" className="m-0 mb-3 text-[1.05rem] font-bold">{S.listH}</h2>
        {d.backups.length ? (
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={S.listH}>
            <table className="w-full min-w-[720px] border-collapse text-[0.85rem]" data-testid="backups-table">
              <thead>
                <tr className="border-b border-border text-left text-muted">
                  <th className="p-2 font-semibold">{S.colWhen}</th>
                  <th className="p-2 font-semibold">{S.colKind}</th>
                  <th className="p-2 font-semibold">{S.colSize}</th>
                  <th className="p-2 font-semibold">{S.disk}</th>
                  <th className="p-2 font-semibold">{d.offsite?.label ?? S.offsite}</th>
                  <th className="p-2 font-semibold">{S.colStatus}</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {d.backups.map((b) => <Row key={b.id} b={b} d={d} S={S} lang={lang} fmt={fmt} busy={busy} onDelete={onDelete} />)}
              </tbody>
            </table>
          </div>
        ) : <p className="m-0 text-muted">{S.empty}</p>}
      </section>
    </>
  );
}

function Row({ b, d, S, lang, fmt, busy, onDelete }: { b: HostBackupDto; d: HostBackupPanelDto; S: T; lang: string; fmt: (iso: string | null | undefined) => string; busy: boolean; onDelete: (id: string) => Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  const target = (name: 'external_disk' | 'offsite') => b.targets.find((t) => t.name === name);
  const deleting = d.pending_requests.some((p) => p.type === 'delete' && p.backup_id === b.id);
  const pill = statusPill(b, S);
  return (
    <>
      <tr className="border-b border-border" data-testid="backups-row">
        <td className="p-2"><b className="block">{fmt(b.created_at)}</b><span className={cn('text-[0.75rem] text-muted', mono)}>{b.id}</span></td>
        <td className="p-2">{S.kind[b.kind]}</td>
        <td className="p-2">{formatBytes(b.size_bytes, lang)}</td>
        {(['external_disk', 'offsite'] as const).map((n) => {
          const t = target(n);
          return <td key={n} className="p-2" title={t?.error ?? undefined}>{t ? <Pill className={targetTone(t.status)} testId={`backups-target-${n}`}>{S.target[t.status]}</Pill> : '—'}</td>;
        })}
        <td className="p-2"><Pill className={pill.cls} testId="backups-status">{pill.text}</Pill>{b.error ? <span className="mt-0.5 block max-w-[220px] truncate text-[0.75rem] text-muted" title={b.error}>{b.error}</span> : null}</td>
        <td className="p-2 text-right">
          {deleting ? <span className="text-[0.75rem] text-muted">{S.delPending}</span> : <button type="button" className={cn(btnGhost, 'text-[#B42A2A]')} disabled={busy} onClick={() => setConfirm(true)} data-testid="backups-delete">{S.del}</button>}
        </td>
      </tr>
      {confirm && !deleting ? (
        <tr>
          <td colSpan={7} className="p-2">
            <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-surface2 px-3 py-2" role="alert">
              <span className="flex-1">{fill(S.delConfirm, { id: b.id })}</span>
              <button type="button" className={cn(btnGhost, 'text-[#B42A2A]')} disabled={busy} onClick={() => void onDelete(b.id).then(() => setConfirm(false))} data-testid="backups-delete-yes">{S.delYes}</button>
              <button type="button" className={btnGhost} onClick={() => setConfirm(false)}>{S.cancel}</button>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** "Test odtworzenia · OK · 5 paź · 14 min · z {store}": the last conclusive restore drill, or the inconclusive attempt that came after it */
function RestoreTile({ d, S, lang }: { d: HostBackupPanelDto; S: T; lang: string }) {
  const R = backupReadinessText(lang);
  const rt = d.last_restore_test;
  const gaps = new Set(d.disasterRecovery?.missing.map((g) => g.code) ?? []);
  const state = restoreState(rt, gaps);
  const full = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const short = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  const day = (iso: string | null | undefined) => (iso ? short.format(Date.parse(iso)) : null);
  const label = d.offsite?.label ?? null;
  // "not run yet" because the off-device copy the test reads from is not connected: say what the first test waits for (the API's gap, no clock of its own)
  const waitsForOffsite = state === 'never' && gaps.has('offsite_not_configured');
  const from = rt.source === 'offsite' ? (label ? fill(S.restoreFrom, { src: label }) : S.restoreFromNone) : null;
  const pill = {
    never: null,
    ok: { text: S.restoreOk, cls: tone.ok },
    stale: { text: S.restoreStale, cls: tone.partial },
    failed: { text: S.restoreFail, cls: tone.error },
    inconclusive: { text: S.restoreInconclusive, cls: tone.partial },
    legacy_ok: { text: S.restoreLegacyOk, cls: tone.ok },
    legacy_failed: { text: S.restoreLegacyFail, cls: tone.error },
  }[state];
  const conclusive = state === 'ok' || state === 'stale' || state === 'failed';
  const attempt = rt.last_attempt;
  // "5 Oct · 14 min · from <store>" for a conclusive result; for an inconclusive attempt only when it happened
  const shownAt = state === 'inconclusive' ? attempt?.finished_utc : rt.at;
  const facts = (state === 'inconclusive'
    ? [day(attempt?.finished_utc)]
    : conclusive ? [day(rt.at), typeof rt.duration_s === 'number' ? formatDuration(rt.duration_s) : null, from] : []).filter((f): f is string => !!f);
  const cause = state === 'failed' ? drillCause(R, rt.failure_class) : state === 'inconclusive' ? drillCause(R, attempt?.failure_class ?? null) : null;
  const lastConclusive = state === 'inconclusive' && (rt.outcome === 'ok' || rt.outcome === 'failed') && rt.at
    ? fill(S.restoreLast, { state: rt.outcome === 'ok' ? S.restoreOk : S.restoreFail, when: full.format(Date.parse(rt.at)) })
    : null;
  return (
    <Tile h={S.restoreH} testId="backups-restore">
      <div className="flex flex-col items-start gap-1" data-testid="backups-restore-state" data-state={state}>
        {pill ? <Pill className={pill.cls} testId="backups-restore-pill">{pill.text}</Pill> : <span className="text-muted">{S.restoreNone}</span>}
        {waitsForOffsite ? <span className="text-[0.75rem] text-muted" data-testid="backups-restore-hint">{label ? fill(S.restoreNoneHint, { label }) : S.restoreNoneHintNoLabel}</span> : null}
        {facts.length ? <span className="text-[0.8rem] text-muted" title={shownAt ? full.format(Date.parse(shownAt)) : undefined} data-testid="backups-restore-facts">{facts.join(' · ')}</span> : null}
        {cause ? <span className="text-[0.75rem] text-muted" data-testid="backups-restore-cause">{fill(S.restoreCause, { cause })}</span> : null}
        {lastConclusive ? <span className="text-[0.75rem] text-muted" data-testid="backups-restore-last">{lastConclusive}</span> : null}
        {state === 'legacy_ok' || state === 'legacy_failed' ? (
          <>
            {rt.at ? <span className="text-[0.8rem] text-muted">{full.format(Date.parse(rt.at))}</span> : null}
            {rt.detail ? <span className="text-[0.75rem] text-muted">{rt.detail}</span> : null}
          </>
        ) : null}
        {gaps.has('restore_test_not_offsite') ? <span className="text-[0.75rem] text-muted" data-testid="backups-restore-not-offsite">{S.restoreNotOffsite}</span> : null}
      </div>
    </Tile>
  );
}

function Tile({ h, children, testId }: { h: string; children: React.ReactNode; testId: string }) {
  return (
    <section className={cn(card, 'items-start gap-1.5 p-4')} data-testid={testId}>
      <span className="text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-muted">{h}</span>
      {children}
    </section>
  );
}
