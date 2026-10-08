import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { audit } from '../services/audit.js';
import { enqueueEmail } from '../services/outbox.js';
import { hostBackupConfigured } from './host-requests.js';
import { assessHostAlerts } from './host-attention.js';
import { isHostBackupStale, readHostManifest, restoreTestFailed } from './host-manifest.js';

/** Sprawdzenie w istniejącej pętli schedulera, nie co tick. */
export const HOST_BACKUP_CHECK_MS = 30 * 60 * 1000;
/** One mail per 24 h at most (a new critical alert skips this gap). */
export const HOST_BACKUP_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const STATE_KEY = 'host_backup_alert';

export interface HostBackupAlertReport {
  checked: boolean;
  sent: number;
  reason: 'unconfigured' | 'interval' | 'fresh' | 'cooldown' | 'sent' | 'alert_disabled';
}

interface AlertState {
  lastCheckedAt?: string;
  lastSentAt?: string | null;
  /**
   * Critical alert codes seen at the last evaluation. A critical code that is not in the list is new: it skips the 24 h cooldown.
   * No field (a state written before this change) = nothing is "new", so a deploy never causes a burst of mails.
   */
  lastCodes?: string[];
}

/**
 * Reads the manifest (when the panel is configured) and queues a mail to `BACKUP_ALERT_EMAIL` when the local backup is stale,
 * the latest restore test failed, or any other critical alert is active (`assessHostAlerts`: no off-device copy for 26 h,
 * an expired off-device login, a full quota). A manifest that cannot be read (missing file, wrong mount, permissions, broken JSON) is the
 * critical code `manifest_unreadable` with the same cooldown: nobody knows whether backups run (AUD-123; it used to be a warning in the log only).
 * Warnings never send a mail: they are in the admin "needs attention" list.
 * No address = the alert is off (a warning in the log, no error).
 * The "last checked / last sent" stamps and the last critical codes live in `admin_settings`, not in memory.
 * The mail has no error text and no paths: only flags and codes from a closed vocabulary.
 */
export async function checkHostBackupAlerts(ctx: Ctx): Promise<HostBackupAlertReport> {
  if (!hostBackupConfigured(ctx)) return { checked: false, sent: 0, reason: 'unconfigured' };
  try {
    return await checkLocked(ctx);
  } catch {
    ctx.log.error({ task: 'hostBackup' }, 'host backup check failed');
    throw new Error('host backup check failed');
  }
}

async function checkLocked(ctx: Ctx): Promise<HostBackupAlertReport> {
  const now = ctx.clock.now();
  const manifestPath = ctx.config.hostBackup.manifestPath!;
  return withTx(ctx.db, async (tx) => {
    await tx.query(
      `INSERT INTO admin_settings(key, value, updated_at) VALUES ($1, '{}'::jsonb, $2) ON CONFLICT (key) DO NOTHING`,
      [STATE_KEY, now],
    );
    const row = (await tx.query(`SELECT value FROM admin_settings WHERE key=$1 FOR UPDATE`, [STATE_KEY])).rows[0] as { value?: AlertState } | undefined;
    const state = row?.value ?? {};
    const lastCodes = Array.isArray(state.lastCodes) ? state.lastCodes.filter((c): c is string => typeof c === 'string') : undefined;
    const keep = (over: Partial<AlertState> = {}): AlertState => ({
      lastCheckedAt: now.toISOString(),
      lastSentAt: state.lastSentAt ?? null,
      ...(lastCodes ? { lastCodes } : {}),
      ...over,
    });
    const checkedAt = state.lastCheckedAt ? Date.parse(state.lastCheckedAt) : NaN;
    if (Number.isFinite(checkedAt) && now.getTime() - checkedAt < HOST_BACKUP_CHECK_MS) {
      return { checked: false, sent: 0, reason: 'interval' };
    }
    if (!ctx.config.hostBackup.alertEmail) {
      await saveState(tx, now, keep());
      ctx.log.warn({ task: 'hostBackup' }, 'host backup alert disabled: BACKUP_ALERT_EMAIL is not set');
      return { checked: true, sent: 0, reason: 'alert_disabled' };
    }
    let stale = false;
    let restoreFailed = false;
    let codes: string[] = [];
    try {
      const manifest = await readHostManifest(manifestPath);
      stale = isHostBackupStale(manifest, now);
      restoreFailed = restoreTestFailed(manifest);
      codes = assessHostAlerts(manifest, now).filter((a) => a.severity === 'critical').map((a) => a.code);
    } catch {
      // bez ścieżki i treści błędu (mogłyby trafić do logu z danymi hosta)
      ctx.log.error({ task: 'hostBackup', code: 'manifest_unreadable' }, 'host backup manifest unreadable');
      codes = ['manifest_unreadable'];
    }
    if (!stale && !restoreFailed && codes.length === 0) {
      await saveState(tx, now, keep({ lastCodes: [] }));
      return { checked: true, sent: 0, reason: 'fresh' };
    }
    const alertEmail = ctx.config.hostBackup.alertEmail!;
    const sentAt = state.lastSentAt ? Date.parse(state.lastSentAt) : NaN;
    const inCooldown = Number.isFinite(sentAt) && now.getTime() - sentAt < HOST_BACKUP_ALERT_COOLDOWN_MS;
    const newCodes = lastCodes ? codes.filter((c) => !lastCodes.includes(c)) : [];
    if (inCooldown && newCodes.length === 0) {
      await saveState(tx, now, keep({ lastCodes: codes }));
      return { checked: true, sent: 0, reason: 'cooldown' };
    }
    const stamp = now.toISOString();
    await enqueueEmail(tx, now, {
      to: alertEmail,
      template: 'host_backup_alert',
      payload: { locale: 'pl', stale, restoreFailed, codes, panelUrl: ctx.config.appUrl },
      dedupeKey: `host-backup-alert:${stamp}`,
    });
    await saveState(tx, now, { lastCheckedAt: stamp, lastSentAt: stamp, lastCodes: codes });
    await audit(tx, now, {
      actorType: 'system', action: 'host_backup.alert_sent', entityType: 'admin_settings', entityId: STATE_KEY,
      meta: { stale, restoreFailed, codes },
    });
    return { checked: true, sent: 1, reason: 'sent' };
  });
}

async function saveState(tx: { query: Ctx['db']['query'] }, now: Date, value: AlertState): Promise<void> {
  await tx.query(
    `UPDATE admin_settings SET value=$2::jsonb, updated_at=$3 WHERE key=$1`,
    [STATE_KEY, JSON.stringify(value), now],
  );
}
