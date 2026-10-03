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
import { RUN_COOLDOWN_MS } from '../../src/backup/host-requests.js';

let h: Harness | undefined;
let tmp: string | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

const sha = 'cd'.repeat(32);
function backup(over: Record<string, unknown> = {}) {
  return {
    id: 'daily-1', created_at: T0, kind: 'daily', size_bytes: 42, sha256: sha, status: 'ok', error: null,
    targets: [
      { name: 'external_disk', status: 'ok', error: null },
      { name: 'google_drive', status: 'ok', error: null },
    ],
    ...over,
  };
}
function manifest(over: Record<string, unknown> = {}) {
  return { updated_at: T0, last_restore_test: { at: null, ok: null, detail: null }, backups: [backup()], pending_requests: [], ...over };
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
      backups: [
        backup({ id: 'older', created_at: '2026-01-14T10:00:00.000Z' }),
        backup({
          id: 'newer', created_at: '2026-01-15T09:00:00.000Z', error: longErr,
          targets: [
            { name: 'external_disk', status: 'ok', error: null },
            { name: 'google_drive', status: 'unverified', error: longErr },
          ],
        }),
      ],
    })));
    const ok = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(ok.status).toBe(200);
    expect(ok.json.configured).toBe(true);
    expect(ok.json.stale).toBe(false);
    expect(ok.json.backups.map((b: { id: string }) => b.id)).toEqual(['newer', 'older']);
    expect(ok.json.backups[0].error).toBe('E'.repeat(200));
    expect(ok.json.backups[0].error).not.toContain(tail);
    expect(ok.json.backups[0].targets.find((t: { name: string }) => t.name === 'google_drive').status).toBe('unverified');
    expect(ok.json.backups[0].targets.find((t: { name: string }) => t.name === 'google_drive').error).toBe('E'.repeat(200));
    expect(hostBackupPanelAccepts(ok.json)).toBe(true);
    expect(logs.join('')).not.toContain(tail);
    expect(readdirSync(requestsDir)).toEqual([]);

    writeFileSync(manifestPath, JSON.stringify(manifest({ updated_at: new Date(Date.parse(T0) - STALE_AFTER_MS - 1).toISOString() })));
    expect((await h!.api('GET', '/v1/admin/backups', { token: a.token })).json.stale).toBe(true);
    writeFileSync(manifestPath, JSON.stringify(manifest({ updated_at: new Date(Date.parse(T0) - STALE_AFTER_MS).toISOString() })));
    expect((await h!.api('GET', '/v1/admin/backups', { token: a.token })).json.stale).toBe(false);
    writeFileSync(manifestPath, JSON.stringify(manifest({
      backups: [backup({
        targets: [
          { name: 'external_disk', status: 'error', error: 'x' },
          { name: 'google_drive', status: 'unverified', error: null },
        ],
      })],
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
    expect(JSON.parse(bytes.toString())).toMatchObject({ type: 'run_now', backup_id: null, requested_at: first.json.requested_at });
    h!.clock.advance(60_000);
    const again = await h!.api('POST', '/v1/admin/backups/run', { token: a.token });
    expect(again.json.requested_at).toBe(first.json.requested_at);
    expect(readFileSync(file).equals(bytes)).toBe(true);
    const audits = (await h!.ctx.db.query(`SELECT meta FROM audit_log WHERE action='admin.backup.run_requested'`)).rows;
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain('error');

    rmSync(file);
    const nowIso = h!.clock.now().toISOString();
    writeFileSync(manifestPath, JSON.stringify(manifest({
      pending_requests: [{ type: 'run_now', backup_id: null, requested_at: nowIso }, { type: 'delete', backup_id: 'daily-1', requested_at: nowIso }],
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
        backup({ id: 'keep-ok' }),
        backup({ id: 'drop-err', status: 'error', error: 'boom-secret-error' }),
        backup({ id: 'also-ok' }),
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
    const audits = (await h!.ctx.db.query(`SELECT action, meta FROM audit_log WHERE action='admin.backup.delete_requested'`)).rows;
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain('boom-secret-error');
    expect(JSON.stringify(audits)).not.toContain(tmp!);
  });

  it('manifest QNAP: nieznane pola nie odrzucają całości, missing przy not_configured to unverified', async () => {
    const { manifestPath } = await boot();
    const a = await admin();
    const marker = 'QNAP_ERROR_BLOB_SECRET';
    writeFileSync(manifestPath, JSON.stringify({
      ...manifest(),
      storage: { google_drive: 'not_configured', external_disk: 'ok', note: marker },
      last_run: { detail: marker },
      last_request: { id: marker },
      alarms: [marker],
      errors: [marker],
      generated_at: 'not-iso',
      vendor_field: marker,
      backups: [backup({
        status: 'partial',
        error: null,
        targets: [
          { name: 'external_disk', status: 'ok', error: null },
          { name: 'google_drive', status: 'missing', error: marker },
        ],
      })],
    }));
    const r = await h!.api('GET', '/v1/admin/backups', { token: a.token });
    expect(r.status).toBe(200);
    expect(r.json.stale).toBe(false);
    expect(r.json.storage).toEqual({ google_drive: 'not_configured', external_disk: 'ok' });
    expect(r.json.backups[0].status).toBe('partial');
    expect(r.json.backups[0].targets.find((t: { name: string }) => t.name === 'google_drive')).toEqual({
      name: 'google_drive', status: 'unverified', error: null,
    });
    expect(JSON.stringify(r.json)).not.toContain(marker);
    expect(hostBackupPanelAccepts(r.json)).toBe(true);
    expect((await h!.api('DELETE', '/v1/admin/backups/daily-1', { token: a.token, body: { confirm: true } })).json.code).toBe('last_ok_backup');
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
