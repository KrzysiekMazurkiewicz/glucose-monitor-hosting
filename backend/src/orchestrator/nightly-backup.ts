import type { AppConfig } from '../config.js';
import type { Ctx } from '../ctx.js';
import type { BackupReport } from '../backup/service.js';

/**
 * Doba nocnego backupu zapisana poza pamięcią procesu (AUD-120). `claim` przy starcie przebiegu: `claimed` – ten proces robi backup tej doby,
 * `done` – przebieg tej doby już się skończył, `unfinished` – zaczął się i nie skończył (proces zginął w trakcie, np. OOM albo restart).
 */
export interface BackupDays {
  claim(day: string): Promise<'claimed' | 'done' | 'unfinished'>;
  finish(day: string): Promise<void>;
}

/**
 * BackupDays w `admin_settings` (klucz per HOST_ID: każdy węzeł robi kopie swoich instancji). Zajęcie doby jest atomowe (INSERT … ON CONFLICT
 * z warunkiem na dobę), więc dwa procesy z tym samym HOST_ID nie zrobią dwóch przebiegów.
 */
export function tenantBackupDays(ctx: Pick<Ctx, 'db' | 'clock' | 'config'>): BackupDays {
  const key = `tenant_backup_day:${ctx.config.hostId}`;
  return {
    async claim(day) {
      const now = ctx.clock.now();
      const r = await ctx.db.query(
        `INSERT INTO admin_settings(key, value, updated_at) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at
           WHERE admin_settings.value->>'day' IS DISTINCT FROM EXCLUDED.value->>'day'
         RETURNING key`,
        [key, JSON.stringify({ day, startedAt: now.toISOString() }), now],
      );
      if (r.rowCount) return 'claimed';
      // wiersz tej doby już jest (warunek ON CONFLICT nie przepuścił nadpisania); value to JSON zapisany wyżej i w finish
      const row = (await ctx.db.query(`SELECT value FROM admin_settings WHERE key=$1`, [key])).rows[0] as { value?: { finishedAt?: string } } | undefined;
      return row?.value?.finishedAt ? 'done' : 'unfinished';
    },
    async finish(day) {
      const now = ctx.clock.now();
      await ctx.db.query(
        `UPDATE admin_settings SET value = value || jsonb_build_object('finishedAt', $3::text), updated_at=$4 WHERE key=$1 AND value->>'day'=$2`,
        [key, day, now.toISOString(), now],
      );
    },
  };
}

/**
 * Nocny backup per instancja (runBackups) w procesie orchestratora. Startuje tylko z celem zapisu (S3_BUCKET albo BACKUP_LOCAL_DIR na wolumenie) i BACKUP_PASSPHRASE: bez nich i tak nic by
 * nie zapisał (szyfrowanie odrzuca puste hasło), a co noc zrzucałby bazy do pamięci procesu, który wysyła alarmy (AUD-120). Wtedy jeden `warn`
 * przy starcie; dane klientów obejmuje nocna kopia hosta (kontener restic). Godzina z BACKUP_HOUR_UTC (0–23, domyślnie 2; zła wartość = 2
 * z ostrzeżeniem, dawniej NaN po cichu wyłączał backup). Wynik z błędami – `error`, bez błędów – `info`.
 * Doba przebiegu jest w bazie (`days`), nie tylko w pamięci: restart orchestratora w tej samej godzinie nie zaczyna backupu od nowa. Przebieg
 * przerwany (proces zginął w trakcie) nie jest powtarzany tej doby – po restarcie jeden `error`, następna noc robi pełną kopię.
 */
export function startNightlyBackups(
  ctx: Pick<Ctx, 'clock' | 'log'>,
  config: Pick<AppConfig, 's3' | 'backupPassphrase' | 'backupLocalDir'>,
  run: () => Promise<BackupReport>,
  days: BackupDays,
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
    const claim = await days.claim(day).catch((e: unknown) => ({ error: (e as Error).message }));
    if (typeof claim === 'object') {
      lastDay = ''; // baza niedostępna: spróbuj w następnej minucie tej godziny
      ctx.log.error({ task: 'tenant-backup', error: claim.error }, 'backup run failed');
      return;
    }
    if (claim === 'unfinished') ctx.log.error({ task: 'tenant-backup', day }, 'backup run of this day did not finish (orchestrator restarted?); not repeating it today');
    if (claim !== 'claimed') return;
    const rep = await run().catch((e: unknown) => ({ error: (e as Error).message }));
    await days.finish(day).catch(() => undefined); // bez zapisu końca: najwyżej fałszywy `error` po restarcie tej doby
    if ('error' in rep || rep.failed.length) ctx.log.error({ task: 'tenant-backup', ...('error' in rep ? { error: rep.error } : { created: rep.created, failed: rep.failed.length }) }, 'backup run failed');
    else ctx.log.info(rep, 'backup run');
  }, 60_000);
}
