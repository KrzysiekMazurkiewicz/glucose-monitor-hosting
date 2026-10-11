import type { Ctx } from '../ctx.js';
import { ProblemError } from './errors.js';
import { jsonbText } from './glucose.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

/*
 * Podgląd prognozy AI – eksperyment (polecenie właściciela 11.10.2026: „chciałbym sprawdzić na aplikacji Android te przewidywania”).
 * Model A z gałęzi ML (ml/ghml/serve.py) działa w osobnym kontenerze w sieci stosu; ten serwer nie zawiera modelu ani jego danych.
 * Dla instancji z `instances.settings.mlPreview = true` (włącza właściciel konta: PUT /v1/me/ml-preview/:subscriptionId) orchestrator
 * w pętli utrzymania (nie w ticku opieki: podgląd nie może opóźnić alarmów), nie częściej niż co 5 min, pobiera z API instancji dokumenty
 * z okien uzgodnionych z `serve.limit_docs` (odczyty i wpisy ze zdarzeniem w ostatnich 26 h, devicestatus z 3 h, ostatni wpis każdego
 * rodzaju z ML_LATEST_EVENTS, notatki z `profileJson` z 30 dni) i wysyła je do POST <ML_PREVIEW_URL>/prognoza. Wynik (same liczby
 * prognozy) trafia do glucose_snapshots.ml_preview (075), a GET /v1/me/ml-preview pokazuje go właścicielowi (trasy /v1/me* są poza
 * zasięgiem telefonów opiekunów). Z prognozy NIE powstają alarmy ani powiadomienia. Błąd Nightscouta albo serwisu = zapisany wynik
 * „niedostępny”; alarmy i reszta pętli działają bez zmian. Model uczony na danych jednej osoby nie jest dla wszystkich: podgląd widzą tylko
 * konta z listy `admin_settings.ml_preview_accounts` (tablica id kont, wpisuje administrator SQL-em); inne konta nie widzą przełącznika,
 * a pętla nie liczy im prognozy, także gdy przełącznik zostałby włączony wcześniej.
 */

export const ML_PREVIEW_EVERY_MS = 5 * 60_000;
const HOUR = 3_600_000;
export const ML_WINDOWS = { entries: 26 * HOUR, treatments: 26 * HOUR, devicestatus: 3 * HOUR } as const;
export const ML_LATEST_EVENTS = ['Site Change', 'Sensor Change', 'Sensor Start', 'Insulin Change', 'Profile Switch'] as const;
export const ML_PROFILE_NOTE_DAYS = 30;
export const ML_LATEST_SINCE = '2000-01-01T00:00:00.000Z';
const NS_TIMEOUT_MS = 15_000;
const MODEL_TIMEOUT_MS = 30_000;
/** eksperyment dla właściciela, nie usługa dla wszystkich kont: najwyżej tyle instancji w jednym ticku */
const MAX_PER_TICK = 3;
const DEFAULT_URL = 'http://ml:8000';
/** klucz w admin_settings: lista id kont z dostępem do podglądu */
export const ML_PREVIEW_ACCOUNTS_KEY = 'ml_preview_accounts';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** konta z dostępem do podglądu (zły wpis w liście jest pomijany, brak klucza = nikt) */
export async function mlPreviewAccounts(ctx: Pick<Ctx, 'db'>): Promise<string[]> {
  const v = (await ctx.db.query('SELECT value FROM admin_settings WHERE key=$1', [ML_PREVIEW_ACCOUNTS_KEY])).rows[0]?.value as unknown;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)).map((x) => x.toLowerCase()) : [];
}

/** adres serwisu modelu: ML_PREVIEW_URL, domyślnie http://ml:8000 (kontener w sieci stosu); pusty albo „off” = podgląd wyłączony */
export function mlPreviewUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.ML_PREVIEW_URL;
  if (v === undefined) return DEFAULT_URL;
  const t = v.trim();
  if (!t || t.toLowerCase() === 'off') return null;
  return t.replace(/\/+$/, '');
}

