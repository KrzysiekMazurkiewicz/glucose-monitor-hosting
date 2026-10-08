import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { validateSubdomain } from '../domain/subdomain.js';

/**
 * Docker Guard – minimalny proxy polityk przed socketem Dockera (zamiast „głupiego” docker-socket-proxy, który nie umie
 * filtrować po etykietach ani sprawdzać ciała żądania). Orchestrator rozmawia z Dockerem WYŁĄCZNIE przez niego.
 *
 * Polityka (deny by default):
 *  - GET  /_ping, /version
 *  - GET  /containers/json                  → wymuszony filtr label=saas=true
 *  - GET  /containers/{id}/json             → tylko kontenery z etykietą saas=true
 *  - POST /containers/create?name=ns-<sub>  → ciało musi spełniać politykę (etykieta saas=true, sieć ns-saas, limit pamięci,
 *                                             brak privileged / bind-mountów / urządzeń / host-network / portów / cap_add / pid|ipc host,
 *                                             tylko sieć ns-saas w NetworkingConfig, bez Cmd/Entrypoint, obraz z allowlisty (repo[:tag|@digest]),
 *                                             etykiety tylko saas* i Traefik dla routera ns-<sub> z regułą Host(`<sub>.<baseDomain>`))
 *  - POST /containers/{id}/(start|stop|restart), DELETE /containers/{id} → tylko kontenery z saas=true
 *  - POST /containers/{id}/rename?name=…    → tylko kontener z saas=true i tylko zamiana ns-<sub> ↔ ns-<sub>.old tej samej subdomeny;
 *                                             etykieta i nazwa z rozwiązanego kontenera (recreate trzyma stary kontener do udanej sondy nowego, AUD-010)
 *  - WSZYSTKO inne (exec, attach, logs, images, volumes, networks, build, swarm, secrets, system, ...) → 403
 */
export interface GuardPolicy {
  network: string;
  allowedImagePrefixes: string[];
  maxMemoryBytes: number;
  namePattern: RegExp;
  /** domena instancji (BASE_DOMAIN); gdy ustawiona, reguła Traefika musi być dokładnie Host(`<sub>.<baseDomain>`) */
  baseDomain?: string;
  /** INSTANCE_HOST_SUFFIX (np. `-gh`): reguła musi być dokładnie Host(`<sub><suffix>.<baseDomain>`) */
  hostSuffix?: string;
  /** RESERVED_SUBDOMAINS_EXTRA (e.g. names of other people's containers/hosts on the same machine): never creatable, like the built-in list */
  reservedExtra?: string[];
}
export const defaultPolicy = (o: Partial<GuardPolicy> = {}): GuardPolicy => ({
  network: 'ns-saas',
  allowedImagePrefixes: ['nightscout/cgm-remote-monitor'],
  maxMemoryBytes: 512 * 1024 * 1024,
  namePattern: /^ns-[a-z0-9]([a-z0-9-]{1,38})[a-z0-9]$/,
  ...o,
});

export type Decision = { allow: true; rewriteQuery?: string } | { allow: false; reason: string };
export type LabelLookup = (idOrName: string) => Promise<Record<string, string> | null>; // null = kontener nie istnieje
/** Rozwiązany kontener (inspect po id albo nazwie): etykiety i aktualna nazwa bez „/”; null = kontener nie istnieje. */
export type ContainerLookup = (idOrName: string) => Promise<{ labels: Record<string, string>; name: string } | null>;

const ID = '[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}';

/** repo z allowlisty, opcjonalnie :tag albo @digest – sam prefiks nie wystarcza (`…monitor-evil`, `…monitor/../x`). */
export function imageAllowed(image: string, prefixes: string[]): boolean {
  return prefixes.some((repo) => image === repo || new RegExp(`^${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[a-f0-9]{64})$`).test(image));
}

/**
 * Etykiety: tylko `saas`, `saas.*` i Traefik ograniczony do routera/serwisu tego kontenera. Bez tego przejęty orchestrator mógłby
 * utworzyć „zarządzany” kontener z regułą Host(`api.<domena>`) i przechwycić ruch API/panelu albo dopiąć middleware.
 */
