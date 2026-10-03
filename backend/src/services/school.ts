import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { audit } from './audit.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import type { Reading } from './glucose.js';

/*
 * Pakiet szkolny (Opieka › Pakiet szkolny). Rodzic wypełnia kartę dziecka (klasa, co robić przy niskim / wysokim cukrze,
 * glukagon, telefony) i dostaje link dla nauczycielki – bez logowania. Widok nauczycielki: tylko stan (w porządku / niski /
 * wysoki / brak danych), aktualna wartość ze strzałką i instrukcja rodzica; żadnych wykresów ani liczb do interpretacji.
 * Instrukcje pisze rodzic – GlucoHost nie udziela porad medycznych. Link można w każdej chwili wymienić albo wyłączyć.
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
}).strict();
export type SchoolBody = z.infer<typeof schoolBody>;

interface CardRow {
  instance_id: string; child_name: string; class_name: string; condition: string; low_text: string; high_text: string; glucagon: string;
  contacts: { name: string; phone: string }[]; low_threshold: number; high_threshold: number; token: string | null; token_at: Date | null; viewed_at: Date | null;
}
interface PersonRow { sub_id: string; instance_id: string; subdomain: string; settings: Record<string, any> | null }

const unitsOf = (settings: Record<string, any> | null): 'mg/dl' | 'mmol' => ((settings?.instanceSettings?.units ?? settings?.units) === 'mmol' ? 'mmol' : 'mg/dl');
const personOf = (subdomain: string) => subdomain.charAt(0).toUpperCase() + subdomain.slice(1);
const linkOf = (ctx: Ctx, token: string) => `${ctx.config.appUrl.replace(/\/$/, '')}/s/${token}`;
/** Publiczne imię. Puste lub same białe znaki nie mogą odsłonić subdomeny Nightscouta. */
const publicChildName = (raw: string | null | undefined) => (raw ?? '').trim() || 'Dziecko';

function cardView(ctx: Ctx, p: PersonRow, c: CardRow | undefined) {
  return {
    subscriptionId: p.sub_id,
    instanceId: p.instance_id,
    subdomain: p.subdomain,
    units: unitsOf(p.settings),
    card: {
      childName: c?.child_name || personOf(p.subdomain),
      className: c?.class_name ?? '',
      condition: c?.condition ?? '',
      lowText: c?.low_text ?? '',
      highText: c?.high_text ?? '',
      glucagon: c?.glucagon ?? '',
      contacts: c?.contacts ?? [],
      lowThreshold: c?.low_threshold ?? 70,
      highThreshold: c?.high_threshold ?? 250,
    },
    saved: !!c,
    link: c?.token ? { url: linkOf(ctx, c.token), createdAt: c.token_at, viewedAt: c.viewed_at } : null,
  };
}

async function people(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow[]> {
  return (await ctx.db.query(
    `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain, i.settings
       FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
      WHERE s.account_id = $1 AND s.status <> 'deleted' AND NOT (s.status = 'scheduled_deletion' AND s.deletion_reason = 'gdpr')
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
    `INSERT INTO school_cards(instance_id, child_name, class_name, condition, low_text, high_text, glucagon, contacts, low_threshold, high_threshold, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (instance_id) DO UPDATE SET child_name=EXCLUDED.child_name, class_name=EXCLUDED.class_name, condition=EXCLUDED.condition,
       low_text=EXCLUDED.low_text, high_text=EXCLUDED.high_text, glucagon=EXCLUDED.glucagon, contacts=EXCLUDED.contacts,
       low_threshold=EXCLUDED.low_threshold, high_threshold=EXCLUDED.high_threshold, updated_at=EXCLUDED.updated_at`,
    [p.instance_id, b.childName, b.className, b.condition, b.lowText, b.highText, b.glucagon, JSON.stringify(b.contacts), b.lowThreshold, b.highThreshold, now],
  );
  return cardView(ctx, p, await cardOf(ctx, p.instance_id));
}

/** POST /v1/me/school/link – nowy link dla nauczycielki (stary przestaje działać) */
export async function createSchoolLink(ctx: Ctx, accountId: string, subscriptionId: string | undefined) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const token = randomBytes(24).toString('base64url');
  await ctx.db.query(
    `INSERT INTO school_cards(instance_id, child_name, token, token_at, viewed_at, updated_at) VALUES ($1,$2,$3,$4,NULL,$4)
     ON CONFLICT (instance_id) DO UPDATE SET token=EXCLUDED.token, token_at=EXCLUDED.token_at, viewed_at=NULL, updated_at=EXCLUDED.updated_at`,
    [p.instance_id, personOf(p.subdomain), token, now],
  );
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'school.link_created', entityType: 'instance', entityId: p.instance_id });
  return cardView(ctx, p, await cardOf(ctx, p.instance_id));
}

/** DELETE /v1/me/school/link – link przestaje działać */
export async function revokeSchoolLink(ctx: Ctx, accountId: string, subscriptionId: string | undefined) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  await ctx.db.query('UPDATE school_cards SET token=NULL, token_at=NULL, viewed_at=NULL, updated_at=$2 WHERE instance_id=$1', [p.instance_id, now]);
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

/** GET /v1/school/:token – widok nauczycielki (publiczny, bez logowania; nieznany / wyłączony link = 404) */
export async function teacherView(ctx: Ctx, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new ProblemError(404, 'not_found', 'This link does not work');
  const r = (await ctx.db.query(
    `SELECT c.*, i.subdomain, i.settings, i.status AS istatus, g.data->'readings' AS readings
       FROM school_cards c JOIN instances i ON i.id = c.instance_id LEFT JOIN glucose_snapshots g ON g.instance_id = c.instance_id
      WHERE c.token = $1 AND i.status <> 'deleted'`,
    [token],
  )).rows[0] as (CardRow & { subdomain: string; settings: Record<string, any> | null; istatus: string; readings: Reading[] | null }) | undefined;
  if (!r) throw new ProblemError(404, 'not_found', 'This link does not work');
  const now = ctx.clock.now();
  if (!r.viewed_at || now.getTime() - new Date(r.viewed_at).getTime() > 5 * 60_000) await ctx.db.query('UPDATE school_cards SET viewed_at=$2 WHERE instance_id=$1', [r.instance_id, now]);
  const readings = Array.isArray(r.readings) ? r.readings : [];
  const last = readings.at(-1);
  const prev = last ? [...readings].reverse().find(([t]) => t <= last[0] - 4 * 60_000 && t >= last[0] - 6 * 60_000) : undefined;
  const status = schoolStatus(last, r.low_threshold, r.high_threshold, now.getTime());
  return {
    childName: publicChildName(r.child_name),
    className: r.class_name,
    units: unitsOf(r.settings),
    status,
    value: last && status !== 'none' ? last[1] : null,
    direction: last?.[2] ?? null,
    delta5: last && prev ? last[1] - prev[1] : null,
    at: last ? new Date(last[0]) : null,
    instruction: status === 'low' ? r.low_text : status === 'high' ? r.high_text : '',
    glucagon: r.glucagon,
    contacts: r.contacts ?? [],
    lowThreshold: r.low_threshold,
    highThreshold: r.high_threshold,
  };
}
