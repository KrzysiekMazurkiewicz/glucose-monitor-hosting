/**
 * Limity konsoli admina (klucz `admin_settings.limits`).
 * Wartość efektywna = override z bazy, inaczej config/env. Granice są stałymi w kodzie;
 * env (`AAPS_*`, `RETENTION_DAYS`) zostaje wartością domyślną. Zapis z panelu nie może wyjść poza granice.
 * `dataAfterSuspendDays` przy odczycie efektywnym jest dociśnięte do 30–90 (RODO): env albo wiersz
 * poza oknem nie skraca i nie wydłuża retencji. Start aplikacji tego nie odrzuca.
 * PUT 200 zwraca ten sam zestaw co płaskie pola GET. Ciało poza 30–90 to 422, nie ciche dociskanie.
 * Zapis: tylko pola z ciała, które przeszły walidację. Env nie jest dopisywany. Override już poza oknem
 * jest przy udanym PUT przepisywany na wartość dociśniętą.
 *
 * Granice są węższe albo równe walidacji env:
 *   buildsPerDay        1..20     ⊂ AAPS_BUILDS_PER_DAY 1..100
 *   apkFiles            1..10     ⊂ AAPS_FILES_MAX 1..100
 *   apkStorageMb        50..2000  ⊂ AAPS_STORAGE_LIMIT_MB 10..100000
 *   fileDays            1..90     ⊂ AAPS_FILE_DAYS 1..365
 *   dataAfterSuspendDays 30..90   — RETENTION_DAYS nie ma min/max (RODO art. 9: panel nie skraca poniżej 30 ani nie wydłuża ponad 90)
 *
 * Cache procesu: najwyżej 30 s, kasowany po udanym zapisie w tym samym procesie.
 */
import { statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Ctx } from '../ctx.js';
import { SEATS_TECHNICAL_MAX, memoryBudgetMb } from '../domain/capacity.js';
import { RETENTION_DAYS_DEFAULT } from '../domain/retention-days.js';
import { capacitySnapshot } from '../orchestrator/capacity.js';
import { withTx } from '../db.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { isIanaZone, localParts, localToUtc } from './aaps/window.js';

export const LIMIT_FIELDS = ['buildsPerDay', 'apkFiles', 'apkStorageMb', 'fileDays', 'dataAfterSuspendDays'] as const;
export type LimitField = (typeof LIMIT_FIELDS)[number];
export type LimitValues = Record<LimitField, number>;
export type PanelRole = 'owner' | 'support' | 'finance';

export const LIMIT_BOUNDS: Record<LimitField, { min: number; max: number }> = {
  buildsPerDay: { min: 1, max: 20 },
  apkFiles: { min: 1, max: 10 },
  apkStorageMb: { min: 50, max: 2000 },
  fileDays: { min: 1, max: 90 },
  dataAfterSuspendDays: { min: 30, max: 90 },
};

/** Świeży wpis cache: wiek < 30 s. 30_000 ms jest już przeterminowane. */
export const LIMIT_CACHE_MS = 30_000;
export function cacheFresh(ageMs: number, ttlMs = LIMIT_CACHE_MS): boolean {
  return ageMs >= 0 && ageMs < ttlMs;
}

/** Użycie zasobu: ok < 70%, warn 70–100% włącznie, over powyżej 100%. capacity <= 0 i used > 0 = over. */
export const STATUS_OK_BELOW = 0.7;
export function capacityStatus(used: number, capacity: number): 'ok' | 'warn' | 'over' {
  if (!(capacity > 0)) return used > 0 ? 'over' : 'ok';
  const ratio = used / capacity;
  if (ratio > 1) return 'over';
  if (ratio >= STATUS_OK_BELOW) return 'warn';
  return 'ok';
}

