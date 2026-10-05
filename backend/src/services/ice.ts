import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { sha256Hex } from '../crypto/password.js';
import { DAY_MS } from '../domain/time.js';
import { audit } from './audit.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import { assertScreenEntitled, hasEntitlement } from './plans.js';

/*
 * Karta ICE (Opieka › Karta ICE). Karta na wypadek, gdy osoba nie może sama powiedzieć, co jej pomaga: co robić, na co jest uczulona,
 * jakie leki bierze, do kogo dzwonić. Właściciel wypełnia ją w panelu i dostaje link awaryjny tylko do odczytu (kod QR do wydruku), który
 * ratownik albo przechodzień otwiera bez logowania. Wzorzec: Pakiet szkolny (`school.ts`), osobne tabele i trasy.
 *
 * Zasady (decyzje właściciela):
 *  - Każda grupa pól ma przełącznik „pokazuj na publicznej karcie” (`publicFields`). Widok publiczny i PODGLĄD właściciela przechodzą przez tę
 *    samą funkcję `publicCard`, więc podgląd to dokładnie to, co zobaczy obca osoba. Pole ukryte albo puste wychodzi jako `null` / `[]`
 *    (serwer nie zdradza, czy ukryte pole ma treść).
 *  - Link: 24 losowe bajty (192 bity), w bazie SHA-256 + szyfrogram SecretBox (jak link szkolny), jeden aktywny na osobę, nowy unieważnia stary,
 *    wyłączenie jednym wywołaniem. Tworzenie wymaga jawnej zgody (`consent: true`). Link nie wygasa sam (karta ma działać na wydruku po latach).
 *  - Widok publiczny: 404 jednakowy dla nieznanego, wyłączonego i zablokowanego linku. Działa także po utracie ekranu `screen_ice` przez plan
 *    i przy zawieszonej subskrypcji (karta bezpieczeństwa nie znika przez zaległą opłatę), czyli przez cały okres przechowywania danych
 *    (`RETENTION_DAYS`, domyślnie 60 dni od zawieszenia). Przestaje działać, gdy konto przechodzi w usuwanie (`scheduled_deletion`, z powodu
 *    retencji albo RODO), i dla usuniętego konta, instancji i subskrypcji `deleted`: po dezaktywacji nikt nie aktualizuje karty, a dane zdrowotne
 *    nie powinny wisieć pod publicznym adresem dłużej, niż je przechowujemy. Po odnowieniu planu w oknie ostrzeżenia link działa znowu.
 *  - Trasy właściciela sprawdzają `screen_ice` na serwerze (`assertScreenEntitled`). Wyjątek: wyłączenie linku jest zawsze dozwolone (prywatność).
 *  - Zdarzenia utworzenia i unieważnienia linku trafiają do audytu (bez treści karty). Bez adresów IP i user-agentów: tylko licznik otwarć i czas ostatniego.
 *  - GlucareHub nie udziela porad medycznych: treść karty pisze właściciel.
 */

export const ICE_SCREEN = 'ice';
export const DIABETES_TYPES = ['type1', 'type2', 'other', 'unspecified'] as const;
export const ICE_LANGS = ['pl', 'en'] as const;
/** Grupy pól z przełącznikiem „publicznie”. Kolejność = kolejność na karcie. */
export const PUBLIC_KEYS = ['name', 'birthDate', 'diabetesType', 'helps', 'equipment', 'allergies', 'medications', 'doctor', 'contacts', 'notes'] as const;
export type PublicKey = (typeof PUBLIC_KEYS)[number];
export type PublicFields = Record<PublicKey, boolean>;
/** Domyślnie publiczne: imię, typ cukrzycy, co pomaga, sprzęt, alergie, leki, kontakty. Domyślnie ukryte: data urodzenia, lekarz, uwagi. */
export const DEFAULT_PUBLIC: PublicFields = {
  name: true, birthDate: false, diabetesType: true, helps: true, equipment: true, allergies: true, medications: true, doctor: false, contacts: true, notes: false,
};

/** Telefon: cyfry, opcjonalny `+` na początku, spacje i myślniki przy wpisie. Zapis znormalizowany (bez spacji i myślników), 6 do 15 cyfr. */
export function normalizePhone(raw: string): string | null {
  const s = raw.trim();
  if (!/^\+?[0-9 -]+$/.test(s)) return null;
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  return `${s.startsWith('+') ? '+' : ''}${digits}`;
}

