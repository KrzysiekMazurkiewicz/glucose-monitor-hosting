import { z } from 'zod';
import { DEFAULT_BRAND, brandToken } from '../config.js';
import type { Ctx } from '../ctx.js';
import { MGDL_PER_MMOL } from '../domain/glucose-units.js';
import { ProblemError } from './errors.js';
import { csvCell, target } from './journal.js';
import { assertScreenEntitled } from './plans.js';

/*
 * Zdrowie › Leki i pomiary (funkcja planu `screen_meds`). Dane per osoba (subskrypcja), jak Dziennik i Terapia, wszystko zawężone do
 * account_id z sesji; osobę wybiera `subscriptionId` (jak inne /v1/me/*). Każde dodanie i każda zmiana sprawdza uprawnienie ekranu po stronie
 * serwera (`assertScreenEntitled`): menu ukrywa niewykupiony ekran tylko w interfejsie. Bez ekranu działa: eksport CSV (własne dane zabiera się
 * zawsze), odczyt widoku tylko do odczytu i usunięcie pojedynczego wpisu (decyzja właściciela 9.10.2026). Własność zasobu sprawdzana zawsze.
 *
 * Granica z Dziennikiem i Nightscoutem (świadomie bez dublowania):
 *  - Dziennik (`journal_entries`) i `ns_treatments` zostają źródłem dawek insuliny dla pętli (bolus do posiłku i korekta), węglowodanów,
 *    ruchu i HbA1c. Te wpisy idą do Nightscouta i do Raportów.
 *  - Tu: własna lista leków osoby (także insulina długodziałająca i doustne) z dziennikiem przyjęć oraz pomiary dodatkowe obok cukru
 *    (glukoza z palca, masa ciała, ciśnienie, ketony, temperatura). NIC stąd nie trafia do Nightscouta ani do statystyk Raportów.
 *  - HbA1c nie ma tu własnej tabeli: widok łączy wpisy `hba1c` z Dziennika (tylko do odczytu w tym API; zapis idzie przez /v1/me/journal),
 *    żeby wartość była jedna i Raporty ją widziały.
 * Czas: zapis w UTC (timestamptz), strefę osoby zwraca widok (`timeZone`). Wpis z przyszłości najwyżej 5 minut do przodu.
 */

const DAY = 86_400_000;
const FUTURE_SLACK_MS = 5 * 60_000;
const PAST_LIMIT_DAYS = 1095;
const MAX_MEDICATIONS = 60;
const MAX_ITEMS = 1000;

export const MED_KINDS = ['insulin_rapid', 'insulin_long', 'oral', 'other'] as const;
export const MED_UNITS = ['u', 'mg', 'ml', 'tab'] as const;
export const READING_TYPES = ['glucose', 'weight', 'blood_pressure', 'ketones', 'temperature'] as const;
export const GLUCOSE_UNITS = ['mg/dl', 'mmol'] as const;
export const MEDS_FILTER_KINDS = ['intake', ...READING_TYPES, 'hba1c'] as const;
export type MedKind = (typeof MED_KINDS)[number];
export type MedUnit = (typeof MED_UNITS)[number];
export type ReadingType = (typeof READING_TYPES)[number];

/** największa dawka jednorazowa per jednostka (sufit rozsądku, nie zalecenie) */
const DOSE_MAX: Record<MedUnit, number> = { u: 300, mg: 10_000, ml: 500, tab: 100 };
const FIXED_UNIT = { weight: 'kg', blood_pressure: 'mmhg', ketones: 'mmol/l', temperature: 'c' } as const;

interface Rule { min: number; max: number; decimals: number }
const RULES = {
  'glucose:mg/dl': { min: 20, max: 800, decimals: 0 },
  'glucose:mmol': { min: 1.1, max: 44.4, decimals: 1 },
  weight: { min: 1, max: 500, decimals: 1 },
  ketones: { min: 0, max: 20, decimals: 1 },
  temperature: { min: 30, max: 45, decimals: 1 },
  systolic: { min: 50, max: 300, decimals: 0 },
  diastolic: { min: 30, max: 200, decimals: 0 },
} satisfies Record<string, Rule>;

