import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import type { CgmProbeResult } from '../ports.js';
import { DEXCOM_REGIONS, LINKUP_REGIONS } from '../infra/cgm-cloud.js';
import { audit } from './audit.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import { publicInstanceUrl } from './instance-address.js';
import { enqueueEmail } from './outbox.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

/*
 * Źródła danych (Konfiguracja › Źródła danych): skąd Nightscout danej osoby dostaje odczyty.
 * - `uploader`: telefon wysyła sam (xDrip+, AAPS, Loop, Juggluco) – adres instancji + API secret,
 * - `linkup` / `dexcomshare`: Nightscout pobiera z chmury producenta przez wbudowaną wtyczkę `connect`
 *   (nightscout-connect, Nightscout ≥ 15): ENV `CONNECT_SOURCE` + poświadczenia. Zmiana = kontener tworzony od nowa
 *   z nowym ENV (dane są w Mongo, nic nie ginie).
 * Poświadczenia sprawdzamy u producenta PRZED zapisem, a gdy dane przestaną płynąć – ponownie, żeby pokazać przyczynę
 * (nowy regulamin Abbotta, zmienione hasło…). Hasło: SecretBox, nigdy w odpowiedziach, logach ani audycie.
 */

export const DATA_SOURCE_KINDS = ['uploader', 'linkup', 'dexcomshare'] as const;
export type DataSourceKind = (typeof DATA_SOURCE_KINDS)[number];
/** brak nowego odczytu dłużej niż tyle = „przestało wysyłać” */
export const STALE_MS = 20 * 60_000;
/** najczęściej, jak sprawdzamy logowanie u producenta (ręcznie i automatycznie) – chroni konto klienta przed blokadą */
const CHECK_MIN_GAP_MS = 60_000;
const AUTO_CHECK_GAP_MS = 30 * 60_000;

export const dataSourceBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('uploader') }).strict(),
  z.object({
    kind: z.literal('linkup'),
    region: z.enum(LINKUP_REGIONS as [string, ...string[]]),
    username: z.string().trim().email().max(200),
    password: z.string().min(1).max(200).optional(), // pominięte = zostaw zapisane (zmiana regionu / ponowne zapisanie)
  }).strict(),
  z.object({
    kind: z.literal('dexcomshare'),
    region: z.enum(DEXCOM_REGIONS as [string, ...string[]]),
    username: z.string().trim().min(1).max(200),
    password: z.string().min(1).max(200).optional(),
  }).strict(),
]);
export type DataSourceBody = z.infer<typeof dataSourceBody>;

interface Row {
  sub_id: string; instance_id: string; subdomain: string; canonical_host: string | null; istatus: string; settings: Record<string, unknown>;
  kind: DataSourceKind | null; region: string | null; username: string | null; password_enc: string | null;
  status: 'pending' | 'ok' | 'error' | null; error_code: string | null; error_region: string | null;
  checked_at: Date | null; changed_at: Date | null; updated_at: Date | null; last_at: Date | null;
}

const SELECT = `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain, i.canonical_host, i.status AS istatus, i.settings,
       d.kind, d.region, d.username, d.password_enc, d.status, d.error_code, d.error_region, d.checked_at, d.changed_at, d.updated_at,
       (SELECT max(r.at) FROM glucose_readings r WHERE r.instance_id = i.id) AS last_at
  FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
  LEFT JOIN instance_data_sources d ON d.instance_id = i.id`;

const pwdCtx = (instanceId: string) => `instance_data_sources.password:${instanceId}`;

/** co checkout zapisał jako „źródło” (metadane z kreatora) – podpowiedź, zanim klient ustawi źródło tutaj */
function chosenAtSignup(settings: Record<string, unknown>): DataSourceKind | null {
  const v = (settings?.instanceSettings as Record<string, unknown> | undefined)?.dataSource;
  return v === 'libre_link_up' ? 'linkup' : v === 'dexcom_share' ? 'dexcomshare' : v === 'xdrip' ? 'uploader' : null;
}