const noNul = (s: string) => !s.includes('\u0000');
const txt = (max: number) => z.string().trim().max(max).refine(noNul, { message: 'invalid_characters' });
const phone = z.string().trim().max(30).transform((s, ctx) => {
  const n = normalizePhone(s);
  if (n === null) { ctx.addIssue({ code: 'custom', message: 'invalid_phone' }); return z.NEVER; }
  return n;
});
const optionalPhone = z.string().trim().max(30).transform((s, ctx) => {
  if (s === '') return '';
  const n = normalizePhone(s);
  if (n === null) { ctx.addIssue({ code: 'custom', message: 'invalid_phone' }); return z.NEVER; }
  return n;
});
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => {
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d;
}, { message: 'invalid_date' });
const publicFieldsSchema = z.object({
  name: z.boolean(), birthDate: z.boolean(), diabetesType: z.boolean(), helps: z.boolean(), equipment: z.boolean(),
  allergies: z.boolean(), medications: z.boolean(), doctor: z.boolean(), contacts: z.boolean(), notes: z.boolean(),
}).strict();

export const iceBody = z.object({
  fullName: z.string().trim().min(1).max(80).refine(noNul, { message: 'invalid_characters' }),
  birthDate: isoDate.nullable(),
  diabetesType: z.enum(DIABETES_TYPES),
  helps: txt(1000),
  equipment: txt(300),
  allergies: txt(300),
  medications: txt(500),
  doctorName: txt(80),
  doctorPhone: optionalPhone,
  contacts: z.array(z.object({ name: z.string().trim().min(1).max(60).refine(noNul, { message: 'invalid_characters' }), relation: txt(40), phone }).strict()).max(5),
  notes: txt(500),
  lang: z.enum(ICE_LANGS),
  /** pominięte = bez zmian (nowa karta: ustawienia domyślne) */
  publicFields: publicFieldsSchema.optional(),
}).strict();
export type IceBody = z.infer<typeof iceBody>;

/** Zgoda na utworzenie linku: bez niej API nie tworzy linku. */
export const iceLinkBody = z.object({ consent: z.literal(true) }).strict();
export type IceLinkBody = z.infer<typeof iceLinkBody>;

interface IceContact { name: string; relation: string; phone: string }
interface IceRow {
  instance_id: string; full_name: string; birth_date_text: string | null; diabetes_type: (typeof DIABETES_TYPES)[number]; helps_text: string; equipment: string;
  allergies: string; medications: string; doctor_name: string; doctor_phone: string; contacts: IceContact[]; notes: string; lang: (typeof ICE_LANGS)[number];
  public_fields: Partial<PublicFields> | null; token_hash: string | null; token_enc: string | null; link_created_at: Date | null; last_viewed_at: Date | null;
  view_count: number; updated_at: Date;
}
interface PersonRow { sub_id: string; instance_id: string; subdomain: string; sub_status: string }

const SELECT_ROW = `SELECT c.*, c.birth_date::text AS birth_date_text FROM ice_cards c`;
const tokenAad = (instanceId: string) => `ice_cards.token:${instanceId}`;
const linkOf = (ctx: Ctx, token: string) => `${ctx.config.appUrl.replace(/\/$/, '')}/i/${token}`;
const tokenOf = (ctx: Ctx, c: IceRow) => (c.token_enc ? ctx.secretBox.decrypt(c.token_enc, tokenAad(c.instance_id)) : null);
const nz = (s: string | null | undefined) => ((s ?? '').trim() ? (s as string) : null);

const publicFieldsOf = (row: Pick<IceRow, 'public_fields'>): PublicFields => ({ ...DEFAULT_PUBLIC, ...(row.public_fields ?? {}) });

/**
 * Widok publiczny karty: WYŁĄCZNIE grupy pól z przełącznikiem „publicznie”. Jedyne miejsce, które składa tę odpowiedź: używa go zarówno
 * `GET /v1/ice/:token`, jak i podgląd właściciela (`preview`), więc podgląd = to, co zobaczy obca osoba. Ukryte albo puste = `null` / `[]`.
 */
export function publicCard(row: IceRow) {
  const pf = publicFieldsOf(row);
  const doctorOn = pf.doctor && (row.doctor_name.trim() || row.doctor_phone);
  return {
    lang: row.lang,
    name: pf.name ? nz(row.full_name) : null,
    birthDate: pf.birthDate ? row.birth_date_text : null,
    diabetesType: pf.diabetesType && row.diabetes_type !== 'unspecified' ? row.diabetes_type : null,
    helps: pf.helps ? nz(row.helps_text) : null,
    equipment: pf.equipment ? nz(row.equipment) : null,
    allergies: pf.allergies ? nz(row.allergies) : null,
    medications: pf.medications ? nz(row.medications) : null,
    doctor: doctorOn ? { name: row.doctor_name, phone: row.doctor_phone } : null,
    contacts: pf.contacts ? row.contacts : [],
    notes: pf.notes ? nz(row.notes) : null,
    updatedAt: row.updated_at,
  };
}
export type IcePublicCard = ReturnType<typeof publicCard>;

