import { describe, expect, it } from 'vitest';
import { HOST_ALERT_CODES, HOST_ALERT_HREF, assessHostAlerts, type HostAlert } from '../../src/backup/host-attention.js';
import { OFFSITE_REPO_LARGE_BYTES, RESTORE_TEST_MAX_AGE_MS, STALE_AFTER_MS, type DiskManifest } from '../../src/backup/host-manifest.js';

const NOW = new Date('2026-10-10T12:00:00.000Z');
const H = 60 * 60 * 1000;
const D = 24 * H;
const iso = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();
const comp = (status: string, at: string | null = null, detail: string | null = null) => ({ status, last_ok_utc: at, detail });

function base(over: Record<string, unknown> = {}): DiskManifest {
  return {
    version: 1,
    generated_at: iso(H),
    storage: { external_disk: 'ok', offsite: 'ok' },
    backups: [{ id: 'abcd1234', sha256: 'ab'.repeat(32), time_utc: iso(H), kind: 'daily', tags: [], size_bytes: 1, targets: { external_disk: 'ok', offsite: 'ok' }, error: null }],
    last_run: null,
    last_restore_test: { status: 'ok', time_utc: iso(H), outcome: 'ok', source: 'offsite', finished_utc: iso(H) },
    last_request: null, alarms: [], errors: [],
    components: {
      postgres: comp('ok', iso(H)), mongo: comp('ok', iso(H)), config: comp('ok', iso(H)), local_disk: comp('ok', iso(H)),
      offsite: comp('ok', iso(H)), restore_test: comp('ok', iso(H)),
    },
    offsite: { kind: 'rclone', label: 'Google Drive', snapshots: 10, last_attempt_utc: iso(H), quota_used_bytes: 10, quota_total_bytes: 100, repo_bytes: 1000 },
    runs: [],
    drills: [],
    ...over,
  } as DiskManifest;
}
const withComponents = (over: Record<string, unknown>) => ({ components: { ...(base().components as object), ...over } });
const codes = (a: HostAlert[]) => a.map((x) => x.code);
const alertOf = (a: HostAlert[], code: string) => a.find((x) => x.code === code);
const run = (status: 'ok' | 'partial' | 'error', kind = 'daily', ago = H) => ({ kind, started_utc: iso(ago), finished_utc: iso(ago), status, offsite: status === 'ok' ? 'ok' : 'error' });
const drill = (outcome: 'ok' | 'failed' | 'inconclusive', failure_class: string | null = null, ago = H) => ({ started_utc: iso(ago), finished_utc: iso(ago), outcome, failure_class, duration_s: 60, source: 'offsite', password_source: 'shared' });

