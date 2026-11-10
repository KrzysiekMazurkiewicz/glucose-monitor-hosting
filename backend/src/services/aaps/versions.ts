/*
 * Lista wersji AAPS do budowania. Źródło: tagi oficjalnego repozytorium (AAPS_REPO z konfiguracji – użytkownik nigdy nie podaje repo ani tagu spoza listy).
 * Lista dozwolonych = tagi `X.Y.Z[.W]` >= AAPS_MIN_VERSION plus przypięte wersje starszego Androida (LEGACY_AAPS_LINES); najnowszy z linii bieżącej = stable, reszta old; tagi testowe (`X.Y.Z-rc1`) tylko za flagą. Cache w bazie (TTL),
 * przy awarii GitHuba serwujemy ostatnią znaną listę.
 */
import { DEFAULT_BRAND, productUserAgent, type AapsBuilderImage } from '../../config.js';
import type { Ctx } from '../../ctx.js';
import { ProblemError } from '../errors.js';
import { getSetting, putSetting } from './settings.js';

export interface RawTag { tag: string; releasedAt: string | null; note: string; }

export interface VersionSource { fetchTags(repo: string): Promise<RawTag[]> }
export class VersionSourceError extends Error { constructor(msg: string, public rateLimited = false) { super(msg); } }

/** Numer wydania Androida (nie API level). Linia 3.4+ wymaga 12. Starsze telefony dostają przypięty tag z release notes AAPS. */
export const MODERN_ANDROID = 12;

/**
 * Ostatnia wersja AAPS, która instaluje się na danym Androidzie
 * (release notes AAPS: Maintenance/ReleaseNotes).
 * Zawsze na liście dozwolonych, także poniżej `AAPS_MIN_VERSION`.
 */
export const LEGACY_AAPS_LINES = [
  { android: '11', version: '3.3.2.1', minAndroid: 11, note: 'Last version for Android 11' },
  { android: '9-10', version: '3.2.0.4', minAndroid: 9, note: 'Last version for Android 9 and 10' },
  { android: '8', version: '2.8.2.1', minAndroid: 8, note: 'Last version for Android 8' },
  { android: '7', version: '2.6.2', minAndroid: 7, note: 'Last version for Android 7' },
] as const;

export function versionFitsPhone(android: string, v: { version: string; minAndroid: number }): boolean {
  if (android === '12+' || android === 'unknown') return v.minAndroid >= MODERN_ANDROID;
  return LEGACY_AAPS_LINES.some((l) => l.android === android && l.version === v.version);
}

const REL_RE = /^\d+\.\d+\.\d+(\.\d+)?$/;
const TEST_RE = /^\d+\.\d+\.\d+(\.\d+)?-[A-Za-z][0-9A-Za-z.]{0,30}$/;

export function compareVersions(a: string, b: string): number {
  const pa = a.split('-')[0]!.split('.').map(Number), pb = b.split('-')[0]!.split('.').map(Number);
  for (let i = 0; i < 4; i++) { const d = (pa[i] ?? 0) - (pb[i] ?? 0); if (d) return d; }
  return 0;
}

