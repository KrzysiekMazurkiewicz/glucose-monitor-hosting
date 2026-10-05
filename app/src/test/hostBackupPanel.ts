import type {
  HostBackupAlertDto, HostBackupComponentCode, HostBackupComponentDto, HostBackupComponentStatus, HostBackupOffsiteDto, HostBackupPanelDto, HostBackupRestoreTestDto,
} from '@/api/types';

/* Fixtures of GET /v1/admin/backups for the tests of the backup screens (the readiness card, the restore-test tile, the "needs attention" list). */

export const HOUR = 3_600_000;
/** a fixed "now" for the fixtures: 4 Oct 2026 12:00 UTC; `iso(3)` is three hours before it */
export const iso = (hoursAgo: number) => new Date(Date.UTC(2026, 9, 4, 12, 0, 0) - hoursAgo * HOUR).toISOString();

export const CODES: HostBackupComponentCode[] = ['postgres', 'mongo', 'config', 'local_disk', 'offsite', 'restore_test'];

export function part(code: HostBackupComponentCode, status: HostBackupComponentStatus = 'ok', lastOkHoursAgo: number | null = 3, detail: string | null = null): HostBackupComponentDto {
  return { code, status, last_ok_utc: lastOkHoursAgo === null ? null : iso(lastOkHoursAgo), detail };
}

/** the last conclusive restore drill as the API sends it: it read from the off-device copy and took 14 minutes */
export function restoreTest(over: Partial<HostBackupRestoreTestDto> = {}): HostBackupRestoreTestDto {
  return {
    at: iso(40), ok: true, detail: null, outcome: 'ok', failure_class: null, duration_s: 840, snapshot: 'abcd1234', instance_ref: '1f2e3d4c', source: 'offsite',
    password_source: 'separate', started_utc: iso(40.25), finished_utc: iso(40), last_attempt: { finished_utc: iso(40), outcome: 'ok', failure_class: null },
    ...over,
  };
}

/** the details of the off-device copy; a store label that is NOT a real product name, so no test depends on one */
export function offsite(over: Partial<HostBackupOffsiteDto> = {}): HostBackupOffsiteDto {
  return {
    kind: 'rclone', label: 'Test Store', snapshots: 31, last_attempt_utc: iso(3), last_duration_s: 120, quota_used_bytes: null, quota_total_bytes: null,
    quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: 'ok', ...over,
  };
}

/** one item of `alerts[]` as the API sends it */
export function alert(code: string, severity: HostBackupAlertDto['severity'] = 'warning', params: HostBackupAlertDto['params'] = {}, over: Partial<HostBackupAlertDto> = {}): HostBackupAlertDto {
  return { code, severity, title_key: `host_backup.alert.${code}`, params, href: '/admin/backups', since_utc: iso(1), ...over };
}

/** a panel as the API sends it when everything is fine */
export function panel(over: Partial<HostBackupPanelDto> = {}): HostBackupPanelDto {
  return {
    configured: true,
    updated_at: iso(3),
    stale: false,
    last_restore_test: restoreTest(),
    backups: [{
      id: 'abcd1234', created_at: iso(3), kind: 'daily', size_bytes: 1024, sha256: 'a'.repeat(64), status: 'ok', error: null,
      targets: [{ name: 'external_disk', status: 'ok', error: null }, { name: 'offsite', status: 'ok', error: null }],
    }],
    pending_requests: [],
    last_run: null,
    last_request: null,
    storage: { external_disk: 'ok', offsite: 'ok' },
    // what the backup script writes for config when all is well: it must not be echoed on screen
    components: CODES.map((c) => part(c, 'ok', 3, c === 'config' ? 'config, vault i katalog stosu w snapshotcie' : null)),
    disasterRecovery: { ready: true, missing: [] },
    offsite: null,
    alerts: [],
    ...over,
  };
}
