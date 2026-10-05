import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { ProblemError } from '../../src/services/errors.js';
import {
  STALE_AFTER_MS,
  clipError,
  clipPublicText,
  COMPONENT_CODES,
  RESTORE_TEST_MAX_AGE_MS,
  assessDisasterRecovery,
  hostBackupManifestAccepts,
  hostBackupPanelAccepts,
  isHostBackupStale,
  isIsoUtc,
  googleDriveNotConfigured,
  backupStatus,
  legacyOffsite,
  mapBackup,
  mapComponents,
  mapDrills,
  mapLastRequest,
  mapOffsite,
  mapRestore,
  mapRuns,
  mapStorage,
  offsiteNotConfigured,
  readHostManifest,
  restoreTestFailed,
  type DiskManifest,
} from '../../src/backup/host-manifest.js';
import { HOST_ALERT_CODES } from '../../src/backup/host-attention.js';
import { safeRequestPath } from '../../src/backup/host-requests.js';

const T0 = '2026-01-15T10:00:00.000Z';
const sha = 'ab'.repeat(32);
const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() };

function entry(over: Record<string, unknown> = {}) {
  return {
    id: 'abcd1234', sha256: sha, time_utc: T0, kind: 'daily', tags: ['nightly'], size_bytes: 10,
    targets: { external_disk: 'ok', offsite: 'ok' }, error: null,
    ...over,
  };
}
function manifest(over: Record<string, unknown> = {}): DiskManifest {
  return {
    version: 1, generated_at: T0, storage: { external_disk: 'ok', offsite: 'ok' },
    backups: [entry()], last_run: null, last_restore_test: null, last_request: null, alarms: [], errors: [],
    ...over,
  } as DiskManifest;
}
const NO_RESTORE = {
  at: null, ok: null, detail: null, outcome: null, failure_class: null, duration_s: null, snapshot: null, instance_ref: null,
  source: null, password_source: null, started_utc: null, finished_utc: null, last_attempt: null,
};
function panelOf(over: Record<string, unknown> = {}) {
  const components = mapComponents(undefined);
  return {
    configured: true, updated_at: null, stale: true, last_restore_test: NO_RESTORE,
    backups: [], pending_requests: [], last_run: null, last_request: null, storage: null,
    components, disasterRecovery: assessDisasterRecovery(components, new Date(T0)), offsite: null, alerts: [],
    ...over,
  };
}
const skeleton = () => ({
  version: 1, generated_at: null, storage: null, backups: [], last_run: null, last_restore_test: null, last_request: null, alarms: [], errors: [],
});