export function validateLabels(labels: Record<string, unknown>, name: string, p: GuardPolicy): string | null {
  const sub = name.slice(3);
  const router = name;
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hostRule = p.baseDomain ? new RegExp(`^Host\\(\`${esc(sub)}${esc(p.hostSuffix ?? '')}\\.${esc(p.baseDomain)}\`\\)$`) : new RegExp(`^Host\\(\`${esc(sub)}${esc(p.hostSuffix ?? '')}\\.[a-z0-9.-]+\`\\)$`);
  const allowed: Record<string, (v: string) => boolean> = {
    'traefik.enable': (v) => v === 'true',
    'traefik.docker.network': (v) => v === p.network,
    [`traefik.http.routers.${router}.rule`]: (v) => hostRule.test(v),
    [`traefik.http.routers.${router}.entrypoints`]: (v) => /^[a-z0-9_-]+$/i.test(v),
    [`traefik.http.routers.${router}.tls.certresolver`]: (v) => /^[a-z0-9_-]+$/i.test(v),
    [`traefik.http.services.${router}.loadbalancer.server.port`]: (v) => /^\d{1,5}$/.test(v),
  };
  for (const [k, v] of Object.entries(labels)) {
    if (typeof v !== 'string') return `label ${k} must be a string`;
    if (k === 'saas' || k.startsWith('saas.')) continue;
    const check = allowed[k];
    if (!check) return `label ${k} not allowed`;
    if (!check(v)) return `label ${k} has a forbidden value`;
  }
  return null;
}

const isRootUser = (u: unknown) => typeof u === 'string' && ['0', 'root'].includes(u.split(':')[0].trim());

export function validateCreateBody(body: any, name: string | null, p: GuardPolicy): string | null {
  if (!name || !p.namePattern.test(name)) return 'container name must match ns-<subdomain>';
  const sub = validateSubdomain(name.slice(3), p.reservedExtra ?? [], p.hostSuffix ?? '');
  if (!sub.ok || sub.name !== name.slice(3)) return 'container name must use a valid, non-reserved subdomain'; // ns-api => Host(`api.…`) = host API
  if (!body || typeof body !== 'object') return 'body required';
  if (body.Labels?.saas !== 'true') return 'label saas=true required';
  const badLabel = validateLabels(body.Labels, name, p);
  if (badLabel) return badLabel;
  if (typeof body.Image !== 'string' || !imageAllowed(body.Image, p.allowedImagePrefixes)) return 'image not allowed';
  for (const k of ['Cmd', 'Entrypoint'])
    if (body[k] != null && !(Array.isArray(body[k]) && body[k].length === 0)) return `${k} override forbidden`;
  const endpoints = body.NetworkingConfig?.EndpointsConfig;
  if (endpoints != null && (typeof endpoints !== 'object' || Object.keys(endpoints).some((n) => n !== p.network))) return `NetworkingConfig may only use ${p.network}`;
  const h = body.HostConfig ?? {};
  if (h.Privileged) return 'privileged forbidden';
  if (h.NetworkMode !== p.network) return `NetworkMode must be ${p.network}`;
  if (!(typeof h.Memory === 'number' && h.Memory > 0 && h.Memory <= p.maxMemoryBytes)) return 'memory limit required and bounded';
  for (const k of ['Binds', 'Mounts', 'Devices', 'DeviceRequests', 'PortBindings', 'Links', 'VolumesFrom', 'ExtraHosts', 'Sysctls', 'CapAdd', 'DeviceCgroupRules'])
    if (h[k] && (Array.isArray(h[k]) ? h[k].length : Object.keys(h[k]).length)) return `HostConfig.${k} forbidden`;
  if (h.PublishAllPorts) return 'PublishAllPorts forbidden';
  // no remote log drivers (syslog/gelf/fluentd… would ship container output off the host) and no swap beyond the memory limit
  if (h.LogConfig?.Type != null && !['json-file', 'local'].includes(h.LogConfig.Type)) return 'LogConfig.Type must be json-file or local';
  if (h.MemorySwap != null && h.MemorySwap !== h.Memory) return 'MemorySwap must equal Memory (no swap)';
  for (const k of ['PidMode', 'IpcMode', 'UTSMode', 'UsernsMode', 'CgroupnsMode', 'CgroupParent', 'Cgroup', 'Runtime', 'Ulimits_'])
    if (h[k] && h[k] !== 'private') return `HostConfig.${k} forbidden`;
  if (h.SecurityOpt?.some((s: string) => !/^no-new-privileges(:true|=true)?$/.test(s))) return 'SecurityOpt forbidden';
  if (body.Volumes && Object.keys(body.Volumes).length) return 'Volumes forbidden';
  if (body.ExposedPorts && Object.keys(body.ExposedPorts).length) return 'ExposedPorts forbidden';
  if (isRootUser(body.User)) return 'root user forbidden';
  return null;
}