type Issue = { path: string; message: string };
/** błąd walidacji w tym samym kształcie co zod: 422 validation_error z listą pól */
function fail(issues: Issue[]): never {
  throw new z.ZodError(issues.map((i) => ({ code: z.ZodIssueCode.custom, path: [i.path], message: i.message })));
}

const hasAtMostDecimals = (v: number, d: number) => {
  const k = 10 ** d;
  return Math.abs(v * k - Math.round(v * k)) < 1e-7;
};

export function doseIssues(dose: number, unit: MedUnit, path: string): Issue[] {
  if (!(dose > 0) || dose > DOSE_MAX[unit]) return [{ path, message: `dose must be greater than 0 and at most ${DOSE_MAX[unit]}` }];
  if (!hasAtMostDecimals(dose, 2)) return [{ path, message: 'at most 2 decimal places' }];
  return [];
}

/** reguły pomiaru per typ i jednostka (jedna funkcja dla zapisu, zmiany i testów) */
export function readingIssues(r: { type: ReadingType; value: number; value2?: number | null; unit: string }): Issue[] {
  const out: Issue[] = [];
  const check = (v: number, rule: Rule, path: string) => {
    if (!Number.isFinite(v) || v < rule.min || v > rule.max) out.push({ path, message: `value must be between ${rule.min} and ${rule.max}` });
    else if (!hasAtMostDecimals(v, rule.decimals)) out.push({ path, message: rule.decimals === 0 ? 'a whole number is required' : `at most ${rule.decimals} decimal place` });
  };
  if (r.type === 'glucose') {
    if (r.unit !== 'mg/dl' && r.unit !== 'mmol') out.push({ path: 'unit', message: 'unit must be mg/dl or mmol' });
    else check(r.value, RULES[`glucose:${r.unit}`], 'value');
  } else {
    if (r.unit !== FIXED_UNIT[r.type]) out.push({ path: 'unit', message: `the unit of ${r.type} is ${FIXED_UNIT[r.type]}` });
    if (r.type === 'blood_pressure') check(r.value, RULES.systolic, 'value');
    else check(r.value, RULES[r.type], 'value');
  }
  if (r.type === 'blood_pressure') {
    if (r.value2 == null) out.push({ path: 'value2', message: 'the diastolic pressure is required' });
    else {
      check(r.value2, RULES.diastolic, 'value2');
      if (!out.length && r.value <= r.value2) out.push({ path: 'value2', message: 'the systolic pressure must be higher than the diastolic' });
    }
  } else if (r.value2 != null) out.push({ path: 'value2', message: 'value2 is only for blood pressure' });
  return out;
}

const note = z.string().trim().max(200).nullable().optional();
const atField = z.string().datetime({ offset: true });
const money = z.number().finite();

export const medicationBody = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(MED_KINDS),
  unit: z.enum(MED_UNITS),
  defaultDose: money.nullable().optional(),
}).strict().superRefine((v, c) => {
  if (v.defaultDose != null) for (const i of doseIssues(v.defaultDose, v.unit, 'defaultDose')) c.addIssue({ code: z.ZodIssueCode.custom, path: [i.path], message: i.message });
});
export const medicationPatch = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(MED_KINDS),
  unit: z.enum(MED_UNITS),
  defaultDose: money.nullable(),
  archived: z.boolean(),
}).partial().strict();

export const intakeBody = z.object({
  medicationId: z.string().uuid(),
  /** brak = teraz (szybki zapis jednym kliknięciem) */
  at: atField.optional(),
  /** brak = domyślna dawka leku */
  dose: money.optional(),
  note,
}).strict();
export const intakePatch = z.object({ at: atField, dose: money, note }).partial().strict();

export const readingBody = z.object({
  type: z.enum(READING_TYPES),
  at: atField.optional(),
  value: money,
  value2: money.nullable().optional(),
  /** tylko glukoza (domyślnie jednostki instancji); pozostałe typy mają jedną stałą jednostkę */
  unit: z.string().max(10).optional(),
  note,
}).strict();
export const readingPatch = z.object({ at: atField, value: money, value2: money.nullable(), unit: z.string().max(10), note }).partial().strict();

export const medsViewQuery = z.object({
  subscriptionId: z.string().uuid().optional(),
  from: atField.optional(),
  to: atField.optional(),
  days: z.coerce.number().int().min(1).max(366).optional(),
  kinds: z.string().max(200).optional(),
}).strict();
export const medsExportQuery = z.object({
  subscriptionId: z.string().uuid().optional(),
  days: z.coerce.number().int().min(1).max(PAST_LIMIT_DAYS).default(90),
}).strict();

