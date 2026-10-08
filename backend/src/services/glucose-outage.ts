import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { audit } from './audit.js';
import { enqueueEmail } from './outbox.js';

/** Kolejny mail „awaria trwa” najwcześniej po tym czasie od poprzedniego (także gdy awaria wróci zaraz po końcu). */
export const GLUCOSE_OUTAGE_MAIL_COOLDOWN_MS = 60 * 60_000;
/** Awaria skończona po tylu ms przebiegów bez masowego błędu – pojedynczy zdrowy tick w środku awarii nie daje pary maili. */
export const GLUCOSE_OUTAGE_RECOVERY_MS = 10 * 60_000;
const STATE_PREFIX = 'glucose_fetch_outage';

export interface GlucoseOutageReport {
  /** w tym ticku masowa awaria pobierania */
  mass: boolean;
  failed: number;
  attempted: number;
}

interface OutageState {
  /** początek trwającej awarii (null = brak awarii) */
  since: string | null;
  /** ostatni tick z masową awarią */
  lastMassAt: string | null;
  /** ostatni mail o awarii (odstęp GLUCOSE_OUTAGE_MAIL_COOLDOWN_MS) */
  lastSentAt: string | null;
  /** o tej awarii poszedł mail – po powrocie idzie mail „koniec” */
  notified: boolean;
}

/** Jedna zepsuta instancja (np. konfiguracja klienta) nie wyzwala: co najmniej `minFailed` z błędem i co najmniej połowa odpytanych w ticku. */
export function massFetchFailure(r: { polled: number; failed: number }, minFailed: number): boolean {
  return r.failed >= minFailed && r.failed * 2 >= r.polled + r.failed;
}

/**
 * Masowa awaria pobierania z Nightscoutów (AUD-030): wiele instancji tego hosta naraz z błędem pobrania to awaria po stronie serwisu
 * (sieć Dockera, Mongo, timeouty), a nie wielu rodzin. Operator dostaje jeden sygnał zamiast dowiadywać się z fali alarmów rodzin:
 * log `error` w każdym ticku awarii (same liczby i czas, bez subdomen), mail na `glucoseOutage.alertEmail` na początku i co
 * GLUCOSE_OUTAGE_MAIL_COOLDOWN_MS, póki trwa, oraz mail „koniec” po GLUCOSE_OUTAGE_RECOVERY_MS bez masowego błędu (tylko gdy o awarii
 * poszedł mail). Błąd zadania w heartbeat dokłada scheduler. Alarmów rodzin to nie zmienia. Stan w `admin_settings` (klucz per HOST_ID),
 * nie w pamięci; zwykły tick bez trwającej awarii tylko go czyta.
 */
export async function checkGlucoseOutage(ctx: Ctx, r: { polled: number; failed: number }): Promise<GlucoseOutageReport> {
  const key = `${STATE_PREFIX}:${ctx.config.hostId}`;
  const rep: GlucoseOutageReport = { mass: massFetchFailure(r, ctx.config.glucoseOutage.minFailed), failed: r.failed, attempted: r.polled + r.failed };
  if (!rep.mass && !parseState((await ctx.db.query(`SELECT value FROM admin_settings WHERE key=$1`, [key])).rows[0]?.value).since) return rep;
  const to = ctx.config.glucoseOutage.alertEmail;
  await withTx(ctx.db, async (tx) => {
    const now = ctx.clock.now();
    const stamp = now.toISOString();
    await tx.query(`INSERT INTO admin_settings(key, value, updated_at) VALUES ($1, '{}'::jsonb, $2) ON CONFLICT (key) DO NOTHING`, [key, now]);
    const state = parseState((await tx.query(`SELECT value FROM admin_settings WHERE key=$1 FOR UPDATE`, [key])).rows[0]?.value);
    const ago = (iso: string | null) => (iso ? now.getTime() - Date.parse(iso) : Infinity);
    if (rep.mass) {
      const since = state.since ?? stamp;
      const mail = !to ? 'no_address' : ago(state.lastSentAt) < GLUCOSE_OUTAGE_MAIL_COOLDOWN_MS ? 'cooldown' : 'sent';
      if (to && mail === 'sent') {
        await enqueueEmail(tx, now, {
          to, template: 'glucose_fetch_outage', dedupeKey: `glucose-outage:${ctx.config.hostId}:${stamp}`,
          payload: { locale: 'pl', hostId: ctx.config.hostId, failed: rep.failed, attempted: rep.attempted, since },
        });
        await audit(tx, now, { actorType: 'system', action: 'glucose_outage.alert_sent', entityType: 'admin_settings', entityId: key, meta: { failed: rep.failed, attempted: rep.attempted, since } });
      }
      await saveState(tx, key, now, { since, lastMassAt: stamp, lastSentAt: mail === 'sent' ? stamp : state.lastSentAt, notified: state.notified || mail === 'sent' });
      ctx.log.error({ task: 'glucoseOutage', failed: rep.failed, attempted: rep.attempted, since, mail }, 'glucose poll: mass fetch failure');
      return;
    }
    // bez masowego błędu w tym ticku, ale awaria trwała: koniec dopiero po oknie bez błędów
    if (ago(state.lastMassAt) < GLUCOSE_OUTAGE_RECOVERY_MS) return;
    const over = state.notified && to ? 'sent' : 'skipped';
    if (to && over === 'sent') {
      await enqueueEmail(tx, now, {
        to, template: 'glucose_fetch_outage_over', dedupeKey: `glucose-outage-over:${ctx.config.hostId}:${stamp}`,
        payload: { locale: 'pl', hostId: ctx.config.hostId, since: state.since, until: state.lastMassAt },
      });
      await audit(tx, now, { actorType: 'system', action: 'glucose_outage.over_sent', entityType: 'admin_settings', entityId: key, meta: { since: state.since, until: state.lastMassAt } });
    }
    await saveState(tx, key, now, { since: null, lastMassAt: null, lastSentAt: state.lastSentAt, notified: false });
    ctx.log.info({ task: 'glucoseOutage', since: state.since, until: state.lastMassAt, mail: over }, 'glucose poll: mass fetch failure over');
  });
  return rep;
}

/** stan z bazy; brak wiersza, stary albo uszkodzony stan = brak awarii */
function parseState(v: unknown): OutageState {
  const o: Record<string, unknown> = v && typeof v === 'object' ? Object.fromEntries(Object.entries(v)) : {};
  const iso = (x: unknown) => (typeof x === 'string' && Number.isFinite(Date.parse(x)) ? x : null);
  return { since: iso(o.since), lastMassAt: iso(o.lastMassAt), lastSentAt: iso(o.lastSentAt), notified: o.notified === true };
}

async function saveState(tx: Queryable, key: string, now: Date, value: OutageState): Promise<void> {
  await tx.query(`UPDATE admin_settings SET value=$2::jsonb, updated_at=$3 WHERE key=$1`, [key, JSON.stringify(value), now]);
}
