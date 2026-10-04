import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { FileRouteWriter, ROUTE_FILE_MARKER, routeWriterFromConfig } from '../../src/infra/traefik-file.js';
import { buildContainerSpec } from '../../src/services/instance-spec.js';

const env = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), BASE_DOMAIN: 'glucohost.xyz-365.com' };
let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'traefik-dyn-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const writer = (o: Partial<ConstructorParameters<typeof FileRouteWriter>[0]> = {}) =>
  new FileRouteWriter({ dir, baseDomain: 'glucohost.xyz-365.com', entryPoint: 'websecure', tls: true, certResolver: 'cf', middlewares: [], ...o });

describe('Traefik file provider (FileRouteWriter)', () => {
  it('zapisuje ns-<sub>.yml z routerem Host(), entrypointem, TLS i usługą http://ns-<sub>:1337', async () => {
    await writer().writeRoute('anna-cgm');
    expect(await readdir(dir)).toEqual(['ns-anna-cgm.yml']);
    const y = await readFile(join(dir, 'ns-anna-cgm.yml'), 'utf8');
    expect(y.split('\n')[0]).toBe(ROUTE_FILE_MARKER);
    expect(y).toContain('rule: "Host(`anna-cgm.glucohost.xyz-365.com`)"');
    expect(y).toContain('entryPoints: ["websecure"]');
    expect(y).toContain('certResolver: "cf"');
    expect(y).toContain('url: "http://ns-anna-cgm:1337"');
  });
  it('dwa Host na jednym serwisie: kanoniczny i legacy, te same middleware, bez przekierowania', () => {
    const y = new FileRouteWriter({ dir, baseDomain: 'example.test', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] })
      .render('anna', { legacyHost: 'anna-gh.old.example' });
    expect(y).toContain('rule: "Host(`anna.example.test`)"');
    expect(y).toContain('ns-anna-legacy:');
    expect(y).toContain('rule: "Host(`anna-gh.old.example`)"');
    expect(y.match(/url: "http:\/\/ns-anna:1337"/g)).toHaveLength(1);
    expect(y.match(/only-npm@file/g)).toHaveLength(2);
    expect(y).not.toMatch(/redirect|301|302|permanent/i);
  });
  it('primaryHost i legacyHost naraz: proces ze starym BASE_DOMAIN nie kasuje nowego routera', () => {
    const y = writer().render('anna-cgm', { primaryHost: 'anna-cgm.example.test', legacyHost: 'anna-cgm-gh.old.example' });
    expect(y).toContain('rule: "Host(`anna-cgm.example.test`)"');
    expect(y).toContain('rule: "Host(`anna-cgm-gh.old.example`)"');
    expect(y.match(/url: "http:\/\/ns-anna-cgm:1337"/g)).toHaveLength(1);
  });
  it('middleware (np. cloudflare-only@file) i tryb bez TLS (TLS kończy NPM)', async () => {
    const y = writer({ middlewares: ['cloudflare-only@file'], tls: false, entryPoint: 'web' }).render('anna-cgm');
    expect(y).toContain('middlewares:\n        - "cloudflare-only@file"');
    expect(y).toContain('entryPoints: ["web"]');
    expect(y).not.toContain('tls');
  });
  it('idempotentne: ponowny zapis tej samej treści nie zmienia pliku; usunięcie dwa razy nie rzuca; brak plików tymczasowych', async () => {
    const w = writer();
    await w.writeRoute('anna-cgm');
    const m1 = (await import('node:fs')).statSync(join(dir, 'ns-anna-cgm.yml')).mtimeMs;
    await new Promise((r) => setTimeout(r, 15));
    await w.writeRoute('anna-cgm');
    expect((await import('node:fs')).statSync(join(dir, 'ns-anna-cgm.yml')).mtimeMs).toBe(m1);
    await w.removeRoute('anna-cgm');
    await w.removeRoute('anna-cgm');
    expect(await readdir(dir)).toEqual([]);
  });
  it('plik nie zawiera ENV ani sekretów kontenera (API_SECRET, MONGODB_URI, hasła)', async () => {
    const cfg = loadConfig({ ...env, TRAEFIK_MODE: 'file' });
    const spec = buildContainerSpec(cfg, { id: 'i1', subdomain: 'anna-cgm', memLimitMb: 192, mongoDb: 'ns_anna_cgm', mongoUser: 'u_anna_cgm', mongoPassword: 'MONGO-PW-SECRET', apiSecret: 'API-SECRET-VALUE-1', settings: {} });
    const rendered = routeWriterFromConfig(cfg).render('anna-cgm');
    for (const secret of ['MONGO-PW-SECRET', 'API-SECRET-VALUE-1', 'mongodb://', 'API_SECRET', 'MONGODB_URI']) expect(rendered).not.toContain(secret);
    // tryb file: kontener bez etykiet traefik.*, ale z saas=true (docker-guard)
    expect(Object.keys(spec.labels).filter((k) => k.startsWith('traefik.'))).toEqual([]);
    expect(spec.labels.saas).toBe('true');
  });
  it('tryb labels (domyślny) zachowuje etykiety traefik.*', () => {
    const spec = buildContainerSpec(loadConfig(env), { id: 'i1', subdomain: 'anna-cgm', memLimitMb: 192, mongoDb: 'd', mongoUser: 'u', mongoPassword: 'p', apiSecret: 'sssssssssssss', settings: {} });
    expect(spec.labels['traefik.enable']).toBe('true');
  });
  it('walidacja: path traversal, wstrzyknięcie YAML i złe nazwy są odrzucane (nic nie powstaje poza katalogiem)', async () => {
    const w = writer();
    for (const bad of ['../etc/passwd', 'a/b', 'a.b', 'ab', '-abc', 'abc-', 'ABC', 'a b c', 'abc\nhttp:', 'abc"x', '', 'a'.repeat(41)]) {
      await expect(w.writeRoute(bad), JSON.stringify(bad)).rejects.toThrow(/invalid subdomain/);
      await expect(w.removeRoute(bad), JSON.stringify(bad)).rejects.toThrow(/invalid subdomain/);
    }
    expect(await readdir(dir)).toEqual([]);
    expect(() => writer({ baseDomain: 'evil.com"\nx: y' })).toThrow();
    expect(() => writer({ entryPoint: 'web secure' })).toThrow();
    expect(() => writer({ middlewares: ['a b'] })).toThrow();
    expect(() => writer({ certResolver: 'x"y' })).toThrow();
  });
  it('listRoutes: tylko pliki ze znacznikiem orchestratora; cudze pliki są ignorowane i nigdy nie kasowane', async () => {
    const w = writer();
    await w.writeRoute('anna-cgm');
    await w.writeRoute('bob-cgm');
    await writeFile(join(dir, 'ns-cudzy.yml'), 'http: {}\n');           // brak znacznika
    await writeFile(join(dir, 'zosia.yml'), `${ROUTE_FILE_MARKER}\n`);  // zła nazwa
    expect(await w.listRoutes()).toEqual(['anna-cgm', 'bob-cgm']);
    expect(await readdir(dir)).toContain('ns-cudzy.yml');
    expect(await writer({ dir: join(dir, 'nie-ma') }).listRoutes()).toEqual([]);
  });
});
