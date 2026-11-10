import type { AapsBuildWindowAdminDto, AapsBuildWindowDto, AapsBuildDto, AapsDownloadDto, AapsFileDto, AapsKeyDto, AapsStateDto, AapsVariant, AapsVersionDto, AapsVersionsDto } from '../types';
import type { AapsDemoStage } from '../ports';

/*
 * In-memory AAPS builds for the mock API – mirrors the contract in src/api/AAPS-API.md. A build moves on its own with
 * time (queue → fetch → compile → sign → done), computed from its timestamps, so the screen can be clicked through.
 */

const MIN = 60_000;
const DAY = 86_400_000;
export const AAPS_CONSENT_VERSION = '2026-10';
export const AAPS_BUILDS_PER_DAY = 3;
const STORAGE_LIMIT_MB = 500;
const FILES_MAX = 5;
const FILE_DAYS = 30;

export const AAPS_VERSIONS: AapsVersionDto[] = [
  { version: '3.4.2.6', channel: 'stable', releasedAt: '2026-08-02T00:00:00.000Z', note: 'Wydana 2 sie 2026 · wymaga Androida 12+', minAndroid: 12 },
  { version: '3.4.2.5', channel: 'old', releasedAt: '2026-06-20T00:00:00.000Z', note: 'Poprawki dla pompy Equil · Android 12+', minAndroid: 12 },
  { version: '3.4.2.0', channel: 'old', releasedAt: '2026-02-04T00:00:00.000Z', note: '4 lut 2026 · poprawka obliczania COB', minAndroid: 12 },
  { version: '3.5.0.0-rc1', channel: 'test', releasedAt: '2026-09-20T00:00:00.000Z', note: 'Wersja rozwojowa, tylko dla zaawansowanych', minAndroid: 12 },
  { version: '3.3.2.1', channel: 'old', releasedAt: null, note: 'Last version for Android 11', minAndroid: 11 },
  { version: '3.2.0.4', channel: 'old', releasedAt: null, note: 'Last version for Android 9 and 10', minAndroid: 9 },
  { version: '2.8.2.1', channel: 'old', releasedAt: null, note: 'Last version for Android 8', minAndroid: 8 },
  { version: '2.6.2', channel: 'old', releasedAt: null, note: 'Last version for Android 7', minAndroid: 7 },
];

/** how long the simulated phases take */
interface Plan { queueMs: number; buildMs: number; fail?: boolean; ahead?: number }
export interface MockBuild extends AapsBuildDto {
  plan?: Plan;
  fileDeleted?: boolean;
}
export interface MockAaps {
  eligible: boolean;
  therapy: string | null;
  installed: { version: string; seenAt: string } | null;
  keys: AapsKeyDto[];
  builds: MockBuild[];
  /** demo: builds already used today by the account */
  usedToday?: number;
}

const iso = (t: number) => new Date(t).toISOString();
const rid = () => crypto.randomUUID();
const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
const fp = () => Array.from({ length: 16 }, () => hex(2).toUpperCase()).join(':');

function source(version: string) {
  const commit = 'a1b2c3d4';
  return { repo: 'nightscout/AndroidAPS', tag: version, commit, url: `https://github.com/nightscout/AndroidAPS/tree/${version}` };
}

