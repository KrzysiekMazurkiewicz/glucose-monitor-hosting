import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, T0, type Harness } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { hostBackupPanelAccepts, STALE_AFTER_MS } from '../../src/backup/host-manifest.js';
import { RUN_COOLDOWN_MS, setHostBackupDeletePauseForTests } from '../../src/backup/host-requests.js';

let h: Harness | undefined;
let tmp: string | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

const sha = 'cd'.repeat(32);
function entry(over: Record<string, unknown> = {}) {
  return {
    id: 'daily-1', sha256: sha, time_utc: T0, kind: 'daily', tags: [], size_bytes: 42,
    targets: { external_disk: 'ok', offsite: 'ok' }, error: null,
    ...over,
  };
}
function manifest(over: Record<string, unknown> = {}) {
  return {
    version: 1, generated_at: T0, storage: { external_disk: 'ok', offsite: 'ok' },
    backups: [entry()], last_run: null, last_restore_test: null, last_request: null, alarms: [], errors: [],
    ...over,
  };
}
const NO_RESTORE = {
  at: null, ok: null, detail: null, outcome: null, failure_class: null, duration_s: null, snapshot: null, instance_ref: null,
  source: null, password_source: null, started_utc: null, finished_utc: null, last_attempt: null,
};
function skeleton() {
  return { version: 1, generated_at: null, storage: null, backups: [], last_run: null, last_restore_test: null, last_request: null, alarms: [], errors: [] };
}

async function boot(env: Record<string, string> = {}, opts: { logStream?: NodeJS.WritableStream } = {}) {
  tmp = mkdtempSync(join(tmpdir(), 'gh-hostbak-'));
  const manifestPath = join(tmp, 'manifest.json');
  const requestsDir = join(tmp, 'requests');
  mkdirSync(requestsDir, { mode: 0o700 });
  writeFileSync(manifestPath, JSON.stringify(manifest()));
  h = await createHarness({
    logStream: opts.logStream,
    env: { BACKUP_MANIFEST_PATH: manifestPath, BACKUP_REQUESTS_DIR: requestsDir, ...env },
  });
  return { manifestPath, requestsDir };
}

