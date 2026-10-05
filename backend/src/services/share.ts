import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { sha256Hex } from '../crypto/password.js';
import { DAY_MS } from '../domain/time.js';
import { agp, periodStats, type Pt } from './analysis.js';
import { audit } from './audit.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import type { Reading } from './glucose.js';

/*
 * Udostępnianie (Opieka › Udostępnianie). Link tylko do odczytu dla jednej osoby – bez logowania i bez konta:
 * - `now`: aktualny cukier ze strzałką, stan (w zakresie / niski / wysoki / brak danych) i wykres 3 h,
 * - `report`: raport z 14 dni dla lekarza (czas w zakresach, średnia, GMI, CV, AGP).
 * Ważność 1 / 7 / 30 / 90 / 365 dni albo bez limitu; opcjonalny PIN (4 cyfry, pokazywany raz, przy linku zapisany tylko
 * skrót) – 5 błędnych prób blokuje link na 15 min. W bazie skrót tokenu (wyszukiwanie) i token zaszyfrowany SecretBox
 * (rodzic może go skopiować), jak link szkolny. Link nie pokazuje adresu Nightscouta ani API secret.
 */

const MIN = 60_000;
const STALE_MS = 20 * MIN;
const CHART_MS = 3 * 60 * MIN;
const REPORT_DAYS = 14;
const MAX_LINKS = 20;
const PIN_TRIES = 5;
const LOCK_MS = 15 * MIN;

export const shareBody = z.object({
  label: z.string().trim().min(1).max(40),
  scope: z.enum(['now', 'report']),
  /** null = bez limitu */
  days: z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90), z.literal(365)]).nullable(),
  pin: z.boolean(),
}).strict();

interface LinkRow {
  id: string; account_id: string; instance_id: string; label: string; scope: 'now' | 'report'; token_hash: string; token_enc: string; pin_hash: string | null;
  created_at: Date; expires_at: Date | null; viewed_at: Date | null; views: number; pin_fails: number; locked_until: Date | null;
}
interface PersonRow { sub_id: string; instance_id: string; subdomain: string }

const tokenAad = (id: string) => `share_links.token:${id}`;
const pinHash = (token: string, pin: string) => sha256Hex(`share-pin:${token}:${pin}`);
const linkOf = (ctx: Ctx, token: string) => `${ctx.config.appUrl.replace(/\/$/, '')}/v/${token}`;
const personOf = (subdomain: string) => subdomain.charAt(0).toUpperCase() + subdomain.slice(1);
const unitsOf = (settings: Record<string, any> | null): 'mg/dl' | 'mmol' => ((settings?.instanceSettings?.units ?? settings?.units) === 'mmol' ? 'mmol' : 'mg/dl');
const tzOf = (settings: Record<string, any> | null, accountTz: string | null) =>
  [settings?.timezone, accountTz].find((x) => typeof x === 'string' && x && x !== 'UTC') ?? 'Europe/Warsaw';

async function people(ctx: Ctx, accountId: string): Promise<PersonRow[]> {
  return (await ctx.db.query(
    `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain
       FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
      WHERE s.account_id = $1 AND s.status <> 'deleted' AND NOT (s.status = 'scheduled_deletion' AND s.deletion_reason = 'gdpr')
      ORDER BY s.created_at, s.id`,
    [accountId],
  )).rows as PersonRow[];
}

function linkView(ctx: Ctx, l: LinkRow, list: PersonRow[], now: number) {
  const p = list.find((x) => x.instance_id === l.instance_id);
  return {
    id: l.id,
    subscriptionId: p?.sub_id ?? null,
    subdomain: p?.subdomain ?? '',
    label: l.label,
    scope: l.scope,
    url: linkOf(ctx, ctx.secretBox.decrypt(l.token_enc, tokenAad(l.id))),
    hasPin: !!l.pin_hash,
    createdAt: l.created_at,
    expiresAt: l.expires_at,
    expired: !!l.expires_at && new Date(l.expires_at).getTime() <= now,
    viewedAt: l.viewed_at,
    views: l.views,
  };
}