function view(ctx: Ctx, r: Row) {
  const now = ctx.clock.now().getTime();
  const lastAt = r.last_at ? new Date(r.last_at) : null;
  const fresh = !!lastAt && now - lastAt.getTime() < STALE_MS;
  const kind = r.kind ?? 'uploader';
  // stan dla klienta: błąd u producenta wygrywa; potem świeżość odczytów (to, co naprawdę widzi rodzina)
  const health = r.status === 'error' && !fresh ? 'error' : fresh ? 'ok' : lastAt ? 'stale' : 'waiting';
  return {
    subscriptionId: r.sub_id,
    instanceId: r.instance_id,
    subdomain: r.subdomain,
    url: publicInstanceUrl(ctx.config, { subdomain: r.subdomain, canonical_host: r.canonical_host }),
    kind,
    configured: r.kind !== null,
    chosenAtSignup: r.kind ? null : chosenAtSignup(r.settings),
    region: r.region,
    username: r.username,
    hasPassword: !!r.password_enc,
    health,
    errorCode: health === 'error' ? r.error_code : null,
    errorRegion: health === 'error' ? r.error_region : null,
    lastReadingAt: lastAt,
    checkedAt: r.checked_at,
    changedAt: r.changed_at,
    running: r.istatus === 'running',
    // logowanie u producenta jeszcze nie sprawdzone (orchestrator robi to w tle, gdy API nie ma internetu) – ekran odświeża się sam
    verifying: kind !== 'uploader' && r.status === 'pending' && !!r.password_enc && (!r.checked_at || (!!r.updated_at && new Date(r.updated_at).getTime() > new Date(r.checked_at).getTime())),
  };
}

async function rowsOf(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<Row[]> {
  return (await ctx.db.query(
    `${SELECT} WHERE s.account_id = $1 AND ${liveSubscriptionSql()}
       AND ($2::uuid IS NULL OR s.id = $2) ORDER BY s.created_at, s.id`,
    [accountId, subscriptionId ?? null],
  )).rows as Row[];
}

async function one(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<Row> {
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  const r = (await rowsOf(ctx, accountId, sub.id))[0];
  if (!r) throw new ProblemError(404, 'instance_not_found', 'No Nightscout instance for this subscription');
  return r;
}

/** GET /v1/me/data-sources – wszystkie osoby konta */
export async function listDataSources(ctx: Ctx, accountId: string) {
  const rows = await rowsOf(ctx, accountId);
  return { items: rows.map((r) => view(ctx, r)), regions: { linkup: LINKUP_REGIONS, dexcomshare: DEXCOM_REGIONS } };
}

/** wynik sprawdzenia → 422 z kodem, który klient umie wyjaśnić (bez odpowiedzi producenta) */
function rejectProbe(p: Extract<CgmProbeResult, { ok: false }>): never {
  const msg: Record<string, string> = {
    bad_credentials: 'The login or password was not accepted',
    terms: 'The new terms of use have to be accepted in the app first',
    privacy_policy: 'The new privacy policy has to be accepted in the app first',
    verify_email: 'The e-mail address of this account is not verified yet',
    wrong_region: 'This account belongs to another region',
    no_connection: 'Nobody shares their readings with this account yet',
    locked: 'Too many attempts – the account is temporarily locked',
  };
  throw new ProblemError(422, 'data_source_rejected', msg[p.error] ?? 'The source rejected the login', {
    errors: [{ field: p.error === 'wrong_region' ? 'region' : p.error === 'bad_credentials' ? 'password' : 'username', code: p.error, message: msg[p.error] ?? p.error }],
    ...(p.region ? { region: p.region } : {}),
  });
}

/** PUT /v1/me/data-source – zmiana źródła osoby; pobieranie z chmury jest najpierw sprawdzane u producenta */
export async function setDataSource(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: DataSourceBody) {
  const r = await one(ctx, accountId, subscriptionId);
  if (r.istatus !== 'running') throw new ProblemError(409, 'instance_not_running', 'The Nightscout of this person is not running – resume it first');
  const now = ctx.clock.now();
  let status: 'pending' | 'ok' = 'pending';
  let checked = false;
  let passwordEnc: string | null = null;
  if (b.kind !== 'uploader') {
    const same = r.kind === b.kind && r.username === b.username && !!r.password_enc;
    if (!b.password && !same) throw new ProblemError(422, 'validation_error', 'Password required', { errors: [{ field: 'password', code: 'required', message: 'Enter the password of this account' }] });
    const password = b.password ?? ctx.secretBox.decrypt(r.password_enc!, pwdCtx(r.instance_id));
    if (ctx.cgmCloud) {
      const p = await ctx.cgmCloud.probe(b.kind, { region: b.region, username: b.username, password });
      if (!p.ok && p.error !== 'unreachable') rejectProbe(p);
      status = p.ok ? 'ok' : 'pending'; // producent nieosiągalny: zapisujemy, orchestrator sprawdzi jeszcze raz
      checked = p.ok;
    }
    passwordEnc = ctx.secretBox.encrypt(password, pwdCtx(r.instance_id));
  }
  await ctx.db.query(
    `INSERT INTO instance_data_sources(instance_id, kind, region, username, password_enc, status, error_code, error_region, checked_at, changed_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,NULL,NULL,$7,$8,$8)
     ON CONFLICT (instance_id) DO UPDATE SET kind=EXCLUDED.kind, region=EXCLUDED.region, username=EXCLUDED.username, password_enc=EXCLUDED.password_enc,
       status=EXCLUDED.status, error_code=NULL, error_region=NULL, checked_at=EXCLUDED.checked_at, changed_at=EXCLUDED.changed_at, updated_at=EXCLUDED.updated_at`,
    [r.instance_id, b.kind, b.kind === 'uploader' ? null : b.region, b.kind === 'uploader' ? null : b.username, passwordEnc, status, checked ? now : null, now],
  );
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'instance.data_source_changed', entityType: 'instance', entityId: r.instance_id, meta: { kind: b.kind, ...(b.kind !== 'uploader' ? { region: b.region } : {}) } });
  // ENV kontenera zmienia się tylko przy tworzeniu – orchestrator odtwarza kontener z nowym ENV.
  // Każda zmiana musi dać własne zadanie: jobId z samym czasem gubił drugą zmianę w tej samej ms (BullMQ trzyma ukończone jobId).
  await ctx.queue.enqueue('instance.reconfigure', { instanceId: r.instance_id }, { jobId: `reconfigure-${r.instance_id}-${randomUUID()}` });
  return view(ctx, (await rowsOf(ctx, accountId, r.sub_id))[0]!);
}

