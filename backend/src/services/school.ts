import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { sha256Hex } from '../crypto/password.js';
import { DAY_MS } from '../domain/time.js';
import { audit } from './audit.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import type { Reading } from './glucose.js';
import { liveSubscriptionSql } from './live-subscriptions.js';
import { hasEntitlement } from './plans.js';

/*
 * Pakiet szkolny (Opieka › Pakiet szkolny). Rodzic wypełnia kartę dziecka (klasa, co robić przy niskim / wysokim cukrze,
 * glukagon, telefony) i dostaje link dla nauczycielki – bez logowania. Widok nauczycielki: tylko stan (w porządku / niski /
 * wysoki / brak danych), aktualna wartość ze strzałką i instrukcja rodzica; żadnych wykresów ani liczb do interpretacji.
 * Rodzic może ukryć liczbę (`showValue` = false): wtedy API widoku nie wysyła wartości ani zmiany w 5 min, tylko stan i strzałkę.
 * Instrukcje pisze rodzic – GlucareHub nie udziela porad medycznych. Link można w każdej chwili wymienić albo wyłączyć,
 * a po SCHOOL_LINK_TTL_DAYS wygasa sam (404 jak wyłączony). W bazie tylko SHA-256 tokenu (wyszukiwanie) i token
 * zaszyfrowany SecretBox (rodzic może go skopiować) – wyciek bazy nie daje działających linków.
 */

const STALE_MS = 20 * 60_000;
const contact = z.object({ name: z.string().trim().min(1).max(40), phone: z.string().trim().min(3).max(30).regex(/^[0-9+()\s-]+$/) }).strict();
export const schoolBody = z.object({
  childName: z.string().trim().max(60),
  className: z.string().trim().max(40),
  condition: z.string().trim().max(120),
  lowText: z.string().trim().max(400),
  highText: z.string().trim().max(400),
  glucagon: z.string().trim().max(120),
  contacts: z.array(contact).max(4),
  lowThreshold: z.number().int().min(55).max(100),
  highThreshold: z.number().int().min(140).max(400),
  /** nauczycielka widzi liczbę; pominięte = bez zmian (nowa karta: true) */
  showValue: z.boolean().optional(),
}).strict();
export type SchoolBody = z.infer<typeof schoolBody>;

interface CardRow {
  instance_id: string; child_name: string; class_name: string; condition: string; low_text: string; high_text: string; glucagon: string;
  contacts: { name: string; phone: string }[]; low_threshold: number; high_threshold: number; show_value: boolean; token_at: Date | null; viewed_at: Date | null;
  token_hash: string | null; token_enc: string | null; token_expires_at: Date | null;
  /** jawny token sprzed migracji 021 – szyfruje go i kasuje sealLegacySchoolTokens */
  token: string | null;
}
interface PersonRow { sub_id: string; instance_id: string; subdomain: string; settings: Record<string, any> | null }

const unitsOf = (settings: Record<string, any> | null): 'mg/dl' | 'mmol' => ((settings?.instanceSettings?.units ?? settings?.units) === 'mmol' ? 'mmol' : 'mg/dl');
const linkOf = (ctx: Ctx, token: string) => `${ctx.config.appUrl.replace(/\/$/, '')}/s/${token}`;
/** Publiczne imię. Puste lub same białe znaki nie mogą odsłonić subdomeny Nightscouta. */
const publicChildName = (raw: string | null | undefined) => (raw ?? '').trim() || 'Dziecko';
const tokenAad = (instanceId: string) => `school_cards.token:${instanceId}`;
const tokenOf = (ctx: Ctx, c: CardRow) => (c.token_enc ? ctx.secretBox.decrypt(c.token_enc, tokenAad(c.instance_id)) : c.token);

function linkView(ctx: Ctx, c: CardRow | undefined) {
  const token = c?.token_hash ? tokenOf(ctx, c) : null;
  return c && token ? { url: linkOf(ctx, token), createdAt: c.token_at, viewedAt: c.viewed_at, expiresAt: c.token_expires_at } : null;
}

function cardView(ctx: Ctx, p: PersonRow, c: CardRow | undefined) {
  return {
    subscriptionId: p.sub_id,
    instanceId: p.instance_id,
    subdomain: p.subdomain,
    units: unitsOf(p.settings),
    card: {
      childName: c?.child_name ?? '',
      className: c?.class_name ?? '',
      condition: c?.condition ?? '',
      lowText: c?.low_text ?? '',
      highText: c?.high_text ?? '',
      glucagon: c?.glucagon ?? '',
      contacts: c?.contacts ?? [],
      lowThreshold: c?.low_threshold ?? 70,
      highThreshold: c?.high_threshold ?? 250,
      showValue: c?.show_value ?? true,
    },
    saved: !!c,
    link: linkView(ctx, c),
  };
}