/** Stałe podglądu, gdy nie ma z czego zmierzyć. Nigdy nie oznaczane jako pomiar. */
export const ASSUMED_AVG_APK_MB = 100;
export const ASSUMED_AVG_BUILD_MINUTES = 20;
/** Jedno budowanie naraz (`aaps_builds_one_building` + advisory lock dyspozytora). */
export const BUILDER_CONCURRENCY = 1;
/** Założenie pojemności okna nocnego, nie żywe okno z `aaps_settings`. */
export const PREVIEW_BUILD_WINDOW = { start: '02:00', end: '05:00', tz: 'Europe/Warsaw', minutes: 180 } as const;

const LIMITS_KEY = 'limits';
/** Sufit liczby kont w podglądzie. Powyżej: 422, bez liczenia pojemności. */
export const PREVIEW_ACCOUNTS_MAX = 1_000_000;

export interface FieldError { field: string; code: 'min' | 'max' | 'type'; message: string }

interface Stored { version: number; values: Partial<LimitValues> }

const cache = new WeakMap<object, { at: number; values: LimitValues; version: number }>();

export function invalidateAdminLimits(db: object): void {
  cache.delete(db);
}

export function defaultsFromConfig(ctx: Ctx): LimitValues {
  const a = ctx.config.aaps;
  return {
    buildsPerDay: a.buildsPerDay,
    apkFiles: a.filesMax,
    apkStorageMb: a.storageLimitMb,
    fileDays: a.fileDays,
    dataAfterSuspendDays: ctx.config.retentionDays,
  };
}

function parseStored(raw: unknown): Stored {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { version: 0, values: {} };
  const o = raw as Record<string, unknown>;
  const version = typeof o.version === 'number' && Number.isInteger(o.version) && o.version >= 0 ? o.version : 0;
  const values: Partial<LimitValues> = {};
  for (const f of LIMIT_FIELDS) {
    const v = o[f];
    if (typeof v === 'number' && Number.isInteger(v)) values[f] = v;
  }
  return { version, values };
}

function merge(defaults: LimitValues, stored: Stored): LimitValues {
  const out: LimitValues = { ...defaults };
  for (const f of LIMIT_FIELDS) {
    const v = stored.values[f];
    if (v !== undefined) out[f] = v;
  }
  return out;
}

async function load(ctx: Ctx): Promise<{ values: LimitValues; version: number }> {
  const defaults = defaultsFromConfig(ctx);
  const row = (await ctx.db.query(`SELECT value FROM admin_settings WHERE key=$1`, [LIMITS_KEY])).rows[0] as { value?: unknown } | undefined;
  const stored = parseStored(row?.value);
  return { values: merge(defaults, stored), version: stored.version };
}

export async function readAdminLimits(ctx: Ctx): Promise<{ values: LimitValues; version: number; defaults: LimitValues; bounds: typeof LIMIT_BOUNDS }> {
  const now = Date.now();
  const hit = cache.get(ctx.db);
  const defaults = defaultsFromConfig(ctx);
  if (hit && cacheFresh(now - hit.at)) return { values: hit.values, version: hit.version, defaults, bounds: LIMIT_BOUNDS };
  const loaded = await load(ctx);
  cache.set(ctx.db, { at: now, values: loaded.values, version: loaded.version });
  return { ...loaded, defaults, bounds: LIMIT_BOUNDS };
}

/**
 * Dociśnięcie dni retencji do okna panelu. Czysta funkcja, bez logu.
 * NaN i ±Infinity nie przechodzą: to nie jest liczba dni, więc fallback do domyślnych 60 (nie do krawędzi 30/90).
 */
export function clampDataAfterSuspendDays(days: number): number {
  const { min, max } = LIMIT_BOUNDS.dataAfterSuspendDays;
  if (!Number.isFinite(days)) return RETENTION_DAYS_DEFAULT;
  if (days < min) return min;
  if (days > max) return max;
  return days;
}

