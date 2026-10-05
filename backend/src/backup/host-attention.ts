import {
  OFFSITE_QUOTA_CRIT_PCT,
  OFFSITE_QUOTA_WARN_PCT,
  OFFSITE_REPO_LARGE_BYTES,
  RESTORE_TEST_MAX_AGE_MS,
  STALE_AFTER_MS,
  isHostBackupStale,
  mapComponents,
  mapDrills,
  mapOffsite,
  mapRestore,
  mapRuns,
  offsiteQuotaPct,
  offsiteSinceUtc,
  restoreTestFailed,
  type DiskManifest,
} from './host-manifest.js';

/**
 * Items of the admin "needs attention" list that come from the backup manifest.
 * One pure function serves the panel (`alerts[]` of GET /v1/admin/backups) and the alert mail, so both always agree.
 * `params` hold numbers and closed strings only (never an error text, a path, a name or an address); the UI formats them.
 */
export const HOST_ALERT_CODES = [
  'backup_stale',
  'no_offsite_26h',
  'offsite_auth_expired',
  'restore_drill_failed',
  'offsite_quota',
  'offsite_partial_2n',
  'offsite_repo_large',
  'restore_drill_stale',
  'restore_drill_inconclusive',
] as const;
export type HostAlertCode = (typeof HOST_ALERT_CODES)[number];
export type HostAlertSeverity = 'critical' | 'warning';
export const HOST_ALERT_HREF = '/admin/backups';

