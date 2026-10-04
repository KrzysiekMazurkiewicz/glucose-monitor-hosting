import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { loadConfig } from '../../src/config.js';
import { routeFileOpts } from '../../src/orchestrator/routing.js';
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
});

describe('dokumenty cutoveru', () => {
  const runbook = readFileSync(join(root, 'deploy/DOMENA-GLUCAREHUB.md'), 'utf8');
  const contract = readFileSync(join(root, 'CONTRACT-DIFF.md'), 'utf8');

  it('CONTRACT-DIFF liczy 109 ścieżek i 125 operacji', () => {
    const header = contract.split('## 1.')[0] ?? '';
    const section = contract.split('### 6.22')[1]?.split('### 6.23')[0] ?? '';
    expect(header).toMatch(/109 ścieżek, 125 operacji/);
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
    expect(runbook).toMatch(/npm run migrate/);
    expect(runbook).toMatch(/VITE_INSTANCE_BASE_DOMAIN/);
    expect(runbook).toMatch(/VITE_INSTANCE_HOST_SUFFIX/);
    expect(runbook).toMatch(/CORS_ORIGIN/);
    expect(runbook).toMatch(/includeSubDomains/);
    expect(runbook).toMatch(/webhook/i);
    expect(runbook).not.toMatch(/zosia-cgm|dziadek|kasia/);
  });
});