/** Ostatnia wartość spoza okna, dla której ten proces już zalogował ostrzeżenie (per pula). */
const retentionClampWarned = new WeakMap<object, number>();

/**
 * Wartości efektywne dla serwisu AAPS i przejścia w zawieszenie.
 * `dataAfterSuspendDays` (env albo zapisany limit) jest zawsze w 30–90.
 * Poza oknem: ostrzeżenie z samymi liczbami, bez danych klientów. Aplikacja i tak startuje.
 */
export async function effectiveAdminLimits(ctx: Ctx): Promise<LimitValues> {
  const values = (await readAdminLimits(ctx)).values;
  const raw = values.dataAfterSuspendDays;
  const applied = clampDataAfterSuspendDays(raw);
  if (Object.is(applied, raw)) return values;
  if (!Object.is(retentionClampWarned.get(ctx.db), raw)) {
    retentionClampWarned.set(ctx.db, raw);
    ctx.log.warn(
      { field: 'dataAfterSuspendDays', from: raw, to: applied, min: LIMIT_BOUNDS.dataAfterSuspendDays.min, max: LIMIT_BOUNDS.dataAfterSuspendDays.max },
      'effective retention days clamped to 30..90',
    );
  }
  return { ...values, dataAfterSuspendDays: applied };
}

export async function panelRoles(ctx: Ctx): Promise<Map<string, PanelRole>> {
  const rows = (await ctx.db.query(`SELECT email, panel_role FROM accounts WHERE role='admin' AND deleted_at IS NULL`)).rows as { email: string; panel_role: string | null }[];
  const m = new Map<string, PanelRole>();
  for (const r of rows) m.set(r.email, r.panel_role === 'support' || r.panel_role === 'finance' ? r.panel_role : 'owner');
  return m;
}

/** Zapis ustawień panelu (limity, miejsca w becie): tylko właściciel. Role support i finance dostają 403. */
export async function assertLimitsWriter(ctx: Ctx, accountId: string): Promise<void> {
  const row = (await ctx.db.query(`SELECT panel_role FROM accounts WHERE id=$1 AND role='admin' AND deleted_at IS NULL`, [accountId])).rows[0] as { panel_role: string | null } | undefined;
  if (!row || row.panel_role === 'support' || row.panel_role === 'finance') {
    throw new ProblemError(403, 'forbidden', 'Only an administrator can change these settings');
  }
}

function failValidation(errors: FieldError[]): never {
  const bounds: Partial<Record<LimitField, { min: number; max: number }>> = {};
  for (const e of errors) {
    if ((LIMIT_FIELDS as readonly string[]).includes(e.field)) bounds[e.field as LimitField] = LIMIT_BOUNDS[e.field as LimitField];
  }
  throw new ProblemError(422, 'validation_failed', 'Limit value is out of range', {
    errors,
    ...(Object.keys(bounds).length ? { bounds } : {}),
  });
}

export function checkInt(field: string, value: unknown, range?: { min: number; max?: number }): FieldError | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return { field, code: 'type', message: 'Must be an integer' };
  if (range && value < range.min) return { field, code: 'min', message: `Must be at least ${range.min}` };
  if (range?.max !== undefined && value > range.max) return { field, code: 'max', message: `Must be at most ${range.max}` };
  return null;
}

function asRecord(body: unknown): Record<string, unknown> {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) failValidation([{ field: '(body)', code: 'type', message: 'Must be an object' }]);
  return body as Record<string, unknown>;
}

function limitErrors(patch: Record<string, unknown>, allowedExtra: string[]): { errors: FieldError[]; values: Partial<LimitValues> } {
  const errors: FieldError[] = [];
  const allowed = new Set<string>([...LIMIT_FIELDS, ...allowedExtra]);
  for (const k of Object.keys(patch)) if (!allowed.has(k)) errors.push({ field: k, code: 'type', message: 'Unknown field' });
  const values: Partial<LimitValues> = {};
  for (const f of LIMIT_FIELDS) {
    if (!(f in patch)) continue;
    const err = checkInt(f, patch[f], LIMIT_BOUNDS[f]);
    if (err) errors.push(err);
    else values[f] = patch[f] as number;
  }
  return { errors, values };
}