async function recordProbe(ctx: Ctx, instanceId: string, p: CgmProbeResult, now: Date) {
  await ctx.db.query(
    `UPDATE instance_data_sources SET status=$2, error_code=$3, error_region=$4, checked_at=$5, updated_at=$5 WHERE instance_id=$1`,
    [instanceId, p.ok ? 'ok' : p.error === 'unreachable' ? 'pending' : 'error', p.ok || p.error === 'unreachable' ? null : p.error, !p.ok && p.region ? p.region : null, now],
  );
}

/** POST /v1/me/data-source/check – „Sprawdź ponownie”: logowanie u producenta; gdy przeszło, Nightscout pobiera od razu (restart) */
export async function checkDataSource(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const r = await one(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  if (r.kind && r.kind !== 'uploader' && r.password_enc) {
    const last = Math.max(r.checked_at ? new Date(r.checked_at).getTime() : 0, r.status === 'pending' && r.updated_at ? new Date(r.updated_at).getTime() : 0);
    if (now.getTime() - last < CHECK_MIN_GAP_MS) {
      throw new ProblemError(429, 'check_throttled', 'Checked a moment ago – try again in a minute', { retryAfterSeconds: 60 });
    }
    if (!ctx.cgmCloud) {
      // API bez wyjścia na internet: sprawdza orchestrator (zadanie `source.check`), ekran pokazuje „sprawdzamy” i odświeża się sam
      await ctx.db.query(`UPDATE instance_data_sources SET status='pending', updated_at=$2 WHERE instance_id=$1`, [r.instance_id, now]);
      await ctx.queue.enqueue('source.check', { instanceId: r.instance_id }, { jobId: `source-check-${r.instance_id}-${Math.floor(now.getTime() / 10_000)}` });
    } else {
      const p = await ctx.cgmCloud.probe(r.kind, { region: r.region!, username: r.username!, password: ctx.secretBox.decrypt(r.password_enc, pwdCtx(r.instance_id)) });
      await recordProbe(ctx, r.instance_id, p, now);
      if (p.ok && r.istatus === 'running') await ctx.queue.enqueue('instance.restart', { instanceId: r.instance_id }, { jobId: `restart-${r.instance_id}-${Math.floor(now.getTime() / 10_000)}` });
    }
  }
  return view(ctx, (await rowsOf(ctx, accountId, r.sub_id))[0]!);
}

/**
 * Orchestrator: logowanie u producenta dla źródła zapisanego bez sprawdzenia (`pending`) albo na żądanie („Sprawdź ponownie”
 * przez zadanie `source.check`). Logowanie przeszło i `restart` → Nightscout restartowany, żeby pobrał od razu.
 */
export async function verifySource(ctx: Ctx, instanceId: string, restart: boolean): Promise<CgmProbeResult | null> {
  if (!ctx.cgmCloud) return null;
  const d = (await ctx.db.query(
    `SELECT d.kind, d.region, d.username, d.password_enc, d.status, i.status AS istatus FROM instance_data_sources d JOIN instances i ON i.id = d.instance_id WHERE d.instance_id=$1`,
    [instanceId],
  )).rows[0] as { kind: DataSourceKind; region: string | null; username: string | null; password_enc: string | null; status: string; istatus: string } | undefined;
  if (!d || d.kind === 'uploader' || !d.password_enc || !d.username || !d.region) return null;
  if (!restart && d.status !== 'pending') return null; // już sprawdzone przez API (CGM_CHECK_FROM_API)
  const now = ctx.clock.now();
  const p = await ctx.cgmCloud.probe(d.kind, { region: d.region, username: d.username, password: ctx.secretBox.decrypt(d.password_enc, pwdCtx(instanceId)) });
  await recordProbe(ctx, instanceId, p, now);
  if (p.ok && restart && d.istatus === 'running') await ctx.queue.enqueue('instance.restart', { instanceId }, { jobId: `restart-${instanceId}-${Math.floor(now.getTime() / 10_000)}` });
  return p;
}

/** GET /v1/me/data-source/uploader – adres i API secret do xDrip+ / AAPS / Loop (pokazywane na żądanie, audytowane) */
export async function uploaderConfig(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const r = await one(ctx, accountId, subscriptionId);
  const row = (await ctx.db.query('SELECT api_secret_enc FROM instances WHERE id=$1', [r.instance_id])).rows[0];
  const apiSecret = ctx.secretBox.decrypt(row.api_secret_enc, `instances.api_secret:${r.instance_id}`);
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'instance.api_secret_viewed', entityType: 'instance', entityId: r.instance_id });
  const url = publicInstanceUrl(ctx.config, { subdomain: r.subdomain, canonical_host: r.canonical_host });
  const host = url.replace(/^https:\/\//, '');
  return {
    url,
    apiSecret,
    // xDrip+: Ustawienia › Wysyłanie do chmury › Nightscout › „Base URL” (sekret w adresie, tak opisuje dokumentacja xDrip+)
    xdripUrl: `https://${encodeURIComponent(apiSecret)}@${host}/api/v1/`,
  };
}

