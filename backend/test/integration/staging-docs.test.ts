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
    // M1: produkcyjny compose ma listę CIDR, nie liczbę skoków (Fastify 5 liczby nie honoruje).
    const prod = /TRUST_PROXY: \$\{TRUST_PROXY:-([^}]+)\}/.exec(read('docker-compose.yml'));
    expect(prod).not.toBeNull();
    expect(prod![1]).toMatch(/\//); // CIDR
    expect(typeof parseTrustProxy(prod![1])).toBe('object');
    // Staging: bezpieczny fallback false (bez adresu konkretnego hosta). Podsieć wpisuje się w .env.staging.
    const staging = /TRUST_PROXY: \$\{TRUST_PROXY:-([^}]+)\}/.exec(read('deploy/staging/docker-compose.yml'));
    expect(staging).not.toBeNull();
    expect(staging![1]).toBe('false');
    expect(parseTrustProxy(staging![1])).toBe(false);
    const ex = /^TRUST_PROXY=(.*)$/m.exec(read('deploy/staging/.env.staging.example'));
    expect(ex![1]).toBe('false');
    for (const f of ['deploy/staging/docker-compose.yml', 'deploy/staging/nginx.conf', 'deploy/staging/.env.staging.example', 'deploy/staging/init-env.sh', 'deploy/staging/real-ip.default.conf']) {
      const text = read(f);
      expect(text, f).not.toContain('192.168.68.140');
      expect(text, f).not.toContain('172.29.28.0/22');
      expect(text, f).not.toContain('172.29.32.4');
    }
    expect(read('deploy/staging/nginx.conf')).not.toMatch(/trustProxy=true|TRUST_PROXY=1\b/);
    for (const f of ['.env.example', 'deploy/staging/README-STAGING.md', 'docs/DEPLOY.md', 'README.md', 'CONTRACT-DIFF.md']) {
      expect(read(f), f).not.toMatch(/TRUST_PROXY=1\b|TRUST_PROXY:-1\b|jeden skok|liczba skoków 1/i);
      expect(read(f), f).not.toMatch(/TRUST_PROXY\s*=\s*[1-9]\b/);
    }
    expect(loadConfig({ ...baseEnv, TRUST_PROXY: '172.29.28.0/22' }).trustProxy).toEqual(['172.29.28.0/22']);
    expect(read('src/api/app.ts')).not.toMatch(/trustProxy:\s*true/);
  });
});