const isUuid = (id: string) => z.string().uuid().safeParse(id).success;
const num = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));
const round1 = (n: number) => Math.round(n * 10) / 10;

function assertAt(ctx: Ctx, atMs: number) {
  const now = ctx.clock.now().getTime();
  if (Number.isNaN(atMs) || atMs > now + FUTURE_SLACK_MS || atMs < now - PAST_LIMIT_DAYS * DAY) {
    throw new ProblemError(422, 'meds_at_out_of_range', 'The time must not be more than 5 minutes ahead nor older than 3 years');
  }
}

/** osoba z sesji + uprawnienie ekranu (403 screen_not_entitled) */
async function entitledTarget(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const t = await target(ctx, accountId, subscriptionId);
  await assertScreenEntitled(ctx.db, t.subscriptionId, 'meds', ctx.clock.now());
  return t;
}

/** osoba zasobu: przy zmianie z uprawnieniem ekranu, przy usunięciu bez niego (decyzja właściciela 9.10.2026) – żywa osoba konta zawsze */
const ownerOf = (ctx: Ctx, accountId: string, subscriptionId: string, change: boolean) =>
  change ? entitledTarget(ctx, accountId, subscriptionId) : target(ctx, accountId, subscriptionId);

// ------------------------------------------------------------------------------------------------ DTO
interface MedRow { id: string; name: string; kind: MedKind; unit: MedUnit; default_dose: string | null; archived_at: Date | null; created_at: Date; subscription_id: string }
interface IntakeRow { id: string; at: Date; medication_id: string; dose: string; note: string | null; med_name: string; med_kind: MedKind; med_unit: MedUnit }
interface ReadingRow { id: string; at: Date; type: ReadingType; value: string; value2: string | null; unit: string; note: string | null }

export const medicationOut = (r: MedRow) => ({
  id: r.id, name: r.name, kind: r.kind, unit: r.unit, defaultDose: num(r.default_dose), archived: !!r.archived_at, createdAt: r.created_at.toISOString(),
});
const intakeOut = (r: IntakeRow) => ({
  id: r.id, source: 'meds' as const, kind: 'intake' as const, at: r.at.toISOString(), medicationId: r.medication_id,
  medication: { name: r.med_name, kind: r.med_kind, unit: r.med_unit }, dose: Number(r.dose), unit: r.med_unit, note: r.note,
});
const readingOut = (r: ReadingRow) => {
  const value = Number(r.value);
  return {
    id: r.id, source: 'meds' as const, kind: 'reading' as const, type: r.type, at: r.at.toISOString(), value, value2: num(r.value2), unit: r.unit,
    /** glukoza zawsze także w mg/dL (do porównań); przeliczenie raz, z jednej stałej, bez zaokrąglania wartości zapisanej */
    valueMgdl: r.type === 'glucose' ? (r.unit === 'mmol' ? round1(value * MGDL_PER_MMOL) : value) : null,
    note: r.note,
  };
};

// ------------------------------------------------------------------------------------------------ widok
function parseKinds(raw: string | undefined): Set<string> | null {
  if (!raw) return null;
  const parts = raw.split(',').map((x) => x.trim()).filter(Boolean);
  const bad = parts.filter((p) => !(MEDS_FILTER_KINDS as readonly string[]).includes(p));
  if (bad.length) fail([{ path: 'kinds', message: `unknown kind(s): ${bad.join(', ')}` }]);
  return new Set(parts);
}

