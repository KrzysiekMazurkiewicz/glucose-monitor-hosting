import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { personUnits } from '../domain/glucose-units.js';
import { extendPhoneSession } from './app-auth.js';
import { ProblemError } from './errors.js';
import type { Direction, Reading } from './glucose.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

/*
 * Cukier na blokadzie i widżet telefonu (plan-mobile.md, A9 na Androidzie). Telefon pyta GET /v1/app/live po pushu z Firebase (app-live-push.ts:
 * po każdym nowym odczycie i co 15 min) albo sam, zapasowo – także przy zamkniętej aplikacji. Nie używa sesji telefonu: token odświeżania jest
 * rotowany i jego druga kopia w module telefonu odłączyłaby telefon przy ponownym użyciu.
 * Dostaje token podglądu `ghl1.<id telefonu>.<32 losowe bajty>`: tylko do odczytu, tylko na tej trasie, ważny, dopóki telefon ma żywą sesję
 * (nieodłączony, sesja nie wygasła, konto nie usunięte). W bazie tylko SHA-256 (migracja 070). Odpowiedź to lekki skrót: bieżący odczyt, zmiana na 5 min,
 * ostatnie 3 h do mini-wykresu i trwający alarm każdej osoby, z ETag (304, gdy nic się nie zmieniło).
 */

export const APP_LIVE_PREFIX = 'ghl1.';
const LIVE_RE = /^ghl1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/;
/** mini-wykres: ostatnie 3 godziny */
export const LIVE_SPARK_MS = 3 * 3_600_000;
const LAST_SEEN_EVERY_MS = 5 * 60_000;
const MIN5 = 5 * 60_000;
/** kolejność ważności alarmów: który trwający alarm osoby pokazać (jak baner „Dziś” w aplikacji) */
const SEVERITY = ['urgent_low', 'no_data', 'low', 'fast_drop', 'high', 'loop_stale', 'sensor_ending', 'phone_battery'];

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sameHash = (a: string, b: string | null | undefined) => !!b && a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

export interface LiveItem {
  subscriptionId: string;
  subdomain: string;
  units: 'mg/dl' | 'mmol';
  /** pobieranie z Nightscouta zawodzi od ostatniego udanego razu */
  unreachable: boolean;
  /** ostatni odczyt; `delta5` = zmiana na 5 min (mg/dL) albo null, gdy brak odczytu sprzed 4–11 min */
  current: { value: number; direction: Direction; delta5: number | null; at: string } | null;
  /** [czas ms, mg/dL] z ostatnich 3 h, rosnąco */
  spark: [number, number][];
  /** najważniejszy trwający alarm osoby; `ackedBy` = kto kliknął „Zajmuję się” */
  alarm: { rule: string; since: string; ackedBy: string | null } | null;
}

/** `Authorization: Bearer ghl1.…` albo null */
export function liveBearerToken(authz: string | undefined): string | null {
  if (typeof authz !== 'string') return null;
  const m = /^bearer\s+(\S+)\s*$/i.exec(authz);
  return m && m[1]!.startsWith(APP_LIVE_PREFIX) ? m[1]! : null;
}

/** POST /v1/app/device/live-token: nowy token podglądu tego telefonu; poprzedni przestaje działać */
export async function issueLiveToken(ctx: Ctx, deviceId: string): Promise<{ token: string }> {
  const token = `${APP_LIVE_PREFIX}${deviceId}.${randomBytes(32).toString('base64url')}`;
  const r = await ctx.db.query(
    'UPDATE app_devices SET live_token_hash=$2, live_token_at=$3, live_pushed_at=NULL, live_push_reading_at=NULL WHERE id=$1 AND revoked_at IS NULL RETURNING id',
    [deviceId, sha(token), ctx.clock.now()],
  );
  if (!r.rows[0]) throw new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again');
  return { token };
}

/** DELETE /v1/app/device/live-token: wyłączenie podglądu na blokadzie; bez tokenu też 204 */
export async function revokeLiveToken(ctx: Ctx, deviceId: string): Promise<void> {
  await ctx.db.query('UPDATE app_devices SET live_token_hash=NULL, live_token_at=NULL, live_pushed_at=NULL, live_push_reading_at=NULL WHERE id=$1', [deviceId]);
}

/**
 * Token podglądu → konto. Zły format, nieznany albo zastąpiony token → 401 `invalid_token`; telefon odłączony, sesja po terminie albo konto usunięte →
 * 401 `session_revoked` (usługa telefonu zatrzymuje się i prosi o ponowne zalogowanie). Stan telefonu zdradza dopiero token o zgodnym skrócie.
 */
