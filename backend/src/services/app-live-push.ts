import type { Ctx } from '../ctx.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

/*
 * Push „są nowe dane” do telefonów z cukrem na blokadzie (plan-mobile.md, A9). Pętla `live` orchestratora co 15 s: telefon z włączonym podglądem
 * (token podglądu), tokenem Firebase i żywą sesją dostaje sygnał `t=live`, gdy któraś osoba jego konta ma odczyt nowszy niż ten z ostatniego
 * pushu, a co 15 min puls (telefon przelicza wiek odczytu i pokazuje „brak nowych danych”). Wiadomość nie niesie wartości cukru: telefon pobiera
 * skrót z GET /v1/app/live. Odczyty ze strumienia Mongo trafiają do bazy po kilku sekundach, więc blokada zmienia się zwykle w ok. 20 s.
 * Token odrzucony przez FCM (`gone`) jest czyszczony; po innym błędzie telefon czeka minutę (bez zasypywania FCM w czasie awarii).
 */

export const LIVE_PUSH_EVERY_MS = 15_000;
export const LIVE_PUSH_HEARTBEAT_MS = 15 * 60_000;
const RETRY_AFTER_FAILURE_MS = 60_000;
/** FCM trzyma wiadomość dla telefonu offline najwyżej tyle; nowsza o tym samym kluczu zastępuje czekającą */
const TTL_SEC = 300;

const failedAt = new Map<string, number>();

export interface LivePushReport { sent: number; gone: number; failed: number; errors: string[] }

export async function pushLiveUpdates(ctx: Ctx): Promise<LivePushReport> {
  const report: LivePushReport = { sent: 0, gone: 0, failed: 0, errors: [] };
  const sender = ctx.appPush;
  if (!sender) return report;
  const now = ctx.clock.now();
  const rows = (await ctx.db.query(
    `SELECT d.id, d.push_token, d.live_pushed_at, d.live_push_reading_at,
            (SELECT max((g.data->'readings'->-1->>0)::bigint)
               FROM subscriptions s
               JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
               JOIN glucose_snapshots g ON g.instance_id = i.id
              WHERE s.account_id = d.account_id AND ${liveSubscriptionSql()}) AS last_reading_ms
       FROM app_devices d JOIN accounts a ON a.id = d.account_id
      WHERE d.revoked_at IS NULL AND d.live_token_hash IS NOT NULL AND d.push_token IS NOT NULL
        AND a.deleted_at IS NULL AND d.refresh_expires_at > $1`,
    [now],
  )).rows as { id: string; push_token: string; live_pushed_at: Date | null; live_push_reading_at: Date | null; last_reading_ms: string | null }[];
  for (const d of rows) {
    const lastMs = d.last_reading_ms == null ? null : Number(d.last_reading_ms);
    const newReading = lastMs != null && Number.isFinite(lastMs) && (!d.live_push_reading_at || lastMs > d.live_push_reading_at.getTime());
    const heartbeat = !d.live_pushed_at || now.getTime() - d.live_pushed_at.getTime() >= LIVE_PUSH_HEARTBEAT_MS;
    if (!newReading && !heartbeat) continue;
    const failed = failedAt.get(d.id);
    if (failed !== undefined && now.getTime() - failed < RETRY_AFTER_FAILURE_MS) continue;
    try {
      const r = await sender.send(d.push_token, { t: 'live' }, { ttlSec: TTL_SEC, collapseKey: 'live', priority: 'high' });
      if (r.ok) {
        failedAt.delete(d.id);
        report.sent += 1;
        await ctx.db.query(
          'UPDATE app_devices SET live_pushed_at=$2, live_push_reading_at=COALESCE($3, live_push_reading_at) WHERE id=$1',
          [d.id, now, newReading ? new Date(lastMs!) : null],
        );
      } else if (r.error === 'gone') {
        report.gone += 1;
        // token nieważny (aplikacja odinstalowana, dane wyczyszczone): telefon zgłosi nowy przy najbliższym uruchomieniu aplikacji
        await ctx.db.query('UPDATE app_devices SET push_token=NULL WHERE id=$1 AND push_token=$2', [d.id, d.push_token]);
      } else {
        report.failed += 1;
        failedAt.set(d.id, now.getTime());
      }
    } catch (e) {
      report.failed += 1;
      failedAt.set(d.id, now.getTime());
      report.errors.push(`live-push: ${(e as Error).message.slice(0, 80)}`);
    }
  }
  await pushTests(ctx, sender, now, report);
  if (report.sent || report.gone || report.failed) ctx.log.info({ ...report, errors: report.errors.length }, 'live push');
  return report;
}

/**
 * Testy z panelu (POST /v1/me/devices/:id/test): push `t=live` z `test=1` do telefonu, który o niego poproszono i jeszcze go nie dostał; telefon
 * pokazuje powiadomienie testowe i pobiera dane (panel widzi to jako „dotarło”). Także przy wyłączonym cukrze na blokadzie (wtedy bez pobrania).
 * `t=live` zamiast osobnego typu: aplikacja do 0.2.1 nie zna testu, ale pobiera dane, więc panel i tak potwierdza, że push dotarł.
 */
async function pushTests(ctx: Ctx, sender: NonNullable<Ctx['appPush']>, now: Date, report: LivePushReport): Promise<void> {
  const rows = (await ctx.db.query(
    `SELECT d.id, d.push_token FROM app_devices d JOIN accounts a ON a.id = d.account_id
      WHERE d.revoked_at IS NULL AND d.push_token IS NOT NULL AND a.deleted_at IS NULL
        AND d.test_requested_at IS NOT NULL AND (d.test_sent_at IS NULL OR d.test_sent_at < d.test_requested_at)`,
  )).rows as { id: string; push_token: string }[];
  for (const d of rows) {
    const key = `test:${d.id}`;
    const failed = failedAt.get(key);
    if (failed !== undefined && now.getTime() - failed < RETRY_AFTER_FAILURE_MS) continue;
    try {
      const r = await sender.send(d.push_token, { t: 'live', test: '1' }, { ttlSec: 120, collapseKey: 'test', priority: 'high' });
      if (r.ok) {
        failedAt.delete(key);
        report.sent += 1;
        await ctx.db.query('UPDATE app_devices SET test_sent_at=$2 WHERE id=$1', [d.id, now]);
      } else if (r.error === 'gone') {
        report.gone += 1;
        await ctx.db.query('UPDATE app_devices SET push_token=NULL WHERE id=$1 AND push_token=$2', [d.id, d.push_token]);
      } else {
        report.failed += 1;
        failedAt.set(key, now.getTime());
      }
    } catch (e) {
      report.failed += 1;
      failedAt.set(key, now.getTime());
      report.errors.push(`live-push test: ${(e as Error).message.slice(0, 80)}`);
    }
  }
}

/** testy: czyści pamięć błędów między przypadkami */
export function resetLivePushMemory(): void {
  failedAt.clear();
}
