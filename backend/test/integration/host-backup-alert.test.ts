import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, T0, type Harness } from '../helpers/harness.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { HOST_BACKUP_ALERT_COOLDOWN_MS, HOST_BACKUP_CHECK_MS } from '../../src/backup/host-alert.js';

let h: Harness | undefined;
let tmp: string | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

const sha = 'ef'.repeat(32);
const marker = 'SCRIPT_STDERR_SECRET_/share/secret.gpg';

function manifest(over: Record<string, unknown> = {}) {
  return {
    version: 1,
    generated_at: T0,
    storage: { external_disk: 'ok', google_drive: 'not_configured' },
    backups: [{
      id: 'abcd1234', sha256: sha, time_utc: T0, kind: 'daily', tags: [], size_bytes: 4,
      targets: { external_disk: 'ok', google_drive: 'missing' }, error: marker,
    }],
    last_run: null,
    last_restore_test: { status: 'ok', time_utc: T0, message: marker },
    last_request: null,
    alarms: [],
    errors: [],
    ...over,
  };
}

async function boot(configured: boolean, email?: string) {
  tmp = mkdtempSync(join(tmpdir(), 'gh-bakalert-'));
  const manifestPath = join(tmp, 'manifest.json');
  const requestsDir = join(tmp, 'requests');
  mkdirSync(requestsDir, { mode: 0o700 });
  writeFileSync(manifestPath, JSON.stringify(manifest()));
  const env: Record<string, string> = { BACKUP_MANIFEST_PATH: manifestPath, BACKUP_REQUESTS_DIR: requestsDir };
  if (email !== undefined) env.BACKUP_ALERT_EMAIL = email;
  else if (configured) env.BACKUP_ALERT_EMAIL = 'ops@example.test';
  h = await createHarness(configured ? { env } : {});
  return { manifestPath, requestsDir };
}

async function addAccount(role: 'admin' | 'customer', email: string, deleted = false) {
  await h!.ctx.db.query(
    `INSERT INTO accounts(email, role, locale, deleted_at) VALUES ($1,$2,'pl',$3)`,
    [email, role, deleted ? h!.clock.now() : null],
  );
}

function mails() {
  return h!.mailer.sent.filter((m) => m.template === 'host_backup_alert');
}

