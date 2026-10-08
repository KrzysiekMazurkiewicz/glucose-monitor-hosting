import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGuardServer, defaultPolicy, evaluate, validateCreateBody, type ContainerLookup } from '../../src/infra/docker-guard.js';
import { DockerContainerRuntime } from '../../src/infra/docker-runtime.js';
import { buildContainerSpec } from '../../src/services/instance-spec.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';

const P = defaultPolicy();
const labels: Record<string, Record<string, string> | null> = { mine: { saas: 'true' }, foreign: { 'com.docker.compose.project': 'glucohost' }, gone: null };
const lookup = async (id: string) => (id in labels ? labels[id] : null);

// to samo ciało, które wysyła DockerContainerRuntime.createContainer
function goodBody() {
  const cfg = loadConfig({ DATABASE_URL: 'x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64() });
  const s = buildContainerSpec(cfg, { id: 'i', subdomain: 'anna-cgm', memLimitMb: 192, mongoDb: 'd', mongoUser: 'u', mongoPassword: 'p', apiSecret: 's3cretvalue123', settings: {} });
  return {
    Image: s.image, Labels: s.labels, Env: [], Healthcheck: {},
    HostConfig: { Memory: s.memLimitMb * 1048576, RestartPolicy: { Name: 'unless-stopped' }, NetworkMode: s.network, Privileged: false, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'], PidsLimit: 256 },
    NetworkingConfig: { EndpointsConfig: { [s.network]: {} } },
  };
}

describe('docker-guard policy (pure)', () => {
  it('accepts exactly what DockerContainerRuntime sends', () => {
    expect(validateCreateBody(goodBody(), 'ns-anna-cgm', P)).toBeNull();
  });
  const mutate = (f: (b: any) => void) => { const b = goodBody(); f(b); return b; };
  it.each([
    ['privileged', mutate((b) => { b.HostConfig.Privileged = true; })],
    ['bind mount', mutate((b) => { b.HostConfig.Binds = ['/var/run/docker.sock:/var/run/docker.sock']; })],
    ['Mounts', mutate((b) => { b.HostConfig.Mounts = [{ Type: 'bind', Source: '/', Target: '/host' }]; })],
    ['host network', mutate((b) => { b.HostConfig.NetworkMode = 'host'; })],
    ['other network', mutate((b) => { b.HostConfig.NetworkMode = 'bridge'; })],
    ['no memory limit', mutate((b) => { delete b.HostConfig.Memory; })],
    ['huge memory', mutate((b) => { b.HostConfig.Memory = 64 * 1024 ** 3; })],
    ['missing saas label', mutate((b) => { delete b.Labels.saas; })],
    ['saas label false', mutate((b) => { b.Labels.saas = 'false'; })],
    ['foreign image', mutate((b) => { b.Image = 'alpine:latest'; })],
    ['image prefix trick', mutate((b) => { b.Image = 'evil/nightscout/cgm-remote-monitor'; })],
    ['port bindings', mutate((b) => { b.HostConfig.PortBindings = { '80/tcp': [{ HostPort: '80' }] }; })],
    ['cap_add', mutate((b) => { b.HostConfig.CapAdd = ['SYS_ADMIN']; })],
    ['pid host', mutate((b) => { b.HostConfig.PidMode = 'host'; })],
    ['userns host', mutate((b) => { b.HostConfig.UsernsMode = 'host'; })],
    ['devices', mutate((b) => { b.HostConfig.Devices = [{ PathOnHost: '/dev/sda' }]; })],
    ['seccomp unconfined', mutate((b) => { b.HostConfig.SecurityOpt = ['seccomp=unconfined']; })],
    ['root user', mutate((b) => { b.User = 'root'; })],
    ['volumes', mutate((b) => { b.Volumes = { '/data': {} }; })],
    ['publish all', mutate((b) => { b.HostConfig.PublishAllPorts = true; })],
    ['image suffix trick', mutate((b) => { b.Image = 'nightscout/cgm-remote-monitor-evil:latest'; })],
    ['image sub-path trick', mutate((b) => { b.Image = 'nightscout/cgm-remote-monitor/evil'; })],
    ['root uid:gid', mutate((b) => { b.User = '0:0'; })],
    ['root user:group', mutate((b) => { b.User = 'root:root'; })],
    ['extra network endpoint', mutate((b) => { b.NetworkingConfig.EndpointsConfig.backend = {}; })],
    ['cmd override', mutate((b) => { b.Cmd = ['sh', '-c', 'id']; })],
    ['entrypoint override', mutate((b) => { b.Entrypoint = ['/bin/sh']; })],
    ['traefik rule hijacking API host', mutate((b) => { b.Labels['traefik.http.routers.ns-anna-cgm.rule'] = 'Host(`api.ns.example.test`)'; })],
    ['traefik rule with extra host', mutate((b) => { b.Labels['traefik.http.routers.ns-anna-cgm.rule'] = 'Host(`anna-cgm.ns.example.test`) || Host(`api.ns.example.test`)'; })],
    ['traefik router for another name', mutate((b) => { b.Labels['traefik.http.routers.api.rule'] = 'Host(`anna-cgm.ns.example.test`)'; })],
    ['traefik middleware', mutate((b) => { b.Labels['traefik.http.routers.ns-anna-cgm.middlewares'] = 'admin-auth@docker'; })],
    ['traefik other network', mutate((b) => { b.Labels['traefik.docker.network'] = 'backend'; })],
    ['foreign label', mutate((b) => { b.Labels['com.docker.compose.project'] = 'glucohost'; })],
    ['remote log driver', mutate((b) => { b.HostConfig.LogConfig = { Type: 'gelf', Config: { 'gelf-address': 'udp://evil:12201' } }; })],
    ['unlimited swap', mutate((b) => { b.HostConfig.MemorySwap = -1; })],
  ])('create rejected: %s', (_n, body) => {
    expect(validateCreateBody(body, 'ns-anna-cgm', P)).not.toBeNull();
  });
  it.each(['anna', 'ns-', 'ns-A', 'postgres', 'ns-a', 'ns-../x', 'ns-anna_cgm', 'ns-api', 'ns-admin', 'ns-a--b', null])('create rejected for name %s', (name) => {
    expect(validateCreateBody(goodBody(), name as any, P)).not.toBeNull();
  });
  it('RESERVED_SUBDOMAINS_EXTRA (names of other containers on the host) are refused like the built-in reserved names', () => {
    expect(validateCreateBody(goodBody(), 'ns-anna-cgm', defaultPolicy({ reservedExtra: ['anna-cgm'] }))).toMatch(/non-reserved/);
    expect(validateCreateBody(goodBody(), 'ns-anna-cgm', defaultPolicy({ reservedExtra: ['zosia'] }))).toBeNull();
  });
  it('accepts pinned image tags/digests and enforces BASE_DOMAIN in the Traefik rule when configured', () => {
    for (const img of ['nightscout/cgm-remote-monitor', 'nightscout/cgm-remote-monitor:15.0.3', `nightscout/cgm-remote-monitor@sha256:${'a'.repeat(64)}`])
      expect(validateCreateBody({ ...goodBody(), Image: img }, 'ns-anna-cgm', P), img).toBeNull();
    expect(validateCreateBody(goodBody(), 'ns-anna-cgm', defaultPolicy({ baseDomain: 'ns.example.test' }))).toBeNull();
    expect(validateCreateBody(goodBody(), 'ns-anna-cgm', defaultPolicy({ baseDomain: 'other.example' }))).not.toBeNull();
  });
  it('allows start/stop/restart/inspect/delete only for saas=true containers', async () => {
    for (const [m, path] of [['POST', '/containers/mine/start'], ['POST', '/containers/mine/stop?t=15'], ['POST', '/containers/mine/restart'], ['GET', '/containers/mine/json'], ['DELETE', '/containers/mine?force=true&v=true']] as const) {
      expect((await evaluate(m, `/v1.43${path}`, undefined, lookup, P)).allow).toBe(true);
      expect((await evaluate(m, path.replace('mine', 'foreign'), undefined, lookup, P)).allow).toBe(false);
    }
    expect((await evaluate('DELETE', '/containers/gone', undefined, lookup, P)).allow).toBe(true); // idempotentne
  });
  it('denies exec, attach, logs, images, volumes, networks, build, swarm, system, plugins, kill, update, rename, prune, archive', async () => {
    for (const [m, path] of [
      ['POST', '/containers/mine/exec'], ['POST', '/exec/abc/start'], ['POST', '/containers/mine/attach'], ['GET', '/containers/mine/logs'],
      ['POST', '/containers/mine/kill'], ['POST', '/containers/mine/update'], ['POST', '/containers/mine/rename'], ['POST', '/containers/prune'],
      ['PUT', '/containers/mine/archive'], ['GET', '/containers/mine/archive'], ['GET', '/containers/mine/export'],
      ['POST', '/images/create'], ['GET', '/images/json'], ['POST', '/build'], ['GET', '/volumes'], ['POST', '/volumes/create'],
      ['POST', '/networks/create'], ['GET', '/networks'], ['POST', '/swarm/init'], ['GET', '/secrets'], ['GET', '/info'], ['GET', '/system/df'], ['GET', '/plugins'], ['POST', '/auth'],
      ['GET', '/events'],
    ] as const) expect((await evaluate(m, path, undefined, lookup, P)).allow, `${m} ${path}`).toBe(false);
  });
  it('rename (recreate, AUD-010): tylko saas=true i tylko ns-<sub> ↔ ns-<sub>.old tej samej subdomeny; nazwa i etykieta z rozwiązanego kontenera', async () => {
    const containers: Record<string, { labels: Record<string, string>; name: string }> = {
      'ns-anna-cgm': { labels: { saas: 'true' }, name: 'ns-anna-cgm' },
      'ns-anna-cgm.old': { labels: { saas: 'true' }, name: 'ns-anna-cgm.old' },
      abc123def456: { labels: { saas: 'true' }, name: 'ns-anna-cgm' }, // id zarządzanego kontenera
      'ns-zosia': { labels: {}, name: 'ns-zosia' }, // bez saas=true
      fff000aaa111: { labels: {}, name: 'zosia-cgm' }, // id kontenera, który nie jest saas
      'odd-name': { labels: { saas: 'true' }, name: 'odd-name' }, // nazwa spoza wzorca
      'ns-api': { labels: { saas: 'true' }, name: 'ns-api' }, // zastrzeżona subdomena
    };
    const resolve: ContainerLookup = async (id) => containers[id] ?? null;
    const rename = (id: string, to?: string) => evaluate('POST', `/v1.43/containers/${id}/rename${to === undefined ? '' : `?name=${encodeURIComponent(to)}`}`, undefined, lookup, P, resolve);
    expect((await rename('ns-anna-cgm', 'ns-anna-cgm.old')).allow).toBe(true);
    expect((await rename('ns-anna-cgm.old', 'ns-anna-cgm')).allow).toBe(true);
    expect((await rename('abc123def456', 'ns-anna-cgm.old')).allow).toBe(true); // po id liczy się nazwa rozwiązanego kontenera
    for (const [id, to] of [
      ['ns-anna-cgm', 'ns-other-cgm.old'], ['ns-anna-cgm', 'ns-other-cgm'], ['ns-anna-cgm.old', 'ns-other-cgm'], // inna subdomena
      ['abc123def456', 'ns-other-cgm.old'],
      ['ns-anna-cgm', 'ns-anna-cgm.bak'], ['ns-anna-cgm', 'ns-anna-cgm.old.old'], ['ns-anna-cgm.old', 'ns-anna-cgm.old.old'], ['ns-anna-cgm', 'ns-anna-cgm'],
      ['ns-zosia', 'ns-zosia.old'], // kontener bez saas=true
      ['fff000aaa111', 'zosia-cgm.old'], // id kontenera, który nie jest saas
      ['odd-name', 'odd-name.old'], ['ns-api', 'ns-api.old'], // nazwa spoza wzorca, zastrzeżona subdomena
      ['ns-anna-cgm', ''], ['ns-anna-cgm', 'ns-anna-cgm.old/x'], ['ns-anna-cgm', '/ns-anna-cgm.old'], ['ns-anna-cgm', 'x/ns-anna-cgm.old'], // pusty name, ukośnik
      ['ns-nie-ma', 'ns-nie-ma.old'], // kontener nie istnieje
    ] as const) expect((await rename(id, to)).allow, `${id} -> ${to}`).toBe(false);
    expect((await rename('ns-anna-cgm')).allow).toBe(false); // bez parametru name
    // bez rozwiązywania kontenera (inne wywołanie evaluate) rename pozostaje zabroniony
    expect((await evaluate('POST', '/containers/ns-anna-cgm/rename?name=ns-anna-cgm.old', undefined, lookup, P)).allow).toBe(false);
  });
  it('container listing is rewritten to always include label=saas=true (caller cannot widen it)', async () => {
    const d = await evaluate('GET', '/containers/json?all=1&filters=' + encodeURIComponent(JSON.stringify({ label: ['foo=bar'] })), undefined, lookup, P);
    expect(d.allow).toBe(true);
    const q = new URLSearchParams((d as any).rewriteQuery);
    expect(JSON.parse(q.get('filters')!).label).toEqual(['foo=bar', 'saas=true']);
    const d2 = await evaluate('GET', '/containers/json', undefined, lookup, P);
    expect(JSON.parse(new URLSearchParams((d2 as any).rewriteQuery).get('filters')!).label).toEqual(['saas=true']);
  });
  it('path tricks do not bypass the id pattern', async () => {
    for (const path of ['/containers/../images/json', '/containers/mine%2f..%2fimages/start', '/containers//start', '/containers/mine/start/extra']) {
      expect((await evaluate('POST', path, undefined, lookup, P)).allow, path).toBe(false);
    }
  });
});

describe('docker-guard server in front of a fake Docker daemon (unix socket)', () => {
  let dir: string, upstream: Server, guard: Server, port: number;
  const seen: string[] = [];
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ghguard-'));
    upstream = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.setHeader('content-type', 'application/json');
      if (req.url === '/containers/mine/json') return res.end(JSON.stringify({ Config: { Labels: { saas: 'true' } } }));
      if (req.url === '/containers/foreign/json') return res.end(JSON.stringify({ Config: { Labels: {} } }));
      res.end('{}');
    });
    await new Promise<void>((r) => upstream.listen(join(dir, 'docker.sock'), r));
    guard = createGuardServer({ upstreamSocket: join(dir, 'docker.sock') });
    await new Promise<void>((r) => guard.listen(0, '127.0.0.1', r));
    port = (guard.address() as any).port;
  });
  afterAll(() => { guard.close(); upstream.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = (method: string, path: string, body?: unknown) => new Promise<{ status: number }>((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, method, path, headers: body ? { 'content-type': 'application/json' } : {} }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode! })); });
    r.on('error', reject); r.end(body ? JSON.stringify(body) : undefined);
  });
  it('forwards allowed calls and blocks forbidden ones WITHOUT touching the daemon', async () => {
    seen.length = 0;
    expect((await call('POST', '/containers/mine/restart')).status).toBe(200);
    expect(seen).toContain('POST /containers/mine/restart');
    seen.length = 0;
    expect((await call('POST', '/containers/foreign/stop')).status).toBe(403);
    expect((await call('POST', '/containers/mine/exec', {})).status).toBe(403);
    expect((await call('POST', '/containers/create?name=ns-anna-cgm', { ...goodBody(), HostConfig: { ...goodBody().HostConfig, Privileged: true } })).status).toBe(403);
    expect(seen.filter((x) => !x.endsWith('/json'))).toEqual([]); // żadne modyfikujące wywołanie nie dotarło do „Dockera”
    seen.length = 0;
    expect((await call('POST', '/containers/create?name=ns-anna-cgm', goodBody())).status).toBe(200);
    expect(seen).toContain('POST /containers/create?name=ns-anna-cgm');
  });
});