async function people(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow[]> {
  return (await ctx.db.query(
    `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain, i.settings
       FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
      WHERE s.account_id = $1 AND ${liveSubscriptionSql()}
        AND ($2::uuid IS NULL OR s.id = $2) ORDER BY s.created_at, s.id`,
    [accountId, subscriptionId ?? null],
  )).rows as PersonRow[];
}

async function onePerson(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow> {
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  const p = (await people(ctx, accountId, sub.id))[0];
  if (!p) throw new ProblemError(404, 'instance_not_found', 'No Nightscout instance for this subscription');
  return p;
}

const cardOf = async (ctx: Ctx, instanceId: string) => (await ctx.db.query('SELECT * FROM school_cards WHERE instance_id=$1', [instanceId])).rows[0] as CardRow | undefined;

/** GET /v1/me/school – karta i link każdej osoby konta */
export async function listSchool(ctx: Ctx, accountId: string) {
  const list = await people(ctx, accountId);
  const cards = list.length ? (await ctx.db.query('SELECT * FROM school_cards WHERE instance_id = ANY($1::uuid[])', [list.map((p) => p.instance_id)])).rows as CardRow[] : [];
  return { items: list.map((p) => cardView(ctx, p, cards.find((c) => c.instance_id === p.instance_id))) };
}

/** PUT /v1/me/school – zapis karty (próg wysoki musi być wyżej niż niski) */
export async function saveSchool(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: SchoolBody) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  if (b.highThreshold <= b.lowThreshold + 40) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'highThreshold', code: 'order', message: 'High must be at least 40 above low' }] });
  const now = ctx.clock.now();
  await ctx.db.query(
    `INSERT INTO school_cards(instance_id, child_name, class_name, condition, low_text, high_text, glucagon, contacts, low_threshold, high_threshold, show_value, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($12::boolean, true),$11)
     ON CONFLICT (instance_id) DO UPDATE SET child_name=EXCLUDED.child_name, class_name=EXCLUDED.class_name, condition=EXCLUDED.condition,
       low_text=EXCLUDED.low_text, high_text=EXCLUDED.high_text, glucagon=EXCLUDED.glucagon, contacts=EXCLUDED.contacts,
       low_threshold=EXCLUDED.low_threshold, high_threshold=EXCLUDED.high_threshold, show_value=COALESCE($12::boolean, school_cards.show_value),
       updated_at=EXCLUDED.updated_at`,
    [p.instance_id, b.childName, b.className, b.condition, b.lowText, b.highText, b.glucagon, JSON.stringify(b.contacts), b.lowThreshold, b.highThreshold, now, b.showValue ?? null],
  );
  return cardView(ctx, p, await cardOf(ctx, p.instance_id));
}

/** POST /v1/me/school/link – nowy link dla nauczycielki (stary przestaje działać); także odnowienie wygasłego */
export async function createSchoolLink(ctx: Ctx, accountId: string, subscriptionId: string | undefined) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const token = randomBytes(24).toString('base64url');
  const expires = new Date(now.getTime() + ctx.config.schoolLinkTtlDays * DAY_MS);
  await ctx.db.query(
    `INSERT INTO school_cards(instance_id, child_name, token, token_hash, token_enc, token_at, token_expires_at, viewed_at, updated_at)
     VALUES ($1,$2,NULL,$3,$4,$5,$6,NULL,$5)
     ON CONFLICT (instance_id) DO UPDATE SET token=NULL, token_hash=EXCLUDED.token_hash, token_enc=EXCLUDED.token_enc, token_at=EXCLUDED.token_at,
       token_expires_at=EXCLUDED.token_expires_at, viewed_at=NULL, updated_at=EXCLUDED.updated_at`,
    [p.instance_id, '', sha256Hex(token), ctx.secretBox.encrypt(token, tokenAad(p.instance_id)), now, expires],
  );
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'school.link_created', entityType: 'instance', entityId: p.instance_id });
  return cardView(ctx, p, await cardOf(ctx, p.instance_id));
}

/** DELETE /v1/me/school/link – link przestaje działać */
export async function revokeSchoolLink(ctx: Ctx, accountId: string, subscriptionId: string | undefined) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  await ctx.db.query(
    `UPDATE school_cards SET token=NULL, token_hash=NULL, token_enc=NULL, token_at=NULL, token_expires_at=NULL, viewed_at=NULL, updated_at=$2 WHERE instance_id=$1`,
    [p.instance_id, now],
  );
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'school.link_revoked', entityType: 'instance', entityId: p.instance_id });
  return cardView(ctx, p, await cardOf(ctx, p.instance_id));
}