const iso = (ms: number) => new Date(ms).toISOString();
const enc = encodeURIComponent;

/** zapytania do API Nightscouta w chwili `now`; `notes` – notatki z 30 dni, z których serwis potrzebuje tylko tych z profilem */
export function mlRequestPaths(now: number): { entries: string; treatments: string[]; notes: string; devicestatus: string } {
  return {
    entries: `/api/v1/entries/sgv.json?count=1000&find[date][$gte]=${now - ML_WINDOWS.entries}`,
    treatments: [
      `/api/v1/treatments.json?count=3000&find[created_at][$gte]=${enc(iso(now - ML_WINDOWS.treatments))}`,
      // jawna dolna granica daty: bez niej Nightscout może przyciąć zapytanie do domyślnego okna, a serwis bierze ostatni wpis bez limitu wieku
      ...ML_LATEST_EVENTS.map((e) => `/api/v1/treatments.json?count=1&find[eventType]=${enc(e)}&find[created_at][$gte]=${enc(ML_LATEST_SINCE)}`),
    ],
    notes: `/api/v1/treatments.json?count=200&find[eventType]=Note&find[created_at][$gte]=${enc(iso(now - ML_PROFILE_NOTE_DAYS * 24 * HOUR))}`,
    devicestatus: `/api/v1/devicestatus.json?count=300&find[created_at][$gte]=${enc(iso(now - ML_WINDOWS.devicestatus))}`,
  };
}

const isDoc = (d: unknown): d is Record<string, unknown> => !!d && typeof d === 'object' && !Array.isArray(d);

/** dokumenty z kilku zapytań bez powtórzeń (po `_id`; dokument bez `_id` zostaje) */
export function mergeDocs(lists: unknown[]): Record<string, unknown>[] {
  const seen = new Set<string>();
  const out: Record<string, unknown>[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const d of list) {
      if (!isDoc(d)) continue;
      const id = typeof d._id === 'string' ? d._id : null;
      if (id !== null) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      out.push(d);
    }
  }
  return out;
}

/** notatki z profilem obowiązującym z AAPS (`profileJson`) – tylko takie z 30 dni idą do serwisu (serve.limit_docs) */
export const profileNotes = (list: unknown): unknown[] =>
  Array.isArray(list) ? list.filter((d) => isDoc(d) && typeof d.profileJson === 'string' && d.profileJson.trim() !== '') : [];

type Range = { p10: number; p50: number; p90: number };
export interface MlPreview {
  ok: boolean;
  /** chwila prognozy (ms, siatka 5 min) */
  t?: number;
  /** odczyt CGM w tej chwili (mg/dL) */
  cgm?: number;
  noc?: boolean;
  /** prognoza cukru (mg/dL) za 30 i 60 min: dolna granica, środek, górna granica */
  prognoza?: { '30': Range; '60': Range };
  /** próg reguły (mg/dL prognozy P10 za 30 min) i czy prognoza jest pod nim */
  prog?: number;
  ponizej_progu?: boolean;
  model?: string;
  /** dlaczego bez prognozy (np. „brak świeżego odczytu CGM”) */
  powod?: string;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined);

/** odpowiedź serwisu → zapis: tylko znane pola i liczby (serwis jest w sieci stosu, ale jego wynik idzie do aplikacji) */
export function sanitizePreview(raw: unknown): MlPreview {
  if (!isDoc(raw)) return { ok: false, powod: 'zła odpowiedź serwisu modelu' };
  if (raw.ok !== true) return { ok: false, ...(fin(raw.t) ? { t: raw.t } : {}), powod: text(raw.powod, 120) ?? 'brak prognozy' };
  const p = isDoc(raw.prognoza) ? raw.prognoza : {};
  const range = (x: unknown): Range | null => (isDoc(x) && fin(x.p10) && fin(x.p50) && fin(x.p90) ? { p10: x.p10, p50: x.p50, p90: x.p90 } : null);
  const r30 = range(p['30']);
  const r60 = range(p['60']);
  if (!fin(raw.t) || !fin(raw.cgm) || !r30 || !r60 || !fin(raw.prog)) return { ok: false, powod: 'zła odpowiedź serwisu modelu' };
  return { ok: true, t: raw.t, cgm: raw.cgm, noc: raw.noc === true, prognoza: { '30': r30, '60': r60 }, prog: raw.prog, ponizej_progu: raw.ponizej_progu === true,
    model: text(raw.model, 80) ?? '' };
}