export async function authenticateLive(ctx: Ctx, token: string): Promise<{ accountId: string; deviceId: string }> {
  const m = LIVE_RE.exec(token);
  if (!m) throw new ProblemError(401, 'invalid_token', 'Invalid live token');
  const d = (await ctx.db.query(
    `SELECT d.id, d.account_id, d.revoked_at, d.refresh_expires_at, d.live_token_hash, d.last_seen_at, a.role, a.deleted_at
       FROM app_devices d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1`,
    [m[1]],
  )).rows[0];
  if (!d || !sameHash(sha(token), d.live_token_hash)) throw new ProblemError(401, 'invalid_token', 'Invalid live token');
  const now = ctx.clock.now();
  if (d.revoked_at || d.deleted_at || d.role !== 'customer' || new Date(d.refresh_expires_at).getTime() <= now.getTime()) {
    throw new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again');
  }
  if (now.getTime() - new Date(d.last_seen_at).getTime() > LAST_SEEN_EVERY_MS) {
    await ctx.db.query('UPDATE app_devices SET last_seen_at=$2 WHERE id=$1', [d.id, now]);
  }
  // telefon, który pobiera podgląd, żyje: jego sesja się przesuwa (raz na dobę), więc nie przestanie po cichu dzwonić przy alarmach
  await extendPhoneSession(ctx.db, d.id, now);
  return { accountId: d.account_id, deviceId: d.id };
}

/** zmiana na 5 min jak w aplikacji (mobile/src/domain/glucose.ts): ostatni odczyt względem odczytu sprzed 4–11 min, przeliczona na 5 min */
export function deltaPer5(readings: readonly Reading[]): number | null {
  const last = readings[readings.length - 1];
  if (!last) return null;
  for (let i = readings.length - 2; i >= 0; i -= 1) {
    const prev = readings[i]!;
    const dt = last[0] - prev[0];
    if (dt < 4 * 60_000) continue;
    if (dt > 11 * 60_000) return null;
    return Math.round((((last[1] - prev[1]) * MIN5) / dt) * 10) / 10;
  }
  return null;
}

/** skrót jednej osoby z odczytów migawki; odczyty z przyszłości (zły zegar telefonu z sensorem) są pomijane */
export function liveItemOf(
  row: { subscriptionId: string; subdomain: string; units: 'mg/dl' | 'mmol'; unreachable: boolean; readings: readonly Reading[] },
  alarm: LiveItem['alarm'],
  now: number,
): LiveItem {
  const readings = row.readings.filter(([t]) => t <= now + 60_000);
  const last = readings[readings.length - 1];
  return {
    subscriptionId: row.subscriptionId,
    subdomain: row.subdomain,
    units: row.units,
    unreachable: row.unreachable,
    current: last ? { value: last[1], direction: last[2] ?? null, delta5: deltaPer5(readings), at: new Date(last[0]).toISOString() } : null,
    spark: readings.filter(([t]) => t >= now - LIVE_SPARK_MS).map(([t, v]): [number, number] => [t, v]),
    alarm,
  };
}

/** GET /v1/app/live: osoby konta w tej samej kolejności co GET /v1/me/glucose; `etag` liczony z treści (bez czasu serwera) */
export async function getLiveView(ctx: Ctx, accountId: string): Promise<{ items: LiveItem[]; etag: string }> {
  const now = ctx.clock.now().getTime();
  const rows = (await ctx.db.query(
    `SELECT s.id AS subscription_id, i.id AS instance_id, i.subdomain, i.settings, g.data->'readings' AS readings, g.fetched_at, g.error_at
       FROM subscriptions s
       JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE s.account_id = $1 AND ${liveSubscriptionSql()}
      ORDER BY s.created_at, s.id`,
    [accountId],
  )).rows;
  const ids = rows.map((r) => r.instance_id as string);
  const states = ids.length
    ? ((await ctx.db.query('SELECT instance_id, rule, since, acked_by FROM alert_state WHERE instance_id = ANY($1::uuid[])', [ids])).rows as {
        instance_id: string; rule: string; since: Date; acked_by: string | null;
      }[])
    : [];
  const alarmOf = (instanceId: string): LiveItem['alarm'] => {
    const mine = states.filter((s) => s.instance_id === instanceId && SEVERITY.includes(s.rule));
    mine.sort((a, b) => SEVERITY.indexOf(a.rule) - SEVERITY.indexOf(b.rule));
    const top = mine[0];
    return top ? { rule: top.rule, since: new Date(top.since).toISOString(), ackedBy: top.acked_by } : null;
  };
  const items = rows.map((r) => {
    return liveItemOf(
      {
        subscriptionId: r.subscription_id as string,
        subdomain: r.subdomain as string,
        units: personUnits(r.settings),
        unreachable: !!r.error_at && (!r.fetched_at || (r.error_at as Date).getTime() > (r.fetched_at as Date).getTime()),
        readings: Array.isArray(r.readings) ? (r.readings as Reading[]) : [],
      },
      alarmOf(r.instance_id as string),
      now,
    );
  });
  const etag = `W/"${createHash('sha1').update(JSON.stringify(items)).digest('base64url').slice(0, 22)}"`;
  return { items, etag };
}