describe('alarm backupów hosta w schedulerze', () => {
  it('brak konfiguracji i świeży manifest (także unverified) nie wysyłają maila', async () => {
    await boot(false);
    await addAccount('admin', 'ops@example.test');
    const off = await runSchedulerTick(h!.ctx);
    expect(off.hostBackup).toMatchObject({ reason: 'unconfigured', sent: 0 });
    expect(mails()).toEqual([]);
    expect((await h!.ctx.db.query(`SELECT 1 FROM admin_settings WHERE key='host_backup_alert'`)).rowCount).toBe(0);
    await h!.close();
    h = undefined;
    rmSync(tmp!, { recursive: true, force: true });
    tmp = undefined;

    const { manifestPath } = await boot(true);
    await addAccount('admin', 'ops@example.test');
    await addAccount('customer', 'user@example.test');
    const fresh = await runSchedulerTick(h!.ctx);
    expect(fresh.hostBackup).toMatchObject({ reason: 'fresh', sent: 0 });
    expect(mails()).toEqual([]);
    expect(JSON.stringify(fresh.errors)).not.toContain(marker);
    expect(JSON.stringify(fresh.errors)).not.toContain(manifestPath);

    writeFileSync(manifestPath, '{');
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    const bad = await runSchedulerTick(h!.ctx);
    expect(bad.hostBackup).toMatchObject({ reason: 'invalid', sent: 0 });
    expect(mails()).toEqual([]);
    expect(bad.errors.join('')).not.toContain(marker);
    expect(bad.errors.join('')).not.toContain(manifestPath);
  });

  it('stale albo nieudany test odtwarzania: jeden mail na 24 h, stan w bazie, bez treści błędów i ścieżek', async () => {
    const { manifestPath } = await boot(true);
    await addAccount('admin', 'ops@example.test');
    await addAccount('admin', 'deleted@example.test', true);
    await addAccount('customer', 'user@example.test');
    writeFileSync(manifestPath, JSON.stringify(manifest({
      generated_at: new Date(Date.parse(T0) - 27 * 60 * 60 * 1000).toISOString(),
      last_restore_test: { status: 'error', time_utc: T0, message: marker },
    })));
    const first = await runSchedulerTick(h!.ctx);
    expect(first.hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(1);
    expect(mails()[0]!.to).toBe('ops@example.test');
    const rendered = renderMail(mails()[0]!);
    expect(rendered.text).toMatch(/nieaktualna/);
    expect(rendered.text).toMatch(/odtwarzania/);
    const blob = JSON.stringify(mails()) + rendered.text + rendered.html;
    expect(blob).not.toContain(marker);
    expect(blob).not.toContain(manifestPath);
    expect(blob).not.toContain(tmp!);
    const state = (await h!.ctx.db.query(`SELECT value FROM admin_settings WHERE key='host_backup_alert'`)).rows[0].value as { lastSentAt: string };
    expect(state.lastSentAt).toBe(T0);

    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    const second = await runSchedulerTick(h!.ctx);
    expect(second.hostBackup).toMatchObject({ reason: 'cooldown', sent: 0 });
    expect(mails()).toHaveLength(1);

    h!.clock.advance(HOST_BACKUP_ALERT_COOLDOWN_MS - HOST_BACKUP_CHECK_MS - 1);
    expect((await runSchedulerTick(h!.ctx)).hostBackup?.reason).toBe('cooldown');
    expect(mails()).toHaveLength(1);
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(2);

    const sentAt = h!.clock.now().toISOString();
    await h!.ctx.db.query(
      `UPDATE admin_settings SET value=$1::jsonb WHERE key='host_backup_alert'`,
      [JSON.stringify({ lastCheckedAt: sentAt, lastSentAt: new Date(Date.parse(T0) - 25 * 60 * 60 * 1000).toISOString() })],
    );
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    const fromDb = await runSchedulerTick(h!.ctx);
    expect(fromDb.hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(3);
  });

  it('brak BACKUP_ALERT_EMAIL wyłącza alarm (warn, bez maila i bez błędu ticku)', async () => {
    const { manifestPath } = await boot(true, '');
    writeFileSync(manifestPath, JSON.stringify(manifest({
      generated_at: new Date(Date.parse(T0) - 27 * 60 * 60 * 1000).toISOString(),
      last_restore_test: { status: 'error', time_utc: T0, message: marker },
    })));
    const warns: string[] = [];
    h!.ctx.log = { info() {}, error() {}, warn(_o, msg) { warns.push(String(msg ?? '')); } };
    const first = await runSchedulerTick(h!.ctx);
    expect(first.hostBackup).toMatchObject({ reason: 'alert_disabled', sent: 0 });
    expect(first.errors).toEqual([]);
    expect(mails()).toEqual([]);
    expect(warns.join('\n')).toMatch(/BACKUP_ALERT_EMAIL/);
    expect(warns.join('\n')).not.toContain(marker);
    expect(warns.join('\n')).not.toContain(manifestPath);
    const again = await runSchedulerTick(h!.ctx);
    expect(again.hostBackup?.reason).toBe('interval');
    expect(warns).toHaveLength(1);
  });

  it('sam unverified nie alarmuje; sam nieudany test odtwarzania alarmuje raz', async () => {
    const { manifestPath } = await boot(true);
    await addAccount('admin', 'ops@example.test');
    const quiet = await runSchedulerTick(h!.ctx);
    expect(quiet.hostBackup?.reason).toBe('fresh');
    expect(mails()).toHaveLength(0);

    writeFileSync(manifestPath, JSON.stringify(manifest({
      last_restore_test: { status: 'error', time_utc: T0, message: marker },
    })));
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    const failed = await runSchedulerTick(h!.ctx);
    expect(failed.hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    const text = renderMail(mails()[0]!).text;
    expect(text).toMatch(/odtwarzania/);
    expect(text).not.toMatch(/nieaktualna/);
    expect(text).not.toContain(marker);
    expect(text).not.toContain('unverified');
  });
});