export interface HostAlert {
  code: HostAlertCode;
  severity: HostAlertSeverity;
  /** Translation key `host_backup.alert.<code>`; the texts live in the admin console (EN base, PL, DE). */
  title_key: string;
  params: Record<string, number | string>;
  href: string;
  /** When the condition started, as far as the manifest tells; the evaluation time when it does not. */
  since_utc: string;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Consecutive entries from the end of `list` that satisfy `pred` (newest last). */
function trailing<T>(list: T[], pred: (x: T) => boolean): T[] {
  const out: T[] = [];
  for (let i = list.length - 1; i >= 0 && pred(list[i]!); i--) out.unshift(list[i]!);
  return out;
}

function parseMs(iso: string | null | undefined): number {
  return typeof iso === 'string' ? Date.parse(iso) : NaN;
}

/**
 * Alerts for the current manifest, critical first (then in the order of `HOST_ALERT_CODES`).
 * Rules: no fresh local backup (`backup_stale`), no successful off-device copy for 26 h, an expired or revoked off-device login,
 * a failed restore test, the quota above 80% (critical from 95%), two nights in a row without the off-device copy (`partial`),
 * the off-device repository above 10 GiB, a restore test older than 8 days, two inconclusive restore drills in a row.
 */
export function assessHostAlerts(m: DiskManifest, now: Date): HostAlert[] {
  const nowMs = now.getTime();
  const out: HostAlert[] = [];
  const add = (code: HostAlertCode, severity: HostAlertSeverity, params: Record<string, number | string>, sinceMs: number | null) => {
    const since = sinceMs !== null && Number.isFinite(sinceMs) ? Math.min(sinceMs, nowMs) : nowMs;
    out.push({ code, severity, title_key: `host_backup.alert.${code}`, params, href: HOST_ALERT_HREF, since_utc: new Date(since).toISOString() });
  };
  const hoursSince = (fromMs: number) => Math.max(0, Math.floor((nowMs - fromMs) / HOUR_MS));

  const components = mapComponents(m.components);
  const offsiteC = components.find((c) => c.code === 'offsite');
  const restoreC = components.find((c) => c.code === 'restore_test');
  const offsite = mapOffsite(m.offsite);
  const runs = mapRuns(m.runs);
  const drills = mapDrills(m.drills);
  const restore = mapRestore(m.last_restore_test, drills);

  // 1. the local backup itself is stale (or the manifest is a skeleton)
  if (isHostBackupStale(m, now)) {
    const gen = parseMs(m.generated_at);
    const runDone = m.last_run?.status === 'error' ? parseMs(m.last_run.finished_utc) : NaN;
    add('backup_stale', 'critical', Number.isFinite(gen) ? { hours: hoursSince(gen) } : {}, Number.isFinite(gen) ? gen + STALE_AFTER_MS : runDone);
  }

  // 2. no successful off-device copy for more than 26 h (only when the copy is configured and the manifest has a reference time).
  //    The clock starts at the last good copy; before the first one, at the moment the container first saw the copy configured (`since_utc`,
  //    written once); an older container that does not write it falls back to the latest attempt (which every retry refreshes).
  if (offsiteC && (offsiteC.status === 'ok' || offsiteC.status === 'error' || offsiteC.status === 'never_run')) {
    const refMs = parseMs(offsiteC.last_ok_utc ?? offsiteSinceUtc(m.offsite) ?? offsite?.last_attempt_utc ?? null);
    if (Number.isFinite(refMs) && nowMs - refMs > STALE_AFTER_MS) {
      add('no_offsite_26h', 'critical', { hours: hoursSince(refMs) }, refMs + STALE_AFTER_MS);
    }
  }

  // 3. the off-device login expired or was revoked (an OAuth refresh token in the "Testing" state lives 7 days)
  if (offsiteC?.status === 'error' && offsite?.failure_class === 'auth_expired') {
    add('offsite_auth_expired', 'critical', {}, parseMs(offsite.last_attempt_utc));
  }

  // 4. the latest conclusive restore test failed
  if (restoreTestFailed(m)) {
    add('restore_drill_failed', 'critical', { failure_class: restore.failure_class ?? 'unknown' }, parseMs(restore.finished_utc ?? restore.at));
  }

  // 5. the off-device quota (total minus free): warning above 80%, critical from 95% or when the upload already hit the limit
  const pct = offsiteQuotaPct(offsite);
  const quotaHit = offsiteC?.status === 'error' && offsite?.failure_class === 'quota_exceeded';
  if (quotaHit || (pct !== null && pct > OFFSITE_QUOTA_WARN_PCT)) {
    const params: Record<string, number | string> = {};
    if (pct !== null && offsite) {
      params.pct = Math.floor(pct);
      params.used_bytes = offsite.quota_used_bytes ?? 0;
      params.total_bytes = offsite.quota_total_bytes ?? 0;
    }
    add('offsite_quota', quotaHit || (pct !== null && pct >= OFFSITE_QUOTA_CRIT_PCT) ? 'critical' : 'warning', params, parseMs(offsite?.last_attempt_utc));
  }

  // 6. two or more nights in a row ended without the off-device copy (manual runs do not count as nights).
  //    A night with the off-device copy switched off (`offsite: 'disabled'`) did not fail to copy anything: it is never "partial" here, even if an
  //    older container wrote it so, and it ends the series. A manifest without `runs[]` (older container) has no nights, so there is no alert.
  const nights = trailing(runs.filter((r) => r.kind !== 'manual'), (r) => r.status === 'partial' && r.offsite !== 'disabled');
  if (nights.length >= 2) {
    const last = nights[nights.length - 1]!;
    add('offsite_partial_2n', 'warning', { nights: nights.length }, parseMs(last.finished_utc ?? last.started_utc));
  }

  // 7. the off-device repository is large: reported, never trimmed automatically
  if (offsite?.repo_bytes != null && offsite.repo_bytes > OFFSITE_REPO_LARGE_BYTES) {
    add('offsite_repo_large', 'warning', { repo_bytes: offsite.repo_bytes, limit_bytes: OFFSITE_REPO_LARGE_BYTES }, parseMs(offsite.last_attempt_utc));
  }

  // 8. the last good restore test is older than 8 days (no date to measure from = no alert: the readiness card says "not run yet")
  const lastOkMs = parseMs(restoreC?.last_ok_utc);
  if ((restoreC?.status === 'ok' || restoreC?.status === 'error') && Number.isFinite(lastOkMs) && nowMs - lastOkMs > RESTORE_TEST_MAX_AGE_MS) {
    add('restore_drill_stale', 'warning', { days: Math.floor((nowMs - lastOkMs) / DAY_MS) }, lastOkMs + RESTORE_TEST_MAX_AGE_MS);
  }

  // 9. two inconclusive drill attempts in a row (the drill could not check anything, for example the Drive login expired)
  const inconclusive = trailing(drills, (d) => d.outcome === 'inconclusive');
  if (inconclusive.length >= 2) {
    const last = inconclusive[inconclusive.length - 1]!;
    add('restore_drill_inconclusive', 'warning', { count: inconclusive.length, failure_class: last.failure_class ?? 'unknown' }, parseMs(last.finished_utc ?? last.started_utc));
  }

  const order = (a: HostAlert) => (a.severity === 'critical' ? 0 : 1) * 100 + HOST_ALERT_CODES.indexOf(a.code);
  return out.sort((a, b) => order(a) - order(b));
}
