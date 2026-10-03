import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { audit } from '../services/audit.js';
import { enqueueEmail } from '../services/outbox.js';
import { hostBackupConfigured } from './host-requests.js';
import { isHostBackupStale, readHostManifest, restoreTestFailed } from './host-manifest.js';

/** Sprawdzenie w istniejącej pętli schedulera, nie co tick. */
export const HOST_BACKUP_CHECK_MS = 30 * 60 * 1000;
/** Jeden mail nie częściej niż raz na dobę. */
export const HOST_BACKUP_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const STATE_KEY = 'host_backup_alert';

export interface HostBackupAlertReport {
  checked: boolean;
  sent: number;
  reason: 'unconfigured' | 'interval' | 'invalid' | 'fresh' | 'cooldown' | 'sent' | 'alert_disabled';
}

interface AlertState {
  lastCheckedAt?: string;
  lastSentAt?: string | null;
}

/**
 * Czyta manifest (gdy panel jest skonfigurowany) i przy `stale` albo nieudanym teście odtwarzania
 * kolejkuje mail na `BACKUP_ALERT_EMAIL`. Brak adresu = alarm wyłączony (warn, bez błędu).
 * Znaczniki „ostatnio sprawdzono / wysłano” są w `admin_settings`, nie w pamięci.
 * Treść maila nie zawiera błędów ze skryptu ani ścieżek.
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
    const checkedAt = state.lastCheckedAt ? Date.parse(state.lastCheckedAt) : NaN;
    if (Number.isFinite(checkedAt) && now.getTime() - checkedAt < HOST_BACKUP_CHECK_MS) {
      return { checked: false, sent: 0, reason: 'interval' };
    }
    if (!ctx.config.hostBackup.alertEmail) {
      await saveState(tx, now, { lastCheckedAt: now.toISOString(), lastSentAt: state.lastSentAt ?? null });
      ctx.log.warn({ task: 'hostBackup' }, 'host backup alert disabled: BACKUP_ALERT_EMAIL is not set');
      return { checked: true, sent: 0, reason: 'alert_disabled' };
    }
    let stale = false;
    let restoreFailed = false;
    try {
      const manifest = await readHostManifest(manifestPath);
      stale = isHostBackupStale(manifest, now);
      restoreFailed = restoreTestFailed(manifest);
    } catch {
      await saveState(tx, now, { lastCheckedAt: now.toISOString(), lastSentAt: state.lastSentAt ?? null });
      ctx.log.warn({ task: 'hostBackup' }, 'host backup manifest unreadable');
      return { checked: true, sent: 0, reason: 'invalid' };
    }
    if (!stale && !restoreFailed) {
      await saveState(tx, now, { lastCheckedAt: now.toISOString(), lastSentAt: state.lastSentAt ?? null });
      return { checked: true, sent: 0, reason: 'fresh' };
    }
    const alertEmail = ctx.config.hostBackup.alertEmail!;
    const sentAt = state.lastSentAt ? Date.parse(state.lastSentAt) : NaN;
    if (Number.isFinite(sentAt) && now.getTime() - sentAt < HOST_BACKUP_ALERT_COOLDOWN_MS) {
      await saveState(tx, now, { lastCheckedAt: now.toISOString(), lastSentAt: state.lastSentAt ?? null });
      return { checked: true, sent: 0, reason: 'cooldown' };
    }
    const stamp = now.toISOString();
    await enqueueEmail(tx, now, {
      to: alertEmail,
      template: 'host_backup_alert',
      payload: { locale: 'pl', stale, restoreFailed, panelUrl: ctx.config.appUrl },
      dedupeKey: `host-backup-alert:${stamp}`,
    });
    await saveState(tx, now, { lastCheckedAt: stamp, lastSentAt: stamp });
    await audit(tx, now, {
      actorType: 'system', action: 'host_backup.alert_sent', entityType: 'admin_settings', entityId: STATE_KEY,
      meta: { stale, restoreFailed },
    });
    return { checked: true, sent: 1, reason: 'sent' };
  });
}

async function saveState(tx: { query: Ctx['db']['query'] }, now: Date, value: { lastCheckedAt: string; lastSentAt: string | null }): Promise<void> {
  await tx.query(
    `UPDATE admin_settings SET value=$2::jsonb, updated_at=$3 WHERE key=$1`,
    [STATE_KEY, JSON.stringify(value), now],
  );
}