/**
 * Zmiana nazwy tylko w parze `ns-<sub>` ↔ `ns-<sub>.old` tej samej, poprawnej i niezastrzeżonej subdomeny (AUD-010, decyzja właściciela 8.10).
 * `from` to aktualna nazwa rozwiązanego kontenera, nie identyfikator z adresu żądania.
 */
export function validateRename(from: string, to: string | null, p: GuardPolicy): string | null {
  const isOld = from.endsWith('.old');
  const base = isOld ? from.slice(0, -'.old'.length) : from;
  if (!p.namePattern.test(base)) return 'container name must match ns-<subdomain>';
  const sub = validateSubdomain(base.slice(3), p.reservedExtra ?? [], p.hostSuffix ?? '');
  if (!sub.ok || sub.name !== base.slice(3)) return 'container name must use a valid, non-reserved subdomain';
  if (to !== (isOld ? base : `${base}.old`)) return 'rename only between ns-<sub> and ns-<sub>.old';
  return null;
}

export async function evaluate(method: string, rawUrl: string, body: unknown, lookup: LabelLookup, p: GuardPolicy, resolve?: ContainerLookup): Promise<Decision> {
  const u = new URL(rawUrl, 'http://guard');
  const path = u.pathname.replace(/^\/v\d+\.\d+/, '');
  const deny = (reason: string): Decision => ({ allow: false, reason });
  const saas = async (id: string): Promise<Decision> => {
    const l = await lookup(id);
    if (l === null) return { allow: true }; // nieistniejący – Docker sam odpowie 404 (idempotentne stop/remove)
    return l.saas === 'true' ? { allow: true } : deny('container is not managed (label saas=true missing)');
  };
  if (method === 'GET' && (path === '/_ping' || path === '/version')) return { allow: true };
  if (method === 'GET' && path === '/containers/json') {
    const f = (() => { try { return JSON.parse(u.searchParams.get('filters') ?? '{}'); } catch { return {}; } })();
    f.label = [...new Set([...(Array.isArray(f.label) ? f.label : []), 'saas=true'])];
    u.searchParams.set('filters', JSON.stringify(f));
    return { allow: true, rewriteQuery: u.search };
  }
  let m: RegExpMatchArray | null;
  if (method === 'GET' && (m = path.match(new RegExp(`^/containers/(${ID})/json$`)))) return saas(m[1]);
  if (method === 'POST' && path === '/containers/create') {
    const why = validateCreateBody(body, u.searchParams.get('name'), p);
    return why ? deny(why) : { allow: true };
  }
  if (method === 'POST' && (m = path.match(new RegExp(`^/containers/(${ID})/(start|stop|restart)$`)))) return saas(m[1]);
  if (method === 'DELETE' && (m = path.match(new RegExp(`^/containers/(${ID})$`)))) return saas(m[1]);
  if (method === 'POST' && resolve && (m = path.match(new RegExp(`^/containers/(${ID})/rename$`)))) {
    const c = await resolve(m[1]);
    if (!c) return deny('container not found');
    if (c.labels.saas !== 'true') return deny('container is not managed (label saas=true missing)');
    const why = validateRename(c.name, u.searchParams.get('name'), p);
    return why ? deny(why) : { allow: true };
  }
  return deny(`${method} ${path} is not allowed`);
}

