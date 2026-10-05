import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { loadConfig } from '../../src/config.js';
import { routeFileOpts } from '../../src/orchestrator/routing.js';
import { legacyLabelMatches } from '../../src/services/instance-address.js';
import { assertCutoverDomains } from '../../src/services/domain-cutover.js';

const root = join(import.meta.dirname, '../..');

describe('routeFileOpts przyjmuje tylko hosty tej instancji i właściwej domeny', () => {
  const cfg = loadConfig({
    DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64(),
    BASE_DOMAIN: 'glucarehub.com', INSTANCE_HOST_SUFFIX: '', LEGACY_BASE_DOMAIN: 'xyz-365.com', LEGACY_INSTANCE_HOST_SUFFIX: '-gh',
  });
  const now = new Date('2026-06-01T00:00:00.000Z');
  const until = new Date('2026-08-01T00:00:00.000Z');

  it('zostawia legacy z LEGACY_BASE_DOMAIN i odrzuca cudzą etykietę oraz inną domenę', () => {
    expect(routeFileOpts(cfg, now, 'anna', {
      canonical_host: 'anna.glucarehub.com', legacy_host: 'anna-gh.xyz-365.com', legacy_until: until,
    })).toEqual({ legacyHost: 'anna-gh.xyz-365.com' });
    expect(routeFileOpts(cfg, now, 'anna', {
      canonical_host: 'anna-gh.xyz-365.com', legacy_host: 'api.xyz-365.com', legacy_until: until,
    })).toEqual({});
    expect(routeFileOpts(cfg, now, 'anna', {
      canonical_host: 'not-anna.glucarehub.com', legacy_host: 'anna-gh.other.example', legacy_until: until,
    })).toEqual({});
    expect(routeFileOpts(cfg, now, 'anna', {
      canonical_host: 'anna.glucarehub.com', legacy_host: 'anna-other.xyz-365.com', legacy_until: until,
    })).toEqual({});
    expect(routeFileOpts(cfg, now, 'anna', {
      canonical_host: 'anna-staging.glucarehub.com', legacy_host: null, legacy_until: null,
    })).toEqual({});
  });
});

describe('legacyLabelMatches', () => {
  it('przy skonfigurowanym sufiksie przyjmuje tylko ten sufiks, a host musi być nazwą', () => {
    expect(legacyLabelMatches('anna', 'anna-gh.example.com', ['-gh'])).toBe(true);
    expect(legacyLabelMatches('anna', 'anna.example.com', ['-gh'])).toBe(true);
    expect(legacyLabelMatches('anna', 'anna-other.example.com', ['-gh'])).toBe(false);
    expect(legacyLabelMatches('anna', 'annabelle.example.com', ['-gh'])).toBe(false);
    expect(legacyLabelMatches('ann', 'anna-gh.example.com', ['-gh'])).toBe(false);
    expect(legacyLabelMatches('anna', 'anna.example.com.')).toBe(false);
    expect(legacyLabelMatches('anna', 'anna.example.com/secret')).toBe(false);
  });
});

describe('assertCutoverDomains', () => {
  it('wymaga, żeby BASE_DOMAIN różnił się od ustawionego LEGACY_BASE_DOMAIN', () => {
    expect(() => assertCutoverDomains({ baseDomain: 'xyz-365.com', legacyBaseDomain: 'xyz-365.com' })).toThrow(/LEGACY_BASE_DOMAIN/);
    expect(() => assertCutoverDomains({ baseDomain: 'glucarehub.com', legacyBaseDomain: '' })).toThrow(/LEGACY_BASE_DOMAIN/);
    expect(() => assertCutoverDomains({ baseDomain: 'glucarehub.com', legacyBaseDomain: 'xyz-365.com' })).not.toThrow();
  });
});

