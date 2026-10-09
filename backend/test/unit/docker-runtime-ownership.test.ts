import { describe, expect, it } from 'vitest';
import { DockerContainerRuntime } from '../../src/infra/docker-runtime.js';
import { ContainerRenameRefused, type ContainerSpec } from '../../src/ports.js';
import { defaultPolicy, validateCreateBody } from '../../src/infra/docker-guard.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { buildContainerSpec } from '../../src/services/instance-spec.js';

/** Atrapa dockerode: tylko to, czego używa DockerContainerRuntime. Nie ma tu prawdziwego Dockera. */
function stubDocker(existing: Record<string, { labels: Record<string, string>; running?: boolean }>) {
  const calls: string[] = [];
  const mk = (name: string) => ({
    inspect: async () => {
      const e = existing[name];
      if (!e) throw Object.assign(new Error('no such container'), { statusCode: 404 });
      return { Id: `id-${name}`, Name: `/${name}`, State: { Running: e.running ?? true }, Config: { Labels: e.labels } };
    },
    start: async () => { calls.push(`start ${name}`); },
    stop: async () => { calls.push(`stop ${name}`); },
    restart: async () => { calls.push(`restart ${name}`); },
    remove: async () => { calls.push(`remove ${name}`); },
    rename: async (o: { name: string }) => { calls.push(`rename ${name} -> ${o.name}`); },
  });
  const docker = {
    getContainer: (n: string) => mk(n),
    createContainer: async (o: any) => {
      if (existing[o.name]) throw Object.assign(new Error('conflict'), { statusCode: 409 });
      calls.push(`create ${o.name}`);
      existing[o.name] = { labels: o.Labels };
      return mk(o.name);
    },
  };
  return { docker: docker as any, calls };
}
const spec = (name: string, instance = 'inst-1'): ContainerSpec => ({
  name, image: 'nightscout/cgm-remote-monitor:latest', memLimitMb: 192, restart: 'unless-stopped', network: 'ns-saas', env: {},
  labels: { saas: 'true', 'saas.instance': instance }, healthcheck: { test: ['CMD-SHELL', 'true'], intervalSec: 30, timeoutSec: 5, retries: 3, startPeriodSec: 40 },
});

