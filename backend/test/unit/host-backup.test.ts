import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { ProblemError } from '../../src/services/errors.js';
import {
  STALE_AFTER_MS,
  clipError,
  googleDriveNotConfigured,
  hostBackupManifestAccepts,
  hostBackupPanelAccepts,
  isHostBackupStale,
  isIsoUtc,
  publicStorage,
  readHostManifest,
  toPublicBackup,
  type HostBackup,
  type HostBackupManifest,
} from '../../src/backup/host-manifest.js';
import { safeRequestPath } from '../../src/backup/host-requests.js';

const T0 = '2026-01-15T10:00:00.000Z';
const sha = 'ab'.repeat(32);
const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() };

function backup(over: Record<string, unknown> = {}) {
  return {
    id: 'daily-1', created_at: T0, kind: 'daily', size_bytes: 10, sha256: sha, status: 'ok', error: null,
    targets: [
      { name: 'external_disk', status: 'ok', error: null },
      { name: 'google_drive', status: 'ok', error: null },
    ],
    ...over,
  };
}
function manifest(over: Record<string, unknown> = {}): HostBackupManifest {
  return {
    updated_at: T0,
    last_restore_test: { at: null, ok: null, detail: null },
    backups: [backup()],
    pending_requests: [],
    ...over,
  } as HostBackupManifest;
}