describe('skrypt domain:cutover', () => {
  it('kończy kodem 2, gdy BASE_DOMAIN nie różni się od LEGACY_BASE_DOMAIN', () => {
    const r = spawnSync('npx', ['tsx', 'scripts/domain-cutover.ts'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_URL: 'postgres://127.0.0.1:1/none',
        JWT_SECRET: 'x'.repeat(48),
        ENCRYPTION_KEY: generateKeyB64(),
        BASE_DOMAIN: 'xyz-365.com',
        INSTANCE_HOST_SUFFIX: '-gh',
        LEGACY_BASE_DOMAIN: 'xyz-365.com',
        LEGACY_INSTANCE_HOST_SUFFIX: '-gh',
        TRAEFIK_MODE: 'file',
      },
    });
    expect(r.status).toBe(2);
    expect(`${r.stderr}`).toMatch(/LEGACY_BASE_DOMAIN/);
  });

  it('kończy kodem 2, gdy --apply nie ma --only ani --all-confirmed z denylistą', () => {
    const env = {
      ...process.env,
      DATABASE_URL: 'postgres://127.0.0.1:1/none',
      JWT_SECRET: 'x'.repeat(48),
      ENCRYPTION_KEY: generateKeyB64(),
      BASE_DOMAIN: 'glucarehub.com',
      INSTANCE_HOST_SUFFIX: '',
      LEGACY_BASE_DOMAIN: 'old.example',
      LEGACY_INSTANCE_HOST_SUFFIX: '-gh',
      TRAEFIK_MODE: 'file',
      CUTOVER_EXCLUDE: '',
      RESERVED_SUBDOMAINS_EXTRA: '',
    };
    const bare = spawnSync('npx', ['tsx', 'scripts/domain-cutover.ts', '--apply'], { cwd: root, encoding: 'utf8', env });
    expect(bare.status).not.toBe(0);
    expect(bare.status).toBe(2);
    expect(`${bare.stderr}`).toMatch(/--only|all-confirmed/);
    const confirmed = spawnSync('npx', ['tsx', 'scripts/domain-cutover.ts', '--all-confirmed', '--apply'], { cwd: root, encoding: 'utf8', env });
    expect(confirmed.status).toBe(2);
    expect(`${confirmed.stderr}`).toMatch(/denylist|--except|CUTOVER_EXCLUDE|all-confirmed/);
  });
});

describe('dokumenty cutoveru', () => {
  const runbook = readFileSync(join(root, 'deploy/DOMENA-GLUCAREHUB.md'), 'utf8');
  const contract = readFileSync(join(root, 'CONTRACT-DIFF.md'), 'utf8');

  it('CONTRACT-DIFF: nagłówek liczy tyle ścieżek i operacji, ile ma openapi.yaml, a sekcja 6.22 zachowuje liczby z chwili swojej zmiany (109 i 125)', () => {
    const header = contract.split('## 1.')[0] ?? '';
    const section = contract.split('### 6.22')[1]?.split('### 6.23')[0] ?? '';
    // liczby z samej specyfikacji (a nie zapisane na sztywno): każda zmiana tras przestawia je razem z nagłówkiem
    const spec = parse(readFileSync(join(root, 'openapi.yaml'), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
    // jak dotąd w dokumencie: operacje to get, put, post, patch i delete (jedyny `head` w specyfikacji jest odpowiednikiem GET i nie jest liczony)
    const methods = new Set(['get', 'put', 'post', 'patch', 'delete']);
    const paths = Object.keys(spec.paths).length;
    const operations = Object.values(spec.paths).reduce((n, item) => n + Object.keys(item).filter((k) => methods.has(k)).length, 0);
    expect(header).toContain(`**${paths} ścieżek, ${operations} operacji**`);
    expect(header).not.toMatch(/107 ścieżek, 123 operacji/);
    expect(section).toMatch(/109 ścieżek, 125 operacji/);
    expect(section).not.toMatch(/107 ścieżek, 123 operacji/);
  });

  it('runbook ma twarde TRAEFIK_MODE=file, env NPM, wyjątki rodziny i rollback', () => {
    expect(runbook).toMatch(/TRAEFIK_MODE=file/);
    expect(runbook).toMatch(/kodem 2/);
    expect(runbook).toMatch(/TRAEFIK_TLS/);
    expect(runbook).toMatch(/`false`/);
    expect(runbook).toMatch(/TRAEFIK_ENTRYPOINT/);
    expect(runbook).toMatch(/`web`/);
    expect(runbook).toMatch(/TRAEFIK_ROUTER_MIDDLEWARES/);
    expect(runbook).toMatch(/only-npm@file/);
    expect(runbook).toMatch(/--except zosiam,mama/);
    expect(runbook).toMatch(/docker exec/);
    expect(runbook).toMatch(/node dist\/scripts\/migrate\.js/);
    expect(runbook).toMatch(/node dist\/scripts\/domain-cutover\.js/);
    expect(runbook).not.toMatch(/npm run (migrate|domain:cutover)/);
    expect(runbook).toMatch(/\.env\.testmode/);
    expect(runbook).toMatch(/build-front\.sh/);
    expect(runbook).toMatch(/INSTANCE_BASE_DOMAIN=glucarehub\.com INSTANCE_HOST_SUFFIX=/);
    expect(runbook).toMatch(/STRIPE_WEBHOOK_SECRET/);
    expect(runbook).toMatch(/no-legacy-host/);
    expect(runbook).toMatch(/MAX_INSTANCES=0/);
    expect(runbook).toMatch(/run --rm --no-deps orchestrator/);
    expect(runbook).toMatch(/CORS_ORIGIN/);
    expect(runbook).toMatch(/includeSubDomains/);
    expect(runbook).toMatch(/webhook/i);
    expect(runbook).not.toMatch(/zosia-cgm|dziadek|kasia/);
  });
});