describe('DockerContainerRuntime: nie dotyka kontenerów bez etykiety saas=true (ochrona przed kolizją nazw, np. z Nightscoutami Zosi)', () => {
  it('ensureContainer na cudzym kontenerze o tej samej nazwie => błąd, żadnych start/create', async () => {
    const { docker, calls } = stubDocker({ 'ns-zosia': { labels: {}, running: false } });
    const rt = new DockerContainerRuntime('http://x:2375', 1000, 'http', docker);
    await expect(rt.ensureContainer(spec('ns-zosia'))).rejects.toThrow(/not managed by GlucareHub/);
    expect(calls).toEqual([]);
  });
  it('remove cudzego kontenera => no-op (rollback po kolizji nazw nie blokuje się i niczego nie usuwa)', async () => {
    const { docker, calls } = stubDocker({ 'ns-zosia': { labels: {} } });
    await new DockerContainerRuntime('http://x:2375', 1000, 'http', docker).remove('ns-zosia');
    expect(calls).toEqual([]);
  });
  it('stop / start / restart cudzego kontenera => błąd i brak wywołania Dockera', async () => {
    const { docker, calls } = stubDocker({ 'ns-zosia': { labels: { 'com.docker.compose.project': 'zosia' } } });
    const rt = new DockerContainerRuntime('http://x:2375', 1000, 'http', docker);
    for (const op of ['stop', 'start', 'restart'] as const) await expect(rt[op]('ns-zosia'), op).rejects.toThrow(/not managed/);
    expect(calls).toEqual([]);
  });
  it('kontener saas=true innej instancji o tej samej nazwie => błąd kolizji', async () => {
    const { docker, calls } = stubDocker({ 'ns-anna': { labels: { saas: 'true', 'saas.instance': 'inst-OTHER' } } });
    await expect(new DockerContainerRuntime('http://x:2375', 1000, 'http', docker).ensureContainer(spec('ns-anna', 'inst-1'))).rejects.toThrow(/another instance/);
    expect(calls).toEqual([]);
  });
  it('własny kontener (saas=true): idempotentny ensure, stop i remove działają; brak kontenera = remove bez błędu', async () => {
    const { docker, calls } = stubDocker({ 'ns-anna': { labels: { saas: 'true', 'saas.instance': 'inst-1' }, running: false } });
    const rt = new DockerContainerRuntime('http://x:2375', 1000, 'http', docker);
    expect((await rt.ensureContainer(spec('ns-anna'))).name).toBe('ns-anna');
    await rt.stop('ns-anna');
    await rt.remove('ns-anna');
    await rt.remove('ns-nie-ma');
    expect(calls).toEqual(['start ns-anna', 'stop ns-anna', 'remove ns-anna']);
  });
  it('remove przez docker-guard: 403 „not managed” dla cudzego kontenera => no-op (rollback się kończy); inny 403 nadal błąd', async () => {
    const guarded = (message: string) => ({ getContainer: () => ({ inspect: async () => { throw Object.assign(new Error(`(HTTP code 403) unexpected - ${message}`), { statusCode: 403, json: { message } }); }, remove: async () => { throw new Error('must not remove'); } }) }) as any;
    await expect(new DockerContainerRuntime('http://x:2375', 1000, 'http', guarded('docker-guard: container is not managed (label saas=true missing)')).remove('ns-zosia')).resolves.toBeUndefined();
    await expect(new DockerContainerRuntime('http://x:2375', 1000, 'http', guarded('docker-guard: GET /containers/x/json is not allowed')).remove('ns-zosia')).rejects.toThrow(/403/);
  });
  it('rename tylko własnego kontenera (recreate: stary jako ns-<sub>.old); cudzy => błąd bez wywołania Dockera', async () => {
    const { docker, calls } = stubDocker({ 'ns-zosia': { labels: {} }, 'ns-anna': { labels: { saas: 'true', 'saas.instance': 'inst-1' } } });
    const rt = new DockerContainerRuntime('http://x:2375', 1000, 'http', docker);
    await expect(rt.rename('ns-zosia', 'ns-zosia.old')).rejects.toThrow(/not managed/);
    await expect(rt.rename('ns-nie-ma', 'ns-nie-ma.old')).rejects.toThrow(/no such container/);
    await rt.rename('ns-anna', 'ns-anna.old');
    expect(calls).toEqual(['rename ns-anna -> ns-anna.old']);
  });
  it('rename przez docker-guard bez reguły rename (403 „rename is not allowed”) => ContainerRenameRefused; inny błąd bez zmian', async () => {
    const refusing = (message: string) => ({
      getContainer: () => ({
        inspect: async () => ({ Id: 'x', Name: '/ns-anna', State: { Running: true }, Config: { Labels: { saas: 'true' } } }),
        rename: async () => { throw Object.assign(new Error(`(HTTP code 403) unexpected - ${message}`), { statusCode: 403, json: { message } }); },
      }),
    }) as unknown as ConstructorParameters<typeof DockerContainerRuntime>[3]; // atrapa: tylko inspect i rename, których używa rename()
    await expect(new DockerContainerRuntime('http://x:2375', 1000, 'http', refusing('docker-guard: POST /containers/ns-anna/rename is not allowed')).rename('ns-anna', 'ns-anna.old'))
      .rejects.toBeInstanceOf(ContainerRenameRefused);
    await expect(new DockerContainerRuntime('http://x:2375', 1000, 'http', refusing('docker-guard: container is not managed (label saas=true missing)')).rename('ns-anna', 'ns-anna.old'))
      .rejects.toThrow(/403/);
  });
  it('checkCreatable (próbne create pod zajętą nazwą): 409 = obraz jest i guard przepuszcza ciało; brak obrazu i odmowa guarda = błąd', async () => {
    const answering = (statusCode: number, message: string) => ({
      createContainer: async () => { throw Object.assign(new Error(`(HTTP code ${statusCode}) unexpected - ${message}`), { statusCode, json: { message } }); },
    }) as unknown as ConstructorParameters<typeof DockerContainerRuntime>[3]; // atrapa: tylko createContainer, którego używa checkCreatable()
    const rt = (statusCode: number, message: string) => new DockerContainerRuntime('http://x:2375', 1000, 'http', answering(statusCode, message));
    await expect(rt(409, 'Conflict. The container name "/ns-anna" is already in use').checkCreatable(spec('ns-anna'))).resolves.toBeUndefined();
    await expect(rt(404, 'No such image: nightscout/cgm-remote-monitor:latest').checkCreatable(spec('ns-anna'))).rejects.toThrow(/No such image/);
    await expect(rt(403, 'docker-guard: image not allowed').checkCreatable(spec('ns-anna'))).rejects.toThrow(/403/);
  });
  it('nowy kontener jest tworzony tylko gdy nazwa wolna', async () => {
    const { docker, calls } = stubDocker({});
    const rt = new DockerContainerRuntime('http://x:2375', 1000, 'http', docker);
    await rt.ensureContainer(spec('ns-nowy'));
    expect(calls).toEqual(['create ns-nowy', 'start ns-nowy']);
  });
});

describe('ciało create z DockerContainerRuntime przechodzi politykę docker-guard (spójność klient <-> guard)', () => {
  it('prawdziwa specyfikacja (tryb file, limit CPU) => guard akceptuje; NanoCpus i LogConfig ustawione', async () => {
    const cfg = loadConfig({ DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), TRAEFIK_MODE: 'file', INSTANCE_CPUS: '0.5' });
    const sp = buildContainerSpec(cfg, { id: 'i1', subdomain: 'anna-cgm', memLimitMb: 192, mongoDb: 'd', mongoUser: 'u', mongoPassword: 'p', apiSecret: 'sssssssssssss', settings: {} });
    let body: any;
    const docker: any = { getContainer: () => ({ inspect: async () => { throw Object.assign(new Error('nf'), { statusCode: 404 }); } }),
      createContainer: async (o: any) => { body = o; return { start: async () => {}, inspect: async () => ({ Id: 'x', Name: '/ns-anna-cgm', State: { Running: true }, Config: { Labels: o.Labels } }) }; } };
    await new DockerContainerRuntime('http://x:2375', 1000, 'http', docker).ensureContainer(sp);
    expect(validateCreateBody(body, body.name, defaultPolicy())).toBeNull();
    expect(body.HostConfig.NanoCpus).toBe(500_000_000);
    expect(body.HostConfig.LogConfig.Config['max-size']).toBe('10m');
    expect(body.Labels).toEqual({ saas: 'true', 'saas.instance': 'i1' });
  });
});
