import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { DNS_LABEL_MAX, HOST_SUFFIX_MAX, SUBDOMAIN_MAX, isValidHostSuffix, validateSubdomain } from '../../src/domain/subdomain.js';
import { defaultPolicy, validateCreateBody } from '../../src/infra/docker-guard.js';
import { FileRouteWriter, routeWriterFromConfig } from '../../src/infra/traefik-file.js';
import { buildContainerSpec, instanceHost, instanceUrl } from '../../src/services/instance-spec.js';

const env = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), BASE_DOMAIN: 'xyz-365.com' };
const cfg = (extra: Record<string, string> = {}) => loadConfig({ ...env, ...extra });
const specFor = (c: ReturnType<typeof cfg>, subdomain = 'anna-cgm') => buildContainerSpec({ ...c, traefik: { ...c.traefik, mode: 'labels' } }, {
  id: 'iid', subdomain, memLimitMb: 192, mongoDb: 'ns_x', mongoUser: 'u_x', mongoPassword: 'pw', apiSecret: 'secret-value-123', settings: {},
});

describe('INSTANCE_HOST_SUFFIX: konfiguracja i walidacja przy starcie', () => {
  it('domyślnie pusty (zachowanie bez zmian)', () => {
    expect(cfg().instanceHostSuffix).toBe('');
    expect(cfg({ INSTANCE_HOST_SUFFIX: '' }).instanceHostSuffix).toBe('');
  });
  it.each(['-gh', '-test', '-g1', '-a-b', '-' + 'a'.repeat(HOST_SUFFIX_MAX - 1)])('przyjmuje %s', (v) => {
    expect(cfg({ INSTANCE_HOST_SUFFIX: v }).instanceHostSuffix).toBe(v);
    expect(isValidHostSuffix(v)).toBe(true);
  });
  it.each(['gh', '-', '-gh-', '-GH', '-g.h', '.gh', '-gh.xyz-365.com', '--gh', '-g--h', '-gh ', ' -gh', '-gh_x', '-ąę', '-' + 'a'.repeat(HOST_SUFFIX_MAX)])('odrzuca zły sufiks %j przy starcie', (v) => {
    expect(isValidHostSuffix(v)).toBe(false);
    expect(() => cfg({ INSTANCE_HOST_SUFFIX: v })).toThrow(/INSTANCE_HOST_SUFFIX/);
  });
});

describe('INSTANCE_HOST_SUFFIX: host i URL instancji', () => {
  it('pusty sufiks = <sub>.<BASE_DOMAIN>', () => {
    const c = cfg();
    expect(instanceHost(c, 'anna')).toBe('anna.xyz-365.com');
    expect(instanceUrl(c, 'anna')).toBe('https://anna.xyz-365.com');
  });
  it('-gh + xyz-365.com = nazwa-gh.xyz-365.com', () => {
    const c = cfg({ INSTANCE_HOST_SUFFIX: '-gh' });
    expect(instanceHost(c, 'nazwa')).toBe('nazwa-gh.xyz-365.com');
    expect(instanceUrl(c, 'nazwa')).toBe('https://nazwa-gh.xyz-365.com');
  });
  it('etykiety Traefika (tryb labels) niosą ten sam host; router i kontener nadal po samej subdomenie', () => {
    const s = specFor(cfg({ INSTANCE_HOST_SUFFIX: '-gh' }));
    expect(s.name).toBe('ns-anna-cgm');
    expect(s.labels['traefik.http.routers.ns-anna-cgm.rule']).toBe('Host(`anna-cgm-gh.xyz-365.com`)');
    expect(specFor(cfg()).labels['traefik.http.routers.ns-anna-cgm.rule']).toBe('Host(`anna-cgm.xyz-365.com`)');
  });
  it('żaden ENV kontenera nie zawiera hosta (Nightscout nie dostaje BASE_URL/NS_HOST z tego kodu)', () => {
    expect(JSON.stringify(specFor(cfg({ INSTANCE_HOST_SUFFIX: '-gh' })).env)).not.toContain('xyz-365.com');
  });
});