/** GET /v1/me/share – linki konta i kto jeszcze ma dostęp (odbiorcy alarmów dowolnego kanału, link szkolny, link awaryjny ICE). Czysty odczyt: wygasłe linki kasuje zadanie retention, nie ten GET. */
export async function listShare(ctx: Ctx, accountId: string) {
  const now = ctx.clock.now();
  const list = await people(ctx, accountId);
  const links = (await ctx.db.query('SELECT * FROM share_links WHERE account_id=$1 ORDER BY created_at DESC', [accountId])).rows as LinkRow[];
  // odbiorcy alarmów KONTA, każdego kanału (Telegram, SMS, push, e-mail – P15); w odpowiedzi pod historycznym kluczem `telegram`, żeby nie łamać kontraktu
  const recipients = (await ctx.db.query('SELECT name, enabled FROM alert_recipients WHERE account_id=$1 ORDER BY created_at', [accountId])).rows as { name: string; enabled: boolean }[];
  const school = list.length ? (await ctx.db.query(
    `SELECT instance_id, token_expires_at, viewed_at FROM school_cards WHERE instance_id = ANY($1::uuid[]) AND token_hash IS NOT NULL AND token_expires_at > $2`,
    [list.map((p) => p.instance_id), now],
  )).rows as { instance_id: string; token_expires_at: Date; viewed_at: Date | null }[] : [];
  // link awaryjny Karty ICE: tylko status (kiedy utworzony i otwierany), nigdy treść karty ani adres
  const ice = list.length ? (await ctx.db.query(
    `SELECT instance_id, link_created_at, last_viewed_at FROM ice_cards WHERE instance_id = ANY($1::uuid[]) AND token_hash IS NOT NULL`,
    [list.map((p) => p.instance_id)],
  )).rows as { instance_id: string; link_created_at: Date | null; last_viewed_at: Date | null }[] : [];
  return {
    people: list.map((p) => ({ subscriptionId: p.sub_id, instanceId: p.instance_id, subdomain: p.subdomain })),
    links: links.filter((l) => list.some((p) => p.instance_id === l.instance_id)).map((l) => linkView(ctx, l, list, now.getTime())),
    others: {
      telegram: recipients,
      school: school.map((s) => ({ subscriptionId: list.find((p) => p.instance_id === s.instance_id)!.sub_id, subdomain: list.find((p) => p.instance_id === s.instance_id)!.subdomain, expiresAt: s.token_expires_at, viewedAt: s.viewed_at })),
      ice: ice.map((c) => ({ subscriptionId: list.find((p) => p.instance_id === c.instance_id)!.sub_id, subdomain: list.find((p) => p.instance_id === c.instance_id)!.subdomain, createdAt: c.link_created_at, viewedAt: c.last_viewed_at })),
    },
    maxLinks: MAX_LINKS,
  };
}

