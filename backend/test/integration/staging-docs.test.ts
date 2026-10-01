import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig, parseTrustProxy } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';

const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };

describe('pakiet stagingowy i dokumentacja TRUST_PROXY/LOG_LEVEL (QA v3/v4 M1)', () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  it('CONTRACT-DIFF.md §6.7, .env.example, staging package and docs mention TRUST_PROXY/LOG_LEVEL; no stale deletion_not_allowed / trustProxy=true claims', () => {
    const cd = read('CONTRACT-DIFF.md');
    expect(cd).toContain('### 6.7');
    for (const k of ['TRUST_PROXY', 'LOG_LEVEL', 'Retry-After', 'rolled_back', 'bad_request', 'payload_too_large', 'unsupported_media_type', 'webhook_events.payload', 'DELETE /v1/me']) expect(cd, k).toContain(k);
    expect(cd).not.toContain('deletion_not_allowed');
    for (const f of ['.env.example', 'deploy/staging/.env.staging.example', 'deploy/staging/README-STAGING.md', 'docs/DEPLOY.md']) expect(read(f), f).toContain('TRUST_PROXY');
    // M1: domyślna/zalecana wartość to lista IP/CIDR podsieci `back`, nie liczba skoków (Fastify 5 liczby nie honoruje)
    for (const f of ['docker-compose.yml', 'deploy/staging/docker-compose.yml']) {
      const m = /TRUST_PROXY: \$\{TRUST_PROXY:-([^}]+)\}/.exec(read(f));
      expect(m, f).not.toBeNull();
      expect(m![1], f).toMatch(/\//); // CIDR
      expect(() => parseTrustProxy(m![1]), f).not.toThrow();
      expect(typeof parseTrustProxy(m![1])).toBe('object');
    }
    const ex = /^TRUST_PROXY=(.+)$/m.exec(read('deploy/staging/.env.staging.example'));
    expect(ex![1]).toBe('172.29.28.0/22');
    expect(read('deploy/staging/nginx.conf')).not.toMatch(/trustProxy=true|TRUST_PROXY=1\b/);
    for (const f of ['.env.example', 'deploy/staging/README-STAGING.md', 'docs/DEPLOY.md', 'README.md', 'CONTRACT-DIFF.md']) {
      expect(read(f), f).not.toMatch(/TRUST_PROXY=1\b|TRUST_PROXY:-1\b|jeden skok|liczba skoków 1/i);
      expect(read(f), f).not.toMatch(/TRUST_PROXY\s*=\s*[1-9]\b/);
    }
    expect(loadConfig({ ...baseEnv, TRUST_PROXY: '172.29.28.0/22' }).trustProxy).toEqual(['172.29.28.0/22']);
    expect(read('src/api/app.ts')).not.toMatch(/trustProxy:\s*true/);
  });
});