function finished(b: MockBuild, now: number, status: 'done' | 'error'): MockBuild {
  const end = b.finishedAt ? Date.parse(b.finishedAt) : now;
  const created = Date.parse(b.createdAt);
  const base = { ...b, status, stage: status === 'done' ? ('done' as const) : ('compile' as const), progress: status === 'done' ? 100 : 62, queue: null, etaFinishAt: null, finishedAt: iso(end), source: source(b.version) };
  if (status === 'error') {
    return {
      ...base,
      file: null,
      error: { code: 'out_of_memory', message: 'Build nie powiódł się: zabrakło pamięci na serwerze', ref: `build-${b.id.slice(0, 4)}`, countsToLimit: false },
      logs: [
        { at: iso(created + 1 * MIN), text: `fetch: tag ${b.version} → commit a1b2c3d4 (zgodny)`, level: 'info' },
        { at: iso(created + 12 * MIN), text: 'gradle: > Task :app:minifyFullReleaseWithR8', level: 'info' },
        { at: iso(end - MIN), text: 'gradle: java.lang.OutOfMemoryError: Java heap space', level: 'error' },
        { at: iso(end - MIN), text: 'infra: kontener zakończony przez limit pamięci (exit 137)', level: 'error' },
        { at: iso(end), text: 'infra: katalog roboczy usunięty, klucz nie opuścił magazynu', level: 'info' },
      ],
    };
  }
  return {
    ...base,
    error: null,
    file: { fileName: b.variant === 'client' ? 'app-aapsclient-release-signed.apk' : 'app-full-release-signed.apk', sizeMb: 89, sha256: '9f2c4e7a1b8d03f5a6c9e2d41b7f8a05c3e6d9b2f4a7c1e8d5b0a3f6c9e2d417', expiresAt: iso(end + FILE_DAYS * DAY) },
    logs: [
      { at: iso(created + MIN), text: `fetch: tag ${b.version} → commit a1b2c3d4 (zgodny)`, level: 'info' },
      { at: iso(end - 2 * MIN), text: 'sign: apksigner v2+v3, klucz z magazynu, kontener bez sieci', level: 'info' },
      { at: iso(end), text: 'done: app-full-release-signed.apk · 89 MB', level: 'ok' },
    ],
  };
}

/** the build as it is now (simulated progress) */
export function liveBuild(b: MockBuild, now: number): MockBuild {
  if (!b.plan || (b.status !== 'queued' && b.status !== 'building')) return b;
  const created = Date.parse(b.createdAt);
  const t = now - created;
  const { queueMs, buildMs } = b.plan;
  if (t < queueMs) {
    const ahead = b.plan.ahead ?? 2;
    const left = Math.max(1, Math.ceil(ahead * (1 - t / queueMs)));
    return { ...b, status: 'queued', stage: 'queued', progress: 0, startedAt: null, queue: { position: left + 1, running: 1, waiting: left - 1, etaStartAt: iso(created + queueMs) }, etaFinishAt: iso(created + queueMs + buildMs), logs: [] };
  }
  if (t < queueMs + buildMs) {
    const p = (t - queueMs) / buildMs;
    const stage = p < 0.15 ? 'fetch' : p < 0.8 ? 'compile' : 'sign';
    const tasks = Math.round(664 * p);
    return {
      ...b,
      status: 'building',
      stage,
      progress: Math.max(1, Math.min(99, Math.round(p * 100))),
      startedAt: iso(created + queueMs),
      queue: null,
      waitedMin: Math.round(queueMs / MIN),
      etaFinishAt: iso(created + queueMs + buildMs),
      source: source(b.version),
      logs: [
        { at: iso(created + queueMs), text: `fetch: tag ${b.version} → commit a1b2c3d4 (zgodny)`, level: 'info' },
        ...(p >= 0.15 ? [{ at: iso(created + queueMs + 0.2 * buildMs), text: 'gradle: > Task :app:compileFullReleaseKotlin', level: 'info' as const }] : []),
        ...(p >= 0.5 ? [{ at: iso(created + queueMs + 0.5 * buildMs), text: 'gradle: > Task :app:minifyFullReleaseWithR8', level: 'info' as const }] : []),
        ...(p >= 0.15 ? [{ at: iso(now), text: `gradle: ${tasks} z 664 zadań`, level: 'ok' as const }] : []),
      ],
    };
  }
  return finished({ ...b, finishedAt: iso(created + queueMs + buildMs), waitedMin: Math.round(queueMs / MIN), startedAt: iso(created + queueMs) }, now, b.plan.fail ? 'error' : 'done');
}

function doneBuild(o: { version: string; at: number; key: AapsKeyDto; subscriptionId: string; variant?: AapsVariant }): MockBuild {
  const b: MockBuild = {
    id: rid(), subscriptionId: o.subscriptionId, version: o.version, variant: o.variant ?? 'full', keyId: o.key.id, keyName: o.key.name,
    status: 'done', stage: 'done', progress: 100, createdAt: iso(o.at - 40 * MIN), startedAt: iso(o.at - 20 * MIN), finishedAt: iso(o.at),
    queue: null, etaFinishAt: null, waitedMin: 20, source: null, file: null, error: null, logs: [],
  };
  return finished(b, o.at, 'done');
}