/** ENV wtyczki `connect` dla kontenera (pusty = telefon wysyła sam). Hasło odszyfrowane tylko tu, tylko dla orchestratora. */
export async function dataSourceEnv(ctx: Ctx, instanceId: string): Promise<Record<string, string>> {
  const d = (await ctx.db.query('SELECT kind, region, username, password_enc FROM instance_data_sources WHERE instance_id=$1', [instanceId])).rows[0] as
    { kind: DataSourceKind; region: string | null; username: string | null; password_enc: string | null } | undefined;
  if (!d || d.kind === 'uploader' || !d.password_enc || !d.username || !d.region) return {};
  const password = ctx.secretBox.decrypt(d.password_enc, pwdCtx(instanceId));
  const jitter = String(Math.floor(Math.random() * 60_000)); // rozkłada logowania wielu instancji u producenta
  if (d.kind === 'linkup') {
    return { CONNECT_SOURCE: 'linkup', CONNECT_LINK_UP_USERNAME: d.username, CONNECT_LINK_UP_PASSWORD: password, CONNECT_LINK_UP_REGION: d.region, CONNECT_LINK_UP_STARTUP_JITTER_MS: jitter };
  }
  return { CONNECT_SOURCE: 'dexcomshare', CONNECT_SHARE_ACCOUNT_NAME: d.username, CONNECT_SHARE_PASSWORD: password, CONNECT_SHARE_REGION: d.region, CONNECT_START_JITTER_MS: jitter };
}

