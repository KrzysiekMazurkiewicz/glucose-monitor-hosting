/*
 * Usługa „Aplikacja AAPS”: stan osoby, klucze podpisu, zlecenia budowy, pobieranie plików. Wszystko zawężone do account_id z sesji
 * (cudzy zasób => 404, nigdy 403/200). Klucze i zlecenia należą do OSOBY (subskrypcja), limity dzienne i miejsce są liczone na KONTO.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Ctx } from '../../ctx.js';
import { open, seal } from '../../crypto/envelope.js';
import { withTx, type Queryable, type Tx } from '../../db.js';
import { audit } from '../audit.js';
import { findLiveSub } from '../customer.js';
import { assertEntitled } from '../plans.js';
import { assertFeatureInRegion } from '../region-features.js';
import { ProblemError } from '../errors.js';
import { effectiveAdminLimits } from '../admin-limits.js';
import { buildPkcs12, generateKeystore, KeystoreError, parseKeystore } from './keystore.js';
import { loadQueueModel, type QueueModel } from './queue-model.js';
import { getBuildWindow, nextWindowStartIso, windowDto } from './settings.js';
import { isInWindow, nextWindowOpening, type BuildWindow } from './window.js';
import { ACTIVE, type AapsBuildDto, type AapsDownloadDto, type AapsFileDto, type AapsKeyDto, type ApiBuildStatus, type BuildRow, type ErrorReason, type LogLine, type WaitReason } from './types.js';
import { listVersions, resolveAllowedVersion, versionFitsPhone, type AapsVersionsDto } from './versions.js';
import { isIanaZone, localParts, localToUtc } from './window.js';
import { VaultError } from './vault.js';

export const CONSENT_VERSION = '2026-10';
const PG_UNIQUE = '23505';
const PG_FK = '23503';
const isPg = (e: unknown, code: string) => (e as { code?: string })?.code === code;

export interface KeyRow {
  id: string; account_id: string; subscription_id: string; name: string; origin: 'generated' | 'uploaded'; alias: string; fingerprint_sha256: string;
  enc_version: number; wrapped_dek: string; blob: Buffer; backup_exported_at: Date | null; created_at: Date;
}

export function aapsOf(ctx: Ctx) {
  if (!ctx.aaps) throw new ProblemError(503, 'builder_unavailable', 'The APK builder is not available');
  return ctx.aaps;
}
const BUILDER_OFF_PL = 'Budowanie aplikacji AAPS jest wyłączone.';
const BUILDER_DOWN_PL = 'Serwer budowania aplikacji AAPS jest chwilowo niedostępny.';

/** 503 builder_unavailable: funkcja wyłączona (AAPS_BUILDER_ENABLED=false) albo runner/vault niedostępny. Tworzenie klucza. */
export async function assertBuilderAvailable(ctx: Ctx): Promise<void> {
  if (!ctx.config.aaps.enabled) throw new ProblemError(503, 'builder_unavailable', 'The APK builder is switched off');
  const a = await aapsOf(ctx).runner.available();
  if (!a.ok) {
    ctx.log.warn({ reason: a.reason }, 'aaps builder unavailable');
    throw new ProblemError(503, 'builder_unavailable', 'The APK builder is temporarily unavailable');
  }
}

/** POST /v1/me/aaps/builds: wyłączony albo niedostępny builder to 409 problem+json, nie 503. */
export async function assertBuildsAccepted(ctx: Ctx): Promise<void> {
  if (!ctx.config.aaps.enabled) throw new ProblemError(409, 'aaps-builder-unavailable', BUILDER_OFF_PL);
  if (!ctx.aaps) throw new ProblemError(409, 'aaps-builder-unavailable', BUILDER_DOWN_PL);
  const a = await ctx.aaps.runner.available();
  if (!a.ok) {
    ctx.log.warn({ reason: a.reason }, 'aaps builder unavailable');
    throw new ProblemError(409, 'aaps-builder-unavailable', BUILDER_DOWN_PL);
  }
}

const mb = (bytes: number | null | undefined) => Math.round(((bytes ?? 0) / (1024 * 1024)) * 10) / 10;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

// ------------------------------------------------------------------------------------------------ osoba
interface Person { sub: NonNullable<Awaited<ReturnType<typeof findLiveSub>>>; instanceId: string; settings: Record<string, unknown>; loopApp: string | null }