describe('docker-guard: zmiana nazwy przez prawdziwy DockerContainerRuntime (recreate, AUD-010)', () => {
  let dir: string, upstream: Server, guard: Server, port: number;
  const seen: string[] = [];
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ghguard-rename-'));
    // atrapa Dockera: ns-anna-cgm to kontener zarządzany, ns-zosia cudzy
    upstream = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url?.startsWith('/containers/ns-anna-cgm/json')) return res.end(JSON.stringify({ Id: 'abc', Name: '/ns-anna-cgm', State: { Running: true }, Config: { Labels: { saas: 'true' } } }));
      if (req.method === 'GET' && req.url?.startsWith('/containers/ns-zosia/json')) return res.end(JSON.stringify({ Id: 'fff', Name: '/ns-zosia', State: { Running: true }, Config: { Labels: {} } }));
      if (req.method === 'POST' && req.url?.includes('/rename')) { res.writeHead(204); return res.end(); }
      res.writeHead(404); res.end(JSON.stringify({ message: 'no such container' }));
    });
    await new Promise<void>((r) => upstream.listen(join(dir, 'docker.sock'), r));
    guard = createGuardServer({ upstreamSocket: join(dir, 'docker.sock') });
    await new Promise<void>((r) => guard.listen(0, '127.0.0.1', r));
    port = (guard.address() as AddressInfo).port; // nasłuch TCP: address() to AddressInfo, nie ścieżka gniazda
  });
  afterAll(() => { guard.close(); upstream.close(); rmSync(dir, { recursive: true, force: true }); });
  it('dozwolona para przechodzi do Dockera; inna nazwa i cudzy kontener: 403 bez wywołania Dockera', async () => {
    const rt = new DockerContainerRuntime(`http://127.0.0.1:${port}`);
    seen.length = 0;
    await rt.rename('ns-anna-cgm', 'ns-anna-cgm.old');
    expect(seen.filter((x) => x.startsWith('POST'))).toEqual(['POST /containers/ns-anna-cgm/rename?name=ns-anna-cgm.old']);
    seen.length = 0;
    await expect(rt.rename('ns-anna-cgm', 'ns-inna-cgm.old')).rejects.toThrow(/403/);
    await expect(rt.rename('ns-zosia', 'ns-zosia.old')).rejects.toThrow(/not managed/);
    expect(seen.filter((x) => x.startsWith('POST'))).toEqual([]);
  });
});