async function admin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h!.ctx.db.query(
    `INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`,
    [email, await hashPassword('admin-password-123')],
  )).rows[0].id as string;
  await h!.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h!.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h!.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h!.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login ${res.status}`);
  return { id, email, token: res.json.session.token as string, secret };
}

describe('GET/POST/DELETE /v1/admin/backups', () => {
  it('brak konfiguracji (także tylko jedna zmienna) => 503 backup_not_configured', async () => {
    h = await createHarness();
    const a = await admin();
    for (const call of [
      () => h!.api('GET', '/v1/admin/backups', { token: a.token }),
      () => h!.api('POST', '/v1/admin/backups/run', { token: a.token }),
      () => h!.api('DELETE', '/v1/admin/backups/daily-1', { token: a.token, body: { confirm: true } }),
    ]) {
      const r = await call();
      expect(r.status).toBe(503);
      expect(r.json.code).toBe('backup_not_configured');
      expect(r.headers['content-type']).toContain('application/problem+json');
    }
    await h.close();
    h = await createHarness({ env: { BACKUP_MANIFEST_PATH: '/tmp/no-such-manifest.json' } });
    const b = await admin();
    expect((await h.api('GET', '/v1/admin/backups', { token: b.token })).json.code).toBe('backup_not_configured');
  });

  it('pusty i zły manifest => 502 bez wycieku treści; świeży manifest jest posortowany, unverified nie robi stale, error ucięte', async () => {
    const logs: string[] = [];
    const stream = new Writable({ write(chunk, _enc, cb) { logs.push(String(chunk)); cb(); } });
    const { manifestPath, requestsDir } = await boot({ LOG_LEVEL: 'info' }, { logStream: stream });
    const a = await admin();
    const marker = 'LEAK_MANIFEST_BODY_zz';
    writeFileSync(manifestPath, '');
    const empty = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(empty.status).toBe(502);
    expect(empty.json.code).toBe('backup_manifest_invalid');
    expect(JSON.stringify(empty.json)).not.toContain(tmp!);
    writeFileSync(manifestPath, `{"boom":"${marker}","updated_at":"not-a-date"}`);
    const bad = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(bad.status).toBe(502);
    expect(JSON.stringify(bad.json)).not.toContain(marker);
    expect(logs.join('')).not.toContain(marker);

    const tail = 'TAILMARKER_SECRET';
    const longErr = `${'E'.repeat(200)}${tail}`;
    writeFileSync(manifestPath, JSON.stringify(manifest({
      storage: { external_disk: 'ok', offsite: 'not_configured' },
      backups: [
        entry({ id: 'older', time_utc: '2026-01-14T10:00:00.000Z' }),
        entry({
          id: 'newer', time_utc: '2026-01-15T09:00:00.000Z', error: longErr,
          targets: { external_disk: 'ok', offsite: 'missing' },
        }),
      ],
    })));
    const ok = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(ok.status).toBe(200);
    expect(ok.json.configured).toBe(true);
    expect(ok.json.stale).toBe(false);
    expect(ok.json.updated_at).toBe(T0);
    expect(ok.json.backups.map((b: { id: string }) => b.id)).toEqual(['newer', 'older']);
    expect(ok.json.backups[0].created_at).toBe('2026-01-15T09:00:00.000Z');
    // the off-device copy is not connected (`unverified`): a copy that is on the disk is `ok`, not `partial`
    expect(ok.json.backups[0].status).toBe('ok');
    expect(ok.json.backups[0].error).toBe('E'.repeat(200));
    expect(ok.json.backups[0].error).not.toContain(tail);
    expect(ok.json.backups[0].targets.find((t: { name: string }) => t.name === 'offsite')).toEqual({ name: 'offsite', status: 'unverified', error: null });
    expect(hostBackupPanelAccepts(ok.json)).toBe(true);
    expect(logs.join('')).not.toContain(tail);
    expect(readdirSync(requestsDir)).toEqual([]);

    writeFileSync(manifestPath, JSON.stringify(manifest({ generated_at: new Date(Date.parse(T0) - STALE_AFTER_MS - 1).toISOString() })));
    expect((await h!.api('GET', '/v1/admin/backups', { token: a.token })).json.stale).toBe(true);
    writeFileSync(manifestPath, JSON.stringify(manifest({ generated_at: new Date(Date.parse(T0) - STALE_AFTER_MS).toISOString() })));
    expect((await h!.api('GET', '/v1/admin/backups', { token: a.token })).json.stale).toBe(false);
    writeFileSync(manifestPath, JSON.stringify(manifest({
      backups: [entry({ targets: { external_disk: 'error', offsite: 'error' } })],
    })));
    expect((await h!.api('GET', '/v1/admin/backups', { token: a.token })).json.stale).toBe(true);
  });

  it('podwójne uruchomienie jest idempotentne (0600), limit 5 min, symlink nie jest śledzony', async () => {
    const { manifestPath, requestsDir } = await boot();
    const a = await admin();
    const first = await h!.api('POST', '/v1/admin/backups/run', { token: a.token });
    const second = await h!.api('POST', '/v1/admin/backups/run', { token: a.token });
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.json.requested_at).toBe(first.json.requested_at);
    expect(readdirSync(requestsDir).filter((n) => !n.endsWith('.tmp'))).toEqual(['run-now.json']);
    const file = join(requestsDir, 'run-now.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const bytes = readFileSync(file);
    expect(JSON.parse(bytes.toString()).type).toBe('run_now');
    writeFileSync(file, 'ignored-by-qnap');
    const { utimesSync } = await import('node:fs');
    utimesSync(file, new Date(first.json.requested_at), new Date(first.json.requested_at));
    h!.clock.advance(60_000);
    const again = await h!.api('POST', '/v1/admin/backups/run', { token: a.token });
    expect(again.status).toBe(202);
    expect(again.json.requested_at).toBe(first.json.requested_at);
    expect(readFileSync(file, 'utf8')).toBe('ignored-by-qnap');
    const audits = (await h!.ctx.db.query(`SELECT meta FROM audit_log WHERE action='admin.backup.run_requested'`)).rows;
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain('error');

    rmSync(file);
    const nowIso = h!.clock.now().toISOString();
    writeFileSync(manifestPath, JSON.stringify(manifest({
      last_request: { type: 'run_now', id: null, status: 'ok', message: null, time_utc: nowIso },
      last_run: { kind: 'daily', started_utc: new Date(Date.parse(nowIso) - 60 * 60 * 1000).toISOString(), finished_utc: nowIso, status: 'ok', error: null },
    })));
    const tooSoon = await h!.api('POST', '/v1/admin/backups/run', { token: a.token });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.json.code).toBe('backup_run_too_soon');
    expect(tooSoon.headers['retry-after']).toBe(String(tooSoon.json.retryAfterSeconds));
    h!.clock.advance(RUN_COOLDOWN_MS - 1);
    expect((await h!.api('POST', '/v1/admin/backups/run', { token: a.token })).status).toBe(429);
    h!.clock.advance(1);
    const later = await h!.api('POST', '/v1/admin/backups/run', { token: a.token });
    expect(later.status).toBe(202);
    expect(later.json.requested_at).not.toBe(T0);

    const outside = join(tmp!, 'outside.txt');
    writeFileSync(outside, 'KEEP');
    rmSync(file);
    symlinkSync(outside, file);
    const over = await h!.api('POST', '/v1/admin/backups/run', { token: a.token });
    expect(over.status).toBe(202);
    expect(readFileSync(outside, 'utf8')).toBe('KEEP');
    expect(lstatSync(file).isSymbolicLink()).toBe(false);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    rmSync(file);
    writeFileSync(manifestPath, JSON.stringify(manifest({
      last_run: { kind: 'manual', started_utc: '2026-01-01T00:00:00.000Z', finished_utc: null, status: 'running', error: null },
      last_request: null,
    })));
    expect((await h!.api('POST', '/v1/admin/backups/run', { token: a.token })).json.code).toBe('backup_run_too_soon');
  });

  it('path traversal w id nie tworzy plików; jedyny backup ok = 409; reszta 202', async () => {
    const { manifestPath, requestsDir } = await boot();
    const a = await admin();
    const outside = join(tmp!, 'outside');
    mkdirSync(outside);
    const attacks = ['..', '.', '%2e%2e', 'foo%2F..%2Fetc', 'a/../../etc/passwd', `${'a'.repeat(65)}`, 'has.dot', 'has space', 'ok id'];
    for (const id of attacks) {
      const r = await h!.app.inject({
        method: 'DELETE', url: `/v1/admin/backups/${id}`,
        headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' },
        payload: JSON.stringify({ confirm: true }),
      });
      expect(r.statusCode, id).not.toBe(202);
      if (r.statusCode === 404) {
        const body = JSON.parse(r.body || '{}');
        expect(['backup_not_found', 'not_found']).toContain(body.code);
      }
    }
    expect(readdirSync(requestsDir)).toEqual([]);
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(tmp!).filter((n) => n !== 'manifest.json' && n !== 'requests' && n !== 'outside')).toEqual([]);

    const only = await h!.api('DELETE', '/v1/admin/backups/daily-1', { token: a.token, body: { confirm: true } });
    expect(only.status).toBe(409);
    expect(only.json.code).toBe('last_ok_backup');
    expect(readdirSync(requestsDir)).toEqual([]);
    expect((await h!.api('DELETE', '/v1/admin/backups/missing-1', { token: a.token, body: { confirm: true } })).json.code).toBe('backup_not_found');
    expect((await h!.api('DELETE', '/v1/admin/backups/daily-1', { token: a.token, body: {} })).status).toBe(422);
    expect((await h!.api('DELETE', '/v1/admin/backups/daily-1', { token: a.token, body: { confirm: false } })).status).toBe(422);
    expect((await h!.api('DELETE', '/v1/admin/backups/daily-1', { token: a.token, body: { confirm: true, extra: 1 } })).status).toBe(422);

    writeFileSync(manifestPath, JSON.stringify(manifest({
      backups: [
        entry({ id: 'keep-ok' }),
        entry({ id: 'drop-err', targets: { external_disk: 'error', offsite: 'error' }, error: 'boom-secret-error' }),
        entry({ id: 'also-ok' }),
      ],
    })));
    const dropErr = await h!.api('DELETE', '/v1/admin/backups/drop-err', { token: a.token, body: { confirm: true } });
    expect(dropErr.status).toBe(202);
    const errFile = join(requestsDir, 'delete-drop-err.json');
    expect(statSync(errFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(errFile, 'utf8'))).toMatchObject({ type: 'delete', backup_id: 'drop-err', requested_at: dropErr.json.requested_at });
    const replay = await h!.api('DELETE', '/v1/admin/backups/drop-err', { token: a.token, body: { confirm: true } });
    expect(replay.json.requested_at).toBe(dropErr.json.requested_at);
    const dropOk = await h!.api('DELETE', '/v1/admin/backups/also-ok', { token: a.token, body: { confirm: true } });
    expect(dropOk.status).toBe(202);
    const lastLeft = await h!.api('DELETE', '/v1/admin/backups/keep-ok', { token: a.token, body: { confirm: true } });
    expect(lastLeft.status).toBe(409);
    expect(lastLeft.json.code).toBe('last_ok_backup');
    expect(readdirSync(requestsDir).sort()).toEqual(['delete-also-ok.json', 'delete-drop-err.json']);
    const audits = (await h!.ctx.db.query(`SELECT action, meta FROM audit_log WHERE action='admin.backup.delete_requested'`)).rows;
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain('boom-secret-error');
    expect(JSON.stringify(audits)).not.toContain(tmp!);
  });

  it('dwa równoległe usunięcia dobrych kopii zostawiają jedną', async () => {
    const { manifestPath, requestsDir } = await boot();
    const a = await admin();
    writeFileSync(manifestPath, JSON.stringify(manifest({
      backups: [entry({ id: 'keep-ok' }), entry({ id: 'also-ok' })],
    })));
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setHostBackupDeletePauseForTests(async () => {
      calls++;
      if (calls === 1) await gate;
    });
    try {
      const first = h!.api('DELETE', '/v1/admin/backups/keep-ok', { token: a.token, body: { confirm: true } });
      for (let i = 0; i < 50 && calls < 1; i++) await new Promise((r) => setTimeout(r, 20));
      expect(calls).toBe(1);
      const second = h!.api('DELETE', '/v1/admin/backups/also-ok', { token: a.token, body: { confirm: true } });
      await new Promise((r) => setTimeout(r, 100));
      expect(calls).toBe(1);
      release();
      const [r1, r2] = await Promise.all([first, second]);
      expect([r1.status, r2.status].sort()).toEqual([202, 409]);
      expect(readdirSync(requestsDir).filter((n) => n.endsWith('.json'))).toHaveLength(1);
    } finally {
      release();
      setHostBackupDeletePauseForTests(undefined);
    }
  });

  it('manifest QNAP: nieznane pola nie odrzucają całości, missing przy not_configured to unverified', async () => {
    const { manifestPath } = await boot();
    const a = await admin();
    const marker = 'QNAP_ERROR_BLOB_SECRET';
    writeFileSync(manifestPath, JSON.stringify(skeleton()));
    const bare = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(bare.status).toBe(200);
    expect(bare.json.backups).toEqual([]);
    expect(bare.json.updated_at).toBeNull();
    expect(bare.json.stale).toBe(true);
    expect(bare.json.last_restore_test).toEqual(NO_RESTORE);
    expect(bare.json.offsite).toBeNull();
    expect(bare.json.alerts.map((x: { code: string }) => x.code)).toEqual(['backup_stale']);
    expect(bare.json.components.map((c: { code: string; status: string }) => [c.code, c.status])).toEqual([
      ['postgres', 'unknown'], ['mongo', 'unknown'], ['config', 'unknown'],
      ['local_disk', 'unknown'], ['offsite', 'unknown'], ['restore_test', 'unknown'],
    ]);
    expect(bare.json.disasterRecovery.ready).toBe(false);
    expect(bare.json.disasterRecovery.missing.map((m: { code: string }) => m.code)).toEqual([
      'postgres_unknown', 'mongo_unknown', 'config_unknown', 'offsite_unknown', 'restore_test_unknown',
    ]);
    expect(hostBackupPanelAccepts(bare.json)).toBe(true);

    const slot = (status: string, at: string | null) => ({ status, last_ok_utc: at, detail: null });
    const drillOk = { status: 'ok', time_utc: T0, outcome: 'ok', source: 'offsite', finished_utc: T0 };
    writeFileSync(manifestPath, JSON.stringify(manifest({
      components: {
        postgres: slot('ok', T0), mongo: slot('ok', T0), config: slot('ok', T0),
        local_disk: slot('error', null), offsite: slot('ok', T0), restore_test: slot('ok', T0),
      },
      last_restore_test: drillOk,
    })));
    const ready = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(ready.status).toBe(200);
    expect(ready.json.disasterRecovery).toEqual({ ready: true, missing: [] });
    expect(ready.json.components.find((c: { code: string }) => c.code === 'local_disk').status).toBe('error');
    expect(hostBackupPanelAccepts(ready.json)).toBe(true);

    // the same components, but the last restore test did not read from the off-device copy: not ready
    for (const lrt of [null, { status: 'ok', time_utc: T0 }, { ...drillOk, source: 'local' }]) {
      writeFileSync(manifestPath, JSON.stringify(manifest({
        components: { postgres: slot('ok', T0), mongo: slot('ok', T0), config: slot('ok', T0), local_disk: slot('ok', T0), offsite: slot('ok', T0), restore_test: slot('ok', T0) },
        last_restore_test: lrt,
      })));
      const notOffsite = await h!.api('GET', '/v1/admin/backups', { token: a.token });
      expect(notOffsite.json.disasterRecovery.ready, JSON.stringify(lrt)).toBe(false);
      expect(notOffsite.json.disasterRecovery.missing.map((m: { code: string }) => m.code)).toEqual(['restore_test_not_offsite']);
      expect(hostBackupPanelAccepts(notOffsite.json)).toBe(true);
    }

    const staleRestore = new Date(Date.parse(T0) - 8 * 24 * 60 * 60 * 1000 - 1).toISOString();
    writeFileSync(manifestPath, JSON.stringify(manifest({
      components: {
        postgres: slot('ok', T0), mongo: slot('error', null), config: slot('ok', T0),
        local_disk: slot('ok', T0), offsite: slot('ok', T0), restore_test: slot('ok', staleRestore),
      },
    })));
    const partial = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(partial.status).toBe(200);
    expect(partial.json.disasterRecovery.ready).toBe(false);
    expect(partial.json.disasterRecovery.missing.map((m: { code: string }) => m.code)).toEqual(['mongo_failed', 'restore_test_stale']);
    expect(hostBackupPanelAccepts(partial.json)).toBe(true);

    const oldShape = {
      updated_at: T0, pending_requests: [], last_restore_test: { at: null, ok: null, detail: null },
      backups: [{ id: 'daily-1', created_at: T0, kind: 'daily', size_bytes: 1, sha256: sha, status: 'ok', error: null, targets: [{ name: 'external_disk', status: 'ok', error: null }] }],
    };
    writeFileSync(manifestPath, JSON.stringify(oldShape));
    expect((await h!.api('GET', '/v1/admin/backups', { token: a.token })).status).toBe(502);

    writeFileSync(manifestPath, JSON.stringify({
      ...manifest({ kind: undefined }),
      storage: { google_drive: 'not_configured', external_disk: 'ok', note: marker },
      last_run: { kind: 'daily', started_utc: T0, finished_utc: T0, duration_s: 4, status: 'partial', stage: 'copy', error: `/share/restic/${marker}` },
      last_request: { type: 'delete', id: 'abcd9999', status: 'rejected', message: `/tmp/${marker}`, time_utc: T0 },
      alarms: [{ code: marker }],
      errors: [{ time_utc: T0, stage: 'restic', error: marker }],
      generated_at: T0,
      vendor_field: marker,
      backups: [
        entry({ id: 'abcd1234', kind: 'manual', size_bytes: null, targets: { external_disk: 'ok', google_drive: 'ok' } }),
        entry({ id: 'abcd5678', kind: 'unknown', targets: { external_disk: 'ok', google_drive: 'missing' }, error: null }),
        entry({ id: 'abcd9999', targets: { external_disk: 'error', google_drive: 'error' }, error: `/var/log/${marker}` }),
      ],
      last_restore_test: { status: 'error', time_utc: T0, message: `/var/backup/${marker}`, ignored_field: marker },
    }));
    const r = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(r.status).toBe(200);
    expect(r.json.stale).toBe(false);
    // the file still has the legacy `google_drive` keys (an older container): the response speaks `offsite`
    expect(r.json.storage).toEqual({ offsite: 'not_configured', external_disk: 'ok' });
    expect(r.json.offsite).toMatchObject({ kind: 'rclone', label: 'Google Drive', snapshots: null });
    const byId = Object.fromEntries(r.json.backups.map((b: { id: string }) => [b.id, b]));
    expect(byId.abcd1234.kind).toBe('manual');
    expect(byId.abcd1234.status).toBe('ok');
    expect(byId.abcd1234.size_bytes).toBeNull();
    expect(byId.abcd5678.kind).toBe('unknown');
    expect(byId.abcd5678.status).toBe('ok');
    expect(byId.abcd5678.targets.find((t: { name: string }) => t.name === 'offsite').status).toBe('unverified');
    expect(byId.abcd5678.targets.some((t: { name: string }) => t.name === 'google_drive')).toBe(false);
    expect(byId.abcd9999.status).toBe('error');
    expect(r.json.last_restore_test.ok).toBe(false);
    expect(r.json.last_restore_test.at).toBe(T0);
    expect(r.json.last_restore_test.detail).not.toContain(marker);
    expect(r.json.last_restore_test.detail).not.toContain('/var/backup');
    expect(r.json.last_run.status).toBe('partial');
    expect(r.json.last_run.error).not.toContain('/share');
    expect(r.json.last_request).toMatchObject({ type: 'delete', id: 'abcd9999', status: 'rejected' });
    expect(r.json.last_request.message).not.toContain(marker);
    expect(JSON.stringify(r.json)).not.toContain(marker);
    expect(hostBackupPanelAccepts(r.json)).toBe(true);
    expect((await h!.api('DELETE', '/v1/admin/backups/abcd1234', { token: a.token, body: { confirm: true } })).status).toBe(202);
  });

  it('disk-only copies are ok; "partial" is only a configured off-device copy that is missing or failed', async () => {
    const { manifestPath } = await boot();
    const a = await admin();
    const at = (h: number) => new Date(Date.parse(T0) - h * 60 * 60 * 1000).toISOString();
    const statuses = async (storageOffsite: string, offsiteTarget: string) => {
      writeFileSync(manifestPath, JSON.stringify(manifest({
        storage: { external_disk: 'ok', offsite: storageOffsite },
        backups: [entry({ id: 'abcd0001', time_utc: T0, targets: { external_disk: 'ok', offsite: offsiteTarget } })],
      })));
      const r = await h!.api('GET', '/v1/admin/backups', { token: a.token });
      expect(r.status).toBe(200);
      expect(hostBackupPanelAccepts(r.json)).toBe(true);
      return { status: r.json.backups[0].status as string, offsite: r.json.backups[0].targets.find((t: { name: string }) => t.name === 'offsite').status as string };
    };
    expect(await statuses('not_configured', 'missing')).toEqual({ status: 'ok', offsite: 'unverified' });
    expect(await statuses('ok', 'ok')).toEqual({ status: 'ok', offsite: 'ok' });
    expect(await statuses('ok', 'missing')).toEqual({ status: 'partial', offsite: 'missing' });
    expect(await statuses('error', 'error')).toEqual({ status: 'partial', offsite: 'error' });
    // the disk itself failed and there is nowhere else: still an error
    writeFileSync(manifestPath, JSON.stringify(manifest({
      storage: { external_disk: 'error', offsite: 'not_configured' },
      backups: [entry({ id: 'abcd0002', time_utc: at(1), targets: { external_disk: 'error', offsite: 'missing' } })],
    })));
    const bad = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(bad.json.backups[0].status).toBe('error');
    // a disk-only copy can still be the last good one: it is never deleted when it is the only one
    writeFileSync(manifestPath, JSON.stringify(manifest({
      storage: { external_disk: 'ok', offsite: 'not_configured' },
      backups: [entry({ id: 'abcd0003', time_utc: T0, targets: { external_disk: 'ok', offsite: 'missing' } })],
    })));
    const del = await h!.api('DELETE', '/v1/admin/backups/abcd0003', { token: a.token, body: { confirm: true } });
    expect(del.status).toBe(409);
    expect(del.json.code).toBe('last_ok_backup');
  });

  it('an older container (legacy google_drive keys, no offsite object, no runs[]): the store is named, disk-only copies are ok, no partial-nights alert', async () => {
    const { manifestPath } = await boot();
    const a = await admin();
    const slot = (status: string, at: string | null) => ({ status, last_ok_utc: at, detail: null });
    const diskOnly = (id: string, time_utc: string) => entry({ id, time_utc, targets: { external_disk: 'ok', google_drive: 'missing' } });
    const NULLS = {
      snapshots: null, last_attempt_utc: null, last_duration_s: null, quota_used_bytes: null, quota_total_bytes: null,
      quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: null,
    };
    const oldContainer = (over: Record<string, unknown> = {}) => manifest({
      storage: { external_disk: 'ok', google_drive: 'not_configured' },
      backups: [diskOnly('abcd0002', T0), diskOnly('abcd0001', '2026-01-14T10:00:00.000Z')],
      last_run: { kind: 'daily', started_utc: T0, finished_utc: T0, duration_s: 4, status: 'partial', stage: 'copy', error: null },
      ...over,
    });
    // storage.google_drive
    writeFileSync(manifestPath, JSON.stringify(oldContainer()));
    const viaStorage = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(viaStorage.status).toBe(200);
    expect(hostBackupPanelAccepts(viaStorage.json)).toBe(true);
    expect(viaStorage.json.offsite).toEqual({ kind: 'rclone', label: 'Google Drive', ...NULLS });
    expect(viaStorage.json.backups.map((b: { status: string }) => b.status)).toEqual(['ok', 'ok']);
    expect(viaStorage.json.alerts).toEqual([]);
    // components.google_drive alone names it too
    writeFileSync(manifestPath, JSON.stringify(oldContainer({ storage: { external_disk: 'ok' }, components: { google_drive: slot('disabled', null) } })));
    const viaComponents = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(viaComponents.json.offsite).toEqual({ kind: 'rclone', label: 'Google Drive', ...NULLS });
    expect(viaComponents.json.alerts.map((x: { code: string }) => x.code)).not.toContain('offsite_partial_2n');
    // a real offsite object wins over the legacy key
    writeFileSync(manifestPath, JSON.stringify(oldContainer({ offsite: { kind: 's3', label: 'Test Store' } })));
    const real = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(real.json.offsite).toMatchObject({ kind: 's3', label: 'Test Store' });
    // neither the object nor a legacy key: no store to name
    writeFileSync(manifestPath, JSON.stringify(manifest({ storage: { external_disk: 'ok', offsite: 'not_configured' } })));
    const none = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(none.json.offsite).toBeNull();
  });

  it('nights with the off-device copy switched off are not "partial" nights: no offsite_partial_2n alert', async () => {
    const { manifestPath } = await boot();
    const a = await admin();
    const ago = (h: number) => new Date(Date.parse(T0) - h * 60 * 60 * 1000).toISOString();
    const night = (h: number, status: string, offsite: string) => ({ kind: 'daily', started_utc: ago(h), finished_utc: ago(h), status, offsite });
    const codes = async (runs: unknown) => {
      writeFileSync(manifestPath, JSON.stringify(manifest({ storage: { external_disk: 'ok', offsite: 'not_configured' }, runs })));
      const r = await h!.api('GET', '/v1/admin/backups', { token: a.token });
      expect(r.status).toBe(200);
      return r.json.alerts.map((x: { code: string }) => x.code) as string[];
    };
    expect(await codes([night(48, 'ok', 'disabled'), night(24, 'ok', 'disabled')])).toEqual([]);
    // even when an older container wrote them as partial
    expect(await codes([night(48, 'partial', 'disabled'), night(24, 'partial', 'disabled')])).toEqual([]);
    expect(await codes(undefined)).toEqual([]);
    // two failed nights with the copy connected still alert
    expect(await codes([night(48, 'partial', 'error'), night(24, 'partial', 'error')])).toEqual(['offsite_partial_2n']);
  });

  it('offsite, last_restore_test z drilla i alerts[] w odpowiedzi; śmieci w nowych polach nie dają 502 ani wycieku', async () => {
    const { manifestPath } = await boot();
    const a = await admin();
    const marker = 'OFFSITE_FIELD_SECRET';
    const ago = (h: number) => new Date(Date.parse(T0) - h * 60 * 60 * 1000).toISOString();
    const slot = (status: string, at: string | null, detail: string | null = null) => ({ status, last_ok_utc: at, detail });
    const partial = (h: number) => ({ kind: 'daily', started_utc: ago(h), finished_utc: ago(h), status: 'partial', offsite: 'error' });
    writeFileSync(manifestPath, JSON.stringify(manifest({
      components: {
        postgres: slot('ok', T0), mongo: slot('ok', T0), config: slot('ok', T0), local_disk: slot('ok', T0),
        offsite: slot('error', ago(30), 'Drive token expired or revoked; renew it'), restore_test: slot('ok', T0),
      },
      offsite: {
        kind: 'rclone', label: 'Google Drive', snapshots: 9, last_attempt_utc: T0, last_duration_s: 12, quota_used_bytes: 96, quota_total_bytes: 100,
        quota_trashed_bytes: 4, repo_bytes: 300, failure_class: 'auth_expired', retention: 'ok', secret: marker,
      },
      runs: [partial(48), partial(24)],
      drills: [{ started_utc: ago(3), finished_utc: ago(3), outcome: 'inconclusive', failure_class: 'auth_expired', duration_s: 2, source: 'offsite', password_source: 'shared' }],
      last_restore_test: {
        status: 'ok', time_utc: T0, message: 'ok', started_utc: ago(1), finished_utc: T0, duration_s: 840, outcome: 'ok', source: 'offsite',
        snapshot_id: 'abcd1234ef', instance_ref: '0123abcd', checks: { password_source: 'shared', pg_tables: 40 },
      },
    })));
    const r = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(r.status).toBe(200);
    expect(hostBackupPanelAccepts(r.json)).toBe(true);
    expect(r.json.offsite).toEqual({
      kind: 'rclone', label: 'Google Drive', snapshots: 9, last_attempt_utc: T0, last_duration_s: 12, quota_used_bytes: 96, quota_total_bytes: 100,
      quota_trashed_bytes: 4, repo_bytes: 300, failure_class: 'auth_expired', retention: 'ok',
    });
    expect(r.json.last_restore_test).toEqual({
      at: T0, ok: true, detail: 'ok', outcome: 'ok', failure_class: null, duration_s: 840, snapshot: 'abcd1234', instance_ref: '0123abcd',
      source: 'offsite', password_source: 'shared', started_utc: ago(1), finished_utc: T0,
      last_attempt: { finished_utc: ago(3), outcome: 'inconclusive', failure_class: 'auth_expired' },
    });
    expect(r.json.disasterRecovery.missing.map((m: { code: string }) => m.code)).toEqual(['offsite_auth_expired']);
    expect(r.json.alerts.map((x: { code: string; severity: string }) => [x.code, x.severity])).toEqual([
      ['no_offsite_26h', 'critical'], ['offsite_auth_expired', 'critical'], ['offsite_quota', 'critical'], ['offsite_partial_2n', 'warning'],
    ]);
    expect(r.json.alerts[0]).toMatchObject({ title_key: 'host_backup.alert.no_offsite_26h', href: '/admin/backups', params: { hours: 30 } });
    expect(r.json.alerts[1]).toMatchObject({ title_key: 'host_backup.alert.offsite_auth_expired', params: {} });
    expect(r.json.alerts[2].params).toEqual({ pct: 96, used_bytes: 96, total_bytes: 100 });
    expect(r.json.alerts[3].params).toEqual({ nights: 2 });
    expect(JSON.stringify(r.json)).not.toContain(marker);
    // runs[] and drills[] are only inputs: they are not exposed
    expect(r.json.runs).toBeUndefined();
    expect(r.json.drills).toBeUndefined();

    // garbage in every new field: still 200, the fields are null or dropped, no 502
    writeFileSync(manifestPath, JSON.stringify(manifest({
      offsite: 'nonsense', runs: { a: 1 }, drills: 5,
      last_restore_test: { status: 'ok', time_utc: T0, outcome: 7, failure_class: { x: 1 }, checks: 'x', source: [], instance_ref: marker, snapshot_id: marker },
      components: { restore_test: slot('ok', T0) },
    })));
    const junk = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(junk.status).toBe(200);
    expect(hostBackupPanelAccepts(junk.json)).toBe(true);
    expect(junk.json.offsite).toBeNull();
    expect(junk.json.last_restore_test).toEqual({ ...NO_RESTORE, at: T0, ok: true });
    expect(JSON.stringify(junk.json)).not.toContain(marker);
    expect(junk.json.alerts).toEqual([]);
  });

  it('brak sesji 401, klient 403, cookie bez CSRF 403 csrf_invalid', async () => {
    await boot();
    expect((await h!.api('GET', '/v1/admin/backups')).status).toBe(401);
    expect((await h!.api('POST', '/v1/admin/backups/run')).status).toBe(401);
    expect((await h!.api('DELETE', '/v1/admin/backups/daily-1', { body: { confirm: true } })).status).toBe(401);
    const u = await h!.signup();
    expect((await h!.api('GET', '/v1/admin/backups', { token: u.token })).json.code).toBe('admin_2fa_required');
    expect((await h!.api('POST', '/v1/admin/backups/run', { token: u.token })).json.code).toBe('admin_2fa_required');
    expect((await h!.api('DELETE', '/v1/admin/backups/daily-1', { token: u.token, body: { confirm: true } })).json.code).toBe('admin_2fa_required');

    const secret = generateTotpSecret();
    const email = `cookie-admin-${randomUUID().slice(0, 6)}@example.test`;
    const id = (await h!.ctx.db.query(
      `INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`,
      [email, await hashPassword('admin-password-123')],
    )).rows[0].id as string;
    await h!.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h!.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
    const jar = new Map<string, string>();
    const call = async (method: string, url: string, o: { body?: unknown; csrf?: string } = {}) => {
      const headers: Record<string, string> = {};
      if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      if (o.csrf) headers['x-csrf-token'] = o.csrf;
      if (o.body !== undefined) headers['content-type'] = 'application/json';
      const res = await h!.app.inject({ method: method as 'POST', url, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
      const sc = ([] as string[]).concat((res.headers['set-cookie'] as string | string[] | undefined) ?? []);
      for (const c of sc) {
        const [pair] = c.split(';');
        const i = pair!.indexOf('=');
        const name = pair!.slice(0, i);
        if (/Max-Age=0\b/.test(c)) jar.delete(name); else jar.set(name, pair!.slice(i + 1));
      }
      return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
    };
    expect((await call('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h!.clock.now()) } })).status).toBe(200);
    const csrf = (await call('GET', '/v1/auth/csrf')).json.csrfToken as string;
    expect((await call('GET', '/v1/admin/backups')).status).toBe(200);
    expect((await call('POST', '/v1/admin/backups/run')).json.code).toBe('csrf_invalid');
    expect((await call('DELETE', '/v1/admin/backups/daily-1', { body: { confirm: true } })).json.code).toBe('csrf_invalid');
    expect((await call('POST', '/v1/admin/backups/run', { csrf })).status).toBe(202);
    const customer = await h!.signup();
    const cLogin = await h!.app.inject({
      method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ email: customer.email, password: 'correct horse battery' }),
    });
    const cCookie = ([] as string[]).concat(cLogin.headers['set-cookie'] as string | string[]).find((c) => c.startsWith('gh_session='))!.split(';')[0];
    const csrfRes = await h!.app.inject({ method: 'GET', url: '/v1/auth/csrf' });
    const cTok = JSON.parse(csrfRes.body).csrfToken as string;
    const cCsrf = ([] as string[]).concat(csrfRes.headers['set-cookie'] as string | string[]).find((c) => c.startsWith('gh_csrf='))!.split(';')[0];
    const asCustomer = await h!.app.inject({
      method: 'POST', url: '/v1/admin/backups/run',
      headers: { cookie: `${cCookie}; ${cCsrf}`, 'x-csrf-token': cTok },
    });
    expect(asCustomer.statusCode).toBe(403);
    expect(JSON.parse(asCustomer.body).code).toBe('admin_2fa_required');
  });
});