describe('INSTANCE_HOST_SUFFIX: limit etykiety DNS (63) i kolizje', () => {
  it('SUBDOMAIN_MAX + największy dozwolony sufiks mieści się w 63 znakach', () => {
    expect(SUBDOMAIN_MAX + HOST_SUFFIX_MAX).toBeLessThanOrEqual(DNS_LABEL_MAX);
    const longest = 'a'.repeat(SUBDOMAIN_MAX), suffix = '-' + 'b'.repeat(HOST_SUFFIX_MAX - 1);
    expect(validateSubdomain(longest, [], suffix)).toEqual({ ok: true, name: longest });
    expect(`${longest}${suffix}`.length).toBeLessThanOrEqual(DNS_LABEL_MAX);
  });
  it('długa nazwa z sufiksem ponad 63 znaki jest odrzucana jako too_long (obrona, gdyby limity się zmieniły)', () => {
    expect(validateSubdomain('a'.repeat(40), [], '-' + 'b'.repeat(30))).toEqual({ ok: false, reason: 'too_long' });
    expect(validateSubdomain('a'.repeat(41), [], '-gh')).toEqual({ ok: false, reason: 'too_long' });
  });
  it('nazwa 40 znaków + -gh działa; wyrenderowany host ma etykietę <= 63', () => {
    const c = cfg({ INSTANCE_HOST_SUFFIX: '-gh' });
    const sub = 'a'.repeat(40);
    expect(validateSubdomain(sub, [], c.instanceHostSuffix).ok).toBe(true);
    expect(instanceHost(c, sub).split('.')[0]!.length).toBe(43);
  });
  it('RESERVED_SUBDOMAINS_EXTRA działa na obie postacie: <sub> i <sub><sufiks>', () => {
    expect(validateSubdomain('zosia', ['zosia'], '-gh')).toEqual({ ok: false, reason: 'reserved' });
    expect(validateSubdomain('zosia', ['zosia-gh'], '-gh')).toEqual({ ok: false, reason: 'reserved' });
    expect(validateSubdomain('zosia2', ['zosia'], '-gh')).toEqual({ ok: true, name: 'zosia2' });
  });
  it('wbudowane zarezerwowane nazwy nie kolidują z hostem po dodaniu sufiksu (api-gh nie jest hostem API; api nadal zarezerwowane)', () => {
    expect(validateSubdomain('api', [], '-gh')).toEqual({ ok: false, reason: 'reserved' });
    expect(validateSubdomain('api-gh', [], '-gh')).toEqual({ ok: true, name: 'api-gh' }); // host: api-gh-gh.xyz-365.com, nie kolizja z żadnym zarezerwowanym hostem
  });
  it('-gh nie wytwarza hosta panelu: panel to glucohost.xyz-365.com, instancje to <sub>-gh.xyz-365.com (różne etykiety)', () => {
    const c = cfg({ INSTANCE_HOST_SUFFIX: '-gh' });
    for (const sub of ['glucohost', 'www', 'app', 'nightscout']) expect(instanceHost(c, sub)).not.toBe('glucohost.xyz-365.com');
    expect(instanceHost(c, 'glucohost')).toBe('glucohost-gh.xyz-365.com');
  });
});

describe('INSTANCE_HOST_SUFFIX: Traefik file provider', () => {
  it('plik routingu zawiera Host(`<sub>-gh.xyz-365.com`); nazwa pliku, router i usługa bez sufiksu', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'traefik-sfx-'));
    try {
      const c = cfg({ INSTANCE_HOST_SUFFIX: '-gh', TRAEFIK_MODE: 'file', TRAEFIK_DYNAMIC_DIR: dir, TRAEFIK_ENTRYPOINT: 'web', TRAEFIK_TLS: 'false' });
      const w = routeWriterFromConfig(c);
      await w.writeRoute('anna-cgm');
      const y = await readFile(join(dir, 'ns-anna-cgm.yml'), 'utf8');
      expect(y).toContain('rule: "Host(`anna-cgm-gh.xyz-365.com`)"');
      expect(y).toContain('url: "http://ns-anna-cgm:1337"');
      expect(y).not.toContain('Host(`anna-cgm.xyz-365.com`)');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('pusty sufiks: Host(`<sub>.xyz-365.com`) jak dotąd', () => {
    const w = new FileRouteWriter({ dir: '/tmp/x', baseDomain: 'xyz-365.com', entryPoint: 'web', tls: false, middlewares: [] });
    expect(w.render('anna-cgm')).toContain('rule: "Host(`anna-cgm.xyz-365.com`)"');
  });
  it('zły sufiks zatrzymuje konstruktor (bez wstrzyknięcia do YAML)', () => {
    for (const hostSuffix of ['-gh"\nx: y', '.evil', 'gh', '-gh-'])
      expect(() => new FileRouteWriter({ dir: '/tmp/x', baseDomain: 'xyz-365.com', hostSuffix, entryPoint: 'web', tls: false, middlewares: [] })).toThrow();
  });
});

describe('INSTANCE_HOST_SUFFIX: docker-guard (tryb labels)', () => {
  const body = (host: string) => ({
    Image: 'nightscout/cgm-remote-monitor:14.2.6', Env: [], User: '1000:1000', Healthcheck: {},
    Labels: { saas: 'true', 'saas.instance': 'iid', 'traefik.enable': 'true', 'traefik.http.routers.ns-anna-cgm.rule': `Host(\`${host}\`)` },
    HostConfig: { Memory: 192 * 1048576, RestartPolicy: { Name: 'unless-stopped' }, NetworkMode: 'ns-saas', Privileged: false, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'] },
    NetworkingConfig: { EndpointsConfig: { 'ns-saas': {} } },
  });
  const P = defaultPolicy({ baseDomain: 'xyz-365.com', hostSuffix: '-gh' });
  it('akceptuje regułę z sufiksem, odrzuca bez sufiksu i cudzy host', () => {
    expect(validateCreateBody(body('anna-cgm-gh.xyz-365.com'), 'ns-anna-cgm', P)).toBeNull();
    expect(validateCreateBody(body('anna-cgm.xyz-365.com'), 'ns-anna-cgm', P)).not.toBeNull();
    expect(validateCreateBody(body('api-gh.xyz-365.com'), 'ns-anna-cgm', P)).not.toBeNull();
    expect(validateCreateBody(body('anna-cgm-gh.xyz-365.com'), 'ns-anna-cgm', defaultPolicy({ baseDomain: 'xyz-365.com' }))).not.toBeNull();
  });
});