function cardFields(row: IceRow | undefined) {
  return {
    fullName: row?.full_name ?? '',
    birthDate: row?.birth_date_text ?? null,
    diabetesType: row?.diabetes_type ?? ('unspecified' as const),
    helps: row?.helps_text ?? '',
    equipment: row?.equipment ?? '',
    allergies: row?.allergies ?? '',
    medications: row?.medications ?? '',
    doctorName: row?.doctor_name ?? '',
    doctorPhone: row?.doctor_phone ?? '',
    contacts: row?.contacts ?? [],
    notes: row?.notes ?? '',
    lang: row?.lang ?? ('pl' as const),
    publicFields: row ? publicFieldsOf(row) : { ...DEFAULT_PUBLIC },
  };
}

function iceView(ctx: Ctx, p: PersonRow, row: IceRow | undefined) {
  const token = row?.token_hash ? tokenOf(ctx, row) : null;
  return {
    subscriptionId: p.sub_id,
    instanceId: p.instance_id,
    subdomain: p.subdomain,
    card: cardFields(row),
    saved: !!row,
    // `active`: czy adres odpowiada obcej osobie. Konto w usuwaniu (retencja) widzi swoją kartę i może wyłączyć link, ale widok publiczny jest wtedy wyłączony.
    link: row && token ? { url: linkOf(ctx, token), createdAt: row.link_created_at, lastViewedAt: row.last_viewed_at, viewCount: row.view_count, active: p.sub_status !== 'scheduled_deletion' } : null,
    preview: row ? publicCard(row) : null,
  };
}