/** GET /v1/me/meds – leki osoby, lista wpisów w zakresie (przyjęcia, pomiary, HbA1c z Dziennika), ostatnie przyjęcie każdego leku; bez ekranu tylko do odczytu */
export async function getMedsView(ctx: Ctx, accountId: string, q: z.infer<typeof medsViewQuery>) {
  const t = await target(ctx, accountId, q.subscriptionId);
  const now = ctx.clock.now().getTime();
  const to = q.to ? Date.parse(q.to) : now + FUTURE_SLACK_MS;
  const from = q.from ? Date.parse(q.from) : to - (q.days ?? 7) * DAY;
  if (!(from < to)) fail([{ path: 'from', message: 'from must be earlier than to' }]);
  if (to - from > 366 * DAY) throw new ProblemError(422, 'meds_range_too_long', 'The range can be at most 366 days');
  const kinds = parseKinds(q.kinds);
  const want = (k: string) => !kinds || kinds.has(k);
  const f = new Date(from);
  const e = new Date(to);
  const lim = MAX_ITEMS + 1;

  const meds = (await ctx.db.query(
    `SELECT * FROM medications WHERE account_id=$1 AND subscription_id=$2 ORDER BY (archived_at IS NOT NULL), lower(name), id`,
    [accountId, t.subscriptionId],
  )).rows as MedRow[];
  const lastIntakes = Object.fromEntries((await ctx.db.query(
    `SELECT medication_id, max(at) AS last FROM med_intakes WHERE account_id=$1 AND subscription_id=$2 GROUP BY medication_id`,
    [accountId, t.subscriptionId],
  )).rows.map((r) => [r.medication_id as string, (r.last as Date).toISOString()]));

  const intakes = want('intake')
    ? (await ctx.db.query(
        `SELECT i.id, i.at, i.medication_id, i.dose, i.note, m.name AS med_name, m.kind AS med_kind, m.unit AS med_unit
           FROM med_intakes i JOIN medications m ON m.id=i.medication_id
          WHERE i.account_id=$1 AND i.subscription_id=$2 AND i.at >= $3 AND i.at <= $4 ORDER BY i.at DESC, i.id LIMIT $5`,
        [accountId, t.subscriptionId, f, e, lim],
      )).rows as IntakeRow[]
    : [];
  const types = READING_TYPES.filter((x) => want(x));
  const readings = types.length
    ? (await ctx.db.query(
        `SELECT id, at, type, value, value2, unit, note FROM measurements
          WHERE account_id=$1 AND subscription_id=$2 AND at >= $3 AND at <= $4 AND type = ANY($5::text[]) ORDER BY at DESC, id LIMIT $6`,
        [accountId, t.subscriptionId, f, e, types, lim],
      )).rows as ReadingRow[]
    : [];
  const hba1c = want('hba1c')
    ? (await ctx.db.query(
        `SELECT id, at, value, note FROM journal_entries WHERE account_id=$1 AND subscription_id=$2 AND kind='hba1c' AND at >= $3 AND at <= $4 ORDER BY at DESC, id LIMIT $5`,
        [accountId, t.subscriptionId, f, e, lim],
      )).rows
    : [];

  const items = [
    ...intakes.map(intakeOut),
    ...readings.map(readingOut),
    ...hba1c.map((r) => ({ id: r.id as string, source: 'journal' as const, kind: 'hba1c' as const, at: (r.at as Date).toISOString(), value: Number(r.value), note: (r.note as string | null) ?? null })),
  ].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  return {
    subscriptionId: t.subscriptionId, subdomain: t.subdomain, units: t.units, timeZone: t.timeZone,
    from: f.toISOString(), to: e.toISOString(),
    medications: meds.map(medicationOut),
    lastIntakes,
    items: items.slice(0, MAX_ITEMS),
    truncated: items.length > MAX_ITEMS,
  };
}

// ------------------------------------------------------------------------------------------------ leki
async function ownMedication(ctx: Ctx, accountId: string, id: string, change = true): Promise<MedRow> {
  if (!isUuid(id)) throw new ProblemError(404, 'medication_not_found', 'No such medication');
  const r = (await ctx.db.query('SELECT * FROM medications WHERE id=$1 AND account_id=$2', [id, accountId])).rows[0] as MedRow | undefined;
  if (!r) throw new ProblemError(404, 'medication_not_found', 'No such medication');
  await ownerOf(ctx, accountId, r.subscription_id, change);
  return r;
}

export async function createMedication(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof medicationBody>) {
  const t = await entitledTarget(ctx, accountId, subscriptionId);
  const count = Number((await ctx.db.query('SELECT count(*)::int AS n FROM medications WHERE subscription_id=$1', [t.subscriptionId])).rows[0].n);
  if (count >= MAX_MEDICATIONS) throw new ProblemError(409, 'too_many_medications', `At most ${MAX_MEDICATIONS} medications per person (archive the ones you no longer use)`);
  const now = ctx.clock.now();
  const r = await ctx.db.query(
    `INSERT INTO medications(account_id, subscription_id, name, kind, unit, default_dose, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *`,
    [accountId, t.subscriptionId, b.name, b.kind, b.unit, b.defaultDose ?? null, now],
  );
  return { status: 201, body: medicationOut(r.rows[0] as MedRow) };
}

