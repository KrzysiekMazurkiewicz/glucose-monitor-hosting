import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackupReport } from '../../src/backup/service.js';
import { startNightlyBackups, type BackupDays } from '../../src/orchestrator/nightly-backup.js';

/* AUD-120: nocny backup per instancja nie startuje bez celu zapisu (S3_BUCKET) i hasła (BACKUP_PASSPHRASE), a porażki idą jako error. */
afterEach(() => { vi.useRealTimers(); });

const report: BackupReport = { created: 1, skipped: 0, pruned: 0, failed: [] };
/** dzień backupu jak w bazie (admin_settings): przeżywa „restart”, czyli nowe wywołanie startNightlyBackups */
function memoryDays(): BackupDays & { rows: Map<string, boolean> } {
  const rows = new Map<string, boolean>(); // dzień → przebieg skończony
  return {
    rows,
    async claim(day) {
      if (!rows.has(day)) { rows.set(day, false); return 'claimed'; }
      return rows.get(day) ? 'done' : 'unfinished';
    },
    async finish(day) { rows.set(day, true); },
  };
}
function setup(at: string, s3 = { bucket: 'glucohost-backups' }, backupPassphrase = 'p'.repeat(32)) {
  let now = new Date(at);
  const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
  const ctx = { clock: { now: () => now }, log } as unknown as Parameters<typeof startNightlyBackups>[0]; // tylko clock i log
  const run = vi.fn(async () => report);
  const config: Parameters<typeof startNightlyBackups>[1] = { s3: { ...s3, region: '', endpoint: '', accessKeyId: '', secretAccessKey: '' }, backupPassphrase, backupLocalDir: null };
  return { ctx, log, run, config, days: memoryDays(), set: (t: string) => { now = new Date(t); } };
}

describe('startNightlyBackups', () => {
  it('brak S3_BUCKET → runBackups nie startuje: brak timera, jedno ostrzeżenie', () => {
    vi.useFakeTimers();
    const s = setup('2026-10-07T02:10:00Z', { bucket: '' });
    expect(startNightlyBackups(s.ctx, s.config, s.run, s.days)).toBeNull();
    vi.advanceTimersByTime(3 * 3_600_000);
    expect(s.run).not.toHaveBeenCalled();
    expect(s.log.warn).toHaveBeenCalledTimes(1);
    expect(s.log.warn.mock.calls[0]![1]).toMatch(/no target \(S3_BUCKET or BACKUP_LOCAL_DIR\) or BACKUP_PASSPHRASE is empty/);
    const noPass = setup('2026-10-07T02:10:00Z', { bucket: 'b' }, '  ');
    expect(startNightlyBackups(noPass.ctx, noPass.config, noPass.run, noPass.days)).toBeNull();
    // BACKUP_LOCAL_DIR (wolumen) zamiast S3 – też cel zapisu (AUD-217)
    const local = setup('2026-10-07T02:10:00Z', { bucket: '' });
    const t = startNightlyBackups(local.ctx, { ...local.config, backupLocalDir: '/var/backups/instances' }, local.run, local.days);
    expect(t).not.toBeNull();
    clearInterval(t!);
  });

  it('z S3 i hasłem: raz na dobę o BACKUP_HOUR_UTC; porażka = error, sukces = info; zła godzina = 2 z ostrzeżeniem', async () => {
    vi.useFakeTimers();
    const s = setup('2026-10-07T01:59:00Z');
    const timer = startNightlyBackups(s.ctx, s.config, s.run, s.days, { BACKUP_HOUR_UTC: 'nope' });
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

  it('restart orchestratora w tej samej godzinie (np. po OOM w trakcie): drugi proces tej doby nie startuje backupu, tylko log error', async () => {
    vi.useFakeTimers();
    const s = setup('2026-10-07T02:00:10Z');
    s.run.mockImplementationOnce(() => new Promise<BackupReport>(() => {})); // proces ginie w trakcie przebiegu
    const t1 = startNightlyBackups(s.ctx, s.config, s.run, s.days);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.run).toHaveBeenCalledTimes(1);
    clearInterval(t1!);
    // nowy proces: lastDay w pamięci pusty, dzień w „bazie” zostaje
    const again = setup('2026-10-07T02:03:00Z');
    const t2 = startNightlyBackups(again.ctx, again.config, again.run, s.days);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(again.run).not.toHaveBeenCalled();
    expect(again.log.error).toHaveBeenCalledTimes(1);
    expect(again.log.error).toHaveBeenCalledWith({ task: 'tenant-backup', day: '2026-10-07' }, 'backup run of this day did not finish (orchestrator restarted?); not repeating it today');
    // następna doba: normalnie, z zapisem końca przebiegu
    again.set('2026-10-08T02:00:30Z');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(again.run).toHaveBeenCalledTimes(1);
    expect(s.days.rows.get('2026-10-08')).toBe(true);
    clearInterval(t2!);
  });

  it('błąd zapisu dnia w bazie: bez backupu w tej minucie, log error, ponowienie w następnej', async () => {
    vi.useFakeTimers();
    const s = setup('2026-10-07T02:00:10Z');
    const claim = vi.spyOn(s.days, 'claim').mockRejectedValueOnce(new Error('connection terminated'));
    const t = startNightlyBackups(s.ctx, s.config, s.run, s.days);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.run).not.toHaveBeenCalled();
    expect(s.log.error).toHaveBeenCalledWith({ task: 'tenant-backup', error: 'connection terminated' }, 'backup run failed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(s.run).toHaveBeenCalledTimes(1);
    clearInterval(t!);
  });
});
