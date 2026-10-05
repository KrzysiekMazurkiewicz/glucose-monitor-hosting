import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { audit } from './audit.js';
import { mergeRules, onePerson, tzOf, unitsOf, type PersonRow } from './alerts.js';
import { withTx } from '../db.js';
import { ProblemError } from './errors.js';
import {
  DEFAULT_SNOOZE_MIN, MODE_KINDS, MODE_LIMITS, MODE_PRESETS, effectiveHigh, effectiveLow, loadActiveMode, snoozeMinFor, validateModeValues,
  type ModeKind, type ModeValues,
} from './mode-rules.js';
import { assertScreenEntitled } from './plans.js';

/*
 * Opieka › Tryby (GET/POST /v1/me/modes, PUT/DELETE /v1/me/modes/:id, POST /v1/me/modes/:id/activate, POST /v1/me/modes/deactivate).
 * Tryb to zestaw progów alarmów cukru osoby na czas sportu, choroby albo nocy. Co tryb może zmienić i jak łączy się z ustawieniami
 * osoby opisuje services/mode-rules.ts (jedno miejsce z granicami); silnik alarmów (services/alerts.ts) czyta tylko aktywację.
 * Każda trasa sprawdza funkcję `screen_modes` subskrypcji osoby po stronie serwera. Aktywacja trzyma MIGAWKĘ wartości i nazwy
 * z chwili włączenia: edycja albo usunięcie trybu nie zmienia trwającej aktywacji ani historii. Usunięcie trybu w trakcie jego
 * działania kończy aktywację od razu (progi wracają do bazowych).
 */

/** Nazwa to tekst klienta (trafia do Telegrama i e-maila): litery, cyfry, spacja i kilka znaków; bez HTML i znaków sterujących. */
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.,+/()-]*$/u;
const levelInt = z.number().int().nullable().optional();

export const modeBody = z.object({
  name: z.string().trim().min(1).max(MODE_LIMITS.nameMax).regex(NAME_RE, 'name_chars'),
  kind: z.enum(MODE_KINDS),
  lowThreshold: levelInt,
  highThreshold: levelInt,
  snoozeMin: levelInt,
}).strict();

export const activateBody = z.object({
  /** minuty od teraz (5 do 10080) albo `endsAt`; oba pominięte = bez jawnego końca, serwer daje maksimum 7 dni */
  durationMin: z.number().int().optional(),
  endsAt: z.string().datetime({ offset: true }).optional(),
}).strict();

interface ModeRow { id: string; instance_id: string; name: string; kind: ModeKind; low_threshold: number | null; high_threshold: number | null; snooze_min: number | null; created_at: Date; updated_at: Date }
interface HistoryRow { id: string; name: string; kind: ModeKind; low_threshold: number | null; high_threshold: number | null; snooze_min: number | null; started_at: Date; ends_at: Date; open_ended: boolean; started_by: string; ended_at: Date; ended_reason: string }

const valuesOf = (b: { lowThreshold?: number | null; highThreshold?: number | null; snoozeMin?: number | null }): ModeValues =>
  ({ lowThreshold: b.lowThreshold ?? null, highThreshold: b.highThreshold ?? null, snoozeMin: b.snoozeMin ?? null });

function failValidation(errors: { field: string; code: string; message: string }[]): never {
  throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors });
}

const modeIdOf = (id: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new ProblemError(404, 'mode_not_found', 'No such mode');
  return id;
};

