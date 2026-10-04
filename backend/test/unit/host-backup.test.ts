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
  mapBackup,
  mapComponents,
  mapLastRequest,
  mapRestore,
  readHostManifest,
  type DiskManifest,
} from '../../src/backup/host-manifest.js';
import { safeRequestPath } from '../../src/backup/host-requests.js';

const T0 = '2026-01-15T10:00:00.000Z';
const sha = 'ab'.repeat(32);
const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() };

function entry(over: Record<string, unknown> = {}) {
  return {
    id: 'abcd1234', sha256: sha, time_utc: T0, kind: 'daily', tags: ['nightly'], size_bytes: 10,
    targets: { external_disk: 'ok', google_drive: 'ok' }, error: null,
    ...over,
  };
}
function manifest(over: Record<string, unknown> = {}): DiskManifest {
  return {
    version: 1, generated_at: T0, storage: { external_disk: 'ok', google_drive: 'ok' },
    backups: [entry()], last_run: null, last_restore_test: null, last_request: null, alarms: [], errors: [],
    ...over,
  } as DiskManifest;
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
      storage: { external_disk: 'ok', google_drive: 'not_configured', note: marker },
      backups: [entry({
        kind: 'manual', size_bytes: null, error: null,
        targets: { external_disk: 'ok', google_drive: 'missing' },
      })],
      last_restore_test: null,
    }))).toBe(true);
    expect(hostBackupManifestAccepts(manifest({
      backups: [entry({ kind: 'unknown', targets: { external_disk: 'ok', google_drive: 'error' }, error: 'boom' })],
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
      manifest({ backups: [entry({ targets: { google_drive: 'nope' } })] }),
      manifest({ generated_at: '2026-02-31T00:00:00.000Z' }),
    ]) expect(hostBackupManifestAccepts(bad), JSON.stringify(bad)?.slice(0, 80)).toBe(false);
  });
  it('mapuje plik na kształt panelu', () => {
    const driveOk = mapBackup(entry() as never, false);
    expect(driveOk).toMatchObject({ created_at: T0, status: 'ok', kind: 'daily' });
    expect(driveOk.targets.map((t) => t.status)).toEqual(['ok', 'ok']);
    const missing = mapBackup(entry({ size_bytes: null, targets: { external_disk: 'ok', google_drive: 'missing' } }) as never, true);
    expect(missing.status).toBe('partial');
    expect(missing.size_bytes).toBeNull();
    expect(missing.targets.find((t) => t.name === 'google_drive')).toEqual({ name: 'google_drive', status: 'unverified', error: null });
    const broken = mapBackup(entry({ targets: { external_disk: 'error', google_drive: 'error' }, error: 'x /share/secret.gpg' }) as never, false);
    expect(broken.status).toBe('error');
    expect(broken.error).toBe('x [path]');
    expect(mapBackup(entry({ kind: 'manual' }) as never, false).kind).toBe('manual');
    expect(mapBackup(entry({ kind: 'unknown' }) as never, false).kind).toBe('unknown');
    expect(mapRestore(null)).toEqual({ at: null, ok: null, detail: null });
    expect(mapRestore({ status: 'error', time_utc: T0, message: 'fail /var/backup' })).toEqual({ at: T0, ok: false, detail: 'fail [path]' });
    expect(mapLastRequest({ type: 'run_now', id: 'abcd1234', status: 'rejected', time_utc: T0, message: 'no /tmp/x' })).toMatchObject({
      type: 'run_now', id: 'abcd1234', status: 'rejected', message: 'no [path]',
    });
    const components = mapComponents(undefined);
    const disasterRecovery = assessDisasterRecovery(components, new Date(T0));
    const panel = {
      configured: true, updated_at: null, stale: true,
      last_restore_test: { at: null, ok: null, detail: null },
      backups: [], pending_requests: [], last_run: null, last_request: null, storage: null,
      components, disasterRecovery,
    };
    expect(hostBackupPanelAccepts(panel)).toBe(true);
    expect(spec.components.schemas.HostBackupPanel.required).toEqual(expect.arrayContaining(['components', 'disasterRecovery']));
    expect(spec.components.schemas.HostBackupPanel.properties.components.minItems).toBe(6);
    expect(hostBackupPanelAccepts({ ...panel, configured: false })).toBe(false);
    const { components: _c, disasterRecovery: _d, ...without } = panel;
    expect(hostBackupPanelAccepts(without)).toBe(false);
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
    google_drive: piece('ok', fresh),
    restore_test: piece('ok', fresh),
  });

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
    expect(hostBackupPanelAccepts({
      configured: true, updated_at: T0, stale: false,
      last_restore_test: { at: null, ok: null, detail: null },
      backups: [], pending_requests: [], last_run: null, last_request: null, storage: null,
      components, disasterRecovery: dr,
    })).toBe(true);
  });

  it('częściowa awaria: mongo error, reszta świeża', () => {
    const components = mapComponents({ ...okAll(), mongo: piece('error', null, 'brak baz /secret/ns') });
    expect(components.find((c) => c.code === 'mongo')?.detail).toBe('brak baz [path]');
    const dr = assessDisasterRecovery(components, now);
    expect(dr.ready).toBe(false);
    expect(dr.missing).toEqual([{ code: 'mongo_failed', message: 'The latest backup did not include Mongo databases.' }]);
  });

  it('wszystko ok i świeże, błąd dysku lokalnego nie blokuje ready', () => {
    const dr = assessDisasterRecovery(mapComponents({ ...okAll(), local_disk: piece('error', null, 'dysk') }), now);
    expect(dr).toEqual({ ready: true, missing: [] });
    const edge = assessDisasterRecovery(mapComponents({
      ...okAll(),
      google_drive: piece('ok', new Date(now.getTime() - STALE_AFTER_MS).toISOString()),
      restore_test: piece('ok', new Date(now.getTime() - RESTORE_TEST_MAX_AGE_MS).toISOString()),
    }), now);
    expect(edge.ready).toBe(true);
  });

  it('przeterminowany restore_test', () => {
    const stale = new Date(now.getTime() - RESTORE_TEST_MAX_AGE_MS - 1).toISOString();
    const dr = assessDisasterRecovery(mapComponents({ ...okAll(), restore_test: piece('ok', stale, 'test') }), now);
    expect(dr.ready).toBe(false);
    expect(dr.missing).toEqual([{ code: 'restore_test_stale', message: 'The restore test is older than 8 days.' }]);
  });

  it('brak rclone.conf i kopia zewnętrzna starsza niż 26 h', () => {
    const disabled = assessDisasterRecovery(mapComponents({
      ...okAll(),
      google_drive: piece('disabled', null, 'brak rclone.conf'),
      restore_test: piece('never_run', null),
    }), now);
    expect(disabled.ready).toBe(false);
    expect(disabled.missing.map((m) => m.code)).toEqual(['offsite_not_configured', 'restore_test_never_run']);
    expect(disabled.missing[0]?.message).toBe('Offsite copy is not configured (no rclone.conf).');
    const staleDrive = new Date(now.getTime() - STALE_AFTER_MS - 1).toISOString();
    const stale = assessDisasterRecovery(mapComponents({ ...okAll(), google_drive: piece('ok', staleDrive) }), now);
    expect(stale.missing.map((m) => m.code)).toEqual(['offsite_stale']);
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
      storage: { external_disk: 'ok', google_drive: 'not_configured' },
      backups: [entry({ targets: { external_disk: 'ok', google_drive: 'missing' } })],
    }), now)).toBe(false);
    expect(isHostBackupStale(manifest({
      backups: [entry({ targets: { external_disk: 'error', google_drive: 'error' } })],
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
    expect(r.text).toMatch(/odtwarzania/);
    expect(r.text).not.toContain(marker);
    expect(r.text).not.toContain('/etc/passwd');
    expect(r.text).not.toContain('/share');
    const onlyRestore = renderMail({ template: 'host_backup_alert', payload: { locale: 'pl', stale: false, restoreFailed: true } });
    expect(onlyRestore.text).not.toMatch(/nieaktualna/);
    expect(onlyRestore.text).toMatch(/odtwarzania/);
  });
});
