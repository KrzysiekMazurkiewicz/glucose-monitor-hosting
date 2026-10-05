import type { HostBackupComponentCode, HostBackupComponentDto, HostBackupOffsiteDto, HostBackupPanelDto } from '@/api/types';
import { config } from '@/config';
import { fill } from '@/features/account/live/text';
import { cn } from '@/lib/utils';
import { formatBytes } from './backupFormat';
import { backupReadinessText, OFFSITE_FAILURE_CLASSES, type OffsiteFailureClass, type RowStatus } from './backupReadinessText';
import { card, Pill } from './shared';

/*
 * System › Kopie zapasowe › "Gotowość odtworzenia": can the environment be rebuilt from the last backup after losing the server.
 * Everything shown comes from GET /v1/admin/backups: `disasterRecovery` (ready + what is missing) is computed by the API and `components` is the status of
 * each element of the backup. This card only translates and lays it out, it decides nothing itself. The product name comes from config.brand and the
 * name of the off-device store from `offsite.label` (the manifest), so no store is written into the copy.
 * `config` is one element on purpose: the API gives one status for the .env files, the compose files, the stack directory and the vault together.
 */

const ORDER: HostBackupComponentCode[] = ['postgres', 'mongo', 'config', 'local_disk', 'offsite', 'restore_test'];

const tone = { ok: 'bg-[#E4F4EC] text-[#0B7A52]', warn: 'bg-[#FBF0DE] text-[#9A5B10]', error: 'bg-[#FBE4E4] text-[#B42A2A]', muted: 'bg-[#ECE8DF] text-[#4A5654]' };
const rowTone = (s: RowStatus) => (s === 'ok' ? tone.ok : s === 'error' ? tone.error : s === 'unknown' ? tone.muted : tone.warn);

/** the gap that says an element is too old although its own status is ok */
const STALE_GAP: Partial<Record<HostBackupComponentCode, string>> = { offsite: 'offsite_stale', restore_test: 'restore_test_stale' };
/** the gap that says an element is ok but does not count: the restore test did not read from the off-device copy */
const NOT_COUNTED_GAP: Partial<Record<HostBackupComponentCode, string>> = { restore_test: 'restore_test_not_offsite' };

/** the quota line gets louder as the store fills up: amber from 80%, red from 95% (the API's thresholds) */
const QUOTA_WARN_PCT = 80;
const QUOTA_CRIT_PCT = 95;

function quotaPct(o: HostBackupOffsiteDto | null | undefined): number | null {
  if (!o || o.quota_used_bytes === null || o.quota_total_bytes === null || o.quota_total_bytes <= 0) return null;
  return (o.quota_used_bytes / o.quota_total_bytes) * 100;
}

const isKnownFailure = (c: string): c is OffsiteFailureClass => (OFFSITE_FAILURE_CLASSES as readonly string[]).includes(c);