/** the first person has a loop and an older build; the others have nothing yet */
export function seedAaps(subscriptionId: string, name: string, withApp: boolean, now: number): MockAaps {
  if (!withApp) return { eligible: true, therapy: 'Pompa', installed: null, keys: [], builds: [] };
  const key: AapsKeyDto = { id: rid(), name: `Klucz – ${name}`, origin: 'generated', createdAt: '2026-09-14T19:00:00.000Z', usedInBuilds: 3, fingerprint: '3F:A0:12:7C:5E:09:B4:81:2D:6A:E3:F0:44:9C:1B:7E', inUse: true };
  const old: AapsKeyDto = { id: rid(), name: 'Klucz ze starego telefonu', origin: 'uploaded', createdAt: iso(now - 2 * 3_600_000), usedInBuilds: 0, fingerprint: 'B2:04:9E:51:C8:7A:F3:0D:62:1E:A9:44:DC:7B:05:E8', inUse: false };
  const fileAt = now - 18 * DAY;
  const canceled: MockBuild = {
    id: rid(), subscriptionId, version: '3.4.2.4', variant: 'full', keyId: key.id, keyName: key.name, status: 'canceled', stage: 'queued', progress: 0,
    createdAt: iso(now - 22 * DAY), startedAt: null, finishedAt: iso(now - 22 * DAY + 5 * MIN), queue: null, etaFinishAt: null, waitedMin: null, source: null, file: null, error: null, logs: [],
  };
  return {
    eligible: true,
    therapy: 'Pętla',
    installed: { version: '3.4.2.5', seenAt: iso(now - 3 * MIN) },
    keys: [key, old],
    builds: [doneBuild({ version: '3.4.2.5', at: fileAt, key, subscriptionId }), canceled],
  };
}

export function demoAaps(prev: MockAaps, stage: AapsDemoStage, subscriptionId: string, name: string, now: number): MockAaps {
  const base = seedAaps(subscriptionId, name, true, now);
  const key = base.keys[0]!;
  const req = (plan: Plan, createdAt: number): MockBuild => ({
    id: rid(), subscriptionId, version: '3.4.2.6', variant: 'full', keyId: key.id, keyName: key.name, status: 'queued', stage: 'queued', progress: 0,
    createdAt: iso(createdAt), startedAt: null, finishedAt: null, queue: null, etaFinishAt: null, waitedMin: null, source: null, file: null, error: null, logs: [], plan,
  });
  switch (stage) {
    case 'empty': return { eligible: true, therapy: prev.therapy === 'Peny' ? 'Pompa' : prev.therapy ?? 'Pompa', installed: null, keys: [], builds: [] };
    case 'overview': return base;
    case 'gate': return { ...prev, eligible: false, therapy: 'Peny' };
    case 'limit': return { ...base, usedToday: AAPS_BUILDS_PER_DAY };
    case 'queue': return { ...base, builds: [req({ queueMs: 40 * MIN, buildMs: 20 * MIN, ahead: 2 }, now), ...base.builds] };
    case 'waiting': {
      const b = req({ queueMs: 40 * MIN, buildMs: 20 * MIN, ahead: 1 }, now);
      return {
        ...base,
        builds: [{
          ...b,
          status: 'waiting_resources',
          waitReason: 'insufficient_memory',
          nextAttemptAt: iso(now + 12 * MIN),
          attemptCount: 2,
          queue: { position: 2, running: 1, waiting: 0, etaStartAt: iso(now + 12 * MIN) },
        }, ...base.builds],
      };
    }
    case 'building': return { ...base, builds: [req({ queueMs: 38 * MIN, buildMs: 21 * MIN }, now - 38 * MIN - 0.62 * 21 * MIN), ...base.builds] };
    case 'done': return { ...base, builds: [doneBuild({ version: '3.4.2.6', at: now - 2 * MIN, key, subscriptionId }), ...base.builds] };
    case 'error': {
      const b = finished({ ...req({ queueMs: 0, buildMs: 0 }, now - 27 * MIN), plan: undefined, finishedAt: iso(now - MIN) }, now, 'error');
      return { ...base, builds: [b, ...base.builds] };
    }
  }
}