export type SchoolStatus = 'ok' | 'low' | 'high' | 'stale' | 'none';
/** stan dla nauczycielki z ostatniego odczytu (czysta funkcja) */
export function schoolStatus(last: Reading | undefined, low: number, high: number, now: number): SchoolStatus {
  if (!last) return 'none';
  if (now - last[0] > STALE_MS) return 'stale';
  return last[1] < low ? 'low' : last[1] > high ? 'high' : 'ok';
}

/**
 * GET /v1/school/:token – widok nauczycielki (publiczny, bez logowania; nieznany / wyłączony / wygasły link = 404).
 * Osobna ścieżka niż Udostępnianie. Ten sam 404 (nie 410), gdy subskrypcja jest zawieszona albo w `scheduled_deletion`,
 * albo konto ma `deleted_at` – link nie zdradza, że konto jeszcze istnieje. I tak samo, gdy osoba straciła Pakiet szkolny (`screen_school`, AUD-027).
 */
export async function teacherView(ctx: Ctx, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new ProblemError(404, 'not_found', 'This link does not work');
  const now = ctx.clock.now();
  const r = (await ctx.db.query(
    `SELECT c.*, s.id AS sub_id, i.subdomain, i.settings, i.status AS istatus, g.data->'readings' AS readings
       FROM school_cards c
       JOIN instances i ON i.id = c.instance_id
       JOIN subscriptions s ON s.id = i.subscription_id
       JOIN accounts a ON a.id = i.account_id
       LEFT JOIN glucose_snapshots g ON g.instance_id = c.instance_id
      WHERE c.token_hash = $1 AND c.token_expires_at > $2 AND i.status <> 'deleted'
        AND a.deleted_at IS NULL AND s.status NOT IN ('suspended', 'scheduled_deletion', 'deleted')`,
    [sha256Hex(token), now],
  )).rows[0] as (CardRow & { sub_id: string; subdomain: string; settings: Record<string, any> | null; istatus: string; readings: Reading[] | null }) | undefined;
  if (!r) throw new ProblemError(404, 'not_found', 'This link does not work');
  if (!(await hasEntitlement(ctx.db, r.sub_id, 'screen_school', now))) throw new ProblemError(404, 'not_found', 'This link does not work');
  if (!r.viewed_at || now.getTime() - new Date(r.viewed_at).getTime() > 5 * 60_000) await ctx.db.query('UPDATE school_cards SET viewed_at=$2 WHERE instance_id=$1', [r.instance_id, now]);
  const readings = Array.isArray(r.readings) ? r.readings : [];
  const last = readings.at(-1);
  const prev = last ? [...readings].reverse().find(([t]) => t <= last[0] - 4 * 60_000 && t >= last[0] - 6 * 60_000) : undefined;
  const status = schoolStatus(last, r.low_threshold, r.high_threshold, now.getTime());
  // ukryta liczba nie wychodzi z serwera wcale – ani wartość, ani zmiana w 5 min (stan i strzałka zostają)
  const showValue = r.show_value !== false;
  return {
    childName: publicChildName(r.child_name),
    className: r.class_name,
    units: unitsOf(r.settings),
    status,
    showValue,
    value: showValue && last && status !== 'none' ? last[1] : null,
    direction: last?.[2] ?? null,
    delta5: showValue && last && prev ? last[1] - prev[1] : null,
    at: last ? new Date(last[0]) : null,
    instruction: status === 'low' ? r.low_text : status === 'high' ? r.high_text : '',
    glucagon: r.glucagon,
    contacts: r.contacts ?? [],
    lowThreshold: r.low_threshold,
    highThreshold: r.high_threshold,
  };
}

/** jawne tokeny sprzed migracji 021 → szyfrogram + skrót, kolumna `token` zerowana (zadanie `retention`) */
export async function sealLegacySchoolTokens(ctx: Ctx, limit = 500): Promise<number> {
  const rows = (await ctx.db.query('SELECT instance_id, token FROM school_cards WHERE token IS NOT NULL LIMIT $1', [limit])).rows as { instance_id: string; token: string }[];
  let n = 0;
  for (const r of rows) {
    const u = await ctx.db.query(
      `UPDATE school_cards SET token_enc=$3, token_hash=COALESCE(token_hash, $4), token=NULL WHERE instance_id=$1 AND token=$2`,
      [r.instance_id, r.token, ctx.secretBox.encrypt(r.token, tokenAad(r.instance_id)), sha256Hex(r.token)],
    );
    n += u.rowCount ?? 0;
  }
  return n;
}