export async function updateAdminLimits(ctx: Ctx, adminId: string, body: unknown): Promise<{ value: LimitValues; version: number }> {
  await assertLimitsWriter(ctx, adminId);
  const rec = asRecord(body);
  const { errors, values } = limitErrors(rec, ['version']);
  if (!('version' in rec)) errors.push({ field: 'version', code: 'type', message: 'Must be an integer' });
  else {
    const err = checkInt('version', rec.version, { min: 0 });
    if (err) errors.push(err);
  }
  if (errors.length) failValidation(errors);
  const expected = rec.version as number;
  const now = ctx.clock.now();
  const defaults = defaultsFromConfig(ctx);
  const saved = await withTx(ctx.db, async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('admin_settings:limits')::bigint)`);
    const row = (await tx.query(`SELECT value FROM admin_settings WHERE key=$1 FOR UPDATE`, [LIMITS_KEY])).rows[0] as { value?: unknown } | undefined;
    const stored = parseStored(row?.value);
    if (stored.version !== expected) {
      throw new ProblemError(409, 'stale_version', 'Limits were updated in another session', { version: stored.version });
    }
    const before = merge(defaults, stored);
    const nextValues: Partial<LimitValues> = { ...stored.values, ...values };
    // Polityka zapisu: ciało poza 30–90 nie dochodzi tutaj (422 wyżej). Override już leżący poza oknem
    // jest przepisywany na wartość dociśniętą, żeby wiersz zgadzał się z odczytem. Env nie jest dopisywany.
    if (nextValues.dataAfterSuspendDays !== undefined) {
      nextValues.dataAfterSuspendDays = clampDataAfterSuspendDays(nextValues.dataAfterSuspendDays);
    }
    const nextStored: Stored = { version: stored.version + 1, values: nextValues };
    const after = merge(defaults, nextStored);
    const touched = new Set<LimitField>(Object.keys(values) as LimitField[]);
    if (stored.values.dataAfterSuspendDays !== undefined && !Object.is(stored.values.dataAfterSuspendDays, nextValues.dataAfterSuspendDays)) {
      touched.add('dataAfterSuspendDays');
    }
    const changes = [...touched]
      .filter((f) => before[f] !== after[f])
      .map((f) => ({ field: f, from: before[f], to: after[f] }));
    const payload = { version: nextStored.version, ...nextStored.values };
    await tx.query(
      `INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by`,
      [LIMITS_KEY, JSON.stringify(payload), now, adminId],
    );
    await audit(tx, now, {
      actorType: 'admin', actorId: adminId, action: 'admin.limits.updated', entityType: 'admin_settings', entityId: LIMITS_KEY,
      meta: { version: nextStored.version, changes },
    });
    return nextStored.version;
  });
  invalidateAdminLimits(ctx.db);
  // 200 to ten sam zestaw co płaskie pola GET: retencja dociśnięta, także gdy źródłem jest samo env.
  return { value: await effectiveAdminLimits(ctx), version: saved };
}

const MB = 1024 * 1024;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** statfs katalogu artefaktów. Brak katalogu: idziemy do istniejącego rodzica (ten sam system plików). Inny błąd: null, bez zgadywania liczby. */
export async function artifactDisk(root: string): Promise<{ totalMb: number; freeMb: number } | null> {
  let dir = root;
  for (let i = 0; i < 8; i++) {
    try {
      const s = await statfs(dir);
      const total = Number(s.blocks) * Number(s.bsize);
      const free = Number(s.bavail) * Number(s.bsize);
      if (!(total > 0)) return null;
      return { totalMb: Math.round(total / MB), freeMb: Math.round(free / MB) };
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code !== 'ENOENT') return null;
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }
  return null;
}

function zoneOf(tz: string): string {
  return tz && isIanaZone(tz) ? tz : 'Europe/Warsaw';
}

function localDayStart(tz: string, now: Date): Date {
  const z = zoneOf(tz);
  const l = localParts(now, z);
  return localToUtc(l.y, l.m, l.d, 0, 0, z);
}

async function measured(ctx: Ctx): Promise<{ avgApkMb: { value: number; source: 'measured' | 'assumed' }; avgBuildMinutes: { value: number; source: 'measured' | 'assumed' } }> {
  const sizes = (await ctx.db.query(
    `SELECT file_size_bytes FROM aaps_builds
      WHERE status='done' AND file_size_bytes IS NOT NULL AND file_size_bytes > 0
      ORDER BY finished_at DESC NULLS LAST, created_at DESC LIMIT 20`,
  )).rows as { file_size_bytes: number }[];
  const durations = (await ctx.db.query(
    `SELECT EXTRACT(EPOCH FROM (finished_at - started_at)) / 60 AS minutes FROM aaps_builds
      WHERE status='done' AND started_at IS NOT NULL AND finished_at > started_at
      ORDER BY finished_at DESC LIMIT 20`,
  )).rows as { minutes: number }[];
  const apk = sizes.length
    ? { value: round1(sizes.reduce((s, r) => s + Number(r.file_size_bytes), 0) / sizes.length / MB), source: 'measured' as const }
    : { value: ASSUMED_AVG_APK_MB, source: 'assumed' as const };
  const mins = durations.map((r) => Number(r.minutes)).filter((n) => n > 0);
  const build = mins.length
    ? { value: round1(mins.reduce((s, n) => s + n, 0) / mins.length), source: 'measured' as const }
    : { value: ASSUMED_AVG_BUILD_MINUTES, source: 'assumed' as const };
  return { avgApkMb: apk, avgBuildMinutes: build };
}

/**
 * Dane po zawieszeniu: suma `backups.size_bytes` subskrypcji w retencji
 * (`suspended` / `scheduled_deletion`, deletion_reason=retention), których `delete_after` jeszcze nie minął.
 * Kopie leżą w obiektowym storage; to jedyny zmierzony rozmiar danych trzymanych po zawieszeniu.
 * Zmiana limitu ich nie tworzy i nie kasuje, więc worstCaseMb = currentMb.
 */
async function suspendDataMb(ctx: Ctx, now: Date): Promise<{ currentMb: number; worstCaseMb: number }> {
  const row = (await ctx.db.query(
    `SELECT COALESCE(sum(b.size_bytes), 0)::bigint AS bytes
       FROM backups b
       JOIN instances i ON i.id = b.instance_id
       JOIN subscriptions s ON s.id = i.subscription_id
      WHERE s.deletion_reason = 'retention'
        AND s.status IN ('suspended', 'scheduled_deletion')
        AND (s.delete_after IS NULL OR s.delete_after > $1)`,
    [now],
  )).rows[0] as { bytes: number };
  const currentMb = Math.round(Number(row.bytes) / MB);
  return { currentMb, worstCaseMb: currentMb };
}

async function impactedOf(ctx: Ctx, limits: LimitValues, now: Date): Promise<{ accountsOverNewLimits: number; byLimit: Record<LimitField, number> }> {
  const byLimit: Record<LimitField, number> = { buildsPerDay: 0, apkFiles: 0, apkStorageMb: 0, fileDays: 0, dataAfterSuspendDays: 0 };
  const over = new Set<string>();
  const since = new Date(now.getTime() - 48 * 3600_000);
  const builds = (await ctx.db.query(
    `SELECT b.account_id, b.created_at, COALESCE(NULLIF(a.timezone, ''), 'UTC') AS timezone
       FROM aaps_builds b JOIN accounts a ON a.id = b.account_id
      WHERE b.counts_to_limit AND b.created_at >= $1 AND a.deleted_at IS NULL`,
    [since],
  )).rows as { account_id: string; created_at: Date; timezone: string }[];
  const today = new Map<string, number>();
  for (const b of builds) {
    if (new Date(b.created_at).getTime() >= localDayStart(b.timezone, now).getTime()) today.set(b.account_id, (today.get(b.account_id) ?? 0) + 1);
  }
  for (const [id, n] of today) if (n > limits.buildsPerDay) { byLimit.buildsPerDay++; over.add(id); }

  const files = (await ctx.db.query(
    `SELECT account_id,
            count(*)::int AS files,
            COALESCE(sum(file_size_bytes), 0)::bigint AS bytes,
            count(*) FILTER (WHERE file_expires_at > COALESCE(finished_at, created_at) + ($2::int * interval '1 day'))::int AS long_files
       FROM aaps_builds
      WHERE status='done' AND file_deleted_at IS NULL AND file_expires_at > $1
      GROUP BY account_id`,
    [now, limits.fileDays],
  )).rows as { account_id: string; files: number; bytes: number; long_files: number }[];
  const capBytes = limits.apkStorageMb * MB;
  for (const r of files) {
    if (r.files > limits.apkFiles) { byLimit.apkFiles++; over.add(r.account_id); }
    if (Number(r.bytes) > capBytes) { byLimit.apkStorageMb++; over.add(r.account_id); }
    if (r.long_files > 0) { byLimit.fileDays++; over.add(r.account_id); }
  }

  // dataAfterSuspendDays nie wynika z plików konta: konta już zawieszone w retencji,
  // których zapisany termin ostrzeżenia jest dalszy niż nowy limit (albo 0).
  const subs = (await ctx.db.query(
    `SELECT account_id, suspended_at, warn_deletion_at FROM subscriptions
      WHERE deletion_reason='retention' AND status IN ('suspended', 'scheduled_deletion')
        AND suspended_at IS NOT NULL AND warn_deletion_at IS NOT NULL`,
  )).rows as { account_id: string; suspended_at: Date; warn_deletion_at: Date }[];
  const seen = new Set<string>();
  const span = limits.dataAfterSuspendDays * 86_400_000;
  for (const s of subs) {
    if (seen.has(s.account_id)) continue;
    if (new Date(s.warn_deletion_at).getTime() - new Date(s.suspended_at).getTime() > span) {
      seen.add(s.account_id);
      byLimit.dataAfterSuspendDays++;
      over.add(s.account_id);
    }
  }
  return { accountsOverNewLimits: over.size, byLimit };
}

async function customerCount(ctx: Ctx): Promise<number> {
  return Number((await ctx.db.query(`SELECT count(*)::int AS n FROM accounts WHERE deleted_at IS NULL AND role='customer'`)).rows[0].n);
}

export async function previewAdminLimits(ctx: Ctx, adminId: string, body: unknown) {
  await assertLimitsWriter(ctx, adminId);
  const rec = asRecord(body);
  const errors: FieldError[] = [];
  for (const k of Object.keys(rec)) if (k !== 'limits' && k !== 'accounts' && k !== 'seats') errors.push({ field: k, code: 'type', message: 'Unknown field' });
  let seatsGiven: number | undefined;
  if ('seats' in rec) {
    const err = checkInt('seats', rec.seats, { min: 0, max: SEATS_TECHNICAL_MAX });
    if (err) errors.push(err);
    else seatsGiven = rec.seats as number;
  }
  let accountsGiven: number | undefined;
  if ('accounts' in rec) {
    const err = checkInt('accounts', rec.accounts, { min: 0, max: PREVIEW_ACCOUNTS_MAX });
    if (err) errors.push(err);
    else accountsGiven = rec.accounts as number;
  }
  let patch: Partial<LimitValues> = {};
  if ('limits' in rec) {
    if (!rec.limits || typeof rec.limits !== 'object' || Array.isArray(rec.limits)) errors.push({ field: 'limits', code: 'type', message: 'Must be an object' });
    else {
      const parsed = limitErrors(rec.limits as Record<string, unknown>, []);
      errors.push(...parsed.errors);
      patch = parsed.values;
    }
  }
  if (errors.length) failValidation(errors);

  const base = await effectiveAdminLimits(ctx);
  const limits: LimitValues = { ...base, ...patch };
  const now = ctx.clock.now();
  const accounts = accountsGiven ?? await customerCount(ctx);
  const { avgApkMb, avgBuildMinutes } = await measured(ctx);
  const disk = await artifactDisk(ctx.config.aaps.vaultDir);
  const dataAfterSuspend = await suspendDataMb(ctx, now);
  const perAccountMb = Math.min(limits.apkFiles * avgApkMb.value, limits.apkStorageMb);
  const apkBytes = (await ctx.db.query(
    `SELECT COALESCE(sum(file_size_bytes), 0)::bigint AS n FROM aaps_builds
      WHERE status='done' AND file_deleted_at IS NULL AND file_expires_at > $1`,
    [now],
  )).rows[0].n as number;
  const currentUsedMb = Math.round(Number(apkBytes) / MB) + dataAfterSuspend.currentMb;
  const worstCaseMb = round1(accounts * perAccountMb) + dataAfterSuspend.worstCaseMb;
  const growthMb = Math.max(0, worstCaseMb - currentUsedMb);
  const freeAfter = disk ? disk.freeMb - growthMb : null;
  const worstCaseBuildsPerDay = accounts * limits.buildsPerDay;
  const worstCaseMinutes = round1(worstCaseBuildsPerDay * avgBuildMinutes.value / BUILDER_CONCURRENCY);
  const impacted = await impactedOf(ctx, limits, now);
  // Pamięć: miejsca w becie to instancje Nightscouta, każda z limitem pamięci kontenera, a budżet węzła to pamięć minus rezerwa.
  // Liczymy z limitów kontenerów (nie z pomiaru zużycia), więc to najgorszy przypadek przy pełnych miejscach. Nie wchodzi do overallStatus
  // limitów: zmiana limitów APK nie zmienia pamięci, więc nie może blokować ich zapisu.
  const cap = await capacitySnapshot(ctx);
  const seats = seatsGiven ?? cap.total;
  const perInstanceMb = ctx.config.capacity.instanceMemLimitMb;
  const budgetMb = memoryBudgetMb(ctx.config.capacity);
  const worstCaseMemoryMb = seats * perInstanceMb;
  return {
    assumptions: {
      accounts,
      avgApkMb,
      avgBuildMinutes,
      builderConcurrency: BUILDER_CONCURRENCY,
      buildWindow: { ...PREVIEW_BUILD_WINDOW },
      diskTotalMb: disk ? disk.totalMb : null,
      diskFreeMb: disk ? disk.freeMb : null,
    },
    disk: {
      currentUsedMb,
      worstCaseMb,
      freeAfterWorstCaseMb: freeAfter,
      status: disk ? capacityStatus(growthMb, disk.freeMb) : 'unknown' as const,
    },
    builders: {
      worstCaseBuildsPerDay,
      worstCaseMinutes,
      windowMinutes: PREVIEW_BUILD_WINDOW.minutes,
      status: capacityStatus(worstCaseMinutes, PREVIEW_BUILD_WINDOW.minutes),
    },
    dataAfterSuspend,
    memory: {
      seats,
      instancesNow: cap.taken,
      perInstanceMb,
      usedMb: cap.taken * perInstanceMb,
      worstCaseMb: worstCaseMemoryMb,
      budgetMb,
      status: capacityStatus(worstCaseMemoryMb, budgetMb),
    },
    impacted,
  };
}