export async function updateMedication(ctx: Ctx, accountId: string, id: string, p: z.infer<typeof medicationPatch>) {
  const cur = await ownMedication(ctx, accountId, id);
  const next = {
    name: p.name ?? cur.name, kind: p.kind ?? cur.kind, unit: p.unit ?? cur.unit,
    defaultDose: p.defaultDose !== undefined ? p.defaultDose : num(cur.default_dose),
  };
  const check = medicationBody.safeParse(next);
  if (!check.success) throw check.error;
  const archived = p.archived === undefined ? cur.archived_at : p.archived ? cur.archived_at ?? ctx.clock.now() : null;
  const r = await ctx.db.query(
    `UPDATE medications SET name=$3, kind=$4, unit=$5, default_dose=$6, archived_at=$7, updated_at=$8 WHERE id=$1 AND account_id=$2 RETURNING *`,
    [id, accountId, next.name, next.kind, next.unit, next.defaultDose ?? null, archived, ctx.clock.now()],
  );
  return medicationOut(r.rows[0] as MedRow);
}

/** lek z historią przyjęć nie znika po cichu: 409 `medication_in_use`, archiwizacja zachowuje historię */
export async function deleteMedication(ctx: Ctx, accountId: string, id: string) {
  await ownMedication(ctx, accountId, id, false);
  const used = (await ctx.db.query('SELECT 1 FROM med_intakes WHERE medication_id=$1 LIMIT 1', [id])).rowCount;
  if (used) throw new ProblemError(409, 'medication_in_use', 'This medication has recorded intakes: archive it instead of deleting');
  await ctx.db.query('DELETE FROM medications WHERE id=$1 AND account_id=$2', [id, accountId]);
}

// ------------------------------------------------------------------------------------------------ przyjęcia
async function ownIntake(ctx: Ctx, accountId: string, id: string, change = true): Promise<IntakeRow & { subscription_id: string }> {
  if (!isUuid(id)) throw new ProblemError(404, 'intake_not_found', 'No such intake');
  const r = (await ctx.db.query(
    `SELECT i.id, i.at, i.medication_id, i.dose, i.note, i.subscription_id, m.name AS med_name, m.kind AS med_kind, m.unit AS med_unit
       FROM med_intakes i JOIN medications m ON m.id=i.medication_id WHERE i.id=$1 AND i.account_id=$2`,
    [id, accountId],
  )).rows[0] as (IntakeRow & { subscription_id: string }) | undefined;
  if (!r) throw new ProblemError(404, 'intake_not_found', 'No such intake');
  await ownerOf(ctx, accountId, r.subscription_id, change);
  return r;
}

const isUnique = (e: unknown, constraint: string) => (e as { code?: string; constraint?: string })?.code === '23505' && (e as { constraint?: string }).constraint === constraint;

export async function createIntake(ctx: Ctx, accountId: string, b: z.infer<typeof intakeBody>) {
  if (!isUuid(b.medicationId)) throw new ProblemError(404, 'medication_not_found', 'No such medication');
  const med = (await ctx.db.query('SELECT * FROM medications WHERE id=$1 AND account_id=$2', [b.medicationId, accountId])).rows[0] as MedRow | undefined;
  if (!med) throw new ProblemError(404, 'medication_not_found', 'No such medication');
  const t = await entitledTarget(ctx, accountId, med.subscription_id);
  if (med.archived_at) throw new ProblemError(409, 'medication_archived', 'This medication is archived: restore it to record an intake');
  const dose = b.dose ?? num(med.default_dose);
  if (dose == null) fail([{ path: 'dose', message: 'a dose is required (this medication has no default dose)' }]);
  const issues = doseIssues(dose, med.unit, 'dose');
  if (issues.length) fail(issues);
  const now = ctx.clock.now();
  const atMs = b.at ? Date.parse(b.at) : now.getTime();
  assertAt(ctx, atMs);
  try {
    const r = await ctx.db.query(
      `INSERT INTO med_intakes(account_id, subscription_id, medication_id, at, dose, note, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id, at, medication_id, dose, note`,
      [accountId, t.subscriptionId, med.id, new Date(atMs), dose, b.note || null, now],
    );
    return { status: 201, body: intakeOut({ ...(r.rows[0] as IntakeRow), med_name: med.name, med_kind: med.kind, med_unit: med.unit }) };
  } catch (e) {
    if (isUnique(e, 'med_intakes_dedupe_uq')) throw new ProblemError(409, 'intake_duplicate', 'The same intake (medication, time and dose) is already recorded');
    throw e;
  }
}