/** sondy chmur w jednym ticku opieki: łączny budżet czasu i ile naraz (każda sonda to logowanie u producenta, do 15 + 15 s) */
const SOURCES_BUDGET_MS = 20_000;
const SOURCES_CONCURRENCY = 4;

/**
 * Scheduler: pobieranie z chmury, które ucichło (brak odczytu > 20 min), sprawdzamy u producenta co najwyżej co 30 min.
 * Nowy błąd (np. regulamin) → mail do właściciela konta (raz na kod i dzień). Logowanie OK, a danych dalej brak → restart instancji.
 * Tylko instancje tego hosta (inny węzeł sprawdza swoje), po kilka naraz i z budżetem czasu: po jego upływie nowe sondy nie startują,
 * reszta czeka do kolejnego ticku (AUD-016 – awaria LibreView nie może trzymać pętli opieki minutami).
 */
export async function checkStaleSources(ctx: Ctx, opts: { budgetMs?: number; concurrency?: number } = {}): Promise<{ checked: number; errors: number }> {
  if (!ctx.cgmCloud) return { checked: 0, errors: 0 };
  const cloud = ctx.cgmCloud;
  const now = ctx.clock.now();
  const rows = (await ctx.db.query(
    `${SELECT}
      WHERE d.kind IN ('linkup','dexcomshare') AND d.password_enc IS NOT NULL AND i.status = 'running' AND i.host_id = $4
        AND d.changed_at < $1 AND (d.checked_at IS NULL OR d.checked_at < $2)
        AND NOT EXISTS (SELECT 1 FROM glucose_readings r WHERE r.instance_id = i.id AND r.at > $3)
      ORDER BY d.checked_at NULLS FIRST LIMIT 20`,
    [new Date(now.getTime() - 15 * 60_000), new Date(now.getTime() - AUTO_CHECK_GAP_MS), new Date(now.getTime() - STALE_MS), ctx.config.hostId],
  )).rows as Row[];
  const budget = opts.budgetMs ?? SOURCES_BUDGET_MS;
  const started = Date.now();
  let next = 0;
  let checked = 0;
  let errors = 0;
  const check = async (r: Row) => {
    const p = await cloud.probe(r.kind as 'linkup' | 'dexcomshare', { region: r.region!, username: r.username!, password: ctx.secretBox.decrypt(r.password_enc!, pwdCtx(r.instance_id)) });
    checked++;
    await recordProbe(ctx, r.instance_id, p, now);
    if (p.ok) {
      await ctx.queue.enqueue('instance.restart', { instanceId: r.instance_id }, { jobId: `restart-${r.instance_id}-${Math.floor(now.getTime() / 10_000)}` });
    } else if (p.error !== 'unreachable') {
      errors++;
      const acc = (await ctx.db.query('SELECT a.email, a.locale, a.email_verified_at FROM accounts a JOIN instances i ON i.account_id=a.id WHERE i.id=$1', [r.instance_id])).rows[0];
      // niepotwierdzony adres nie dostaje maila z imieniem osoby (AUD-001)
      if (acc?.email_verified_at) {
        await enqueueEmail(ctx.db, now, {
          to: acc.email, template: 'data_source_error',
          payload: { locale: acc.locale, person: r.subdomain, source: r.kind, error: p.error, link: `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/sources` },
          dedupeKey: `source:${r.instance_id}:${p.error}:${now.toISOString().slice(0, 10)}`,
        });
      }
    }
  };
  const worker = async () => {
    while (next < rows.length && Date.now() - started < budget) await check(rows[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? SOURCES_CONCURRENCY, rows.length) }, worker));
  return { checked, errors };
}