/** Osoba konta z sprawdzonym uprawnieniem do ekranu Tryby (403 screen_not_entitled), wspólne wejście wszystkich tras. */
async function personFor(ctx: Ctx, accountId: string, subscriptionId: string | undefined): Promise<{ p: PersonRow; now: Date }> {
  const p = await onePerson(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  await assertScreenEntitled(ctx.db, p.sub_id, 'modes', now);
  return { p, now };
}

const modeDto = (r: ModeRow) => ({
  id: r.id, name: r.name, kind: r.kind, lowThreshold: r.low_threshold, highThreshold: r.high_threshold, snoozeMin: r.snooze_min, createdAt: r.created_at, updatedAt: r.updated_at,
});

/** Stan ekranu osoby: granice, ustawienia bazowe, szablony, tryby, trwająca aktywacja z efektywnymi progami i historia. */
async function view(ctx: Ctx, p: PersonRow, now: Date) {
  const base = mergeRules((await ctx.db.query('SELECT * FROM alert_rules WHERE instance_id=$1', [p.instance_id])).rows as Parameters<typeof mergeRules>[0]);
  const low = base.find((r) => r.rule === 'low')!;
  const high = base.find((r) => r.rule === 'high')!;
  const modes = (await ctx.db.query('SELECT * FROM alert_modes WHERE instance_id=$1 ORDER BY lower(name), id', [p.instance_id])).rows as ModeRow[];
  const active = await loadActiveMode(ctx.db, p.instance_id, now);
  // aktywacja po terminie, której silnik jeszcze nie zamknął, jest w historii jako wygasła (koniec = ends_at)
  const history = (await ctx.db.query(
    `SELECT id, name, kind, low_threshold, high_threshold, snooze_min, started_at, ends_at, open_ended, started_by,
            COALESCE(ended_at, ends_at) AS ended_at, COALESCE(ended_reason, 'expired') AS ended_reason
       FROM alert_mode_activations WHERE instance_id=$1 AND (ended_at IS NOT NULL OR ends_at <= $2)
      ORDER BY started_at DESC, id DESC LIMIT $3`,
    [p.instance_id, now, MODE_LIMITS.historyLimit],
  )).rows as HistoryRow[];
  return {
    subscriptionId: p.sub_id,
    instanceId: p.instance_id,
    subdomain: p.subdomain,
    timeZone: tzOf(p.settings, p.account_tz),
    units: unitsOf(p.settings),
    bounds: {
      low: MODE_LIMITS.low, high: MODE_LIMITS.high, snoozeMin: MODE_LIMITS.snoozeMin, nameMax: MODE_LIMITS.nameMax, maxModes: MODE_LIMITS.maxModesPerPerson,
      minDurationMin: MODE_LIMITS.minActiveMs / 60_000, maxDurationMin: MODE_LIMITS.maxActiveMs / 60_000, defaultSnoozeMin: DEFAULT_SNOOZE_MIN,
    },
    /** ustawienia osoby z Powiadomień (tryb ich nie zmienia, tylko nakłada na nie progi); wyłączony alarm zostaje wyłączony */
    base: { low: { threshold: low.threshold, enabled: low.enabled }, high: { threshold: high.threshold, enabled: high.enabled } },
    presets: MODE_PRESETS.map((x) => ({ ...x })),
    modes: modes.map(modeDto),
    active: active ? {
      id: active.id, modeId: active.modeId, name: active.name, kind: active.kind, lowThreshold: active.lowThreshold, highThreshold: active.highThreshold,
      snoozeMin: active.snoozeMin, startedAt: active.startedAt, endsAt: active.endsAt, openEnded: active.openEnded, startedBy: active.startedBy,
      effective: { low: effectiveLow(low.threshold, active), high: effectiveHigh(high.threshold, active), snoozeMin: snoozeMinFor('low', active) },
    } : null,
    history: history.map((h) => ({
      id: h.id, name: h.name, kind: h.kind, lowThreshold: h.low_threshold, highThreshold: h.high_threshold, snoozeMin: h.snooze_min,
      startedAt: h.started_at, endsAt: h.ends_at, openEnded: h.open_ended, startedBy: h.started_by, endedAt: h.ended_at, endedReason: h.ended_reason,
    })),
  };
}

/** Zakończenie aktywacji w chwili $2 z powodem `reason`; aktywacja po terminie (silnik jeszcze jej nie zamknął) kończy się jako `expired` w `ends_at`. */
const endAs = (reason: 'manual' | 'replaced' | 'deleted') =>
  `ended_at = CASE WHEN ends_at <= $2 THEN ends_at ELSE $2 END, ended_reason = CASE WHEN ends_at <= $2 THEN 'expired' ELSE '${reason}' END`;
const isUnique = (e: unknown) => (e as { code?: string } | null)?.code === '23505';

/** GET /v1/me/modes */
export async function getModes(ctx: Ctx, accountId: string, subscriptionId: string | undefined) {
  const { p, now } = await personFor(ctx, accountId, subscriptionId);
  return view(ctx, p, now);
}

/** POST /v1/me/modes: nowy tryb osoby (limit 12, nazwa unikalna bez względu na wielkość liter) */
export async function createMode(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof modeBody>) {
  const { p, now } = await personFor(ctx, accountId, subscriptionId);
  const v = valuesOf(b);
  const errors = validateModeValues(v);
  if (errors.length) failValidation(errors);
  const id = await withTx(ctx.db, async (tx) => {
    await tx.query('SELECT 1 FROM instances WHERE id=$1 FOR UPDATE', [p.instance_id]); // liczenie limitu bez wyścigu
    const n = (await tx.query('SELECT count(*)::int AS n FROM alert_modes WHERE instance_id=$1', [p.instance_id])).rows[0].n as number;
    if (n >= MODE_LIMITS.maxModesPerPerson) throw new ProblemError(409, 'mode_limit_reached', `At most ${MODE_LIMITS.maxModesPerPerson} modes per person`, { max: MODE_LIMITS.maxModesPerPerson });
    try {
      return (await tx.query(
        `INSERT INTO alert_modes(instance_id, name, kind, low_threshold, high_threshold, snooze_min, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`,
        [p.instance_id, b.name, b.kind, v.lowThreshold, v.highThreshold, v.snoozeMin, now],
      )).rows[0].id as string;
    } catch (e) {
      if (isUnique(e)) throw new ProblemError(409, 'mode_name_taken', 'A mode with this name already exists');
      throw e;
    }
  });
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'modes.created', entityType: 'instance', entityId: p.instance_id, meta: { modeId: id, kind: b.kind } });
  return view(ctx, p, now);
}