/** POST /v1/me/share – nowy link; PIN (gdy zamówiony) wraca tylko w tej odpowiedzi */
export async function createShare(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof shareBody>) {
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  const list = await people(ctx, accountId);
  const p = list.find((x) => x.sub_id === sub.id);
  if (!p) throw new ProblemError(404, 'instance_not_found', 'No Nightscout instance for this subscription');
  const now = ctx.clock.now();
  const active = Number((await ctx.db.query('SELECT count(*)::int AS n FROM share_links WHERE account_id=$1 AND (expires_at IS NULL OR expires_at > $2)', [accountId, now])).rows[0].n);
  if (active >= MAX_LINKS) throw new ProblemError(409, 'share_limit_reached', `At most ${MAX_LINKS} active links – revoke one first`, { limit: MAX_LINKS });
  const token = randomBytes(24).toString('base64url');
  const pin = b.pin ? String(randomInt(0, 10_000)).padStart(4, '0') : null;
  const id = (await ctx.db.query('SELECT gen_random_uuid() AS id')).rows[0].id as string;
  await ctx.db.query(
    `INSERT INTO share_links(id, account_id, instance_id, label, scope, token_hash, token_enc, pin_hash, created_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, accountId, p.instance_id, b.label, b.scope, sha256Hex(token), ctx.secretBox.encrypt(token, tokenAad(id)), pin ? pinHash(token, pin) : null, now, b.days ? new Date(now.getTime() + b.days * DAY_MS) : null],
  );
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'share.link_created', entityType: 'instance', entityId: p.instance_id, meta: { scope: b.scope, days: b.days, pin: !!pin } });
  const row = (await ctx.db.query('SELECT * FROM share_links WHERE id=$1', [id])).rows[0] as LinkRow;
  return { link: linkView(ctx, row, list, now.getTime()), pin };
}

/** DELETE /v1/me/share/:id – link przestaje działać od razu */
export async function revokeShare(ctx: Ctx, accountId: string, id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new ProblemError(404, 'share_not_found', 'No such link');
  const r = (await ctx.db.query('DELETE FROM share_links WHERE id=$1 AND account_id=$2 RETURNING instance_id', [id, accountId])).rows[0] as { instance_id: string } | undefined;
  if (!r) throw new ProblemError(404, 'share_not_found', 'No such link');
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'share.link_revoked', entityType: 'instance', entityId: r.instance_id });
}

export type ShareStatus = 'ok' | 'low' | 'high' | 'stale' | 'none';
export function shareStatus(last: Reading | undefined, now: number): ShareStatus {
  if (!last) return 'none';
  if (now - last[0] > STALE_MS) return 'stale';
  return last[1] < 70 ? 'low' : last[1] > 180 ? 'high' : 'ok';
}

const samePin = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * GET /v1/share/:token – widok linku (publiczny). Nieznany / odwołany / wygasły = 404.
 * To samo 404 (nie 410: ten kod już oznacza martwy link i nie zdradza, czy konto żyje) gdy subskrypcja jest
 * zawieszona albo w `scheduled_deletion` (żądanie usunięcia i konto zawieszone do purge) albo konto ma `deleted_at`.
 * Link z PIN-em: bez nagłówka X-Share-Pin 401 `pin_required`, zły PIN 401 `pin_invalid`, po 5 błędach 429 `pin_locked`.
 */
export async function sharedView(ctx: Ctx, token: string, pin: string | undefined) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new ProblemError(404, 'not_found', 'This link does not work');
  const now = ctx.clock.now();
  const nowMs = now.getTime();
  const r = (await ctx.db.query(
    `SELECT l.*, i.subdomain, i.settings, a.timezone AS account_tz, g.data->'readings' AS readings
       FROM share_links l
       JOIN instances i ON i.id = l.instance_id
       JOIN subscriptions s ON s.id = i.subscription_id
       JOIN accounts a ON a.id = l.account_id
       LEFT JOIN glucose_snapshots g ON g.instance_id = l.instance_id
      WHERE l.token_hash = $1 AND (l.expires_at IS NULL OR l.expires_at > $2) AND i.status <> 'deleted'
        AND a.deleted_at IS NULL AND s.status NOT IN ('suspended', 'scheduled_deletion', 'deleted')`,
    [sha256Hex(token), now],
  )).rows[0] as (LinkRow & { subdomain: string; settings: Record<string, any> | null; account_tz: string | null; readings: Reading[] | null }) | undefined;
  if (!r) throw new ProblemError(404, 'not_found', 'This link does not work');
  if (r.pin_hash) {
    if (r.locked_until && new Date(r.locked_until).getTime() > nowMs) {
      throw new ProblemError(429, 'pin_locked', 'Too many wrong PINs – try again later', { retryAfterSeconds: Math.ceil((new Date(r.locked_until).getTime() - nowMs) / 1000) });
    }
    if (!pin) throw new ProblemError(401, 'pin_required', 'This link needs a PIN');
    // próba rezerwowana atomowo PRZED porównaniem, a piąta próba w TYM SAMYM zapytaniu ustawia blokadę: równoległe
    // zapytania nie zobaczą tego samego licznika i nie ma stanu „licznik pełny, blokady brak” (zablokowany na zawsze)
    const lockAt = new Date(nowMs + LOCK_MS);
    const att = (await ctx.db.query(
      `UPDATE share_links
          SET pin_fails = CASE WHEN pin_fails + 1 >= $3 THEN 0 ELSE pin_fails + 1 END,
              locked_until = CASE WHEN pin_fails + 1 >= $3 THEN $4 ELSE locked_until END
        WHERE id=$1 AND (locked_until IS NULL OR locked_until <= $2)
        RETURNING pin_fails, locked_until`,
      [r.id, now, PIN_TRIES, lockAt],
    )).rows[0] as { pin_fails: number; locked_until: Date | null } | undefined;
    if (!att) throw new ProblemError(429, 'pin_locked', 'Too many wrong PINs – try again later', { retryAfterSeconds: LOCK_MS / 1000 });
    const lastTry = !!att.locked_until && new Date(att.locked_until).getTime() > nowMs;
    if (!/^\d{4}$/.test(pin) || !samePin(pinHash(token, pin), r.pin_hash)) {
      if (lastTry) throw new ProblemError(429, 'pin_locked', 'Too many wrong PINs – try again later', { retryAfterSeconds: LOCK_MS / 1000 });
      throw new ProblemError(401, 'pin_invalid', 'Wrong PIN', { triesLeft: PIN_TRIES - att.pin_fails });
    }
    // dobry PIN (także jako piąta próba): licznik i blokada od zera
    await ctx.db.query('UPDATE share_links SET pin_fails=0, locked_until=NULL WHERE id=$1', [r.id]);
  }
  // licznik otwarć: najwyżej raz na 5 min (widok odświeża się co minutę)
  if (!r.viewed_at || nowMs - new Date(r.viewed_at).getTime() > 5 * MIN) await ctx.db.query('UPDATE share_links SET viewed_at=$2, views=views+1 WHERE id=$1', [r.id, now]);
  const readings = Array.isArray(r.readings) ? r.readings : [];
  const last = readings.at(-1);
  const prev = last ? [...readings].reverse().find(([t]) => t <= last[0] - 4 * MIN && t >= last[0] - 6 * MIN) : undefined;
  const status = shareStatus(last, nowMs);
  const base = {
    person: personOf(r.subdomain),
    label: r.label,
    scope: r.scope,
    units: unitsOf(r.settings),
    expiresAt: r.expires_at,
    current: {
      status,
      value: last && status !== 'none' ? last[1] : null,
      direction: last?.[2] ?? null,
      delta5: last && prev ? last[1] - prev[1] : null,
      at: last ? new Date(last[0]) : null,
    },
  };
  if (r.scope === 'now') {
    return { ...base, chart: readings.filter(([t]) => t >= nowMs - CHART_MS).map(([t, v]) => [t, v] as [number, number]), report: null };
  }
  const tz = tzOf(r.settings, r.account_tz);
  const to = nowMs;
  const from = to - REPORT_DAYS * DAY_MS;
  const pts = ((await ctx.db.query(
    `SELECT (extract(epoch FROM at) * 1000)::bigint AS t, mgdl FROM glucose_readings WHERE instance_id=$1 AND at >= $2 AND at <= $3 ORDER BY at`,
    [r.instance_id, new Date(from), new Date(to)],
  )).rows as { t: string; mgdl: number }[]).map((x) => [Number(x.t), x.mgdl] as Pt);
  const st = periodStats(pts, from, to, tz);
  return {
    ...base,
    chart: null,
    report: {
      days: REPORT_DAYS, from: new Date(from), to: new Date(to), timeZone: tz,
      readings: st.readings, activePct: st.activePct, bands: st.bands, mean: st.mean, gmi: st.gmi, cv: st.cv, hypos: st.hypos,
      agp: agp(pts, tz),
    },
  };
}