export function newBuild(a: MockAaps, o: { subscriptionId: string; version: string; variant: AapsVariant; keyId: string }, now: number): MockBuild {
  const key = a.keys.find((k) => k.id === o.keyId)!;
  return {
    id: rid(), subscriptionId: o.subscriptionId, version: o.version, variant: o.variant, keyId: key.id, keyName: key.name, status: 'queued', stage: 'queued', progress: 0,
    createdAt: iso(now), startedAt: null, finishedAt: null, queue: null, etaFinishAt: null, waitedMin: null, source: null, file: null, error: null, logs: [],
    // demo pace: ~20 s in the queue, ~40 s building
    plan: { queueMs: 20_000, buildMs: 40_000, ahead: 2 },
  };
}

export function newKey(name: string, origin: 'generated' | 'uploaded', now: number): AapsKeyDto {
  return { id: rid(), name, origin, createdAt: iso(now), usedInBuilds: 0, fingerprint: fp(), inUse: false };
}

/** builds used today by the whole account (canceled in the queue and our own failures do not count) */
export function usedToday(all: MockAaps[], now: number): number {
  const day = new Date(now).toDateString();
  let n = 0;
  for (const a of all) {
    n += a.usedToday ?? 0;
    for (const b of a.builds.map((x) => liveBuild(x, now))) {
      if (new Date(b.createdAt).toDateString() !== day || b.plan === undefined) continue;
      if (b.status === 'canceled' && !b.startedAt) continue;
      if (b.status === 'error' && b.error && !b.error.countsToLimit) continue;
      n += 1;
    }
  }
  return n;
}

export function files(a: MockAaps, now: number): AapsFileDto[] {
  return a.builds
    .map((b) => liveBuild(b, now))
    .filter((b) => b.status === 'done' && b.file && !b.fileDeleted && Date.parse(b.file.expiresAt) > now)
    .map((b) => ({ buildId: b.id, version: b.version, variant: b.variant, sizeMb: b.file!.sizeMb + 1, createdAt: b.finishedAt!, expiresAt: b.file!.expiresAt }));
}

const strip = (b: MockBuild): AapsBuildDto => {
  const { plan: _plan, fileDeleted, ...dto } = b;
  void _plan;
  return fileDeleted ? { ...dto, file: null } : dto;
};

export function stateOf(a: MockAaps, subscriptionId: string, all: MockAaps[], notify: ('email' | 'telegram')[], now: number): AapsStateDto {
  const builds = a.builds.map((b) => liveBuild(b, now)).sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt));
  const active = builds.find((b) => b.status === 'queued' || b.status === 'building' || b.status === 'waiting_resources') ?? null;
  const last = builds.find((b) => b.status === 'done' || b.status === 'error' || b.status === 'canceled') ?? null;
  const lastDone = builds.find((b) => b.status === 'done') ?? null;
  const fl = files(a, now);
  const newestKeyId = (lastDone ?? active)?.keyId;
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return {
    subscriptionId,
    eligible: a.eligible,
    therapy: a.therapy,
    installed: a.installed,
    latest: AAPS_VERSIONS[0]!,
    active: active ? strip(active) : null,
    last: last ? strip(last) : null,
    lastDone: lastDone ? strip(lastDone) : null,
    limits: {
      buildsToday: Math.min(AAPS_BUILDS_PER_DAY, usedToday(all, now)),
      buildsPerDay: AAPS_BUILDS_PER_DAY,
      resetsAt: midnight.toISOString(),
      storageUsedMb: all.reduce((s, x) => s + files(x, now).reduce((t, f) => t + f.sizeMb, 0), 0),
      storageLimitMb: STORAGE_LIMIT_MB,
      filesMax: FILES_MAX,
      fileDays: FILE_DAYS,
    },
    notify,
    keys: a.keys.map((k) => ({ ...k, inUse: k.id === newestKeyId, usedInBuilds: Math.max(k.usedInBuilds, builds.filter((b) => b.keyId === k.id && b.status === 'done').length) })),
    files: fl,
    consentVersion: AAPS_CONSENT_VERSION,
  };
}

export const listBuilds = (a: MockAaps, now: number): AapsBuildDto[] =>
  a.builds.map((b) => strip(liveBuild(b, now))).sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt));