async function person(ctx: Ctx, accountId: string, subscriptionId?: string, q: Queryable = ctx.db): Promise<Person> {
  const sub = await findLiveSub(q as Ctx['db'], accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
  const r = (await q.query(
    `SELECT i.id, i.data_region, i.settings, g.data->'loop'->>'app' AS loop_app FROM instances i LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE i.subscription_id=$1 AND i.account_id=$2 AND i.status <> 'deleted' LIMIT 1`,
    [sub.id, accountId],
  )).rows[0] as { id: string; data_region: string; settings: Record<string, unknown> | null; loop_app: string | null } | undefined;
  if (!r) throw new ProblemError(404, 'instance_not_found', 'No Nightscout instance for this subscription');
  // druga linia bramki regionu (pierwsza to hook tras): osoba wybrana domyślnie albo w polach multipart też musi być w regionie z funkcją
  assertFeatureInRegion(r.data_region, 'aaps_build');
  return { sub, instanceId: r.id, settings: r.settings ?? {}, loopApp: r.loop_app };
}

/** AAPS ma sens tylko z pompą/pętlą. Brak zapisanej terapii w backendzie => heurystyka: nie jest eligible tylko przy ustawieniu therapy='pens' albo subskrypcji nieaktywnej. */
function eligibility(p: Person): { eligible: boolean; therapy: string | null } {
  const t = typeof p.settings.therapy === 'string' ? (p.settings.therapy as string).slice(0, 40) : null;
  return { eligible: p.sub.status === 'active' && t !== 'pens', therapy: t ?? p.loopApp ?? null };
}

// ------------------------------------------------------------------------------------------------ dzień/limity (na konto)
async function accountTz(q: Queryable, accountId: string): Promise<string> {
  const tz = ((await q.query('SELECT timezone FROM accounts WHERE id=$1', [accountId])).rows[0]?.timezone as string | undefined) ?? 'UTC';
  return tz !== 'UTC' && isIanaZone(tz) ? tz : 'Europe/Warsaw';
}
async function dayBounds(q: Queryable, accountId: string, now: Date): Promise<{ start: Date; resetsAt: Date }> {
  const tz = await accountTz(q, accountId);
  const l = localParts(now, tz);
  return { start: localToUtc(l.y, l.m, l.d, 0, 0, tz), resetsAt: localToUtc(l.y, l.m, l.d + 1, 0, 0, tz) };
}

async function usage(q: Queryable, accountId: string, now: Date) {
  const day = await dayBounds(q, accountId, now);
  const u = (await q.query(
    `SELECT
       count(*) FILTER (WHERE counts_to_limit AND created_at >= $2)::int AS builds_today,
       count(*) FILTER (WHERE status IN ('queued','building'))::int AS active,
       count(*) FILTER (WHERE status='done' AND file_deleted_at IS NULL AND file_expires_at > $3)::int AS files,
       COALESCE(sum(file_size_bytes) FILTER (WHERE status='done' AND file_deleted_at IS NULL AND file_expires_at > $3), 0)::bigint AS bytes
     FROM aaps_builds WHERE account_id=$1`,
    [accountId, day.start, now],
  )).rows[0] as { builds_today: number; active: number; files: number; bytes: number };
  return { ...day, buildsToday: u.builds_today, active: u.active, files: u.files, bytes: Number(u.bytes) };
}

// ------------------------------------------------------------------------------------------------ DTO
function logsOf(row: BuildRow): LogLine[] { return Array.isArray(row.logs) ? row.logs : []; }

function progressOf(row: BuildRow, model: QueueModel | null, now: Date): number {
  if (row.status === 'done') return 100;
  if (row.status !== 'building') return 0;
  if (row.stage === 'sign') return 95;
  if (row.stage === 'fetch') return 8;
  const med = model?.medianMs ?? 20 * 60_000;
  const el = row.started_at ? now.getTime() - row.started_at.getTime() : 0;
  return Math.max(10, Math.min(90, Math.round(10 + (el / med) * 80)));
}

/** Przy włączonym oknie chwila startu nie może wypaść przed jego otwarciem. */
function nextAttemptInstant(notBefore: Date, window: BuildWindow | undefined): string {
  if (!window?.enabled || isInWindow(window, notBefore)) return notBefore.toISOString();
  const open = nextWindowOpening(window, notBefore);
  if (!open) return notBefore.toISOString();
  return new Date(Math.max(notBefore.getTime(), open.getTime())).toISOString();
}

type BuildClockRow = Pick<BuildRow, 'status' | 'wait_reason' | 'not_before' | 'attempts' | 'error_code'>;

function errorReasonOf(row: Pick<BuildRow, 'status' | 'error_code'>): ErrorReason {
  if (row.status !== 'error') return null;
  return row.error_code === 'builder_image_not_allowed' || row.error_code === 'dispatch_timeout' ? row.error_code : null;
}

/** Widok statusu. Baza zostaje przy `queued` (dyspozytor); odpowiedź mówi, na co zlecenie czeka. */
function resourceWait(row: BuildClockRow, model: QueueModel | null, now: Date): { status: ApiBuildStatus; waitReason: WaitReason; nextAttemptAt: string | null } {
  if (row.status !== 'queued') return { status: row.status, waitReason: null, nextAttemptAt: null };
  if (row.wait_reason === 'insufficient_memory' && row.not_before.getTime() > now.getTime()) {
    return { status: 'waiting_resources', waitReason: 'insufficient_memory', nextAttemptAt: nextAttemptInstant(row.not_before, model?.window) };
  }
  const window = model?.window;
  if (window && !isInWindow(window, now)) {
    const next = nextWindowOpening(window, now);
    return { status: 'waiting_resources', waitReason: 'outside_build_window', nextAttemptAt: next ? next.toISOString() : null };
  }
  return { status: 'queued', waitReason: null, nextAttemptAt: null };
}

/** Jedno mapowanie statusu dla GET /v1/me/aaps i GET /v1/admin/aaps/builds. */
export function projectBuild(ctx: Ctx, row: BuildClockRow, model: QueueModel | null): {
  status: ApiBuildStatus; waitReason: WaitReason; nextAttemptAt: string | null; attemptCount: number; errorReason: ErrorReason;
} {
  const wait = resourceWait(row, model, ctx.clock.now());
  return { status: wait.status, waitReason: wait.waitReason, nextAttemptAt: wait.nextAttemptAt, attemptCount: row.attempts, errorReason: errorReasonOf(row) };
}

export function buildDto(ctx: Ctx, row: BuildRow, model: QueueModel | null): AapsBuildDto {
  const now = ctx.clock.now();
  const cfg = ctx.config.aaps;
  const view = projectBuild(ctx, row, model);
  let queue: AapsBuildDto['queue'] = null;
  let etaFinish: Date | null = null;
  if (row.status === 'queued' && model) {
    const idx = model.queued.findIndex((b) => b.id === row.id);
    const start = model.etaStart.get(row.id) ?? now;
    queue = { position: idx + 1, running: model.building ? 1 : 0, waiting: Math.max(0, idx), etaStartAt: start.toISOString() };
    etaFinish = new Date(start.getTime() + model.medianMs);
  } else if (row.status === 'building' && row.started_at) {
    const med = model?.medianMs ?? cfg.defaultBuildMs;
    etaFinish = new Date(Math.max(now.getTime() + 60_000, row.started_at.getTime() + med));
  }
  const fileAlive = row.status === 'done' && row.file_name && !row.file_deleted_at && row.file_expires_at && row.file_expires_at > now;
  return {
    id: row.id, subscriptionId: row.subscription_id, version: row.version, variant: row.variant, keyId: row.key_id, keyName: row.key_name,
    status: view.status, stage: row.stage, progress: progressOf(row, model, now),
    createdAt: row.created_at.toISOString(), startedAt: iso(row.started_at), finishedAt: iso(row.finished_at),
    waitReason: view.waitReason, nextAttemptAt: view.nextAttemptAt, attemptCount: view.attemptCount, errorReason: view.errorReason,
    queue, etaFinishAt: iso(etaFinish),
    waitedMin: row.started_at ? Math.max(0, Math.floor((row.started_at.getTime() - row.created_at.getTime()) / 60_000)) : null,
    source: row.source_commit ? { repo: cfg.repo, tag: row.version, commit: row.source_commit.slice(0, 8), url: `https://github.com/${cfg.repo}/tree/${encodeURIComponent(row.version)}` } : null,
    file: fileAlive ? { fileName: row.file_name!, sizeMb: mb(row.file_size_bytes), sha256: row.file_sha256!, expiresAt: row.file_expires_at!.toISOString() } : null,
    error: row.status === 'error' ? { code: row.error_code ?? 'aaps_build_failed', message: row.error_message ?? 'The build failed', ref: row.error_ref ?? '', countsToLimit: row.counts_to_limit } : null,
    logs: logsOf(row),
  };
}

function keyDto(k: KeyRow & { used: number }, newestKeyId: string | null): AapsKeyDto {
  return { id: k.id, name: k.name, origin: k.origin, createdAt: k.created_at.toISOString(), usedInBuilds: k.used, fingerprint: k.fingerprint_sha256, inUse: k.id === newestKeyId };
}

async function keysOf(q: Queryable, subscriptionId: string): Promise<AapsKeyDto[]> {
  const rows = (await q.query(
    `SELECT k.id, k.account_id, k.subscription_id, k.name, k.origin, k.alias, k.fingerprint_sha256, k.created_at,
            (SELECT count(*)::int FROM aaps_builds b WHERE b.key_id = k.id) AS used
       FROM aaps_keys k WHERE k.subscription_id=$1 ORDER BY k.created_at DESC, k.id`,
    [subscriptionId],
  )).rows as (KeyRow & { used: number })[];
  const newest = ((await q.query('SELECT key_id FROM aaps_builds WHERE subscription_id=$1 ORDER BY created_at DESC, queue_seq DESC LIMIT 1', [subscriptionId])).rows[0]?.key_id as string | null | undefined) ?? null;
  return rows.map((k) => keyDto(k, newest));
}

// ------------------------------------------------------------------------------------------------ odczyty
export async function getState(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const p = await person(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const eff = await effectiveAdminLimits(ctx);
  const model = await loadQueueModel(ctx);
  const rows = (await ctx.db.query('SELECT * FROM aaps_builds WHERE subscription_id=$1 ORDER BY created_at DESC, queue_seq DESC LIMIT 30', [p.sub.id])).rows as BuildRow[];
  const active = rows.find((r) => r.status === 'queued' || r.status === 'building') ?? null;
  const last = rows.find((r) => r.status === 'done' || r.status === 'error' || r.status === 'canceled') ?? null;
  const lastDone = rows.find((r) => r.status === 'done' && r.file_name && !r.file_deleted_at && r.file_expires_at && r.file_expires_at > now) ?? null;
  const files: AapsFileDto[] = rows
    .filter((r) => r.status === 'done' && r.file_name && !r.file_deleted_at && r.file_expires_at && r.file_expires_at > now)
    .map((r) => ({ buildId: r.id, version: r.version, variant: r.variant, sizeMb: mb(r.file_size_bytes), createdAt: (r.finished_at ?? r.created_at).toISOString(), expiresAt: r.file_expires_at!.toISOString() }));
  const u = await usage(ctx.db, accountId, now);
  let latest = null;
  try { latest = (await listVersions(ctx, aapsOf(ctx).versions)).versions.find((v) => v.channel === 'stable') ?? null; } catch { /* lista wersji chwilowo niedostępna – ekran pokaże brak */ }
  const el = eligibility(p);
  return {
    subscriptionId: p.sub.id, eligible: el.eligible, therapy: el.therapy,
    installed: null as { version: string; seenAt: string } | null, // wersja z devicestatus nie jest zapisywana po stronie backendu
    latest,
    active: active ? buildDto(ctx, active, model) : null,
    last: last ? buildDto(ctx, last, model) : null,
    lastDone: lastDone ? buildDto(ctx, lastDone, model) : null,
    limits: { buildsToday: u.buildsToday, buildsPerDay: eff.buildsPerDay, resetsAt: u.resetsAt.toISOString(), storageUsedMb: mb(u.bytes), storageLimitMb: eff.apkStorageMb, filesMax: eff.apkFiles, fileDays: eff.fileDays },
    notify: ['email'] as ('email' | 'telegram')[], // kanał Telegram nie ma po stronie backendu żadnego haka
    keys: await keysOf(ctx.db, p.sub.id), files, consentVersion: CONSENT_VERSION,
  };
}

export async function getVersions(ctx: Ctx): Promise<AapsVersionsDto> { return listVersions(ctx, aapsOf(ctx).versions); }

export async function listBuilds(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<AapsBuildDto[]> {
  const p = await person(ctx, accountId, subscriptionId);
  const model = await loadQueueModel(ctx);
  const rows = (await ctx.db.query('SELECT * FROM aaps_builds WHERE subscription_id=$1 AND account_id=$2 ORDER BY created_at DESC, queue_seq DESC LIMIT 50', [p.sub.id, accountId])).rows as BuildRow[];
  return rows.map((r) => buildDto(ctx, r, model));
}

/*
 * Osoba = subskrypcja (jedna instancja Nightscout). Konto może mieć kilka osób; każda widzi tylko SWOJE klucze, zlecenia, logi, pliki i linki.
 * Trasy po ID przyjmują opcjonalne `subscriptionId` (kontekst osoby, jak w trasach list): zasób innej osoby tego samego konta = 404, nieodróżnialny od nieistniejącego.
 * Bez `subscriptionId` zasób jest szukany w obrębie konta (zgodność z klientem, który nie wysyła kontekstu).
 */
const PERSON = '($3::uuid IS NULL OR subscription_id = $3::uuid)';

export async function getBuild(ctx: Ctx, accountId: string, id: string, subscriptionId?: string): Promise<AapsBuildDto> {
  const row = (await ctx.db.query(`SELECT * FROM aaps_builds WHERE id=$1 AND account_id=$2 AND ${PERSON}`, [id, accountId, subscriptionId ?? null])).rows[0] as BuildRow | undefined;
  if (!row) throw new ProblemError(404, 'aaps_build_not_found', 'No such build');
  return buildDto(ctx, row, await loadQueueModel(ctx));
}

/** GET /v1/me/aaps/builder (tylko do odczytu): okno budowania ustawiane przez admina + `next_window_start`; dodatkowo dostępność buildera, czy okno jest otwarte i długość kolejki. */
export async function builderInfo(ctx: Ctx) {
  const now = ctx.clock.now();
  const w = await getBuildWindow(ctx);
  const model = await loadQueueModel(ctx);
  let available = ctx.config.aaps.enabled;
  if (available) available = (await aapsOf(ctx).runner.available()).ok;
  return {
    window: windowDto(w), next_window_start: nextWindowStartIso(w, now),
    builderEnabled: ctx.config.aaps.enabled, available, inWindow: isInWindow(w, now), queue: { running: model.building ? 1 : 0, waiting: model.queued.length },
  };
}

// ------------------------------------------------------------------------------------------------ klucze
interface KeyPayload { v: 1; p12: string; alias: string; storePass: string; keyPass: string }

const aadOfKey = (id: string) => `aaps_keys:${id}`;

async function storeKey(ctx: Ctx, accountId: string, p: Person, name: string, origin: 'generated' | 'uploaded', p12: Buffer, alias: string, password: string, fingerprint: string): Promise<AapsKeyDto> {
  const id = randomUUID();
  const payload = Buffer.from(JSON.stringify({ v: 1, p12: p12.toString('base64'), alias, storePass: password, keyPass: password } satisfies KeyPayload));
  const sealed = seal(ctx.secretBox, payload, aadOfKey(id));
  payload.fill(0);
  const now = ctx.clock.now();
  const row = await withTx(ctx.db, async (tx) => {
    await tx.query('SELECT id FROM subscriptions WHERE id=$1 FOR UPDATE', [p.sub.id]); // serializacja limitu liczby kluczy na osobę
    const n = (await tx.query('SELECT count(*)::int AS n FROM aaps_keys WHERE subscription_id=$1', [p.sub.id])).rows[0].n as number;
    if (n >= ctx.config.aaps.keysMax) throw new ProblemError(409, 'aaps_key_limit_reached', `At most ${ctx.config.aaps.keysMax} signing keys per person – delete an unused one first`, { limit: ctx.config.aaps.keysMax });
    await tx.query(
      `INSERT INTO aaps_keys(id, account_id, subscription_id, name, origin, alias, fingerprint_sha256, enc_version, wrapped_dek, blob, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, accountId, p.sub.id, name, origin, alias, fingerprint, ctx.config.aaps.masterKeyVersion, sealed.wrappedDek, sealed.blob, now],
    );
    await audit(tx, now, { actorType: 'customer', actorId: accountId, action: 'aaps.key.create', entityType: 'aaps_key', entityId: id, meta: { origin } });
    return (await tx.query('SELECT * FROM aaps_keys WHERE id=$1', [id])).rows[0] as KeyRow;
  });
  return keyDto({ ...row, used: 0 }, null);
}

export async function createKey(ctx: Ctx, accountId: string, input: { subscriptionId: string; name: string; password: string }): Promise<AapsKeyDto> {
  await assertBuilderAvailable(ctx);
  const p = await person(ctx, accountId, input.subscriptionId);
  const g = await generateKeystore(input.password, ctx.clock.now());
  return storeKey(ctx, accountId, p, input.name, 'generated', g.p12, g.alias, input.password, g.fingerprint);
}

export async function uploadKey(ctx: Ctx, accountId: string, input: { subscriptionId: string; name: string; password: string }, file: Buffer): Promise<AapsKeyDto> {
  await assertBuilderAvailable(ctx);
  const p = await person(ctx, accountId, input.subscriptionId);
  let parsed;
  try { parsed = parseKeystore(file, input.password); } catch (e) {
    if (e instanceof KeystoreError) throw new ProblemError(422, 'aaps_key_invalid', e.code === 'bad_password' ? 'Wrong keystore password' : `The file is not a usable keystore (${e.message})`, { cause: e.code, errors: [{ field: e.code === 'bad_password' ? 'password' : 'file', code: e.code, message: e.code === 'bad_password' ? 'Wrong password' : e.message }] });
    throw e;
  }
  const alias = parsed.alias.slice(0, 100) || 'aaps';
  const p12 = buildPkcs12(parsed.pkcs8, parsed.certDer, alias, input.password);
  parsed.pkcs8.fill(0);
  return storeKey(ctx, accountId, p, input.name, 'uploaded', p12, alias, input.password, parsed.fingerprint);
}

async function loadOwnedKey(q: Queryable, accountId: string, id: string, lock = false, subscriptionId?: string): Promise<KeyRow> {
  const k = (await q.query(`SELECT * FROM aaps_keys WHERE id=$1 AND account_id=$2 AND ${PERSON}${lock ? ' FOR UPDATE' : ''}`, [id, accountId, subscriptionId ?? null])).rows[0] as KeyRow | undefined;
  if (!k) throw new ProblemError(404, 'aaps_key_not_found', 'No such key');
  return k;
}

/** odszyfrowanie klucza do podpisu / kopii: tylko w pamięci, nigdy do logu */
export function decryptKey(ctx: Ctx, k: Pick<KeyRow, 'id' | 'wrapped_dek' | 'blob'>): KeyPayload {
  const plain = open(ctx.secretBox, { wrappedDek: k.wrapped_dek, blob: k.blob }, aadOfKey(k.id));
  try { return JSON.parse(plain.toString('utf8')) as KeyPayload; } finally { plain.fill(0); }
}

export async function deleteKey(ctx: Ctx, accountId: string, id: string, subscriptionId?: string): Promise<void> {
  const now = ctx.clock.now();
  await withTx(ctx.db, async (tx) => {
    const k = await loadOwnedKey(tx, accountId, id, true, subscriptionId);
    const used = (await tx.query(`SELECT 1 FROM aaps_builds WHERE key_id=$1 AND status IN ${ACTIVE} LIMIT 1`, [id])).rowCount;
    if (used) throw new ProblemError(409, 'aaps_key_in_use', 'The key is used by a queued or running build');
    await tx.query('DELETE FROM aaps_keys WHERE id=$1', [id]); // twarde usunięcie = zniszczenie opakowanego DEK (crypto-shred)
    await audit(tx, now, { actorType: 'customer', actorId: accountId, action: 'aaps.key.delete', entityType: 'aaps_key', entityId: k.id });
  });
}

// ------------------------------------------------------------------------------------------------ zlecenia
export interface CreateBuildInput {
  subscriptionId: string; version: string; variant: 'full' | 'client'; android: '12+' | '11' | '9-10' | '8' | '7' | 'unknown'; keyId: string;
  consents: { version: string; accepted: boolean[] }; notify: boolean;
}

function validation(field: string, message: string): ProblemError {
  return new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field, code: 'invalid', message }] });
}

export async function createBuild(ctx: Ctx, accountId: string, input: CreateBuildInput): Promise<AapsBuildDto> {
  const cfg = ctx.config.aaps;
  if (input.consents.version !== CONSENT_VERSION) throw validation('consents', `The consent text version must be ${CONSENT_VERSION}`);
  if (input.variant === 'client' && !cfg.allowClientVariant) throw validation('variant', 'The client-only variant is not available yet');
  await assertBuildsAccepted(ctx);
  const p = await person(ctx, accountId, input.subscriptionId);
  // Sprawdzenie przy przyjęciu zlecenia i tylko dla TEJ subskrypcji (Plus na innej osobie konta nie wystarcza).
  await assertEntitled(ctx.db, p.sub.id, 'aaps_build', ctx.clock.now());
  if (!eligibility(p).eligible) throw new ProblemError(409, 'aaps_not_eligible', 'AAPS is available only for people on a pump/loop with an active subscription');
  const allowed = await resolveAllowedVersion(ctx, aapsOf(ctx).versions, input.version).catch((e) => {
    if (e instanceof ProblemError && e.code === 'versions_unavailable') throw new ProblemError(503, 'builder_unavailable', 'The AAPS version list is temporarily unavailable');
    throw e;
  });
  if (!allowed) throw new ProblemError(400, 'version_not_allowed', 'This version is not on the list of allowed versions');
  if (!versionFitsPhone(input.android, allowed)) throw validation('android', 'This AAPS version does not install on the selected Android');
  if (!allowed.builderAvailable) {
    throw new ProblemError(409, 'aaps-version-unavailable', `Dla wersji AAPS ${allowed.version} nie ma obrazu buildera. Zlecenie nie zostało dodane do kolejki.`);
  }
  const key = await loadOwnedKey(ctx.db, accountId, input.keyId);
  if (key.subscription_id !== p.sub.id) throw new ProblemError(404, 'aaps_key_not_found', 'No such key');

  const now = ctx.clock.now();
  const id = randomUUID();
  try {
    await withTx(ctx.db, async (tx) => {
      await tx.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId]); // serializacja limitów konta
      const active = (await tx.query(`SELECT 1 FROM aaps_builds WHERE subscription_id=$1 AND status IN ${ACTIVE}`, [p.sub.id])).rowCount;
      if (active) throw new ProblemError(409, 'aaps_build_active', 'This person already has a build in progress');
      const u = await usage(tx, accountId, now);
      const eff = await effectiveAdminLimits(ctx);
      if (u.buildsToday >= eff.buildsPerDay)
        throw new ProblemError(409, 'aaps_limit_reached', `Daily build limit (${eff.buildsPerDay}) reached`, { limit: eff.buildsPerDay, resetsAt: u.resetsAt.toISOString() });
      if (u.files + u.active + 1 > eff.apkFiles || u.bytes + (u.active + 1) * cfg.apkEstimateMb * 1024 * 1024 > eff.apkStorageMb * 1024 * 1024)
        throw new ProblemError(409, 'aaps_storage_full', 'Storage for finished APK files is full – delete an old file first', { filesMax: eff.apkFiles, storageLimitMb: eff.apkStorageMb });
      const stillThere = (await tx.query('SELECT 1 FROM aaps_keys WHERE id=$1 FOR SHARE', [key.id])).rowCount;
      if (!stillThere) throw new ProblemError(404, 'aaps_key_not_found', 'No such key');
      const first: LogLine = { at: now.toISOString(), text: `Build queued (AAPS ${input.version}, ${input.variant})`, level: 'info' };
      await tx.query(
        `INSERT INTO aaps_builds(id, account_id, subscription_id, key_id, key_name, version, variant, android, consent_version, consent_at, notify, created_at, not_before, logs)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13)`,
        [id, accountId, p.sub.id, key.id, key.name, input.version, input.variant, input.android, input.consents.version, now, input.notify, now, JSON.stringify([first])],
      );
      await audit(tx, now, { actorType: 'customer', actorId: accountId, action: 'aaps.build.create', entityType: 'aaps_build', entityId: id, meta: { version: input.version, variant: input.variant } });
    });
  } catch (e) {
    if (isPg(e, PG_UNIQUE)) throw new ProblemError(409, 'aaps_build_active', 'This person already has a build in progress');
    if (isPg(e, PG_FK)) throw new ProblemError(404, 'aaps_key_not_found', 'No such key');
    throw e;
  }
  return getBuild(ctx, accountId, id);
}

export async function cancelBuild(ctx: Ctx, accountId: string, id: string, subscriptionId?: string): Promise<void> {
  const now = ctx.clock.now();
  const wasBuilding = await withTx(ctx.db, async (tx) => {
    const b = (await tx.query(`SELECT * FROM aaps_builds WHERE id=$1 AND account_id=$2 AND ${PERSON} FOR UPDATE`, [id, accountId, subscriptionId ?? null])).rows[0] as BuildRow | undefined;
    if (!b) throw new ProblemError(404, 'aaps_build_not_found', 'No such build');
    if (b.status === 'canceled') return null; // idempotentnie
    if (b.status !== 'queued' && b.status !== 'building') throw new ProblemError(409, 'transition_not_allowed', `A ${b.status} build cannot be canceled`);
    const building = b.status === 'building';
    const line: LogLine = { at: now.toISOString(), text: 'Build canceled by the user', level: 'info' };
    await tx.query(
      `UPDATE aaps_builds SET status='canceled', finished_at=$2, cancel_requested=true, counts_to_limit=$3, logs=(logs || $4::jsonb) WHERE id=$1`,
      [id, now, building, JSON.stringify([line])],
    );
    await audit(tx, now, { actorType: 'customer', actorId: accountId, action: 'aaps.build.cancel', entityType: 'aaps_build', entityId: id, meta: { wasBuilding: building } });
    return building;
  });
  if (wasBuilding && ctx.aaps) {
    // poproś hosta o przerwanie i zetrzyj klucz; resztki (job/work/apk) sprząta sweep
    try { await ctx.aaps.runner.cancel(id); await ctx.aaps.runner.wipeKeyDir(id); } catch (e) { ctx.log.warn({ err: (e as Error).message }, 'aaps cancel cleanup failed (sweep will retry)'); }
  }
}

// ------------------------------------------------------------------------------------------------ pliki i pobieranie
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

async function issueToken(ctx: Ctx, accountId: string, kind: 'apk' | 'key', ref: string): Promise<AapsDownloadDto> {
  const token = randomBytes(32).toString('base64url');
  const now = ctx.clock.now();
  const expires = new Date(now.getTime() + ctx.config.aaps.downloadTtlMs);
  await ctx.db.query(
    `INSERT INTO aaps_download_tokens(token_hash, kind, account_id, build_id, key_id, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [hashToken(token), kind, accountId, kind === 'apk' ? ref : null, kind === 'key' ? ref : null, now, expires],
  );
  return { url: `${ctx.config.aaps.downloadBaseUrl}/v1/aaps/downloads/${token}`, expiresAt: expires.toISOString(), qrPng: null };
}

export async function issueApkDownload(ctx: Ctx, accountId: string, buildId: string, subscriptionId?: string): Promise<AapsDownloadDto> {
  const now = ctx.clock.now();
  const b = (await ctx.db.query(`SELECT * FROM aaps_builds WHERE id=$1 AND account_id=$2 AND ${PERSON}`, [buildId, accountId, subscriptionId ?? null])).rows[0] as BuildRow | undefined;
  if (!b || b.status !== 'done' || b.file_deleted_at || !b.file_expires_at || b.file_expires_at <= now) throw new ProblemError(404, 'aaps_build_not_found', 'The file is no longer available');
  const f = await openApkSafely(ctx, accountId, buildId);
  if (!f) throw new ProblemError(404, 'aaps_build_not_found', 'The file is no longer available');
  f.stream.destroy();
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'aaps.download.issue', entityType: 'aaps_build', entityId: buildId });
  return issueToken(ctx, accountId, 'apk', buildId);
}

export async function issueKeyBackup(ctx: Ctx, accountId: string, keyId: string, password?: string, subscriptionId?: string): Promise<AapsDownloadDto> {
  const k = await loadOwnedKey(ctx.db, accountId, keyId, false, subscriptionId);
  if (ctx.config.aaps.backupRequirePassword && password === undefined) throw validation('password', 'Enter the key password to export the backup');
  if (password !== undefined) {
    const stored = Buffer.from(decryptKey(ctx, k).storePass);
    const given = Buffer.from(password);
    const ok = stored.length === given.length && timingSafeEqual(stored, given);
    stored.fill(0);
    if (!ok) throw validation('password', 'Wrong key password');
  }
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'aaps.key.backup_issue', entityType: 'aaps_key', entityId: keyId });
  return issueToken(ctx, accountId, 'key', keyId);
}

export type Redeemed =
  | { kind: 'apk'; stream: NodeJS.ReadableStream; size: number; fileName: string; sha256: string }
  | { kind: 'key'; body: Buffer; fileName: string };

type TokenRow = { kind: 'apk' | 'key'; account_id: string; build_id: string | null; key_id: string | null };
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const goneError = () => new ProblemError(404, 'download_expired', 'This download link is invalid, expired or already used');

/** Czy link jest jeszcze ważny (bez zużywania) – dla HEAD i skanerów linków. */
export async function peekDownload(ctx: Ctx, token: string): Promise<boolean> {
  if (!TOKEN_RE.test(token)) return false;
  return ((await ctx.db.query('SELECT 1 FROM aaps_download_tokens WHERE token_hash=$1 AND used_at IS NULL AND expires_at > $2', [hashToken(token), ctx.clock.now()])).rowCount ?? 0) > 0;
}

/**
 * Jednorazowe zużycie tokenu. Najpierw sprawdzamy, że plik/klucz da się wydać (bez zużywania linku), dopiero potem atomowo oznaczamy `used_at` –
 * błąd po naszej stronie (np. uszkodzony plik) nie spala linku. Brak/wygasły/zużyty/cudzy plik = 404 download_expired (bez rozróżniania powodu).
 */
export async function redeemDownload(ctx: Ctx, token: string): Promise<Redeemed> {
  if (!TOKEN_RE.test(token)) throw goneError();
  const now = ctx.clock.now();
  const hash = hashToken(token);
  const t = (await ctx.db.query('SELECT kind, account_id, build_id, key_id FROM aaps_download_tokens WHERE token_hash=$1 AND used_at IS NULL AND expires_at > $2', [hash, now])).rows[0] as TokenRow | undefined;
  if (!t) throw goneError();
  const consume = async (): Promise<boolean> => ((await ctx.db.query('UPDATE aaps_download_tokens SET used_at=$2 WHERE token_hash=$1 AND used_at IS NULL AND expires_at > $2', [hash, now])).rowCount ?? 0) > 0;
  if (t.kind === 'apk') {
    const b = (await ctx.db.query('SELECT * FROM aaps_builds WHERE id=$1 AND account_id=$2', [t.build_id, t.account_id])).rows[0] as BuildRow | undefined;
    if (!b || b.status !== 'done' || b.file_deleted_at || !b.file_expires_at || b.file_expires_at <= now) throw goneError();
    const f = await openApkSafely(ctx, t.account_id, b.id);
    if (!f) throw goneError();
    if (!(await consume())) { f.stream.destroy(); throw goneError(); } // równoległy odbiorca był pierwszy
    await audit(ctx.db, now, { actorType: 'customer', actorId: t.account_id, action: 'aaps.download.apk', entityType: 'aaps_build', entityId: b.id });
    return { kind: 'apk', stream: f.stream, size: f.size, fileName: b.file_name ?? `aaps-${b.version}.apk`, sha256: b.file_sha256 ?? '' };
  }
  const k = (await ctx.db.query('SELECT * FROM aaps_keys WHERE id=$1 AND account_id=$2', [t.key_id, t.account_id])).rows[0] as KeyRow | undefined;
  if (!k) throw goneError();
  if (!(await consume())) throw goneError();
  const payload = decryptKey(ctx, k);
  const body = Buffer.from(payload.p12, 'base64');
  await ctx.db.query('UPDATE aaps_keys SET backup_exported_at=$2 WHERE id=$1', [k.id, now]);
  await audit(ctx.db, now, { actorType: 'customer', actorId: t.account_id, action: 'aaps.download.key_backup', entityType: 'aaps_key', entityId: k.id });
  return { kind: 'key', body, fileName: `${k.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40) || 'key'}.p12` };
}

/** otwarcie app.apk; symlink/dowiązanie/ucieczka z katalogu zlecenia = plik niedostępny (null) + ostrzeżenie w logu, nigdy 500 */
async function openApkSafely(ctx: Ctx, accountId: string, buildId: string) {
  try { return await aapsOf(ctx).vault.openApk(accountId, buildId); } catch (e) {
    if (e instanceof VaultError) { ctx.log.warn({ build: buildId, reason: e.message }, 'aaps: unsafe apk path rejected'); return null; }
    throw e;
  }
}

/** Oznacza pliki jako usunięte i zleca ich skasowanie (wiersz w aaps_file_cleanup = ponowienia, gdy kasowanie z dysku się nie uda). */
async function dropFiles(ctx: Ctx, tx: Tx, rows: Pick<BuildRow, 'id' | 'account_id'>[], now: Date): Promise<string[]> {
  const vault = aapsOf(ctx).vault;
  const rels: string[] = [];
  for (const r of rows) {
    await tx.query('UPDATE aaps_builds SET file_deleted_at=$2 WHERE id=$1', [r.id, now]);
    const rel = vault.relBuildDir(r.account_id, r.id);
    await tx.query('INSERT INTO aaps_file_cleanup(rel_path) VALUES ($1) ON CONFLICT DO NOTHING', [rel]);
    rels.push(rel);
  }
  return rels;
}

export async function runFileCleanup(ctx: Ctx, rels?: string[]): Promise<{ done: number; failed: number }> {
  if (!ctx.aaps) return { done: 0, failed: 0 };
  const rows = rels
    ? (await ctx.db.query('SELECT id, rel_path FROM aaps_file_cleanup WHERE rel_path = ANY($1)', [rels])).rows
    : (await ctx.db.query('SELECT id, rel_path FROM aaps_file_cleanup ORDER BY id LIMIT 200')).rows;
  let done = 0, failed = 0;
  for (const r of rows as { id: number; rel_path: string }[]) {
    try {
      await ctx.aaps.vault.rmRel(r.rel_path);
      await ctx.db.query('DELETE FROM aaps_file_cleanup WHERE id=$1', [r.id]);
      done++;
    } catch (e) {
      failed++;
      await ctx.db.query('UPDATE aaps_file_cleanup SET attempts=attempts+1, last_error=$2 WHERE id=$1', [r.id, (e as Error).message.slice(0, 200)]);
    }
  }
  return { done, failed };
}

export async function deleteFile(ctx: Ctx, accountId: string, buildId: string, subscriptionId?: string): Promise<void> {
  const now = ctx.clock.now();
  const rels = await withTx(ctx.db, async (tx) => {
    const b = (await tx.query(`SELECT * FROM aaps_builds WHERE id=$1 AND account_id=$2 AND ${PERSON} FOR UPDATE`, [buildId, accountId, subscriptionId ?? null])).rows[0] as BuildRow | undefined;
    if (!b || b.status !== 'done') throw new ProblemError(404, 'aaps_build_not_found', 'No such file');
    if (b.file_deleted_at) return [] as string[]; // idempotentnie
    await audit(tx, now, { actorType: 'customer', actorId: accountId, action: 'aaps.file.delete', entityType: 'aaps_build', entityId: buildId });
    return dropFiles(ctx, tx, [b], now);
  });
  await runFileCleanup(ctx, rels);
}

export async function deleteAllFiles(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<void> {
  const p = await person(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const rels = await withTx(ctx.db, async (tx) => {
    const rows = (await tx.query(`SELECT id, account_id FROM aaps_builds WHERE subscription_id=$1 AND account_id=$2 AND status='done' AND file_deleted_at IS NULL FOR UPDATE`, [p.sub.id, accountId])).rows as Pick<BuildRow, 'id' | 'account_id'>[];
    if (rows.length) await audit(tx, now, { actorType: 'customer', actorId: accountId, action: 'aaps.files.delete_all', entityType: 'subscription', entityId: p.sub.id, meta: { count: rows.length } });
    return dropFiles(ctx, tx, rows, now);
  });
  await runFileCleanup(ctx, rels);
}

