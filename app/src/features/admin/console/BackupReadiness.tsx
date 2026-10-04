import type { HostBackupComponentCode, HostBackupComponentDto, HostBackupPanelDto } from '@/api/types';
import { config } from '@/config';
import { fill } from '@/features/account/live/text';
import { cn } from '@/lib/utils';
import { backupReadinessText, type RowStatus } from './backupReadinessText';
import { card, Pill } from './shared';

/*
 * System › Kopie zapasowe › "Gotowość odtworzenia": can the environment be rebuilt from the last backup after losing the NAS.
 * Everything shown comes from GET /v1/admin/backups: `disasterRecovery` (ready + what is missing) is computed by the API and `components` is the status of
 * each element of the backup. This card only translates and lays it out, it decides nothing itself. The product name comes from config.brand.
 * `config` is one element on purpose: the API gives one status for the .env files, the compose files, the stack directory and the vault together.
 */

const ORDER: HostBackupComponentCode[] = ['postgres', 'mongo', 'config', 'local_disk', 'google_drive', 'restore_test'];

const tone = { ok: 'bg-[#E4F4EC] text-[#0B7A52]', warn: 'bg-[#FBF0DE] text-[#9A5B10]', error: 'bg-[#FBE4E4] text-[#B42A2A]', muted: 'bg-[#ECE8DF] text-[#4A5654]' };
const rowTone = (s: RowStatus) => (s === 'ok' ? tone.ok : s === 'error' ? tone.error : s === 'unknown' ? tone.muted : tone.warn);

/** the gap that says an element is too old although its own status is ok */
const STALE_GAP: Partial<Record<HostBackupComponentCode, string>> = { google_drive: 'offsite_stale', restore_test: 'restore_test_stale' };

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
  const last = d.backups[0]?.created_at ?? null;
  const gapCodes = new Set(missing.map((g) => g.code));
  const byCode = new Map(components.map((c) => [c.code, c] as const));
  const rows = ORDER.map((code) => {
    const c: HostBackupComponentDto = byCode.get(code) ?? { code, status: 'unknown', last_ok_utc: null, detail: null };
    const stale = c.status === 'ok' && gapCodes.has(STALE_GAP[code] ?? '');
    const status: RowStatus = stale ? 'stale' : c.status;
    return { c, status };
  });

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
            {missing.map((g) => <li key={g.code} data-testid="backups-readiness-gap">{(S.gaps as Record<string, string>)[g.code] ?? g.message}</li>)}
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
            return (
              <li key={c.code} className="grid gap-x-4 gap-y-1 rounded-[10px] border border-border px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto]" data-testid={`backups-component-${c.code}`} data-status={status}>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <b className="text-[0.9rem]">{text.name}</b>
                  <span className="text-[0.8rem] text-muted">{text.covers}</span>
                  {c.detail && c.status !== 'ok' ? <span className="text-[0.75rem] text-muted" data-testid={`backups-component-${c.code}-detail`}>{detailText(c.detail)}</span> : null}
                </div>
                <div className="flex flex-col gap-1 sm:items-end">
                  <Pill className={rowTone(status)} testId={`backups-component-${c.code}-status`}>{c.code === 'google_drive' && status === 'disabled' ? S.driveOff : S.status[status]}</Pill>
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