/** PUT /v1/me/modes/:id: edycja trybu. Trwająca aktywacja ma własną migawkę i się nie zmienia (nowe wartości od następnego włączenia). */
export async function updateMode(ctx: Ctx, accountId: string, subscriptionId: string | undefined, id: string, b: z.infer<typeof modeBody>) {
  const { p, now } = await personFor(ctx, accountId, subscriptionId);
  const v = valuesOf(b);
  const errors = validateModeValues(v);
  if (errors.length) failValidation(errors);
  try {
    const r = await ctx.db.query(
      `UPDATE alert_modes SET name=$3, kind=$4, low_threshold=$5, high_threshold=$6, snooze_min=$7, updated_at=$8 WHERE id=$1 AND instance_id=$2 RETURNING id`,
      [modeIdOf(id), p.instance_id, b.name, b.kind, v.lowThreshold, v.highThreshold, v.snoozeMin, now],
    );
    if (!r.rowCount) throw new ProblemError(404, 'mode_not_found', 'No such mode');
  } catch (e) {
    if (isUnique(e)) throw new ProblemError(409, 'mode_name_taken', 'A mode with this name already exists');
    throw e;
  }
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'modes.updated', entityType: 'instance', entityId: p.instance_id, meta: { modeId: id, kind: b.kind } });
  return view(ctx, p, now);
}

/** DELETE /v1/me/modes/:id: usuwa tryb; jeśli właśnie działał, aktywacja kończy się od razu (powód `deleted`), progi wracają do bazowych */
export async function deleteMode(ctx: Ctx, accountId: string, subscriptionId: string | undefined, id: string) {
  const { p, now } = await personFor(ctx, accountId, subscriptionId);
  const mid = modeIdOf(id);
  await withTx(ctx.db, async (tx) => {
    await tx.query('SELECT 1 FROM instances WHERE id=$1 FOR UPDATE', [p.instance_id]);
    const own = (await tx.query('SELECT 1 FROM alert_modes WHERE id=$1 AND instance_id=$2', [mid, p.instance_id])).rowCount;
    if (!own) throw new ProblemError(404, 'mode_not_found', 'No such mode');
    await tx.query(`UPDATE alert_mode_activations SET ${endAs('deleted')} WHERE instance_id=$1 AND mode_id=$3 AND ended_at IS NULL`, [p.instance_id, now, mid]);
    await tx.query('DELETE FROM alert_modes WHERE id=$1 AND instance_id=$2', [mid, p.instance_id]);
  });
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'modes.deleted', entityType: 'instance', entityId: p.instance_id, meta: { modeId: mid } });
  return view(ctx, p, now);
}