describe('docker-guard: limit czasu żądania do socketu Dockera (AUD-112)', () => {
  let dir: string, upstream: Server, guard: Server, port: number;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ghguard-slow-'));
    // zawieszony demon: przyjmuje połączenie i nie odpowiada; tylko /version odpowiada od razu
    upstream = createServer((req, res) => {
      if (req.url === '/version') { res.setHeader('content-type', 'application/json'); res.end('{}'); }
    });
    await new Promise<void>((r) => upstream.listen(join(dir, 'docker.sock'), r));
    guard = createGuardServer({ upstreamSocket: join(dir, 'docker.sock'), upstreamTimeoutMs: 500 });
    await new Promise<void>((r) => guard.listen(0, '127.0.0.1', r));
    port = (guard.address() as AddressInfo).port; // nasłuch TCP: address() to AddressInfo, nie ścieżka gniazda
  });
  afterAll(() => { guard.close(); upstream.closeAllConnections(); upstream.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = (method: string, path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, method, path }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    r.on('error', reject); r.end();
  });
  it('guard: upstream wisi → 504 po limicie', async () => {
    const t0 = Date.now();
    const r = await call('GET', '/_ping');
    expect(r.status).toBe(504);
    expect(JSON.parse(r.body).message).toBe('docker-guard: upstream timeout');
    expect(Date.now() - t0).toBeLessThan(5000);
    // sprawdzenie etykiet przed stop (lookup) też ma limit
    expect((await call('POST', '/containers/ns-anna/stop?t=15')).status).toBe(504);
    // odpowiadający upstream działa jak dotąd
    expect((await call('GET', '/version')).status).toBe(200);
  });
});