export function versionsDto(now: number, fetchedAtMs?: number, noBuilderImage = false): AapsVersionsDto {
  const fetched = new Date(now);
  fetched.setHours(6, 0, 0, 0);
  const versions = AAPS_VERSIONS.map((v) => {
    const builderAvailable = noBuilderImage ? false : v.builderAvailable !== false;
    return { ...v, builderAvailable, unavailableReason: builderAvailable ? null : 'no_builder_image' as const };
  });
  return { fetchedAt: fetchedAtMs ? iso(fetchedAtMs) : fetched.toISOString(), versions };
}

/** the throttle of the manual refresh (AAPS_REFRESH_MIN_INTERVAL_MINUTES, default 5) */
export const AAPS_REFRESH_MIN_MS = 5 * MIN;
/** keys per person (AAPS_KEYS_MAX, default 5) */
export const AAPS_KEYS_MAX = 5;

export function downloadDto(now: number, what: string): AapsDownloadDto {
  void what;
  // like the backend: a relative link to the public route GET /v1/aaps/downloads/{token}, one use, about 10 min
  return { url: `/v1/aaps/downloads/${hex(64)}`, expiresAt: iso(now + 10 * MIN), qrPng: null };
}

/**
 * Mock only: when the nearest window opens, as the backend would answer in `next_window_start` (ISO 8601 with offset).
 * The real UI never computes this – it shows what the backend sends.
 */
export function mockNextWindowStart(w: AapsBuildWindowDto, now: number): string | null {
  if (!w.enabled || !w.days.length) return null;
  const [h, m] = w.start.split(':').map(Number) as [number, number];
  const parts = (t: number) => {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: w.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t);
    const g = (k: string) => Number(f.find((x) => x.type === k)!.value);
    return { y: g('year'), mo: g('month'), d: g('day'), h: g('hour'), mi: g('minute') };
  };
  const offsetMin = (t: number) => {
    const p = parts(t);
    return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(t / 60_000) * 60_000) / 60_000);
  };
  const today = parts(now);
  for (let i = 0; i < 9; i += 1) {
    const day = new Date(Date.UTC(today.y, today.mo - 1, today.d + i));
    const iso = day.getUTCDay() === 0 ? 7 : day.getUTCDay();
    if (!w.days.includes(iso)) continue;
    const wall = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m);
    // a wall-clock time that happens twice (clocks go back) is the FIRST one; one that does not exist (clocks go forward) moves on with the new offset
    const guesses = [wall - offsetMin(wall - DAY) * 60_000, wall - offsetMin(wall + DAY) * 60_000];
    const real = guesses.filter((g) => wall - offsetMin(g) * 60_000 === g);
    let t = real.length ? Math.min(...real) : wall - offsetMin(wall) * 60_000;
    if (!real.length) t = wall - offsetMin(t) * 60_000;
    if (t < now) continue;
    const off = offsetMin(t);
    const sign = off < 0 ? '-' : '+';
    const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
    const mm = String(Math.abs(off) % 60).padStart(2, '0');
    const local = new Date(t + off * 60_000).toISOString().slice(0, 16);
    return `${local}:00${sign}${hh}:${mm}`;
  }
  return null;
}

export const adminWindowDto = (w: AapsBuildWindowDto, now: number): AapsBuildWindowAdminDto => ({ ...w, days: [...w.days], next_window_start: mockNextWindowStart(w, now) });

/** Mock only: is a window open at this moment (the backend decides this in the real world) */
export function mockWindowOpen(w: AapsBuildWindowDto, now: number): boolean {
  if (!w.enabled) return true;
  const f = new Intl.DateTimeFormat('en-US', { timeZone: w.timezone, hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(now);
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(f.find((x) => x.type === 'weekday')!.value) + 1;
  const cur = Number(f.find((x) => x.type === 'hour')!.value) * 60 + Number(f.find((x) => x.type === 'minute')!.value);
  const mins = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
  const a = mins(w.start);
  const b = mins(w.end);
  const yesterday = wd === 1 ? 7 : wd - 1;
  if (a < b) return w.days.includes(wd) && cur >= a && cur < b;
  return (w.days.includes(wd) && cur >= a) || (w.days.includes(yesterday) && cur < b);
}