describe('assessHostAlerts', () => {
  it('zdrowy manifest nie ma alertów; funkcja nie zmienia wejścia', () => {
    const m = base();
    const copy = structuredClone(m);
    expect(assessHostAlerts(m, NOW)).toEqual([]);
    expect(m).toEqual(copy);
  });

  it('backup_stale: granica 26 h, szkielet i błąd ostatniego przebiegu', () => {
    expect(assessHostAlerts(base({ generated_at: iso(STALE_AFTER_MS) }), NOW)).toEqual([]);
    const stale = assessHostAlerts(base({ generated_at: iso(STALE_AFTER_MS + 1) }), NOW);
    expect(codes(stale)).toEqual(['backup_stale']);
    expect(stale[0]).toMatchObject({ severity: 'critical', title_key: 'host_backup.alert.backup_stale', href: HOST_ALERT_HREF, params: { hours: 26 } });
    expect(stale[0]!.since_utc).toBe(new Date(NOW.getTime() - 1).toISOString());
    // generated_at null (an error run or a skeleton): no hours; since = when the failed run ended, otherwise now
    const failed = assessHostAlerts(base({ generated_at: null, last_run: { status: 'error', finished_utc: iso(5 * H) } }), NOW);
    expect(failed[0]).toMatchObject({ code: 'backup_stale', params: {}, since_utc: iso(5 * H) });
    const skeleton = assessHostAlerts(base({ generated_at: null, backups: [], last_run: null }), NOW);
    expect(skeleton[0]).toMatchObject({ code: 'backup_stale', since_utc: NOW.toISOString() });
  });

  it('no_offsite_26h: granica 26 h, odniesienie last_ok albo last_attempt, brak alertu bez konfiguracji', () => {
    expect(assessHostAlerts(base(withComponents({ offsite: comp('ok', iso(STALE_AFTER_MS)) })), NOW)).toEqual([]);
    const a = assessHostAlerts(base(withComponents({ offsite: comp('ok', iso(STALE_AFTER_MS + 1)) })), NOW);
    expect(codes(a)).toEqual(['no_offsite_26h']);
    expect(a[0]).toMatchObject({ severity: 'critical', params: { hours: 26 } });
    expect(a[0]!.since_utc).toBe(new Date(NOW.getTime() - 1).toISOString());
    // never ok: measured from the last attempt
    const never = assessHostAlerts(base({ ...withComponents({ offsite: comp('never_run') }), offsite: { last_attempt_utc: iso(30 * H) } }), NOW);
    expect(never[0]).toMatchObject({ code: 'no_offsite_26h', params: { hours: 30 } });
    expect(assessHostAlerts(base({ ...withComponents({ offsite: comp('never_run') }), offsite: { last_attempt_utc: iso(2 * H) } }), NOW)).toEqual([]);
    // no reference time, not configured, or an old manifest without the component: nothing to measure
    expect(assessHostAlerts(base({ ...withComponents({ offsite: comp('never_run') }), offsite: null }), NOW)).toEqual([]);
    expect(assessHostAlerts(base(withComponents({ offsite: comp('disabled') })), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ components: null }), NOW)).toEqual([]);
    // the legacy component name is read too
    const legacy = base();
    const lc: Record<string, unknown> = { ...(legacy.components as Record<string, unknown>), google_drive: comp('ok', iso(40 * H)) };
    delete lc.offsite;
    expect(codes(assessHostAlerts({ ...legacy, components: lc as never }, NOW))).toEqual(['no_offsite_26h']);
  });


  it('no_offsite_26h: przed pierwszą udaną kopią zegar startuje od offsite.since_utc, nie od ostatniej (godzinnej) próby', () => {
    // a copy that keeps failing: the container retries every hour, so last_attempt_utc is always recent and must not be the reference
    const failing = (over: Record<string, unknown>) => base({ ...withComponents({ offsite: comp('error') }), offsite: { last_attempt_utc: iso(H / 2), ...over } });
    const a = assessHostAlerts(failing({ since_utc: iso(30 * H) }), NOW);
    expect(codes(a)).toEqual(['no_offsite_26h']);
    expect(a[0]).toMatchObject({ severity: 'critical', params: { hours: 30 } });
    expect(a[0]!.since_utc).toBe(new Date(NOW.getTime() - 30 * H + STALE_AFTER_MS).toISOString());
    // inside 26 h: nothing yet (the boundary is the same as for last_ok_utc)
    expect(assessHostAlerts(failing({ since_utc: iso(STALE_AFTER_MS) }), NOW)).toEqual([]);
    expect(codes(assessHostAlerts(failing({ since_utc: iso(STALE_AFTER_MS + 1) }), NOW))).toEqual(['no_offsite_26h']);
    // a good copy wins over since_utc: the clock restarts at every success
    const ok = base({ ...withComponents({ offsite: comp('ok', iso(2 * H)) }), offsite: { last_attempt_utc: iso(H / 2), since_utc: iso(40 * H) } });
    expect(assessHostAlerts(ok, NOW)).toEqual([]);
    // an older container does not write since_utc: the latest attempt is the reference, as before
    expect(assessHostAlerts(failing({}), NOW)).toEqual([]);
    expect(codes(assessHostAlerts(failing({ last_attempt_utc: iso(30 * H) }), NOW))).toEqual(['no_offsite_26h']);
    // garbage in since_utc is ignored, never an error
    expect(assessHostAlerts(failing({ since_utc: 'yesterday' }), NOW)).toEqual([]);
    expect(assessHostAlerts(failing({ since_utc: 12345 }), NOW)).toEqual([]);
  });
  it('offsite_auth_expired: tylko error z klasą auth_expired', () => {
    const m = (cls: string | null, status = 'error') => base({ ...withComponents({ offsite: comp(status, iso(2 * H), 'Drive token expired or revoked') }), offsite: { last_attempt_utc: iso(3 * H), failure_class: cls } });
    const a = assessHostAlerts(m('auth_expired'), NOW);
    expect(codes(a)).toEqual(['offsite_auth_expired']);
    expect(a[0]).toMatchObject({ severity: 'critical', params: {}, since_utc: iso(3 * H) });
    expect(assessHostAlerts(m('network'), NOW)).toEqual([]);
    expect(assessHostAlerts(m(null), NOW)).toEqual([]);
    expect(assessHostAlerts(m('auth_expired', 'ok'), NOW)).toEqual([]);
    // a class that is not a closed word is dropped, never echoed
    expect(assessHostAlerts(m('Auth Expired!'), NOW)).toEqual([]);
  });

  it('restore_drill_failed: wynik rozstrzygający failed albo stary błąd testu; inconclusive nie jest porażką', () => {
    const failed = assessHostAlerts(base({ last_restore_test: { status: 'error', time_utc: iso(2 * H), outcome: 'failed', failure_class: 'count_mismatch', finished_utc: iso(2 * H) } }), NOW);
    expect(failed[0]).toMatchObject({ code: 'restore_drill_failed', severity: 'critical', params: { failure_class: 'count_mismatch' }, since_utc: iso(2 * H) });
    const legacy = assessHostAlerts(base({ last_restore_test: { status: 'error', time_utc: iso(2 * H), message: 'boom /share/x' } }), NOW);
    expect(legacy[0]).toMatchObject({ code: 'restore_drill_failed', params: { failure_class: 'unknown' }, since_utc: iso(2 * H) });
    expect(assessHostAlerts(base({ last_restore_test: { status: 'error', outcome: 'inconclusive' } }), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ last_restore_test: { status: 'error', outcome: 'failed', failure_class: 'Not A Class' } }), NOW)[0]!.params).toEqual({ failure_class: 'unknown' });
  });

  it('offsite_quota: warning powyżej 80%, critical od 95% albo gdy wysyłanie trafiło w limit', () => {
    const q = (used: number | null, total: number | null) => base({ offsite: { last_attempt_utc: iso(H), quota_used_bytes: used, quota_total_bytes: total } });
    expect(assessHostAlerts(q(80, 100), NOW)).toEqual([]);
    const warn = assessHostAlerts(q(81, 100), NOW);
    expect(warn[0]).toMatchObject({ code: 'offsite_quota', severity: 'warning', params: { pct: 81, used_bytes: 81, total_bytes: 100 } });
    expect(assessHostAlerts(q(94, 100), NOW)[0]!.severity).toBe('warning');
    expect(assessHostAlerts(q(95, 100), NOW)[0]).toMatchObject({ severity: 'critical', params: { pct: 95 } });
    expect(assessHostAlerts(q(100, 100), NOW)[0]!.severity).toBe('critical');
    for (const none of [q(null, 100), q(50, null), q(5, 0), q(0, 0)]) expect(assessHostAlerts(none, NOW)).toEqual([]);
    const hit = assessHostAlerts(base({ ...withComponents({ offsite: comp('error', iso(2 * H)) }), offsite: { last_attempt_utc: iso(H), failure_class: 'quota_exceeded' } }), NOW);
    expect(hit[0]).toMatchObject({ code: 'offsite_quota', severity: 'critical', params: {} });
  });

  it('offsite_partial_2n: dwa ostatnie przebiegi nocne bez manual, seria liczona od końca', () => {
    const a = assessHostAlerts(base({ runs: [run('ok', 'daily', 4 * D), run('partial', 'daily', 2 * D), run('partial', 'weekly', D)] }), NOW);
    expect(a[0]).toMatchObject({ code: 'offsite_partial_2n', severity: 'warning', params: { nights: 2 }, since_utc: iso(D) });
    expect(assessHostAlerts(base({ runs: [run('partial', 'daily', 3 * D), run('partial', 'daily', 2 * D), run('partial', 'monthly', D)] }), NOW)[0]!.params).toEqual({ nights: 3 });
    // a manual run in between is not a night
    expect(codes(assessHostAlerts(base({ runs: [run('partial', 'daily', 3 * D), run('ok', 'manual', 2 * D), run('partial', 'daily', D)] }), NOW))).toEqual(['offsite_partial_2n']);
    // one partial, a recovery at the end, an error (not partial) in the series, or no runs: nothing
    expect(assessHostAlerts(base({ runs: [run('ok'), run('partial', 'daily', 2 * D)] }), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ runs: [run('partial', 'daily', 2 * D), run('ok', 'daily', D)] }), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ runs: [run('partial', 'daily', 2 * D), run('error', 'daily', D)] }), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ runs: [run('partial', 'daily', D)] }), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ runs: 'x' }), NOW)).toEqual([]);
  });

  it('offsite_partial_2n: a night with the off-device copy switched off is never "partial" and ends the series', () => {
    const night = (status: 'ok' | 'partial' | 'error', offsite: string | null, ago: number, kind = 'daily') => ({ kind, started_utc: iso(ago), finished_utc: iso(ago), status, offsite });
    // the copy is not connected: every night is `ok` with offsite=disabled, nothing to alert about
    expect(assessHostAlerts(base({ runs: [night('ok', 'disabled', 3 * D), night('ok', 'disabled', 2 * D), night('ok', 'disabled', D)] }), NOW)).toEqual([]);
    // an older container may have written such nights as `partial`: still not counted
    expect(assessHostAlerts(base({ runs: [night('partial', 'disabled', 2 * D), night('partial', 'disabled', D)] }), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ runs: [night('partial', 'disabled', 3 * D), night('partial', 'disabled', 2 * D), night('partial', 'error', D)] }), NOW)).toEqual([]);
    // a disabled night in between breaks the series: the nights are not "in a row"
    expect(assessHostAlerts(base({ runs: [night('partial', 'error', 3 * D), night('partial', 'disabled', 2 * D), night('partial', 'error', D)] }), NOW)).toEqual([]);
    // the copy was connected after the disabled nights and failed twice: that is two nights
    const connected = assessHostAlerts(base({ runs: [night('ok', 'disabled', 3 * D), night('partial', 'error', 2 * D), night('partial', 'error', D)] }), NOW);
    expect(connected[0]).toMatchObject({ code: 'offsite_partial_2n', params: { nights: 2 } });
    // a night without the offsite field (older entry) still counts when it is partial
    expect(codes(assessHostAlerts(base({ runs: [night('partial', null, 2 * D), night('partial', null, D)] }), NOW))).toEqual(['offsite_partial_2n']);
    // an older container has no runs[] at all, even when its last run and its copies say "partial": there is nothing to count
    const old = base({
      runs: undefined, drills: undefined, offsite: undefined,
      last_run: { kind: 'daily', started_utc: iso(H), finished_utc: iso(H), status: 'partial', error: null },
      storage: { external_disk: 'ok', google_drive: 'not_configured' },
      backups: [{ id: 'abcd1234', sha256: 'ab'.repeat(32), time_utc: iso(H), kind: 'daily', tags: [], size_bytes: 1, targets: { external_disk: 'ok', google_drive: 'missing' }, error: null }],
    });
    expect(codes(assessHostAlerts(old, NOW))).not.toContain('offsite_partial_2n');
    expect(assessHostAlerts({ ...old, runs: [] } as DiskManifest, NOW)).toEqual([]);
  });

  it('offsite_quota: boundaries on whole and fractional percents (80, 80.1, 81, 94, 94.9, 95, 100); no alert at 80 or below, a warning above it, critical from 95', () => {
    const at = (used: number, total = 1000) => assessHostAlerts(base({ offsite: { last_attempt_utc: iso(H), quota_used_bytes: used, quota_total_bytes: total } }), NOW);
    const verdict = (used: number, total = 1000) => at(used, total).map((a) => `${a.code}:${a.severity}:${String(a.params.pct)}`);
    expect(verdict(790)).toEqual([]);
    expect(verdict(800)).toEqual([]);
    expect(verdict(801)).toEqual(['offsite_quota:warning:80']);
    expect(verdict(810)).toEqual(['offsite_quota:warning:81']);
    expect(verdict(940)).toEqual(['offsite_quota:warning:94']);
    expect(verdict(949)).toEqual(['offsite_quota:warning:94']);
    expect(verdict(950)).toEqual(['offsite_quota:critical:95']);
    expect(verdict(1000)).toEqual(['offsite_quota:critical:100']);
    // over the quota (the trash and other services count): still critical, the percent is not capped
    expect(verdict(1100)).toEqual(['offsite_quota:critical:110']);
    // a real-size store (5 TiB) behaves the same at the edges (5% of it is a whole number of bytes, so 80% and 95% are exact)
    const T = 5 * 1024 ** 4;
    const five = T / 20;
    expect(at(five * 16, T)).toEqual([]);
    expect(at(five * 16 + 1, T)[0]).toMatchObject({ severity: 'warning' });
    expect(at(five * 19 - 1, T)[0]).toMatchObject({ severity: 'warning' });
    expect(at(five * 19, T)[0]).toMatchObject({ severity: 'critical' });
  });

  it('offsite_repo_large: powyżej 10 GiB', () => {
    const r = (n: number) => base({ offsite: { last_attempt_utc: iso(H), repo_bytes: n } });
    expect(assessHostAlerts(r(OFFSITE_REPO_LARGE_BYTES), NOW)).toEqual([]);
    const a = assessHostAlerts(r(OFFSITE_REPO_LARGE_BYTES + 1), NOW);
    expect(a[0]).toMatchObject({ code: 'offsite_repo_large', severity: 'warning', params: { repo_bytes: OFFSITE_REPO_LARGE_BYTES + 1, limit_bytes: OFFSITE_REPO_LARGE_BYTES } });
  });

  it('restore_drill_stale: ostatni dobry test starszy niż 8 dni; bez daty alert nie powstaje', () => {
    const s = (status: string, ago: number | null) => base(withComponents({ restore_test: comp(status, ago === null ? null : iso(ago)) }));
    expect(assessHostAlerts(s('ok', RESTORE_TEST_MAX_AGE_MS), NOW)).toEqual([]);
    const a = assessHostAlerts(s('ok', RESTORE_TEST_MAX_AGE_MS + 1), NOW);
    expect(a[0]).toMatchObject({ code: 'restore_drill_stale', severity: 'warning', params: { days: 8 } });
    expect(a[0]!.since_utc).toBe(new Date(NOW.getTime() - 1).toISOString());
    expect(assessHostAlerts(s('ok', 11 * D), NOW)[0]!.params).toEqual({ days: 11 });
    expect(assessHostAlerts(s('never_run', null), NOW)).toEqual([]);
    expect(assessHostAlerts(s('error', null), NOW)).toEqual([]);
    expect(codes(assessHostAlerts(s('error', 9 * D), NOW))).toEqual(['restore_drill_stale']);
  });

  it('restore_drill_inconclusive: dwa ostatnie wpisy drills[]', () => {
    const a = assessHostAlerts(base({ drills: [drill('ok', null, 5 * D), drill('inconclusive', 'drive_unreachable', 2 * D), drill('inconclusive', 'auth_expired', D)] }), NOW);
    expect(a[0]).toMatchObject({ code: 'restore_drill_inconclusive', severity: 'warning', params: { count: 2, failure_class: 'auth_expired' }, since_utc: iso(D) });
    expect(assessHostAlerts(base({ drills: [drill('inconclusive', 'timeout', 3 * D), drill('inconclusive', 'timeout', 2 * D), drill('inconclusive', null, D)] }), NOW)[0]!.params).toEqual({ count: 3, failure_class: 'unknown' });
    expect(assessHostAlerts(base({ drills: [drill('inconclusive', 'timeout', 2 * D), drill('ok', null, D)] }), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ drills: [drill('ok', null, 2 * D), drill('inconclusive', 'timeout', D)] }), NOW)).toEqual([]);
    expect(assessHostAlerts(base({ drills: [] }), NOW)).toEqual([]);
  });

  it('kolejność: critical najpierw, potem warning; w grupie według listy kodów', () => {
    const m = base({
      generated_at: iso(STALE_AFTER_MS + 1),
      ...withComponents({ offsite: comp('error', iso(40 * H)), restore_test: comp('ok', iso(9 * D)) }),
      last_restore_test: { status: 'error', outcome: 'failed', failure_class: 'password_wrong', finished_utc: iso(H) },
      offsite: { last_attempt_utc: iso(H), failure_class: 'auth_expired', quota_used_bytes: 85, quota_total_bytes: 100, repo_bytes: OFFSITE_REPO_LARGE_BYTES + 1 },
      runs: [run('partial', 'daily', 2 * D), run('partial', 'daily', D)],
      drills: [drill('inconclusive', 'timeout', 2 * D), drill('inconclusive', 'timeout', D)],
    });
    const a = assessHostAlerts(m, NOW);
    expect(codes(a)).toEqual([
      'backup_stale', 'no_offsite_26h', 'offsite_auth_expired', 'restore_drill_failed',
      'offsite_quota', 'offsite_partial_2n', 'offsite_repo_large', 'restore_drill_stale', 'restore_drill_inconclusive',
    ]);
    expect(a.map((x) => x.severity)).toEqual(['critical', 'critical', 'critical', 'critical', 'warning', 'warning', 'warning', 'warning', 'warning']);
    expect(new Set(codes(a))).toEqual(new Set(HOST_ALERT_CODES));
    // a critical quota alert is placed with the critical ones
    const full = assessHostAlerts(base({ offsite: { last_attempt_utc: iso(H), quota_used_bytes: 96, quota_total_bytes: 100 }, runs: [run('partial', 'daily', 2 * D), run('partial', 'daily', D)] }), NOW);
    expect(codes(full)).toEqual(['offsite_quota', 'offsite_partial_2n']);
  });

  it('params mają tylko liczby i zamknięte słowa; since_utc to poprawny czas nie z przyszłości; nic wrażliwego w wyniku', () => {
    const marker = 'LEAK_/share/secret_ns_glucose_alpha';
    const m = base({
      generated_at: iso(STALE_AFTER_MS + 1),
      ...withComponents({ offsite: comp('error', iso(40 * H), marker), restore_test: comp('error', iso(9 * D), marker) }),
      last_restore_test: { status: 'error', outcome: 'failed', failure_class: marker, message: marker, instance_ref: marker, finished_utc: iso(H) },
      offsite: { label: marker, kind: 'rclone', last_attempt_utc: iso(H), failure_class: 'auth_expired', quota_used_bytes: 99, quota_total_bytes: 100, repo_bytes: OFFSITE_REPO_LARGE_BYTES + 5 },
      runs: [{ ...run('partial', 'daily', 2 * D), error: marker }, { ...run('partial', 'daily', D), error: marker }],
      drills: [{ ...drill('inconclusive', marker, 2 * D), note: marker }, { ...drill('inconclusive', 'timeout', D), note: marker }],
    });
    const a = assessHostAlerts(m, NOW);
    expect(a.length).toBeGreaterThanOrEqual(8);
    for (const x of a) {
      expect(x.title_key).toBe(`host_backup.alert.${x.code}`);
      expect(x.href).toBe('/admin/backups');
      expect(['critical', 'warning']).toContain(x.severity);
      expect(Number.isNaN(Date.parse(x.since_utc))).toBe(false);
      expect(Date.parse(x.since_utc)).toBeLessThanOrEqual(NOW.getTime());
      expect(x.since_utc).toBe(new Date(x.since_utc).toISOString());
      for (const [k, v] of Object.entries(x.params)) {
        expect(k, x.code).toMatch(/^[a-z_]+$/);
        if (typeof v === 'string') expect(v, `${x.code}.${k}`).toMatch(/^[a-z0-9_]{1,40}$/);
        else expect(Number.isFinite(v), `${x.code}.${k}`).toBe(true);
      }
    }
    expect(JSON.stringify(a)).not.toContain('LEAK');
    expect(JSON.stringify(a)).not.toContain('/share');
    expect(JSON.stringify(a)).not.toContain('glucose_alpha');
  });
});