export function BackupReadiness({ d, lang }: { d: HostBackupPanelDto; lang: string }) {
  // a server older than this field sends neither: the type says they are always there, the wire may not, and then there is nothing to show
  const { components, disasterRecovery }: Partial<Pick<HostBackupPanelDto, 'components' | 'disasterRecovery'>> = d;
  if (!components || !disasterRecovery) return null;

  const S = backupReadinessText(lang);
  const when = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fmt = (iso: string) => when.format(Date.parse(iso));
  // the backup script reports a missing key as "w .env brakuje: KEY1 KEY2" (upper-case names, never values): worded here in the card's language; any other detail stays as sent
  const detailText = (detail: string): string => {
    const m = /^w \.env brakuje:((?:\s+[A-Z][A-Z0-9_]*)+)\s*$/.exec(detail);
    return m ? fill(S.missingKeys, { keys: (m[1] ?? '').trim().split(/\s+/).join(', ') }) : detail;
  };
  const { ready, missing } = disasterRecovery;
  const off = d.offsite ?? null;
  const last = d.backups[0]?.created_at ?? null;
  const gapCodes = new Set(missing.map((g) => g.code));
  const byCode = new Map(components.map((c) => [c.code, c] as const));
  const rows = ORDER.map((code) => {
    const c: HostBackupComponentDto = byCode.get(code) ?? { code, status: 'unknown', last_ok_utc: null, detail: null };
    const stale = c.status === 'ok' && gapCodes.has(STALE_GAP[code] ?? '');
    const notCounted = c.status === 'ok' && !stale && gapCodes.has(NOT_COUNTED_GAP[code] ?? '');
    const status: RowStatus = stale ? 'stale' : notCounted ? 'not_offsite' : c.status;
    return { c, status };
  });

  /** what a failing off-device copy says: the instruction for its failure class (the script's English detail is only for classes the card cannot word) */
  const offsiteFailure = (c: HostBackupComponentDto): string | null => {
    if (c.code !== 'offsite' || c.status !== 'error' || !off?.failure_class) return null;
    return isKnownFailure(off.failure_class) ? S.failure[off.failure_class] : fill(S.failureOther, { code: off.failure_class });
  };
  /** the words of one gap: the translation by code (`offsite_not_configured` names the store when the manifest gives its label), else the server's English message */
  const gapText = (g: { code: string; message: string }): string => {
    if (g.code === 'offsite_not_configured' && off?.label) return fill(S.offsiteNotConnected, { label: off.label });
    return (S.gaps as Record<string, string>)[g.code] ?? g.message;
  };
  const pct = quotaPct(off);
  /** the quota line of the off-device row; null when the script could not tell (no total) */
  const quota = off !== null && pct !== null
    ? {
        level: pct >= QUOTA_CRIT_PCT ? 'critical' : pct >= QUOTA_WARN_PCT ? 'warning' : 'ok',
        text: fill(S.quota, { used: formatBytes(off.quota_used_bytes, lang), total: formatBytes(off.quota_total_bytes, lang), pct: Math.floor(pct) }),
      }
    : null;

  return (
    <section className={cn(card, 'gap-4 p-5')} aria-labelledby="backups-readiness-h" data-testid="backups-readiness" data-ready={ready}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="backups-readiness-h" className="m-0 text-[1.05rem] font-bold">{S.title}</h2>
          <p className="m-0 max-w-[680px] text-[0.85rem] text-muted">{fill(S.sub, { brand: config.brand })}</p>
        </div>
        <Pill className={ready ? tone.ok : tone.error} testId="backups-readiness-verdict">{ready ? S.ready : S.notReady}</Pill>
      </div>
      <p className="m-0 text-[0.85rem]" data-testid="backups-readiness-last">
        <span className="text-muted">{S.lastBackup}: </span>
        <b>{last ? fmt(last) : S.never}</b>
      </p>
      {missing.length ? (
        <div className="flex flex-col gap-1.5 rounded-xl bg-[#FBE4E4] px-4 py-3 text-[0.85rem] text-[#7A2020] dark:bg-[#3A1717] dark:text-[#F2B5B5]" data-testid="backups-readiness-gaps">
          <h3 className="m-0 text-[0.85rem] font-bold">{S.missingH}</h3>
          <ul className="m-0 grid gap-1 pl-5">
            {missing.map((g) => <li key={g.code} className="break-words" data-testid="backups-readiness-gap">{gapText(g)}</li>)}
          </ul>
        </div>
      ) : ready ? (
        <p className="m-0 rounded-xl bg-[#E4F4EC] px-4 py-3 text-[0.85rem] text-[#0B7A52] dark:bg-[#12301F] dark:text-[#8FD6B0]" data-testid="backups-readiness-ok">{S.allGood}</p>
      ) : (
        <p className="m-0 rounded-xl bg-[#FBE4E4] px-4 py-3 text-[0.85rem] text-[#7A2020] dark:bg-[#3A1717] dark:text-[#F2B5B5]" data-testid="backups-readiness-gaps">{S.noReason}</p>
      )}
      <div className="flex flex-col gap-2">
        <h3 className="m-0 text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-muted">{S.elementsH}</h3>
        <ul className="m-0 grid list-none gap-2 p-0" data-testid="backups-readiness-elements">
          {rows.map(({ c, status }) => {
            const text = S.components[c.code];
            const failure = offsiteFailure(c);
            // an off-device copy that is not connected is explained by its pill and the gap above; the script's English detail ("... missing") is not echoed
            const showDetail = !!c.detail && c.status !== 'ok' && !(c.code === 'offsite' && c.status === 'disabled');
            return (
              <li key={c.code} className="grid gap-x-4 gap-y-1 rounded-[10px] border border-border px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto]" data-testid={`backups-component-${c.code}`} data-status={status}>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <b className="text-[0.9rem]">{c.code === 'offsite' && off?.label ? `${text.name} (${off.label})` : text.name}</b>
                  <span className="text-[0.8rem] text-muted">{text.covers}</span>
                  {failure ? <span className="break-words text-[0.75rem] text-muted" data-testid="backups-component-offsite-failure">{failure}</span> : showDetail ? <span className="break-words text-[0.75rem] text-muted" data-testid={`backups-component-${c.code}-detail`}>{detailText(c.detail!)}</span> : null}
                  {c.code === 'offsite' && off && (quota || off.snapshots !== null) ? (
                    <span className="text-[0.75rem] text-muted" data-testid="backups-component-offsite-meta">
                      {quota ? (
                        <span
                          data-testid="backups-component-offsite-quota"
                          data-level={quota.level}
                          className={cn(quota.level === 'critical' ? 'font-semibold text-[#B42A2A]' : quota.level === 'warning' ? 'font-semibold text-[#9A5B10]' : '')}
                        >
                          {quota.text}
                        </span>
                      ) : null}
                      {quota && off.snapshots !== null ? ' · ' : null}
                      {off.snapshots !== null ? fill(S.snapshots, { n: off.snapshots }) : null}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-col gap-1 sm:items-end">
                  <Pill className={rowTone(status)} testId={`backups-component-${c.code}-status`}>{c.code === 'offsite' && status === 'disabled' ? S.offsiteOff : S.status[status]}</Pill>
                  <span className="text-[0.75rem] text-muted">{c.last_ok_utc ? fill(S.lastOk, { when: fmt(c.last_ok_utc) }) : S.noOk}</span>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      <p className="m-0 text-[0.8rem] text-muted">{S.runbook}</p>
    </section>
  );
}