/** Implementacja produkcyjna (api.github.com). Timeout, obsługa limitu zapytań i błędów sieci -> VersionSourceError. */
export class GitHubVersionSource implements VersionSource {
  constructor(private readonly fetchFn: typeof fetch = fetch, private readonly timeoutMs = 8000, private readonly userAgent = productUserAgent(DEFAULT_BRAND, 'aaps-builder')) {}
  private async get(url: string): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchFn(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': this.userAgent }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) { throw new VersionSourceError(`network error: ${(e as Error).name}`); }
    if (res.status === 403 || res.status === 429) throw new VersionSourceError(`GitHub rate limit (${res.status})`, true);
    if (!res.ok) throw new VersionSourceError(`GitHub responded ${res.status}`);
    try { return await res.json(); } catch { throw new VersionSourceError('GitHub returned invalid JSON'); }
  }
  async fetchTags(repo: string): Promise<RawTag[]> {
    const tags = await this.get(`https://api.github.com/repos/${repo}/tags?per_page=100`);
    if (!Array.isArray(tags)) throw new VersionSourceError('unexpected GitHub response');
    const meta = new Map<string, { releasedAt: string | null; note: string }>();
    try { // opis i data z wydań – best effort (brak = pusta notatka)
      const rel = await this.get(`https://api.github.com/repos/${repo}/releases?per_page=100`);
      if (Array.isArray(rel)) for (const r of rel as { tag_name?: string; published_at?: string; body?: string; draft?: boolean }[]) {
        if (r.tag_name && !r.draft) meta.set(r.tag_name, { releasedAt: r.published_at ?? null, note: firstLine(r.body ?? '') });
      }
    } catch { /* tagi wystarczą */ }
    return (tags as { name?: string }[]).filter((t) => typeof t.name === 'string').map((t) => ({ tag: t.name!, releasedAt: meta.get(t.name!)?.releasedAt ?? null, note: meta.get(t.name!)?.note ?? '' }));
  }
}
function firstLine(body: string): string {
  const l = body.split(/\r?\n/).map((x) => x.replace(/^[#>*\-\s`]+/, '').replace(/[*_`]/g, '').trim()).find((x) => x.length > 0) ?? '';
  return l.slice(0, 160);
}

/** Atrapa do testów i stagingu: stała lista albo wstrzyknięty błąd. */
export class FakeVersionSource implements VersionSource {
  calls = 0;
  failWith: VersionSourceError | null = null;
  constructor(public tags: RawTag[] = [
    { tag: '3.4.2.0', releasedAt: '2026-08-20T10:00:00Z', note: 'Stable release' },
    { tag: '3.4.1.0', releasedAt: '2026-06-10T10:00:00Z', note: 'Bug fixes' },
    { tag: '3.3.2.0', releasedAt: '2025-12-01T10:00:00Z', note: 'Old but supported' },
    { tag: '3.4.3.0-rc1', releasedAt: '2026-09-25T10:00:00Z', note: 'Release candidate' },
    { tag: '3.1.0.3', releasedAt: '2024-01-01T10:00:00Z', note: 'Too old' },
    { tag: 'master', releasedAt: null, note: '' },
  ]) {}
  async fetchTags(): Promise<RawTag[]> { this.calls++; if (this.failWith) throw this.failWith; return this.tags.map((t) => ({ ...t })); }
}

interface Cache { fetchedAt: string; tags: RawTag[] }
interface RefreshState { lastManualAt: string | null }

export interface AapsVersionDto {
  version: string; channel: 'stable' | 'old' | 'test'; releasedAt: string | null; note: string; minAndroid: number;
  builderAvailable: boolean; unavailableReason: 'no_builder_image' | null;
}
export interface AapsVersionsDto { fetchedAt: string; versions: AapsVersionDto[] }

/** Najdłuższy prefiks z mapy, który pokrywa tag (`3.4` pokrywa `3.4.2.0` i `3.4.3.0-rc1`, nie pokrywa `3.40.0`). */
export function builderImageFor(version: string, images: readonly AapsBuilderImage[]): AapsBuilderImage | null {
  let best: AapsBuilderImage | null = null;
  for (const img of images) {
    if (version === img.prefix || version.startsWith(`${img.prefix}.`) || version.startsWith(`${img.prefix}-`)) {
      if (!best || img.prefix.length > best.prefix.length) best = img;
    }
  }
  return best;
}

function availability(version: string, images: readonly AapsBuilderImage[]): Pick<AapsVersionDto, 'builderAvailable' | 'unavailableReason'> {
  return builderImageFor(version, images)
    ? { builderAvailable: true, unavailableReason: null }
    : { builderAvailable: false, unavailableReason: 'no_builder_image' };
}

function present(ctx: Ctx, c: Cache): AapsVersionsDto {
  const cfg = ctx.config.aaps;
  const rel = c.tags.filter((t) => REL_RE.test(t.tag) && compareVersions(t.tag, cfg.minVersion) >= 0).sort((a, b) => compareVersions(b.tag, a.tag));
  const tests = cfg.allowTestVersions ? c.tags.filter((t) => TEST_RE.test(t.tag) && compareVersions(t.tag, cfg.minVersion) >= 0).sort((a, b) => compareVersions(b.tag, a.tag)) : [];
  const legacyOf = (tag: string) => LEGACY_AAPS_LINES.find((l) => l.version === tag);
  const dto = (t: RawTag, channel: AapsVersionDto['channel']): AapsVersionDto => {
    const legacy = legacyOf(t.tag);
    return { version: t.tag, channel, releasedAt: t.releasedAt, note: t.note || legacy?.note || '', minAndroid: legacy?.minAndroid ?? MODERN_ANDROID, ...availability(t.tag, cfg.builderImages) };
  };
  const shown = new Set([...rel, ...tests].map((t) => t.tag));
  const pinned: AapsVersionDto[] = LEGACY_AAPS_LINES.filter((l) => !shown.has(l.version)).map((l) => ({
    version: l.version, channel: 'old', releasedAt: null, note: l.note, minAndroid: l.minAndroid, ...availability(l.version, cfg.builderImages),
  }));
  return { fetchedAt: c.fetchedAt, versions: [...rel.map((t, i) => dto(t, i === 0 ? 'stable' : 'old')), ...tests.map((t) => dto(t, 'test')), ...pinned] };
}

const inflight = new Map<string, Promise<Cache>>();

async function refresh(ctx: Ctx, src: VersionSource): Promise<Cache> {
  const key = ctx.config.aaps.repo;
  const running = inflight.get(key);
  if (running) return running;
  const p = (async () => {
    const tags = await src.fetchTags(ctx.config.aaps.repo);
    // do bazy trafiają tylko tagi o poprawnym kształcie (nic, co pochodzi z sieci, nie trafia dalej w surowej postaci)
    const clean = tags.filter((t) => REL_RE.test(t.tag) || TEST_RE.test(t.tag)).map((t) => ({ tag: t.tag, releasedAt: t.releasedAt && !Number.isNaN(Date.parse(t.releasedAt)) ? new Date(t.releasedAt).toISOString() : null, note: String(t.note ?? '').slice(0, 160) }));
    const cache: Cache = { fetchedAt: ctx.clock.now().toISOString(), tags: clean };
    await putSetting(ctx.db, 'versions', cache, ctx.clock.now(), null);
    return cache;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Lista wersji (z cache; po TTL odświeża; przy awarii źródła – ostatnia znana lista; bez żadnej listy 503 versions_unavailable). */
export async function listVersions(ctx: Ctx, src: VersionSource): Promise<AapsVersionsDto> {
  const cached = await getSetting<Cache>(ctx.db, 'versions');
  const fresh = cached && ctx.clock.now().getTime() - Date.parse(cached.fetchedAt) < ctx.config.aaps.versionsTtlMs;
  if (fresh) return present(ctx, cached);
  try { return present(ctx, await refresh(ctx, src)); } catch (e) {
    ctx.log.warn({ err: (e as Error).message }, 'aaps versions refresh failed');
    if (cached) return present(ctx, cached); // stara lista lepsza niż brak
    throw new ProblemError(503, 'versions_unavailable', 'The AAPS version list is temporarily unavailable');
  }
}

/** Ręczne odświeżenie listy (z limitem częstotliwości: AAPS_REFRESH_MIN_INTERVAL_MINUTES, wspólnym dla wszystkich). */
export async function refreshVersions(ctx: Ctx, src: VersionSource): Promise<AapsVersionsDto> {
  const now = ctx.clock.now();
  // atomowe „zajęcie” okna (jedno zapytanie): równoległe żądania dostają 429, wygrywa dokładnie jedno; nieudane odświeżenie też zużywa okno (ochrona limitu GitHuba)
  const claimed = await ctx.db.query(
    `INSERT INTO aaps_settings(key, value, updated_at, updated_by) VALUES ('versions_refresh', $1::jsonb, $2, NULL)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at
       WHERE aaps_settings.updated_at <= $3
     RETURNING 1`,
    [JSON.stringify({ lastManualAt: now.toISOString() }), now, new Date(now.getTime() - ctx.config.aaps.refreshMinIntervalMs)],
  );
  if (!claimed.rowCount) {
    const st = await getSetting<RefreshState>(ctx.db, 'versions_refresh');
    const last = st?.lastManualAt ? Date.parse(st.lastManualAt) : now.getTime();
    const wait = Math.max(1000, last + ctx.config.aaps.refreshMinIntervalMs - now.getTime());
    throw new ProblemError(429, 'refresh_throttled', 'The version list was refreshed a moment ago', { retryAfterSeconds: Math.ceil(wait / 1000) });
  }
  const cached = await getSetting<Cache>(ctx.db, 'versions');
  try { return present(ctx, await refresh(ctx, src)); } catch (e) {
    ctx.log.warn({ err: (e as Error).message }, 'aaps versions manual refresh failed');
    if (cached) return present(ctx, cached);
    throw new ProblemError(503, 'versions_unavailable', 'The AAPS version list is temporarily unavailable');
  }
}

/** Czy `version` jest na liście dozwolonych (tylko z naszej listy; nigdy z danych użytkownika). */
export async function resolveAllowedVersion(ctx: Ctx, src: VersionSource, version: string): Promise<AapsVersionDto | null> {
  const l = await listVersions(ctx, src);
  return l.versions.find((v) => v.version === version) ?? null;
}