describe('manifest QNAP (Ajv ← openapi)', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
  it('dokumentuje trasy i kody; wejście nie wymaga updated_at ani pending_requests', () => {
    expect(spec.paths['/v1/admin/backups'].get).toBeDefined();
    expect(JSON.stringify(spec.paths['/v1/admin/backups/run'].post.parameters)).toContain('CsrfToken');
    expect(JSON.stringify(spec.paths['/v1/admin/backups/{id}'].delete.parameters)).toContain('CsrfToken');
    expect(spec.components.schemas.HostBackupManifest.required).toEqual(['backups']);
    expect(spec.components.schemas.HostBackupManifest.properties.updated_at).toBeUndefined();
    expect(spec.components.schemas.HostBackupManifest.properties.pending_requests).toBeUndefined();
    expect(spec.components.schemas.HostBackupDiskEntry.properties.targets.type).toBe('object');
    expect(spec.components.schemas.HostBackupKind.enum).toEqual(['daily', 'weekly', 'monthly', 'manual', 'unknown']);
    const desc = spec.components.schemas.Problem.properties.code.description as string;
    for (const c of ['backup_not_configured', 'backup_manifest_invalid', 'backup_not_found', 'last_ok_backup', 'backup_run_too_soon']) expect(desc).toContain(c);
  });
  it('przyjmuje szkielet, realne wpisy i nieznane pola; stary kształt panelu nie przechodzi', () => {
    expect(hostBackupManifestAccepts(skeleton())).toBe(true);
    expect(hostBackupManifestAccepts(manifest())).toBe(true);
    const marker = 'SUPER_SECRET_MANIFEST_MARKER';
    expect(hostBackupManifestAccepts(manifest({
      vendor: marker,
      storage: { external_disk: 'ok', offsite: 'not_configured', note: marker },
      backups: [entry({
        kind: 'manual', size_bytes: null, error: null,
        targets: { external_disk: 'ok', offsite: 'missing' },
      })],
      last_restore_test: null,
    }))).toBe(true);
    // the legacy key of older containers is still accepted
    expect(hostBackupManifestAccepts(manifest({
      storage: { external_disk: 'ok', google_drive: 'not_configured' },
      backups: [entry({ targets: { external_disk: 'ok', google_drive: 'missing' } })],
      components: { google_drive: { status: 'ok', last_ok_utc: T0, detail: null } },
    }))).toBe(true);
    // new fields have no type in the manifest schema: garbage must not reject the whole file
    expect(hostBackupManifestAccepts(manifest({
      offsite: 'nonsense', runs: { a: 1 }, drills: 5,
      last_restore_test: { status: 'ok', time_utc: T0, outcome: 7, failure_class: { x: 1 }, checks: 'x', source: [] },
    }))).toBe(true);
    expect(hostBackupManifestAccepts(manifest({
      backups: [entry({ kind: 'unknown', targets: { external_disk: 'ok', offsite: 'error' }, error: 'boom' })],
      last_restore_test: { status: 'error', time_utc: T0, message: marker, extra: 1 },
      last_run: { kind: 'daily', started_utc: T0, finished_utc: T0, duration_s: 3, status: 'partial', stage: 'restic', error: null },
      last_request: { type: 'run_now', id: null, status: 'ok', message: null, time_utc: T0 },
    }))).toBe(true);
    expect(hostBackupManifestAccepts(manifest({ backups: Array.from({ length: 60 }, (_, i) => entry({ id: `b${i}` })) }))).toBe(true);
    expect(hostBackupManifestAccepts(manifest({ backups: Array.from({ length: 61 }, (_, i) => entry({ id: `b${i}` })) }))).toBe(false);
    const old = {
      updated_at: T0, pending_requests: [], last_restore_test: { at: null, ok: null, detail: null },
      backups: [{ id: 'daily-1', created_at: T0, kind: 'daily', size_bytes: 1, sha256: sha, status: 'ok', error: null, targets: [{ name: 'external_disk', status: 'ok', error: null }] }],
    };
    expect(hostBackupManifestAccepts(old)).toBe(false);
    for (const bad of [
      null, [], {},
      manifest({ generated_at: '2026-01-15T10:00:00+00:00' }),
      manifest({ backups: [entry({ id: '../etc/passwd' })] }),
      manifest({ backups: [entry({ sha256: 'abc' })] }),
      manifest({ backups: [entry({ size_bytes: -1 })] }),
      manifest({ backups: [entry({ kind: 'yearly' })] }),
      manifest({ backups: [entry({ targets: { offsite: 'nope' } })] }),
      manifest({ generated_at: '2026-02-31T00:00:00.000Z' }),
    ]) expect(hostBackupManifestAccepts(bad), JSON.stringify(bad)?.slice(0, 80)).toBe(false);
  });
  it('mapuje plik na kształt panelu', () => {
    const driveOk = mapBackup(entry() as never, false);
    expect(driveOk).toMatchObject({ created_at: T0, status: 'ok', kind: 'daily' });
    expect(driveOk.targets.map((t) => t.status)).toEqual(['ok', 'ok']);
    const missing = mapBackup(entry({ size_bytes: null, targets: { external_disk: 'ok', offsite: 'missing' } }) as never, true);
    // the off-device copy is not connected (`unverified`): the copy is on the disk, so it is ok, not partial
    expect(missing.status).toBe('ok');
    expect(missing.size_bytes).toBeNull();
    expect(missing.targets.find((t) => t.name === 'offsite')).toEqual({ name: 'offsite', status: 'unverified', error: null });
    const broken = mapBackup(entry({ targets: { external_disk: 'error', offsite: 'error' }, error: 'x /share/secret.gpg' }) as never, false);
    expect(broken.status).toBe('error');
    expect(broken.error).toBe('x [path]');
    expect(mapBackup(entry({ kind: 'manual' }) as never, false).kind).toBe('manual');
    expect(mapBackup(entry({ kind: 'unknown' }) as never, false).kind).toBe('unknown');
    expect(mapRestore(null)).toEqual(NO_RESTORE);
    expect(mapRestore({ status: 'error', time_utc: T0, message: 'fail /var/backup' })).toEqual({ ...NO_RESTORE, at: T0, ok: false, detail: 'fail [path]' });
    expect(mapLastRequest({ type: 'run_now', id: 'abcd1234', status: 'rejected', time_utc: T0, message: 'no /tmp/x' })).toMatchObject({
      type: 'run_now', id: 'abcd1234', status: 'rejected', message: 'no [path]',
    });
    const panel = panelOf();
    expect(hostBackupPanelAccepts(panel)).toBe(true);
    expect(spec.components.schemas.HostBackupPanel.required).toEqual(expect.arrayContaining(['components', 'disasterRecovery', 'offsite', 'alerts']));
    expect(spec.components.schemas.HostBackupPanel.properties.components.minItems).toBe(6);
    expect(spec.components.schemas.HostBackupComponent.properties.code.enum).toEqual([...COMPONENT_CODES]);
    expect(spec.components.schemas.HostBackupTarget.properties.name.enum).toEqual(['external_disk', 'offsite']);
    expect(Object.keys(spec.components.schemas.HostBackupPanelStorage.properties)).toEqual(['external_disk', 'offsite']);
    expect(hostBackupPanelAccepts({ ...panel, configured: false })).toBe(false);
    const { components: _c, disasterRecovery: _d, ...without } = panel;
    expect(hostBackupPanelAccepts(without)).toBe(false);
    const { alerts: _a, ...noAlerts } = panel;
    expect(hostBackupPanelAccepts(noAlerts)).toBe(false);
    expect(hostBackupPanelAccepts({ ...panel, last_restore_test: { at: null, ok: null, detail: null } })).toBe(false);
  });
  it('odpowiedź panelu z nowymi polami przechodzi schemat; zły kształt nie', () => {
    const offsite = mapOffsite({ kind: 'rclone', label: 'Google Drive', snapshots: 12, last_attempt_utc: T0, last_duration_s: 41, quota_used_bytes: 5, quota_total_bytes: 100, failure_class: null, retention: 'ok' });
    const alert = {
      code: 'offsite_quota', severity: 'warning', title_key: 'host_backup.alert.offsite_quota', params: { pct: 81, used_bytes: 81, total_bytes: 100 },
      href: '/admin/backups', since_utc: T0,
    };
    const ok = panelOf({ offsite, alerts: [alert], last_restore_test: { ...NO_RESTORE, at: T0, ok: true, outcome: 'ok', source: 'offsite', password_source: 'shared', snapshot: 'abcd1234', instance_ref: '0123abcd', duration_s: 14, last_attempt: { finished_utc: T0, outcome: 'inconclusive', failure_class: 'auth_expired' } } });
    expect(hostBackupPanelAccepts(ok)).toBe(true);
    expect(hostBackupPanelAccepts(panelOf({ alerts: [{ ...alert, severity: 'high' }] }))).toBe(false);
    expect(hostBackupPanelAccepts(panelOf({ alerts: [{ ...alert, title_key: 'x' }] }))).toBe(false);
    expect(hostBackupPanelAccepts(panelOf({ alerts: [{ ...alert, extra: 1 }] }))).toBe(false);
    expect(hostBackupPanelAccepts(panelOf({ offsite: { ...offsite, kind: 'ftp' } }))).toBe(false);
    expect(hostBackupPanelAccepts(panelOf({ last_restore_test: { ...NO_RESTORE, source: 'Not Closed!' } }))).toBe(false);
  });
  it('pusty i zły plik manifestu daje 502 bez treści', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-manifest-'));
    try {
      const marker = 'LEAK_MANIFEST_BODY_zz';
      writeFileSync(join(dir, 'empty.json'), '');
      await expect(readHostManifest(join(dir, 'empty.json'))).rejects.toMatchObject({ status: 502, code: 'backup_manifest_invalid' });
      writeFileSync(join(dir, 'bad.json'), `{"nope":"${marker}"}`);
      const err = await readHostManifest(join(dir, 'bad.json')).then(() => { throw new Error('expected'); }, (e) => e as ProblemError);
      expect(err).toBeInstanceOf(ProblemError);
      expect(JSON.stringify(err)).not.toContain(marker);
      expect(err.detail).not.toContain(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('disasterRecovery z manifestu', () => {
  const now = new Date('2026-10-04T12:00:00.000Z');
  const fresh = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const piece = (status: string, at: string | null, detail: string | null = null) => ({ status, last_ok_utc: at, detail });
  const okAll = () => ({
    postgres: piece('ok', fresh),
    mongo: piece('ok', fresh),
    config: piece('ok', fresh),
    local_disk: piece('ok', fresh),
    offsite: piece('ok', fresh),
    restore_test: piece('ok', fresh),
  });
  /** the restore test read from the off-device copy (the only kind that counts towards readiness) */
  const fromOffsite = { restore: { source: 'offsite' } };

  it('stary manifest bez components: unknown, ready false', () => {
    expect(hostBackupManifestAccepts(manifest())).toBe(true);
    expect(hostBackupManifestAccepts(manifest({ components: null }))).toBe(true);
    const components = mapComponents(undefined);
    expect(components.map((c) => c.code)).toEqual([...COMPONENT_CODES]);
    expect(components.every((c) => c.status === 'unknown' && c.last_ok_utc === null && c.detail === null)).toBe(true);
    const dr = assessDisasterRecovery(components, now);
    expect(dr.ready).toBe(false);
    expect(dr.missing.map((m) => m.code)).toEqual([
      'postgres_unknown', 'mongo_unknown', 'config_unknown', 'offsite_unknown', 'restore_test_unknown',
    ]);
    expect(dr.missing.every((m) => /^[A-Za-z].+\.$/.test(m.message))).toBe(true);
    expect(hostBackupPanelAccepts(panelOf({ updated_at: T0, stale: false, components, disasterRecovery: dr }))).toBe(true);
  });

  it('częściowa awaria: mongo error, reszta świeża', () => {
    const components = mapComponents({ ...okAll(), mongo: piece('error', null, 'brak baz /secret/ns') });
    expect(components.find((c) => c.code === 'mongo')?.detail).toBe('brak baz [path]');
    const dr = assessDisasterRecovery(components, now, fromOffsite);
    expect(dr.ready).toBe(false);
    expect(dr.missing).toEqual([{ code: 'mongo_failed', message: 'The latest backup did not include Mongo databases.' }]);
  });

  it('wszystko ok i świeże, błąd dysku lokalnego nie blokuje ready', () => {
    const dr = assessDisasterRecovery(mapComponents({ ...okAll(), local_disk: piece('error', null, 'dysk') }), now, fromOffsite);
    expect(dr).toEqual({ ready: true, missing: [] });
    const edge = assessDisasterRecovery(mapComponents({
      ...okAll(),
      offsite: piece('ok', new Date(now.getTime() - STALE_AFTER_MS).toISOString()),
      restore_test: piece('ok', new Date(now.getTime() - RESTORE_TEST_MAX_AGE_MS).toISOString()),
    }), now, fromOffsite);
    expect(edge.ready).toBe(true);
  });

  it('przeterminowany restore_test', () => {
    const stale = new Date(now.getTime() - RESTORE_TEST_MAX_AGE_MS - 1).toISOString();
    const dr = assessDisasterRecovery(mapComponents({ ...okAll(), restore_test: piece('ok', stale, 'test') }), now, fromOffsite);
    expect(dr.ready).toBe(false);
    expect(dr.missing).toEqual([{ code: 'restore_test_stale', message: 'The restore test is older than 8 days.' }]);
  });

  it('kopia poza urządzeniem nieskonfigurowana, nieudana i starsza niż 26 h', () => {
    const disabled = assessDisasterRecovery(mapComponents({
      ...okAll(),
      offsite: piece('disabled', null, 'rclone.conf missing'),
      restore_test: piece('never_run', null),
    }), now, fromOffsite);
    expect(disabled.ready).toBe(false);
    expect(disabled.missing.map((m) => m.code)).toEqual(['offsite_not_configured', 'restore_test_never_run']);
    expect(disabled.missing[0]?.message).toBe('Offsite copy is not configured.');
    const staleDrive = new Date(now.getTime() - STALE_AFTER_MS - 1).toISOString();
    const stale = assessDisasterRecovery(mapComponents({ ...okAll(), offsite: piece('ok', staleDrive) }), now, fromOffsite);
    expect(stale.missing.map((m) => m.code)).toEqual(['offsite_stale']);
    const failed = assessDisasterRecovery(mapComponents({ ...okAll(), offsite: piece('error', fresh) }), now, fromOffsite);
    expect(failed.missing.map((m) => m.code)).toEqual(['offsite_failed']);
  });

  it('stare google_drive jest czytane, gdy nie ma offsite; gdy są oba, żyje ten z nowszym last_ok_utc, a remis zostaje przy offsite', () => {
    const legacy = mapComponents({ ...okAll(), offsite: undefined, google_drive: piece('ok', fresh) });
    expect(legacy.find((c) => c.code === 'offsite')).toMatchObject({ status: 'ok', last_ok_utc: fresh });
    expect(assessDisasterRecovery(legacy, now, fromOffsite)).toEqual({ ready: true, missing: [] });
    // CONTRACT CHANGE (QA F4): offsite no longer wins whatever the times; a google_drive with a newer last_ok_utc is the live one (it was 'error')
    const both = mapComponents({ ...okAll(), offsite: piece('error', null), google_drive: piece('ok', fresh) });
    expect(both.find((c) => c.code === 'offsite')?.status).toBe('ok');
    const tied = mapComponents({ ...okAll(), offsite: piece('error', fresh), google_drive: piece('ok', fresh) });
    expect(tied.find((c) => c.code === 'offsite')?.status).toBe('error');
    const garbage = mapComponents({ ...okAll(), offsite: 'nonsense', google_drive: piece('ok', fresh) });
    expect(garbage.find((c) => c.code === 'offsite')?.status).toBe('ok');
    expect(mapStorage({ external_disk: 'ok', google_drive: 'not_configured' })).toEqual({ external_disk: 'ok', offsite: 'not_configured' });
    expect(mapStorage({ external_disk: 'ok', offsite: 'ok', google_drive: 'error' })).toEqual({ external_disk: 'ok', offsite: 'ok' });
    expect(mapStorage({ external_disk: 'error', offsite: 'nope' } as never)).toEqual({ external_disk: 'error' });
    expect(offsiteNotConfigured({ storage: { google_drive: 'not_configured' } })).toBe(true);
    expect(offsiteNotConfigured({ storage: { offsite: 'ok', google_drive: 'not_configured' } })).toBe(false);
    expect(offsiteNotConfigured({ storage: null })).toBe(false);
    expect(googleDriveNotConfigured).toBe(offsiteNotConfigured);
    const targets = mapBackup(entry({ targets: { external_disk: 'ok', google_drive: 'ok' } }) as never, false).targets;
    expect(targets).toEqual([{ name: 'external_disk', status: 'ok', error: null }, { name: 'offsite', status: 'ok', error: null }]);
    // a snapshot outside the off-device retention has no offsite key: not `missing`, so not `partial`
    const outside = mapBackup(entry({ targets: { external_disk: 'ok' } }) as never, false);
    expect(outside.targets.map((t) => t.name)).toEqual(['external_disk']);
    expect(outside.status).toBe('ok');
  });

  it('status of a copy: an unverified target is neutral; partial only when a configured off-device copy is missing or failed', () => {
    const t = (name: 'external_disk' | 'offsite', status: 'ok' | 'missing' | 'error' | 'unverified') => ({ name, status, error: null });
    // disk only, nothing connected off the device
    expect(backupStatus([t('external_disk', 'ok'), t('offsite', 'unverified')])).toBe('ok');
    expect(backupStatus([t('external_disk', 'ok')])).toBe('ok');
    // a configured off-device copy
    expect(backupStatus([t('external_disk', 'ok'), t('offsite', 'ok')])).toBe('ok');
    expect(backupStatus([t('external_disk', 'ok'), t('offsite', 'missing')])).toBe('partial');
    expect(backupStatus([t('external_disk', 'ok'), t('offsite', 'error')])).toBe('partial');
    expect(backupStatus([t('external_disk', 'error'), t('offsite', 'ok')])).toBe('partial');
    // nothing good: an unverified target does not rescue it
    expect(backupStatus([t('external_disk', 'error'), t('offsite', 'unverified')])).toBe('error');
    expect(backupStatus([t('external_disk', 'missing'), t('offsite', 'unverified')])).toBe('error');
    expect(backupStatus([t('external_disk', 'error'), t('offsite', 'error')])).toBe('error');
    expect(backupStatus([t('offsite', 'unverified')])).toBe('error');
    expect(backupStatus([])).toBe('error');
    // through the mapper: `missing` becomes `unverified` only while the off-device copy is not configured
    const diskOnly = entry({ targets: { external_disk: 'ok', offsite: 'missing' } }) as never;
    expect(mapBackup(diskOnly, true)).toMatchObject({ status: 'ok' });
    expect(mapBackup(diskOnly, false)).toMatchObject({ status: 'partial' });
    expect(mapBackup(entry({ targets: { external_disk: 'ok', google_drive: 'missing' } }) as never, true)).toMatchObject({ status: 'ok' });
  });

  it('an older container has no offsite object: the store is named from the legacy google_drive key, every other field null', () => {
    const named = { kind: 'rclone', label: 'Google Drive', snapshots: null, last_attempt_utc: null, last_duration_s: null, quota_used_bytes: null, quota_total_bytes: null, quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: null };
    expect(legacyOffsite({ storage: { external_disk: 'ok', google_drive: 'not_configured' } })).toEqual(named);
    expect(legacyOffsite({ storage: { google_drive: 'ok' } })).toEqual(named);
    expect(legacyOffsite({ components: { google_drive: { status: 'disabled', last_ok_utc: null, detail: null } } })).toEqual(named);
    expect(legacyOffsite({ storage: { google_drive: 'error' }, components: { postgres: {} } })).toEqual(named);
    // no legacy key (a new container, a skeleton, garbage): nothing to name
    for (const m of [
      {}, { storage: null }, { storage: { external_disk: 'ok', offsite: 'not_configured' } }, { components: { offsite: { status: 'ok' } } },
      { storage: { google_drive: 'nonsense' } }, { storage: 'x', components: 5 }, { components: { google_drive: 'x' } }, { components: [{ google_drive: {} }] },
    ]) expect(legacyOffsite(m as never), JSON.stringify(m)).toBeNull();
    // the stand-in is a valid panel answer
    expect(hostBackupPanelAccepts(panelOf({ offsite: legacyOffsite({ storage: { google_drive: 'ok' } }) }))).toBe(true);
  });

  it('gotowość wymaga testu odtworzenia z kopii poza urządzeniem (fail closed)', () => {
    const components = mapComponents(okAll());
    for (const ctx of [{}, { restore: null }, { restore: { source: null } }, { restore: { source: 'local' } }, { restore: { source: 'drive' } }]) {
      const dr = assessDisasterRecovery(components, now, ctx as never);
      expect(dr.ready, JSON.stringify(ctx)).toBe(false);
      expect(dr.missing).toEqual([{ code: 'restore_test_not_offsite', message: 'The latest restore test did not read from the offsite copy.' }]);
    }
    expect(assessDisasterRecovery(components, now, fromOffsite).ready).toBe(true);
    // two arguments (no context) never make the environment ready
    expect(assessDisasterRecovery(components, now).ready).toBe(false);
    // the source gap comes after the age gap: one reason at a time
    const stale = new Date(now.getTime() - RESTORE_TEST_MAX_AGE_MS - 1).toISOString();
    expect(assessDisasterRecovery(mapComponents({ ...okAll(), restore_test: piece('ok', stale) }), now).missing.map((m) => m.code)).toEqual(['restore_test_stale']);
  });

  it('wynik rozstrzygający „failed” przy komponencie restore_test, który nadal mówi ok (drill zabity między dwoma zapisami), nie daje gotowości', () => {
    const failed = mapRestore({ status: 'error', time_utc: fresh, outcome: 'failed', failure_class: 'restore_error', source: 'offsite', finished_utc: fresh }, []);
    expect(failed).toMatchObject({ ok: false, outcome: 'failed', source: 'offsite' });
    const dr = assessDisasterRecovery(mapComponents(okAll()), now, { restore: failed });
    expect(dr.ready).toBe(false);
    expect(dr.missing).toEqual([{ code: 'restore_test_failed', message: 'The latest restore test failed.' }]);
    // the failure comes before the age gap: one reason at a time, the more important one
    const stale = new Date(now.getTime() - RESTORE_TEST_MAX_AGE_MS - 1).toISOString();
    expect(assessDisasterRecovery(mapComponents({ ...okAll(), restore_test: piece('ok', stale) }), now, { restore: failed }).missing.map((m) => m.code)).toEqual(['restore_test_failed']);
    // an ok result, an inconclusive attempt (ok is null) or no result at all do not block anything
    for (const ok of [true, null, undefined]) expect(assessDisasterRecovery(mapComponents(okAll()), now, { restore: { source: 'offsite', ok } }).ready, String(ok)).toBe(true);
    // the same failure agrees with the alert: restoreTestFailed says so for the manifest the panel is built from
    expect(restoreTestFailed(manifest({ last_restore_test: { status: 'error', outcome: 'failed', source: 'offsite' } }))).toBe(true);
  });

  it('po cofnięciu kontenera obok starego wpisu offsite jest świeże google_drive i to ono żyje (nowszy last_ok_utc); remis i brak czasu zostają przy offsite', () => {
    const old = new Date(now.getTime() - 30 * 60 * 60 * 1000).toISOString();
    const offsiteOf = (components: Record<string, unknown>) => mapComponents(components).find((c) => c.code === 'offsite')!;
    // the entry of the newer code went stale, the older container keeps writing google_drive
    expect(offsiteOf({ ...okAll(), offsite: piece('ok', old, 'snapshots copied'), google_drive: piece('ok', fresh, 'older container') }))
      .toEqual({ code: 'offsite', status: 'ok', last_ok_utc: fresh, detail: 'older container' });
    expect(assessDisasterRecovery(mapComponents({ ...okAll(), offsite: piece('ok', old), google_drive: piece('ok', fresh) }), now, fromOffsite)).toEqual({ ready: true, missing: [] });
    // without the rule the stale entry would give offsite_stale
    expect(assessDisasterRecovery(mapComponents({ ...okAll(), offsite: piece('ok', old) }), now, fromOffsite).missing.map((m) => m.code)).toEqual(['offsite_stale']);
    // the other way round: this container is alive, the key of the older one is a leftover
    expect(offsiteOf({ ...okAll(), offsite: piece('ok', fresh, 'current'), google_drive: piece('ok', old, 'leftover') })).toMatchObject({ detail: 'current' });
    // a tie, no time on either side, or an unreadable one: offsite, as before
    expect(offsiteOf({ ...okAll(), offsite: piece('ok', fresh, 'current'), google_drive: piece('ok', fresh, 'legacy') })).toMatchObject({ detail: 'current' });
    expect(offsiteOf({ ...okAll(), offsite: piece('error', null, 'current'), google_drive: piece('disabled', null, 'legacy') })).toMatchObject({ status: 'error', detail: 'current' });
    expect(offsiteOf({ ...okAll(), offsite: piece('ok', fresh, 'current'), google_drive: piece('ok', 'not a time', 'legacy') })).toMatchObject({ detail: 'current' });
    // a legacy entry with a time against a current one that never had a success (an error or never run): the legacy one is the one that worked
    expect(offsiteOf({ ...okAll(), offsite: piece('never_run', null, 'current'), google_drive: piece('ok', fresh, 'legacy') })).toMatchObject({ status: 'ok', detail: 'legacy' });
    // only one of them, or something that is not an object: unchanged
    expect(offsiteOf({ ...okAll(), offsite: undefined, google_drive: piece('ok', fresh, 'legacy') })).toMatchObject({ detail: 'legacy' });
    expect(offsiteOf({ ...okAll(), offsite: 'x', google_drive: piece('ok', fresh, 'legacy') })).toMatchObject({ detail: 'legacy' });
    expect(offsiteOf({ ...okAll(), offsite: piece('ok', fresh, 'current'), google_drive: 'x' })).toMatchObject({ detail: 'current' });
  });

  it('wygasłe logowanie i pełna kwota to osobne luki', () => {
    const errored = mapComponents({ ...okAll(), offsite: piece('error', fresh, 'Drive token expired or revoked') });
    const auth = assessDisasterRecovery(errored, now, { ...fromOffsite, offsite: { failure_class: 'auth_expired', quota_used_bytes: null, quota_total_bytes: null } });
    expect(auth.missing.map((m) => m.code)).toEqual(['offsite_auth_expired']);
    expect(auth.missing[0]?.message).toMatch(/expired or was revoked/);
    const full = assessDisasterRecovery(errored, now, { ...fromOffsite, offsite: { failure_class: 'quota_exceeded', quota_used_bytes: null, quota_total_bytes: null } });
    expect(full.missing.map((m) => m.code)).toEqual(['offsite_quota']);
    const other = assessDisasterRecovery(errored, now, { ...fromOffsite, offsite: { failure_class: 'network', quota_used_bytes: null, quota_total_bytes: null } });
    expect(other.missing.map((m) => m.code)).toEqual(['offsite_failed']);
    const q = (used: number) => ({ ...fromOffsite, offsite: { failure_class: null, quota_used_bytes: used, quota_total_bytes: 100 } });
    const ok = mapComponents(okAll());
    expect(assessDisasterRecovery(ok, now, q(94)).ready).toBe(true);
    expect(assessDisasterRecovery(ok, now, q(95)).missing.map((m) => m.code)).toEqual(['offsite_quota']);
  });

  it('próba bez wyniku (inconclusive) nie cofa gotowości, a wynik rozstrzygający go nie nadpisuje', () => {
    const drills = [{ started_utc: fresh, finished_utc: fresh, outcome: 'inconclusive', failure_class: 'auth_expired', duration_s: 3, source: 'offsite', password_source: 'shared' }];
    const last = mapRestore({ status: 'ok', time_utc: fresh, outcome: 'ok', source: 'offsite', finished_utc: fresh }, mapDrills(drills));
    expect(last).toMatchObject({ ok: true, outcome: 'ok', source: 'offsite', last_attempt: { outcome: 'inconclusive', failure_class: 'auth_expired' } });
    expect(assessDisasterRecovery(mapComponents(okAll()), now, { restore: last }).ready).toBe(true);
    expect(restoreTestFailed(manifest({ last_restore_test: { status: 'error', outcome: 'inconclusive' } }))).toBe(false);
    expect(restoreTestFailed(manifest({ last_restore_test: { status: 'error', outcome: 'failed' } }))).toBe(true);
    expect(restoreTestFailed(manifest({ last_restore_test: { status: 'error' } }))).toBe(true);
    expect(restoreTestFailed(manifest({ last_restore_test: { status: 'ok' } }))).toBe(false);
    expect(restoreTestFailed(manifest({ last_restore_test: null }))).toBe(false);
  });
});

describe('kody z kodu są w kontrakcie (openapi)', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
  it('kody alertów z kodu = enum HostBackupAlert.code', () => {
    expect(spec.components.schemas.HostBackupAlert.properties.code.enum).toEqual([...HOST_ALERT_CODES]);
  });
  it('każda luka, którą liczy assessDisasterRecovery, jest w enum HostBackupDisasterGap.code', () => {
    const allowed = new Set<string>(spec.components.schemas.HostBackupDisasterGap.properties.code.enum);
    const now = new Date('2026-10-04T12:00:00.000Z');
    const fresh = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
    const old = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const statuses = ['ok', 'error', 'never_run', 'disabled', 'weird'];
    const seen = new Set<string>();
    for (const code of COMPONENT_CODES) {
      for (const status of statuses) {
        for (const at of [fresh, old, null]) {
          for (const ctx of [
            {}, { restore: { source: 'offsite' } }, { restore: { source: 'local' } },
            { offsite: { failure_class: 'auth_expired', quota_used_bytes: null, quota_total_bytes: null } },
            { offsite: { failure_class: 'quota_exceeded', quota_used_bytes: null, quota_total_bytes: null } },
            { offsite: { failure_class: null, quota_used_bytes: 99, quota_total_bytes: 100 }, restore: { source: 'offsite' } },
          ]) {
            const base = Object.fromEntries(COMPONENT_CODES.map((c) => [c, { status: 'ok', last_ok_utc: fresh, detail: null }]));
            const dr = assessDisasterRecovery(mapComponents({ ...base, [code]: { status, last_ok_utc: at, detail: null } }), now, ctx as never);
            for (const m of dr.missing) seen.add(m.code);
          }
        }
      }
    }
    for (const c of seen) expect(allowed.has(c), c).toBe(true);
    for (const c of ['offsite_auth_expired', 'offsite_quota', 'restore_test_not_offsite', 'offsite_stale', 'offsite_unknown']) expect(seen.has(c), c).toBe(true);
  });
});

describe('nowe pola manifestu: mappery nie rzucają na śmieciach', () => {
  it('mapOffsite normalizuje obiekt i odrzuca zły kształt', () => {
    expect(mapOffsite(undefined)).toBeNull();
    expect(mapOffsite('x')).toBeNull();
    expect(mapOffsite([])).toBeNull();
    expect(mapOffsite({ kind: 'rclone', label: '  Google   Drive ', snapshots: 12, last_attempt_utc: T0, last_duration_s: 41.9, quota_used_bytes: 5, quota_total_bytes: 100, quota_trashed_bytes: 1, repo_bytes: 300, failure_class: 'auth_expired', retention: 'error' }))
      .toEqual({ kind: 'rclone', label: 'Google Drive', snapshots: 12, last_attempt_utc: T0, last_duration_s: 41, quota_used_bytes: 5, quota_total_bytes: 100, quota_trashed_bytes: 1, repo_bytes: 300, failure_class: 'auth_expired', retention: 'error' });
    const junk = mapOffsite({
      kind: 'ftp', label: 7, snapshots: -1, last_attempt_utc: '2026-02-31T00:00:00Z', last_duration_s: 'x', quota_used_bytes: 1.5, quota_total_bytes: Number.NaN,
      quota_trashed_bytes: '3', repo_bytes: -4, failure_class: 'Bad Class!', retention: 'maybe',
    });
    expect(junk).toEqual({ kind: null, label: null, snapshots: null, last_attempt_utc: null, last_duration_s: null, quota_used_bytes: null, quota_total_bytes: null, quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: null });
    // the label is clipped and loses paths
    const long = mapOffsite({ label: `Store /share/secret ${'x'.repeat(100)}` });
    expect(long?.label).not.toContain('/share');
    expect(Array.from(long?.label ?? '').length).toBeLessThanOrEqual(60);
  });

  it('mapRuns i mapDrills: najnowsze 14, nieprawidłowe wpisy pomijane', () => {
    expect(mapRuns(undefined)).toEqual([]);
    expect(mapRuns({})).toEqual([]);
    const runs = Array.from({ length: 20 }, (_, i) => ({ kind: 'daily', started_utc: T0, finished_utc: T0, status: i % 2 ? 'partial' : 'ok', offsite: i % 2 ? 'error' : 'ok', n: i }));
    const mapped = mapRuns([null, 'x', { status: 'running' }, ...runs, { status: 'error', kind: 'weekly?', offsite: 'wat', started_utc: 'zzz' }]);
    expect(mapped).toHaveLength(14);
    expect(mapped[mapped.length - 1]).toEqual({ kind: 'unknown', started_utc: null, finished_utc: null, status: 'error', offsite: null });
    expect(mapped[0]).toMatchObject({ status: 'partial', offsite: 'error' }); // the 8th valid entry: the first 7 fell off the 14
    expect(mapDrills('x')).toEqual([]);
    const drills = mapDrills([{ outcome: 'bad' }, 3, { outcome: 'inconclusive', failure_class: 'auth_expired', duration_s: 12.7, started_utc: T0, finished_utc: T0, source: 'offsite', password_source: 'shared', secret: 'x' }]);
    expect(drills).toEqual([{ started_utc: T0, finished_utc: T0, outcome: 'inconclusive', failure_class: 'auth_expired', duration_s: 12, source: 'offsite', password_source: 'shared' }]);
    expect(mapDrills(Array.from({ length: 30 }, () => ({ outcome: 'ok' })))).toHaveLength(14);
  });

  it('mapRestore: pola testu odtworzenia, śmieci stają się null', () => {
    const full = mapRestore({
      status: 'ok', time_utc: T0, message: 'ok', started_utc: T0, finished_utc: T0, duration_s: 840.4, outcome: 'ok', failure_class: null,
      snapshot_id: 'ab'.repeat(32), instance_ref: '0123abcd', source: 'offsite', checks: { password_source: 'shared', pg_tables: 40 },
    });
    expect(full).toEqual({
      at: T0, ok: true, detail: 'ok', outcome: 'ok', failure_class: null, duration_s: 840, snapshot: 'abababab', instance_ref: '0123abcd',
      source: 'offsite', password_source: 'shared', started_utc: T0, finished_utc: T0, last_attempt: null,
    });
    // an own `password_source` wins over the one in `checks`
    expect(mapRestore({ status: 'ok', password_source: 'separate', checks: { password_source: 'shared' } }).password_source).toBe('separate');
    const junk = mapRestore({
      status: 'ok', time_utc: 5, message: 7, outcome: 'nope', failure_class: 'X Y', duration_s: -3, snapshot_id: 'zz', instance_ref: 'tooLongForARef',
      source: 'Has Space', password_source: 'maybe', started_utc: 'x', finished_utc: {}, checks: 'x',
    } as never);
    expect(junk).toEqual({ ...NO_RESTORE, ok: true });
    expect(mapRestore({ status: 'error', outcome: 'inconclusive' }).ok).toBeNull();
    // the instance is never named: only the 8-hex reference passes
    expect(mapRestore({ status: 'ok', instance_ref: 'ns_glucose_alpha' }).instance_ref).toBeNull();
  });
});

describe('stale', () => {
  const now = new Date(T0);
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  it('null generated_at jest stale; granica 26 h i cel ok gaszą stale', () => {
    expect(isHostBackupStale(skeleton() as DiskManifest, now)).toBe(true);
    expect(isHostBackupStale(manifest(), now)).toBe(false);
    expect(isHostBackupStale(manifest({ generated_at: ago(STALE_AFTER_MS) }), now)).toBe(false);
    expect(isHostBackupStale(manifest({ generated_at: ago(STALE_AFTER_MS + 1) }), now)).toBe(true);
    expect(isHostBackupStale(manifest({ backups: [entry({ time_utc: ago(STALE_AFTER_MS + 1) })] }), now)).toBe(true);
    expect(isHostBackupStale(manifest({ backups: [entry({ time_utc: ago(STALE_AFTER_MS) })] }), now)).toBe(false);
    expect(isHostBackupStale(manifest({
      storage: { external_disk: 'ok', offsite: 'not_configured' },
      backups: [entry({ targets: { external_disk: 'ok', offsite: 'missing' } })],
    }), now)).toBe(false);
    expect(isHostBackupStale(manifest({
      backups: [entry({ targets: { external_disk: 'ok', google_drive: 'ok' } })],
    }), now)).toBe(false);
    expect(isHostBackupStale(manifest({
      backups: [entry({ targets: { external_disk: 'error', offsite: 'error' } })],
    }), now)).toBe(true);
    expect(isHostBackupStale(manifest({ backups: [] }), now)).toBe(true);
  });
  it('skraca tekst i wycina ścieżkę', () => {
    expect(clipError(null)).toBeNull();
    expect(clipError('a'.repeat(200))).toHaveLength(200);
    expect(clipPublicText('boom /share/restic/snap')).toBe('boom [path]');
    expect(isIsoUtc('2026-01-15T10:00:00Z')).toBe(true);
    expect(isIsoUtc('2026-01-15T10:00:00+00:00')).toBe(false);
  });
  it('nazwa zlecenia jest allowlistą', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-req-'));
    try {
      expect(safeRequestPath(dir, 'run-now.json')).toBe(join(dir, 'run-now.json'));
      expect(safeRequestPath(dir, 'delete-abcd1234.json')).toBe(join(dir, 'delete-abcd1234.json'));
      expect(() => safeRequestPath(dir, 'delete-../x.json')).toThrow(ProblemError);
      expect(() => safeRequestPath(dir, '../run-now.json')).toThrow(ProblemError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('konfiguracja BACKUP_*', () => {
  it('puste = wyłączone, ustawione ścieżki przechodzą, NUL i zły mail nie', () => {
    expect(loadConfig(baseEnv).hostBackup).toEqual({ manifestPath: null, requestsDir: null, alertEmail: null });
    expect(loadConfig({ ...baseEnv, BACKUP_MANIFEST_PATH: '  ', BACKUP_REQUESTS_DIR: '', BACKUP_ALERT_EMAIL: '  ' }).hostBackup).toEqual({ manifestPath: null, requestsDir: null, alertEmail: null });
    expect(loadConfig({ ...baseEnv, BACKUP_MANIFEST_PATH: '/var/manifest.json', BACKUP_REQUESTS_DIR: '/var/requests', BACKUP_ALERT_EMAIL: 'ops@example.test' }).hostBackup).toEqual({
      manifestPath: '/var/manifest.json', requestsDir: '/var/requests', alertEmail: 'ops@example.test',
    });
    expect(() => loadConfig({ ...baseEnv, BACKUP_MANIFEST_PATH: 'a\u0000b' })).toThrow(/BACKUP_MANIFEST_PATH/);
    expect(() => loadConfig({ ...baseEnv, BACKUP_ALERT_EMAIL: 'not-an-email' })).toThrow(/BACKUP_ALERT_EMAIL/);
    expect(() => loadConfig({ ...baseEnv, BACKUP_ALERT_EMAIL: 'a@example.test, b@example.test' })).toThrow(/BACKUP_ALERT_EMAIL/);
  });
  it('obrazy API i orchestratora mają openapi.yaml (schemat manifestu w runtime)', () => {
    for (const f of ['Dockerfile', 'Dockerfile.orchestrator', 'deploy/staging/Dockerfile']) {
      expect(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'), f).toMatch(/^COPY (--chown=node:node )?openapi\.yaml \.\/openapi\.yaml$/m);
    }
  });
});

describe('mail alarmu nie niesie błędów ani ścieżek', () => {
  it('flagi stale/restore, obce pola payloadu są ignorowane', () => {
    const marker = 'SCRIPT_ERROR_SECRET /share/backups/secret.gpg';
    const r = renderMail({
      template: 'host_backup_alert',
      payload: { locale: 'pl', stale: true, restoreFailed: true, error: marker, path: '/etc/passwd', detail: marker },
    });
    expect(r.subject).toMatch(/kopii zapasowej|kopia zapasowa/i);
    expect(r.text).toMatch(/nieaktualna/);
    expect(r.text).toMatch(/odtworzenia/);
    expect(r.text).not.toContain(marker);
    expect(r.text).not.toContain('/etc/passwd');
    expect(r.text).not.toContain('/share');
    const onlyRestore = renderMail({ template: 'host_backup_alert', payload: { locale: 'pl', stale: false, restoreFailed: true } });
    expect(onlyRestore.text).not.toMatch(/nieaktualna/);
    expect(onlyRestore.text).toMatch(/odtworzenia/);
    expect(onlyRestore.text).not.toMatch(/odtwarzani/);
  });
  it('kody alertów krytycznych: zdania ze stałego słownika PL/EN, obce wartości są ignorowane', () => {
    const marker = 'CODE_SECRET /share/x';
    const payload = (locale: string) => ({ locale, stale: false, restoreFailed: false, codes: ['no_offsite_26h', 'offsite_auth_expired', 'offsite_quota', 'backup_stale', marker, 7, { a: 1 }], error: marker });
    const pl = renderMail({ template: 'host_backup_alert', payload: payload('pl') });
    expect(pl.text).toMatch(/26 godzin/);
    expect(pl.text).toMatch(/wygasło/);
    expect(pl.text).toMatch(/tryb\w* Testing, token wygasa co 7 dni/);
    expect(pl.text).toMatch(/Publish app/);
    expect(pl.text).toMatch(/rclone authorize/);
    expect(pl.text).toMatch(/pełny/);
    const en = renderMail({ template: 'host_backup_alert', payload: payload('en') });
    expect(en.text).toMatch(/26 hours/);
    expect(en.text).toMatch(/expired or was revoked/);
    expect(en.text).toMatch(/every 7 days/);
    expect(en.text).toMatch(/full/);
    for (const body of [pl.text, pl.html, en.text, en.html]) {
      expect(body).not.toContain(marker);
      expect(body).not.toContain('/share');
    }
    // `backup_stale` is covered by the `stale` flag, not by its own sentence
    expect(renderMail({ template: 'host_backup_alert', payload: { locale: 'pl', codes: ['backup_stale'] } }).text).toMatch(/wymaga uwagi/);
    expect(renderMail({ template: 'host_backup_alert', payload: { locale: 'pl', codes: 'not-an-array' } }).text).toMatch(/wymaga uwagi/);
  });
});