async function people(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow[]> {
  return (await ctx.db.query(
    `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain, s.status AS sub_status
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

const cardOf = async (ctx: Ctx, instanceId: string) => (await ctx.db.query(`${SELECT_ROW} WHERE c.instance_id=$1`, [instanceId])).rows[0] as IceRow | undefined;

const validation = (field: string, code: string, message: string) =>
  new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field, code, message }] });

/**
 * GET /v1/me/ice – karty osób konta. Bez `subscriptionId`: osoby, których subskrypcja ma ekran `screen_ice`; gdy konto ma osoby, a żadna
 * nie ma ekranu: 403 `screen_not_entitled`. Z `subscriptionId`: jedna osoba (brak ekranu = 403, nieznana = 404).
 */
export async function listIce(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const now = ctx.clock.now();
  if (subscriptionId) {
    const p = await onePerson(ctx, accountId, subscriptionId);
    await assertScreenEntitled(ctx.db, p.sub_id, ICE_SCREEN, now);
    return { items: [iceView(ctx, p, await cardOf(ctx, p.instance_id))] };
  }
  const list = await people(ctx, accountId);
  const entitled: PersonRow[] = [];
  for (const p of list) if (await hasEntitlement(ctx.db, p.sub_id, `screen_${ICE_SCREEN}`, now)) entitled.push(p);
  if (list.length && !entitled.length) await assertScreenEntitled(ctx.db, list[0]!.sub_id, ICE_SCREEN, now);
  const rows = entitled.length ? (await ctx.db.query(`${SELECT_ROW} WHERE c.instance_id = ANY($1::uuid[])`, [entitled.map((p) => p.instance_id)])).rows as IceRow[] : [];
  return { items: entitled.map((p) => iceView(ctx, p, rows.find((c) => c.instance_id === p.instance_id))) };
}

/** PUT /v1/me/ice – zapis karty. `publicFields` pominięte = bez zmian (nowa karta: domyślne). Link i licznik się nie zmieniają. */
export async function saveIce(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: IceBody) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  await assertScreenEntitled(ctx.db, p.sub_id, ICE_SCREEN, now);
  if (b.birthDate) {
    // dzień później niż „dziś” w UTC: człowiek urodzony dziś rano w Polsce to jeszcze wczoraj w UTC
    const maxDay = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
    if (b.birthDate < '1900-01-01' || b.birthDate > maxDay) throw validation('birthDate', 'out_of_range', 'Birth date out of range');
  }
  await ctx.db.query(
    `INSERT INTO ice_cards(instance_id, full_name, birth_date, diabetes_type, helps_text, equipment, allergies, medications, doctor_name, doctor_phone,
                           contacts, notes, lang, public_fields, updated_at)
     VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14::jsonb,$15)
     ON CONFLICT (instance_id) DO UPDATE SET full_name=EXCLUDED.full_name, birth_date=EXCLUDED.birth_date, diabetes_type=EXCLUDED.diabetes_type,
       helps_text=EXCLUDED.helps_text, equipment=EXCLUDED.equipment, allergies=EXCLUDED.allergies, medications=EXCLUDED.medications,
       doctor_name=EXCLUDED.doctor_name, doctor_phone=EXCLUDED.doctor_phone, contacts=EXCLUDED.contacts, notes=EXCLUDED.notes, lang=EXCLUDED.lang,
       public_fields=COALESCE($16::jsonb, ice_cards.public_fields), updated_at=EXCLUDED.updated_at`,
    [p.instance_id, b.fullName, b.birthDate, b.diabetesType, b.helps, b.equipment, b.allergies, b.medications, b.doctorName, b.doctorPhone,
      JSON.stringify(b.contacts), b.notes, b.lang, JSON.stringify(b.publicFields ?? DEFAULT_PUBLIC), now, b.publicFields ? JSON.stringify(b.publicFields) : null],
  );
  return iceView(ctx, p, await cardOf(ctx, p.instance_id));
}

/**
 * POST /v1/me/ice/link – nowy link awaryjny (stary przestaje działać). Wymaga zapisanej karty z imieniem i jawnej zgody właściciela
 * (`consent: true`). Zapisuje audyt `ice.link_created` (bez treści karty). Licznik otwarć i „ostatnio otwarty” zaczynają od zera.
 */
export async function createIceLink(ctx: Ctx, accountId: string, subscriptionId: string | undefined, _b: IceLinkBody) {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  await assertScreenEntitled(ctx.db, p.sub_id, ICE_SCREEN, now);
  const row = await cardOf(ctx, p.instance_id);
  if (!row || !row.full_name.trim()) throw validation('card', 'required', 'Save the card with a name before creating the link');
  const token = randomBytes(24).toString('base64url');
  await ctx.db.query(
    `UPDATE ice_cards SET token_hash=$2, token_enc=$3, link_created_at=$4, last_viewed_at=NULL, view_count=0 WHERE instance_id=$1`,
    [p.instance_id, sha256Hex(token), ctx.secretBox.encrypt(token, tokenAad(p.instance_id)), now],
  );
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'ice.link_created', entityType: 'instance', entityId: p.instance_id, meta: { consent: true } });
  return iceView(ctx, p, await cardOf(ctx, p.instance_id));
}

/**
 * DELETE /v1/me/ice/link – link przestaje działać. Zawsze dozwolone, także po utracie ekranu `screen_ice` przez plan (prywatność: właściciel
 * musi móc wyłączyć publiczny link). Odpowiedź bez treści karty: bez ekranu nie zwracamy danych ekranu.
 */
export async function revokeIceLink(ctx: Ctx, accountId: string, subscriptionId: string | undefined): Promise<void> {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const r = await ctx.db.query(
    `UPDATE ice_cards SET token_hash=NULL, token_enc=NULL, link_created_at=NULL, last_viewed_at=NULL, view_count=0 WHERE instance_id=$1 AND token_hash IS NOT NULL`,
    [p.instance_id],
  );
  if (r.rowCount) await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'ice.link_revoked', entityType: 'instance', entityId: p.instance_id });
}

/**
 * GET /v1/ice/:token – karta dla ratownika (publiczna, bez logowania). Nieznany, wyłączony i zablokowany link dają ten sam 404.
 * Nie sprawdza `screen_ice` (karta bezpieczeństwa działa także po zmianie planu i przy zawieszeniu). Blokuje: usunięte konto, usuniętą instancję,
 * subskrypcję `deleted` oraz każde `scheduled_deletion` (retencja po 60 dniach zawieszenia albo żądanie RODO). Zlicza otwarcie (licznik i czas), bez IP i user-agenta.
 */
export async function icePublicView(ctx: Ctx, token: string): Promise<IcePublicCard> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new ProblemError(404, 'not_found', 'This link does not work');
  const now = ctx.clock.now();
  const r = (await ctx.db.query(
    `SELECT c.*, c.birth_date::text AS birth_date_text
       FROM ice_cards c
       JOIN instances i ON i.id = c.instance_id
       JOIN subscriptions s ON s.id = i.subscription_id
       JOIN accounts a ON a.id = i.account_id
      WHERE c.token_hash = $1 AND i.status <> 'deleted' AND a.deleted_at IS NULL
        AND s.status NOT IN ('deleted', 'scheduled_deletion')`,
    [sha256Hex(token)],
  )).rows[0] as IceRow | undefined;
  if (!r) throw new ProblemError(404, 'not_found', 'This link does not work');
  await ctx.db.query('UPDATE ice_cards SET view_count = view_count + 1, last_viewed_at = $2 WHERE instance_id = $1', [r.instance_id, now]);
  return publicCard(r);
}