interface DueRow { id: string; subdomain: string; api_secret_enc: string }

/**
 * Krok pętli utrzymania: instancje z włączonym podglądem, których wynik jest starszy niż ~5 min. Zwraca liczby do raportu ticku.
 * `fetchImpl` i `url` – testy.
 */
export async function pollMlPreview(ctx: Ctx, opts: { fetchImpl?: typeof fetch; url?: string | null } = {}): Promise<{ due: number; ok: number; failed: number }> {
  const url = opts.url === undefined ? mlPreviewUrl() : opts.url;
  const reader = ctx.nightscout;
  if (!url || !reader) return { due: 0, ok: 0, failed: 0 };
  const accounts = await mlPreviewAccounts(ctx);
  if (!accounts.length) return { due: 0, ok: 0, failed: 0 };
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = ctx.clock.now().getTime();
  const rows = (await ctx.db.query(
    `SELECT i.id, i.subdomain, i.api_secret_enc
       FROM instances i
       JOIN subscriptions s ON s.id = i.subscription_id
       JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE i.status = 'running' AND i.host_id = $1 AND i.api_secret_enc IS NOT NULL AND i.settings->'mlPreview' = 'true'::jsonb
        AND s.account_id = ANY($3::uuid[]) AND (g.ml_preview_at IS NULL OR g.ml_preview_at <= $2)
      ORDER BY g.ml_preview_at NULLS FIRST, i.id
      LIMIT ${MAX_PER_TICK}`,
    [ctx.config.hostId, new Date(now - ML_PREVIEW_EVERY_MS + 30_000), accounts],
  )).rows as DueRow[];
  let ok = 0;
  let failed = 0;
  for (const row of rows) {
    let result: MlPreview;
    let stage = 'nightscout';
    try {
      const apiSecret = ctx.secretBox.decrypt(row.api_secret_enc, `instances.api_secret:${row.id}`);
      const i = { subdomain: row.subdomain, apiSecret };
      const p = mlRequestPaths(now);
      const get = (path: string) => reader.get(i, path, { timeoutMs: NS_TIMEOUT_MS });
      const [entries, notes, devicestatus, ...treatmentLists] = await Promise.all([get(p.entries), get(p.notes), get(p.devicestatus), ...p.treatments.map(get)]);
      const body = { now, entries: mergeDocs([entries]), treatments: mergeDocs([...treatmentLists, profileNotes(notes)]), devicestatus: mergeDocs([devicestatus]) };
      stage = 'model';
      const res = await fetchImpl(`${url}/prognoza`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      });
      result = res.ok ? sanitizePreview(await res.json()) : { ok: false, powod: `serwis modelu: HTTP ${res.status}` };
    } catch (e) {
      result = { ok: false, powod: stage === 'model' ? 'serwis modelu niedostępny' : 'Nightscout niedostępny' };
      ctx.log.warn({ task: 'mlPreview', instance_id: row.id, stage, err: e instanceof Error ? e.message.slice(0, 200) : 'error' }, 'ml preview: failed');
    }
    if (result.ok) ok++;
    else failed++;
    await ctx.db.query('UPDATE glucose_snapshots SET ml_preview=$2, ml_preview_at=$3 WHERE instance_id=$1', [row.id, jsonbText(result), new Date(now)]);
  }
  if (rows.length) ctx.log.info({ task: 'mlPreview', due: rows.length, ok, failed }, 'ml preview: done');
  return { due: rows.length, ok, failed };
}