function endFor(b: z.infer<typeof activateBody>, now: Date): { endsAt: Date; openEnded: boolean } {
  const min = MODE_LIMITS.minActiveMs / 60_000;
  const max = MODE_LIMITS.maxActiveMs / 60_000;
  if (b.durationMin !== undefined && b.endsAt !== undefined) failValidation([{ field: 'endsAt', code: 'conflict', message: 'durationMin or endsAt, not both' }]);
  if (b.durationMin !== undefined) {
    if (b.durationMin < min || b.durationMin > max) failValidation([{ field: 'durationMin', code: 'out_of_range', message: `${min}–${max}` }]);
    return { endsAt: new Date(now.getTime() + b.durationMin * 60_000), openEnded: false };
  }
  if (b.endsAt !== undefined) {
    const t = new Date(b.endsAt).getTime();
    if (!Number.isFinite(t) || t < now.getTime() + MODE_LIMITS.minActiveMs || t > now.getTime() + MODE_LIMITS.maxActiveMs) failValidation([{ field: 'endsAt', code: 'out_of_range', message: `+${min} min – +${max / 1440} d` }]);
    return { endsAt: new Date(t), openEnded: false };
  }
  return { endsAt: new Date(now.getTime() + MODE_LIMITS.maxActiveMs), openEnded: true };
}

/**
 * POST /v1/me/modes/:id/activate: włącza tryb (jeden trwający na osobę; poprzedni kończy się z powodem `replaced`).
 * Blokada wiersza instancji szereguje równoległe włączenia, a częściowy indeks unikalny jest drugą warstwą.
 */
export async function activateMode(ctx: Ctx, accountId: string, subscriptionId: string | undefined, id: string, b: z.infer<typeof activateBody>) {
  const { p, now } = await personFor(ctx, accountId, subscriptionId);
  const mid = modeIdOf(id);
  const { endsAt, openEnded } = endFor(b, now);
  await withTx(ctx.db, async (tx) => {
    await tx.query('SELECT 1 FROM instances WHERE id=$1 FOR UPDATE', [p.instance_id]);
    const m = (await tx.query('SELECT * FROM alert_modes WHERE id=$1 AND instance_id=$2', [mid, p.instance_id])).rows[0] as ModeRow | undefined;
    if (!m) throw new ProblemError(404, 'mode_not_found', 'No such mode');
    await tx.query(`UPDATE alert_mode_activations SET ${endAs('replaced')} WHERE instance_id=$1 AND ended_at IS NULL`, [p.instance_id, now]);
    try {
      await tx.query(
        `INSERT INTO alert_mode_activations(instance_id, mode_id, name, kind, low_threshold, high_threshold, snooze_min, started_at, ends_at, open_ended, started_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'panel')`,
        [p.instance_id, m.id, m.name, m.kind, m.low_threshold, m.high_threshold, m.snooze_min, now, endsAt, openEnded],
      );
    } catch (e) {
      if (isUnique(e)) throw new ProblemError(409, 'mode_conflict', 'Another mode was activated at the same time, try again');
      throw e;
    }
  });
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'modes.activated', entityType: 'instance', entityId: p.instance_id, meta: { modeId: mid, endsAt: endsAt.toISOString(), openEnded } });
  return view(ctx, p, now);
}

/** POST /v1/me/modes/deactivate: kończy trwający tryb (powód `manual`). Bez trwającego trybu nic nie robi (odpowiedź 200 ze stanem). */
export async function deactivateMode(ctx: Ctx, accountId: string, subscriptionId: string | undefined) {
  const { p, now } = await personFor(ctx, accountId, subscriptionId);
  const ended = await withTx(ctx.db, async (tx) => {
    await tx.query('SELECT 1 FROM instances WHERE id=$1 FOR UPDATE', [p.instance_id]);
    return (await tx.query(`UPDATE alert_mode_activations SET ${endAs('manual')} WHERE instance_id=$1 AND ended_at IS NULL`, [p.instance_id, now])).rowCount ?? 0;
  });
  if (ended) await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'modes.deactivated', entityType: 'instance', entityId: p.instance_id, meta: {} });
  return view(ctx, p, now);
}