export async function updateIntake(ctx: Ctx, accountId: string, id: string, p: z.infer<typeof intakePatch>) {
  const cur = await ownIntake(ctx, accountId, id);
  const dose = p.dose ?? Number(cur.dose);
  const issues = doseIssues(dose, cur.med_unit, 'dose');
  if (issues.length) fail(issues);
  const atMs = p.at ? Date.parse(p.at) : cur.at.getTime();
  if (p.at) assertAt(ctx, atMs);
  const nextNote = p.note !== undefined ? p.note || null : cur.note;
  try {
    const r = await ctx.db.query(
      `UPDATE med_intakes SET at=$3, dose=$4, note=$5, updated_at=$6 WHERE id=$1 AND account_id=$2 RETURNING id, at, medication_id, dose, note`,
      [id, accountId, new Date(atMs), dose, nextNote, ctx.clock.now()],
    );
    return intakeOut({ ...(r.rows[0] as IntakeRow), med_name: cur.med_name, med_kind: cur.med_kind, med_unit: cur.med_unit });
  } catch (e) {
    if (isUnique(e, 'med_intakes_dedupe_uq')) throw new ProblemError(409, 'intake_duplicate', 'The same intake (medication, time and dose) is already recorded');
    throw e;
  }
}

export async function deleteIntake(ctx: Ctx, accountId: string, id: string) {
  await ownIntake(ctx, accountId, id, false);
  await ctx.db.query('DELETE FROM med_intakes WHERE id=$1 AND account_id=$2', [id, accountId]);
}

// ------------------------------------------------------------------------------------------------ pomiary
async function ownReading(ctx: Ctx, accountId: string, id: string, change = true): Promise<ReadingRow & { subscription_id: string }> {
  if (!isUuid(id)) throw new ProblemError(404, 'measurement_not_found', 'No such measurement');
  const r = (await ctx.db.query('SELECT id, at, type, value, value2, unit, note, subscription_id FROM measurements WHERE id=$1 AND account_id=$2', [id, accountId])).rows[0] as
    (ReadingRow & { subscription_id: string }) | undefined;
  if (!r) throw new ProblemError(404, 'measurement_not_found', 'No such measurement');
  await ownerOf(ctx, accountId, r.subscription_id, change);
  return r;
}

export async function createReading(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof readingBody>) {
  const t = await entitledTarget(ctx, accountId, subscriptionId);
  const unit = b.type === 'glucose' ? b.unit ?? t.units : b.unit ?? FIXED_UNIT[b.type];
  const issues = readingIssues({ type: b.type, value: b.value, value2: b.value2, unit });
  if (issues.length) fail(issues);
  const now = ctx.clock.now();
  const atMs = b.at ? Date.parse(b.at) : now.getTime();
  assertAt(ctx, atMs);
  try {
    const r = await ctx.db.query(
      `INSERT INTO measurements(account_id, subscription_id, at, type, value, value2, unit, note, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
       RETURNING id, at, type, value, value2, unit, note`,
      [accountId, t.subscriptionId, new Date(atMs), b.type, b.value, b.value2 ?? null, unit, b.note || null, now],
    );
    return { status: 201, body: readingOut(r.rows[0] as ReadingRow) };
  } catch (e) {
    if (isUnique(e, 'measurements_dedupe_uq')) throw new ProblemError(409, 'measurement_duplicate', 'The same measurement (type, time and value) is already recorded');
    throw e;
  }
}