export interface MlPreviewItem {
  subscriptionId: string;
  enabled: boolean;
  /** ostatni wynik (gdy włączone); `at` – kiedy policzony */
  preview: MlPreview | null;
  at: string | null;
}

/**
 * GET /v1/me/ml-preview: osoby konta (kolejność jak GET /v1/me/glucose) z ustawieniem i ostatnim wynikiem; konto spoza listy dostaje
 * `available: false` bez osób (aplikacja nie pokazuje wtedy karty)
 */
export async function getMlPreview(ctx: Ctx, accountId: string): Promise<{ available: boolean; serverTime: string; items: MlPreviewItem[] }> {
  const serverTime = ctx.clock.now().toISOString();
  if (!(await mlPreviewAccounts(ctx)).includes(accountId.toLowerCase())) return { available: false, serverTime, items: [] };
  const rows = (await ctx.db.query(
    `SELECT s.id AS subscription_id, i.settings->'mlPreview' = 'true'::jsonb AS enabled, g.ml_preview, g.ml_preview_at
       FROM subscriptions s
       JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE s.account_id = $1 AND ${liveSubscriptionSql()}
      ORDER BY s.created_at, s.id`,
    [accountId],
  )).rows as { subscription_id: string; enabled: boolean | null; ml_preview: unknown; ml_preview_at: Date | null }[];
  return {
    available: true,
    serverTime,
    items: rows.map((r) => ({
      subscriptionId: r.subscription_id,
      enabled: r.enabled === true,
      preview: r.enabled === true && r.ml_preview ? sanitizeStored(r.ml_preview) : null,
      at: r.enabled === true && r.ml_preview_at ? r.ml_preview_at.toISOString() : null,
    })),
  };
}

/** zapis z bazy przechodzi przez ten sam filtr co odpowiedź serwisu (także wynik „niedostępny”) */
function sanitizeStored(v: unknown): MlPreview {
  if (isDoc(v) && v.ok !== true) return { ok: false, ...(fin(v.t) ? { t: v.t } : {}), powod: text(v.powod, 120) ?? 'brak prognozy' };
  return sanitizePreview(v);
}

/**
 * PUT /v1/me/ml-preview/:subscriptionId: włącza albo wyłącza podgląd dla osoby konta; po wyłączeniu stary wynik znika. Konto spoza listy –
 * 403 `ml_preview_unavailable`.
 */
export async function setMlPreview(ctx: Ctx, accountId: string, subscriptionId: string, enabled: boolean): Promise<MlPreviewItem> {
  if (!(await mlPreviewAccounts(ctx)).includes(accountId.toLowerCase())) {
    throw new ProblemError(403, 'ml_preview_unavailable', 'The AI forecast preview is not available for this account');
  }
  const r = (await ctx.db.query(
    `UPDATE instances i SET settings = jsonb_set(i.settings, '{mlPreview}', to_jsonb($3::boolean)), updated_at = now()
       FROM subscriptions s
      WHERE i.subscription_id = s.id AND s.id = $2 AND s.account_id = $1 AND i.status <> 'deleted'
      RETURNING i.id`,
    [accountId, subscriptionId, enabled],
  )).rows as { id: string }[];
  if (!r.length) throw new ProblemError(404, 'not_found', 'No such person on this account');
  if (!enabled) await ctx.db.query('UPDATE glucose_snapshots SET ml_preview=NULL, ml_preview_at=NULL WHERE instance_id = ANY($1::uuid[])', [r.map((x) => x.id)]);
  const all = await getMlPreview(ctx, accountId);
  return all.items.find((x) => x.subscriptionId === subscriptionId) ?? { subscriptionId, enabled, preview: null, at: null };
}