/**
 * Limit całego żądania do socketu Dockera (AUD-112): dłuższy niż najdłuższy limit orchestratora (DOCKER_STOP_TIMEOUT_MS, domyślnie 90 s), więc
 * prawidłowe zatrzymanie kontenera (stop t=15 s) przechodzi, a zawieszony Docker nie trzyma gniazd guarda bez końca.
 */
export const GUARD_UPSTREAM_TIMEOUT_MS = 120_000;
class UpstreamTimeout extends Error {
  constructor(ms: number) {
    super(`upstream timeout after ${ms} ms`);
    this.name = 'UpstreamTimeout';
  }
}

/** Serwer proxy: nasłuch TCP (w sieci backend), upstream = unix socket Dockera. Upstream bez odpowiedzi w `upstreamTimeoutMs` = 504. */
export function createGuardServer(o: { upstreamSocket: string; policy?: GuardPolicy; log?: (m: string) => void; upstreamTimeoutMs?: number }): Server {
  const policy = o.policy ?? defaultPolicy();
  const log = o.log ?? (() => {});
  const timeoutMs = o.upstreamTimeoutMs ?? GUARD_UPSTREAM_TIMEOUT_MS;
  const up = (method: string, path: string, headers: Record<string, any>, body?: Buffer): Promise<{ status: number; headers: any; body: Buffer }> =>
    new Promise((resolve, reject) => {
      const r = httpRequest({ socketPath: o.upstreamSocket, method, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 502, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      });
      // zawieszony Docker (pełny dysk, aktualizacja Container Station): żądanie przerwane, orchestrator dostaje 504 zamiast czekać bez końca
      const timer = setTimeout(() => { const e = new UpstreamTimeout(timeoutMs); r.destroy(e); reject(e); }, timeoutMs);
      r.on('close', () => clearTimeout(timer));
      r.on('error', reject);
      r.end(body);
    });
  const resolve: ContainerLookup = async (id) => {
    const r = await up('GET', `/containers/${encodeURIComponent(id)}/json`, {});
    if (r.status === 404) return null;
    if (r.status !== 200) throw new Error(`lookup failed ${r.status}`);
    const c = JSON.parse(r.body.toString());
    return { labels: c.Config?.Labels ?? {}, name: String(c.Name ?? '').replace(/^\//, '') };
  };
  const lookup: LabelLookup = async (id) => (await resolve(id))?.labels ?? null;
  const readBody = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let n = 0;
      req.on('data', (c: Buffer) => { n += c.length; if (n > 64 * 1024) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  return createServer(async (req, res) => {
    const send = (code: number, msg: string) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ message: msg })); };
    try {
      const raw = await readBody(req);
      let parsed: unknown = undefined;
      if (raw.length) { try { parsed = JSON.parse(raw.toString()); } catch { return send(400, 'invalid json'); } }
      const d = await evaluate(req.method ?? 'GET', req.url ?? '/', parsed, lookup, policy, resolve);
      if (!d.allow) { log(`DENY ${req.method} ${req.url}: ${d.reason}`); return send(403, `docker-guard: ${d.reason}`); }
      const url = new URL(req.url ?? '/', 'http://guard');
      const path = url.pathname + (d.rewriteQuery ?? url.search);
      const headers: Record<string, any> = { ...(raw.length ? { 'content-type': 'application/json', 'content-length': raw.length } : {}) };
      const r = await up(req.method ?? 'GET', path, headers, raw.length ? raw : undefined);
      res.writeHead(r.status, { 'content-type': r.headers['content-type'] ?? 'application/json' });
      res.end(r.body);
    } catch (e) {
      log(`ERROR ${(e as Error).message}`);
      if (e instanceof UpstreamTimeout) send(504, 'docker-guard: upstream timeout');
      else send(502, 'docker-guard: upstream error');
    }
  });
}