describe('host backup manifest schema (Ajv ← openapi)', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
  it('dokumentuje trasy, kody i status unverified', () => {
    expect(spec.paths['/v1/admin/backups'].get).toBeDefined();
    expect(spec.paths['/v1/admin/backups/run'].post.parameters).toBeDefined();
    expect(JSON.stringify(spec.paths['/v1/admin/backups/run'].post.parameters)).toContain('CsrfToken');
    expect(JSON.stringify(spec.paths['/v1/admin/backups/{id}'].delete.parameters)).toContain('CsrfToken');
    expect(spec.components.schemas.HostBackupTarget.properties.status.enum).toEqual(['ok', 'error', 'missing', 'unverified']);
    const desc = spec.components.schemas.Problem.properties.code.description as string;
    for (const c of ['backup_not_configured', 'backup_manifest_invalid', 'backup_not_found', 'last_ok_backup', 'backup_run_too_soon']) expect(desc).toContain(c);
  });
  it('przyjmuje poprawny manifest, unverified i odrzuca śmieci bez zwracania treści', () => {
    expect(hostBackupManifestAccepts(manifest())).toBe(true);
    expect(hostBackupManifestAccepts(manifest({
      backups: [backup({ targets: [{ name: 'external_disk', status: 'ok', error: null }, { name: 'google_drive', status: 'unverified', error: null }] })],
    }))).toBe(true);
    const marker = 'SUPER_SECRET_MANIFEST_MARKER';
    expect(hostBackupManifestAccepts({
      ...manifest(),
      storage: { google_drive: 'not_configured', external_disk: 'ok', note: marker },
      last_run: { step: marker },
      last_request: null,
      alarms: [marker],
      errors: [{ text: marker }],
      generated_at: 'yesterday',
      qnap_extra: marker,
      backups: [backup({ status: 'partial', targets: [{ name: 'google_drive', status: 'missing', error: marker }, { name: 'external_disk', status: 'ok', error: null }] })],
    })).toBe(true);
    expect(hostBackupManifestAccepts(manifest({ backups: Array.from({ length: 60 }, (_, i) => backup({ id: `b${i}` })) }))).toBe(true);
    expect(hostBackupManifestAccepts(manifest({ backups: Array.from({ length: 61 }, (_, i) => backup({ id: `b${i}` })) }))).toBe(false);
    for (const bad of [
      null, [], {},
      manifest({ updated_at: '2026-01-15T10:00:00+00:00' }),
      manifest({ backups: [backup({ id: '../etc/passwd' })] }),
      manifest({ backups: [backup({ sha256: 'abc' })] }),
      manifest({ backups: [backup({ size_bytes: -1 })] }),
      manifest({ backups: [backup({ size_bytes: 1.5 })] }),
      manifest({ backups: [backup({ kind: 'yearly' })] }),
      manifest({ backups: [backup({ targets: [{ name: 's3', status: 'ok', error: null }] })] }),
      manifest({ backups: [backup({ targets: [{ name: 'google_drive', status: 'nope', error: null }] })] }),
      manifest({ updated_at: '2026-02-31T00:00:00.000Z' }),
    ]) expect(hostBackupManifestAccepts(bad), JSON.stringify(bad)?.slice(0, 80)).toBe(false);
    const panel = {
      configured: true, updated_at: T0, stale: false,
      last_restore_test: { at: null, ok: null, detail: null },
      backups: [backup({ targets: [{ name: 'google_drive', status: 'unverified', error: null }] })],
      pending_requests: [{ type: 'run_now', backup_id: null, requested_at: T0 }],
    };
    expect(hostBackupPanelAccepts(panel)).toBe(true);
    expect(hostBackupPanelAccepts({ ...panel, configured: false })).toBe(false);
  });
  it('pusty i zły plik manifestu daje 502 bez treści', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-manifest-'));
    try {
      const marker = 'LEAK_MANIFEST_BODY_zz';
      const empty = join(dir, 'empty.json');
      writeFileSync(empty, '');
      await expect(readHostManifest(empty)).rejects.toMatchObject({ status: 502, code: 'backup_manifest_invalid' });
      const bad = join(dir, 'bad.json');
      writeFileSync(bad, `{"nope":"${marker}"}`);
      const err = await readHostManifest(bad).then(() => { throw new Error('expected'); }, (e) => e as ProblemError);
      expect(err).toBeInstanceOf(ProblemError);
      expect(JSON.stringify(err)).not.toContain(marker);
      expect(err.detail).not.toContain(dir);
      await expect(readHostManifest(join(dir, 'missing.json'))).rejects.toMatchObject({ code: 'backup_manifest_invalid' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('stale liczy tylko cele ok; unverified nie jest sukcesem', () => {
  const now = new Date(T0);
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  it('granica 26 h i jeden cel ok gaszą stale; unverified i error nie', () => {
    expect(isHostBackupStale(manifest(), now)).toBe(false);
    expect(isHostBackupStale(manifest({ updated_at: ago(STALE_AFTER_MS) }), now)).toBe(false);
    expect(isHostBackupStale(manifest({ updated_at: ago(STALE_AFTER_MS + 1) }), now)).toBe(true);
    const oldBackup = manifest({
      backups: [backup({ created_at: ago(STALE_AFTER_MS + 1) })],
    });
    expect(isHostBackupStale(oldBackup, now)).toBe(true);
    expect(isHostBackupStale(manifest({
      backups: [backup({ created_at: ago(STALE_AFTER_MS) })],
    }), now)).toBe(false);
    expect(isHostBackupStale(manifest({
      backups: [backup({
        targets: [
          { name: 'external_disk', status: 'ok', error: null },
          { name: 'google_drive', status: 'unverified', error: null },
        ],
      })],
    }), now)).toBe(false);
    expect(isHostBackupStale(manifest({
      backups: [backup({
        targets: [
          { name: 'external_disk', status: 'error', error: 'disk' },
          { name: 'google_drive', status: 'unverified', error: null },
        ],
      })],
    }), now)).toBe(true);
    expect(isHostBackupStale(manifest({ backups: [] }), now)).toBe(true);
    expect(isHostBackupStale(manifest({
      backups: [backup({
        status: 'partial',
        targets: [
          { name: 'external_disk', status: 'ok', error: null },
          { name: 'google_drive', status: 'missing', error: null },
        ],
      })],
    }), now)).toBe(false);
  });
  it('skraca error do 200 znaków (punktów kodu) i nie rozcina emoji', () => {
    expect(clipError(null)).toBeNull();
    expect(clipError('a'.repeat(200))).toHaveLength(200);
    const tail = 'TAILMARKER';
    expect(clipError('a'.repeat(200) + tail)).toBe('a'.repeat(200));
    const emoji = `${'a'.repeat(199)}🙂${tail}`;
    expect(clipError(emoji)).toBe(`${'a'.repeat(199)}🙂`);
    expect(isIsoUtc('2026-01-15T10:00:00Z')).toBe(true);
    expect(isIsoUtc('2026-01-15T10:00:00+00:00')).toBe(false);
    const marker = 'DRIVE_NOT_AN_ERROR_SECRET';
    const raw = backup({
      status: 'partial',
      targets: [
        { name: 'external_disk', status: 'ok', error: null },
        { name: 'google_drive', status: 'missing', error: marker },
      ],
    }) as HostBackup;
    const shown = toPublicBackup(raw, true);
    expect(shown.targets.find((t) => t.name === 'google_drive')).toEqual({ name: 'google_drive', status: 'unverified', error: null });
    expect(JSON.stringify(shown)).not.toContain(marker);
    expect(toPublicBackup(raw, false).targets.find((t) => t.name === 'google_drive')?.status).toBe('missing');
    expect(googleDriveNotConfigured({ storage: { google_drive: 'not_configured' } })).toBe(true);
    expect(googleDriveNotConfigured({ storage: { google_drive: 'ok' } })).toBe(false);
    expect(publicStorage({ storage: { google_drive: 'not_configured', note: marker } })).toEqual({ google_drive: 'not_configured' });
    expect(publicStorage({ storage: { google_drive: marker } })).toBeUndefined();
  });
  it('nazwa zlecenia jest allowlistą', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-req-'));
    try {
      expect(safeRequestPath(dir, 'run-now.json')).toBe(join(dir, 'run-now.json'));
      expect(safeRequestPath(dir, 'delete-daily-1.json')).toBe(join(dir, 'delete-daily-1.json'));
      expect(() => safeRequestPath(dir, 'delete-../x.json')).toThrow(ProblemError);
      expect(() => safeRequestPath(dir, '../run-now.json')).toThrow(ProblemError);
      expect(() => safeRequestPath(dir, 'run-now.json/../../x')).toThrow(ProblemError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('konfiguracja BACKUP_*', () => {
  it('puste = wyłączone, ustawione ścieżki przechodzą, NUL nie', () => {
    expect(loadConfig(baseEnv).hostBackup).toEqual({ manifestPath: null, requestsDir: null, alertEmail: null });
    expect(loadConfig({ ...baseEnv, BACKUP_MANIFEST_PATH: '  ', BACKUP_REQUESTS_DIR: '', BACKUP_ALERT_EMAIL: '  ' }).hostBackup).toEqual({ manifestPath: null, requestsDir: null, alertEmail: null });
    expect(loadConfig({ ...baseEnv, BACKUP_MANIFEST_PATH: '/var/manifest.json', BACKUP_REQUESTS_DIR: '/var/requests', BACKUP_ALERT_EMAIL: 'ops@example.test' }).hostBackup).toEqual({
      manifestPath: '/var/manifest.json', requestsDir: '/var/requests', alertEmail: 'ops@example.test',
    });
    expect(() => loadConfig({ ...baseEnv, BACKUP_MANIFEST_PATH: 'a\u0000b' })).toThrow(/BACKUP_MANIFEST_PATH/);
    expect(() => loadConfig({ ...baseEnv, BACKUP_ALERT_EMAIL: 'not-an-email' })).toThrow(/BACKUP_ALERT_EMAIL/);
    expect(() => loadConfig({ ...baseEnv, BACKUP_ALERT_EMAIL: 'a@example.test, b@example.test' })).toThrow(/BACKUP_ALERT_EMAIL/);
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
    const en = renderMail({ template: 'host_backup_alert', payload: { locale: 'en', stale: true, restoreFailed: false } });
    expect(en.subject).toMatch(/host backup/i);
    expect(en.text).not.toContain(marker);
  });
});
