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
    storage: { external_disk: 'ok', offsite: 'not_configured' },
    backups: [{
      id: 'abcd1234', sha256: sha, time_utc: T0, kind: 'daily', tags: [], size_bytes: 4,
      targets: { external_disk: 'ok', offsite: 'missing' }, error: marker,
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

    // ZMIANA (AUD-123): nieczytelny manifest to krytyczny kod manifest_unreadable – mail raz na cooldown, a nie sam warn w logu
    writeFileSync(manifestPath, '{');
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    const bad = await runSchedulerTick(h!.ctx);
    expect(bad.hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(1);
    expect(mails()[0]!.payload).toMatchObject({ stale: false, restoreFailed: false, codes: ['manifest_unreadable'] });
    expect(JSON.stringify(mails()[0])).not.toContain(manifestPath);
    expect(bad.errors.join('')).not.toContain(marker);
    expect(bad.errors.join('')).not.toContain(manifestPath);
    rmSync(manifestPath);
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'cooldown', sent: 0 }); // brak pliku – ten sam kod, ten sam cooldown
    expect(mails()).toHaveLength(1);
  });

  it('stale albo nieudany test odtworzenia: jeden mail na 24 h, stan w bazie, bez treści błędów i ścieżek', async () => {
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
    expect(rendered.text).toMatch(/odtworzenia/);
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

  it('sam unverified nie alarmuje; sam nieudany test odtworzenia alarmuje raz', async () => {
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
    expect(text).toMatch(/odtworzenia/);
    expect(text).not.toMatch(/nieaktualna/);
    expect(text).not.toContain(marker);
    expect(text).not.toContain('unverified');
  });

  const ago = (hours: number) => new Date(Date.parse(T0) - hours * 60 * 60 * 1000).toISOString();
  const slot = (status: string, at: string | null, detail: string | null = null) => ({ status, last_ok_utc: at, detail });
  const healthy = () => ({
    postgres: slot('ok', T0), mongo: slot('ok', T0), config: slot('ok', T0), local_disk: slot('ok', T0), offsite: slot('ok', T0), restore_test: slot('ok', T0),
  });
  const partialRun = (hours: number) => ({ kind: 'daily', started_utc: ago(hours), finished_utc: ago(hours), status: 'partial', offsite: 'error' });
  const inconclusive = (hours: number) => ({ started_utc: ago(hours), finished_utc: ago(hours), outcome: 'inconclusive', failure_class: 'auth_expired', duration_s: 2, source: 'offsite' });
  const lastState = async () => (await h!.ctx.db.query(`SELECT value FROM admin_settings WHERE key='host_backup_alert'`)).rows[0].value as { lastSentAt: string; lastCodes?: string[] };

  it('alert krytyczny kopii poza urządzeniem wysyła mail, ostrzeżenia nie, a nowy kod omija odstęp 24 h', async () => {
    const { manifestPath } = await boot(true);
    const warnings = manifest({
      components: healthy(),
      offsite: { kind: 'rclone', last_attempt_utc: T0, quota_used_bytes: 85, quota_total_bytes: 100, repo_bytes: 11 * 1024 ** 3 },
      runs: [partialRun(48), partialRun(24)],
      drills: [inconclusive(48), inconclusive(24)],
      last_restore_test: { status: 'error', time_utc: T0, outcome: 'inconclusive', message: marker },
    });
    // 1) warnings only (quota, two partial nights, a large repo, two inconclusive drills): the list says so, but no mail
    writeFileSync(manifestPath, JSON.stringify(warnings));
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'fresh', sent: 0 });
    expect(mails()).toEqual([]);

    // 2) the off-device login expired: critical, one mail with its own sentence and no error text
    const expired = manifest({
      components: { ...healthy(), offsite: slot('error', ago(2), marker) },
      offsite: { kind: 'rclone', last_attempt_utc: T0, failure_class: 'auth_expired' },
    });
    writeFileSync(manifestPath, JSON.stringify(expired));
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(1);
    expect(mails()[0]!.payload).toMatchObject({ stale: false, restoreFailed: false, codes: ['offsite_auth_expired'] });
    const first = renderMail(mails()[0]!);
    expect(first.text).toMatch(/wygasło/);
    expect(first.text).not.toMatch(/nieaktualna/);
    expect(first.text).not.toContain(marker);
    expect((await lastState()).lastCodes).toEqual(['offsite_auth_expired']);

    // 3) the same code again inside the 24 h gap: no second mail
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'cooldown', sent: 0 });
    expect(mails()).toHaveLength(1);

    // 4) a NEW critical code (the restore test failed) skips the gap
    writeFileSync(manifestPath, JSON.stringify({ ...expired, last_restore_test: { status: 'error', time_utc: T0, outcome: 'failed', failure_class: 'count_mismatch', message: marker } }));
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(2);
    expect(renderMail(mails()[1]!).text).toMatch(/odtworzenia/);
    expect((await lastState()).lastCodes).toEqual(['offsite_auth_expired', 'restore_drill_failed']);

    // 5) everything recovered: the list is cleared, so the same code is "new" when it comes back
    writeFileSync(manifestPath, JSON.stringify(manifest({ components: healthy() })));
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'fresh', sent: 0 });
    expect((await lastState()).lastCodes).toEqual([]);
    writeFileSync(manifestPath, JSON.stringify(expired));
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(3);
    expect(JSON.stringify(mails())).not.toContain(marker);
  });

  it('quota: up to 94% is a warning without a mail; from 95% it is critical and mails once (the same code again waits out the 24 h gap)', async () => {
    const { manifestPath } = await boot(true);
    const quota = (used: number) => manifest({
      components: healthy(),
      offsite: { kind: 'rclone', last_attempt_utc: T0, quota_used_bytes: used, quota_total_bytes: 100 },
    });
    const tick = async (used: number) => {
      writeFileSync(manifestPath, JSON.stringify(quota(used)));
      h!.clock.advance(HOST_BACKUP_CHECK_MS);
      return (await runSchedulerTick(h!.ctx)).hostBackup;
    };
    for (const used of [80, 81, 94]) {
      expect(await tick(used), `${used}%`).toMatchObject({ reason: 'fresh', sent: 0 });
    }
    expect(mails()).toEqual([]);
    expect(await tick(95)).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(1);
    expect(mails()[0]!.payload).toMatchObject({ stale: false, restoreFailed: false, codes: ['offsite_quota'] });
    const text = renderMail(mails()[0]!).text;
    expect(text).toMatch(/prawie pełny albo pełny/);
    expect(text).not.toMatch(/nieaktualna/);
    expect((await lastState()).lastCodes).toEqual(['offsite_quota']);
    // still critical (100%): the same code, so no second mail inside the 24 h gap
    expect(await tick(100)).toMatchObject({ reason: 'cooldown', sent: 0 });
    expect(mails()).toHaveLength(1);
    // back under 95%: the list is cleared, so the code is new when it returns
    expect(await tick(90)).toMatchObject({ reason: 'fresh', sent: 0 });
    expect((await lastState()).lastCodes).toEqual([]);
  });

  it('stan sprzed zmiany (bez lastCodes): nowy kod nie omija odstępu, ale lista zapisuje się przy sprawdzeniu', async () => {
    const { manifestPath } = await boot(true);
    const stale = manifest({ generated_at: new Date(Date.parse(T0) - 27 * 60 * 60 * 1000).toISOString(), components: healthy() });
    writeFileSync(manifestPath, JSON.stringify(stale));
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    // what an older deploy would have stored: the stamps, no `lastCodes`
    await h!.ctx.db.query(`UPDATE admin_settings SET value = value - 'lastCodes' WHERE key='host_backup_alert'`);
    expect((await lastState()).lastCodes).toBeUndefined();
    writeFileSync(manifestPath, JSON.stringify({ ...stale, components: { ...healthy(), offsite: slot('error', ago(2)) }, offsite: { failure_class: 'auth_expired', last_attempt_utc: T0 } }));
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'cooldown', sent: 0 });
    expect(mails()).toHaveLength(1);
    expect((await lastState()).lastCodes).toEqual(['backup_stale', 'offsite_auth_expired']);
    // from now on a new critical code skips the gap
    writeFileSync(manifestPath, JSON.stringify({ ...stale, components: { ...healthy(), offsite: slot('error', ago(2)) }, offsite: { failure_class: 'auth_expired', last_attempt_utc: T0 }, last_restore_test: { status: 'error', time_utc: T0, outcome: 'failed' } }));
    h!.clock.advance(HOST_BACKUP_CHECK_MS);
    expect((await runSchedulerTick(h!.ctx)).hostBackup).toMatchObject({ reason: 'sent', sent: 1 });
    expect(mails()).toHaveLength(2);
  });

});
