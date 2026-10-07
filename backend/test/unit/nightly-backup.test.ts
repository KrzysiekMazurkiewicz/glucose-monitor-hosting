import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackupReport } from '../../src/backup/service.js';
import { startNightlyBackups } from '../../src/orchestrator/nightly-backup.js';

/* AUD-120: nocny backup per instancja nie startuje bez celu zapisu (S3_BUCKET) i hasła (BACKUP_PASSPHRASE), a porażki idą jako error. */
afterEach(() => { vi.useRealTimers(); });

const report: BackupReport = { created: 1, skipped: 0, pruned: 0, failed: [] };
function setup(at: string, s3 = { bucket: 'glucohost-backups' }, backupPassphrase = 'p'.repeat(32)) {
  let now = new Date(at);
  const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
  const ctx = { clock: { now: () => now }, log } as unknown as Parameters<typeof startNightlyBackups>[0]; // tylko clock i log
  const run = vi.fn(async () => report);
  const config: Parameters<typeof startNightlyBackups>[1] = { s3: { ...s3, region: '', endpoint: '', accessKeyId: '', secretAccessKey: '' }, backupPassphrase, backupLocalDir: null };
  return { ctx, log, run, config, set: (t: string) => { now = new Date(t); } };
}

describe('startNightlyBackups', () => {
  it('brak S3_BUCKET → runBackups nie startuje: brak timera, jedno ostrzeżenie', () => {
    vi.useFakeTimers();
    const s = setup('2026-10-07T02:10:00Z', { bucket: '' });
    expect(startNightlyBackups(s.ctx, s.config, s.run)).toBeNull();
    vi.advanceTimersByTime(3 * 3_600_000);
    expect(s.run).not.toHaveBeenCalled();
    expect(s.log.warn).toHaveBeenCalledTimes(1);
    expect(s.log.warn.mock.calls[0]![1]).toMatch(/no target \(S3_BUCKET or BACKUP_LOCAL_DIR\) or BACKUP_PASSPHRASE is empty/);
    const noPass = setup('2026-10-07T02:10:00Z', { bucket: 'b' }, '  ');
    expect(startNightlyBackups(noPass.ctx, noPass.config, noPass.run)).toBeNull();
    // BACKUP_LOCAL_DIR (wolumen) zamiast S3 – też cel zapisu (AUD-217)
    const local = setup('2026-10-07T02:10:00Z', { bucket: '' });
    const t = startNightlyBackups(local.ctx, { ...local.config, backupLocalDir: '/var/backups/instances' }, local.run);
    expect(t).not.toBeNull();
    clearInterval(t!);
  });

  it('z S3 i hasłem: raz na dobę o BACKUP_HOUR_UTC; porażka = error, sukces = info; zła godzina = 2 z ostrzeżeniem', async () => {
    vi.useFakeTimers();
    const s = setup('2026-10-07T01:59:00Z');
    const timer = startNightlyBackups(s.ctx, s.config, s.run, { BACKUP_HOUR_UTC: 'nope' });
    expect(timer).not.toBeNull();
    expect(s.log.warn).toHaveBeenCalledWith({ check: 'tenant-backup' }, 'BACKUP_HOUR_UTC must be an hour 0-23; using 2');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.run).not.toHaveBeenCalled();
    s.set('2026-10-07T02:01:00Z');
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.run).toHaveBeenCalledTimes(1);
    expect(s.log.info).toHaveBeenCalledWith(report, 'backup run');
    s.run.mockResolvedValueOnce({ ...report, failed: [{ instanceId: 'i1', error: 'mongodump exited 1' }] });
    s.set('2026-10-08T02:00:30Z');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.run).toHaveBeenCalledTimes(2);
    expect(s.log.error).toHaveBeenCalledWith({ task: 'tenant-backup', created: 1, failed: 1 }, 'backup run failed');
    clearInterval(timer!);
  });
});