export async function updateReading(ctx: Ctx, accountId: string, id: string, p: z.infer<typeof readingPatch>) {
  const cur = await ownReading(ctx, accountId, id);
  const next = {
    type: cur.type,
    value: p.value ?? Number(cur.value),
    value2: p.value2 !== undefined ? p.value2 : num(cur.value2),
    unit: p.unit ?? cur.unit,
  };
  const issues = readingIssues(next);
  if (issues.length) fail(issues);
  const atMs = p.at ? Date.parse(p.at) : cur.at.getTime();
  if (p.at) assertAt(ctx, atMs);
  const nextNote = p.note !== undefined ? p.note || null : cur.note;
  try {
    const r = await ctx.db.query(
      `UPDATE measurements SET at=$3, value=$4, value2=$5, unit=$6, note=$7, updated_at=$8 WHERE id=$1 AND account_id=$2 RETURNING id, at, type, value, value2, unit, note`,
      [id, accountId, new Date(atMs), next.value, next.value2 ?? null, next.unit, nextNote, ctx.clock.now()],
    );
    return readingOut(r.rows[0] as ReadingRow);
  } catch (e) {
    if (isUnique(e, 'measurements_dedupe_uq')) throw new ProblemError(409, 'measurement_duplicate', 'The same measurement (type, time and value) is already recorded');
    throw e;
  }
}

export async function deleteReading(ctx: Ctx, accountId: string, id: string) {
  await ownReading(ctx, accountId, id, false);
  await ctx.db.query('DELETE FROM measurements WHERE id=$1 AND account_id=$2', [id, accountId]);
}

// ------------------------------------------------------------------------------------------------ eksport
/**
 * CSV leków, przyjęć i pomiarów osoby (czas UTC i lokalny, HbA1c z Dziennika); komórki zabezpieczone przed formułami arkusza.
 * Bez sprawdzenia ekranu: własne dane można zabrać także po utracie `screen_meds` (decyzja koordynatora 8.10.2026, AUD-027).
 */
export async function exportMedsCsv(ctx: Ctx, accountId: string, q: z.infer<typeof medsExportQuery>): Promise<{ filename: string; body: string }> {
  const t = await target(ctx, accountId, q.subscriptionId);
  const now = ctx.clock.now().getTime();
  const from = new Date(now - q.days * DAY);
  const to = new Date(now + FUTURE_SLACK_MS);
  const intakes = (await ctx.db.query(
    `SELECT i.id, i.at, i.medication_id, i.dose, i.note, m.name AS med_name, m.kind AS med_kind, m.unit AS med_unit
       FROM med_intakes i JOIN medications m ON m.id=i.medication_id WHERE i.account_id=$1 AND i.subscription_id=$2 AND i.at >= $3 AND i.at <= $4 ORDER BY i.at`,
    [accountId, t.subscriptionId, from, to],
  )).rows as IntakeRow[];
  const readings = (await ctx.db.query(
    `SELECT id, at, type, value, value2, unit, note FROM measurements WHERE account_id=$1 AND subscription_id=$2 AND at >= $3 AND at <= $4 ORDER BY at`,
    [accountId, t.subscriptionId, from, to],
  )).rows as ReadingRow[];
  const hba1c = (await ctx.db.query(
    `SELECT at, value, note FROM journal_entries WHERE account_id=$1 AND subscription_id=$2 AND kind='hba1c' AND at >= $3 AND at <= $4 ORDER BY at`,
    [accountId, t.subscriptionId, from, to],
  )).rows;
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: t.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const row = (at: Date, kind: string, name: string | null, value: unknown, value2: unknown, unit: string, n: string | null): (string | number | null)[] =>
    [at.toISOString(), local.format(at), kind, name, value as number, value2 as number, unit, n];
  const rows = [
    ...intakes.map((r) => row(r.at, 'intake', r.med_name, Number(r.dose), null, r.med_unit, r.note)),
    ...readings.map((r) => row(r.at, r.type, null, Number(r.value), num(r.value2), r.unit, r.note)),
    ...hba1c.map((r) => row(r.at as Date, 'hba1c', null, Number(r.value), null, '%', (r.note as string | null) ?? null)),
  ].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const head = ['time_utc', `time_local (${t.timeZone})`, 'kind', 'medication', 'value', 'value2', 'unit', 'note'];
  const body = [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const day = new Date(now).toISOString().slice(0, 10);
  return { filename: `${brandToken(DEFAULT_BRAND)}-meds-${t.subdomain ?? 'export'}-${q.days}d-${day}.csv`, body };
}
