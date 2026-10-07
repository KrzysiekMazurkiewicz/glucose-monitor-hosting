import type { AppConfig } from '../config.js';
import type { Ctx } from '../ctx.js';
import type { BackupReport } from '../backup/service.js';

/**
 * Nocny backup per instancja (runBackups) w procesie orchestratora. Startuje tylko z celem zapisu (S3_BUCKET albo BACKUP_LOCAL_DIR na wolumenie) i BACKUP_PASSPHRASE: bez nich i tak nic by
 * nie zapisał (szyfrowanie odrzuca puste hasło), a co noc zrzucałby bazy do pamięci procesu, który wysyła alarmy (AUD-120). Wtedy jeden `warn`
 * przy starcie; dane klientów obejmuje nocna kopia hosta (kontener restic). Godzina z BACKUP_HOUR_UTC (0–23, domyślnie 2; zła wartość = 2
 * z ostrzeżeniem, dawniej NaN po cichu wyłączał backup). Wynik z błędami – `error`, bez błędów – `info`.
 */
export function startNightlyBackups(
  ctx: Pick<Ctx, 'clock' | 'log'>,
  config: Pick<AppConfig, 's3' | 'backupPassphrase' | 'backupLocalDir'>,
  run: () => Promise<BackupReport>,
  env: NodeJS.ProcessEnv = process.env,
): ReturnType<typeof setInterval> | null {
  if ((!config.s3.bucket.trim() && !config.backupLocalDir) || !config.backupPassphrase.trim()) {
    ctx.log.warn({ check: 'tenant-backup' }, 'per-instance backup is off: no target (S3_BUCKET or BACKUP_LOCAL_DIR) or BACKUP_PASSPHRASE is empty (nothing is dumped; the host backup container covers the data)');
    return null;
  }
  const raw = env.BACKUP_HOUR_UTC ?? '2';
  let hour = Number(raw);
  if (!/^\d{1,2}$/.test(raw.trim()) || hour > 23) {
    ctx.log.warn({ check: 'tenant-backup' }, 'BACKUP_HOUR_UTC must be an hour 0-23; using 2');
    hour = 2;
  }
  let lastDay = '';
  return setInterval(async () => {
    const n = ctx.clock.now();
    const day = n.toISOString().slice(0, 10);
    if (n.getUTCHours() !== hour || lastDay === day) return;
    lastDay = day;
    const rep = await run().catch((e: unknown) => ({ error: (e as Error).message }));
    if ('error' in rep || rep.failed.length) ctx.log.error({ task: 'tenant-backup', ...('error' in rep ? { error: rep.error } : { created: rep.created, failed: rep.failed.length }) }, 'backup run failed');
    else ctx.log.info(rep, 'backup run');
  }, 60_000);
}
