import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/harness.js';
import { loadConfig, parseTrustProxy } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
const login = (hh: Harness, xff?: string) => hh.api('POST', '/v1/auth/login', { body: { email: 'nobody@example.test', password: 'whatever12345' }, headers: xff ? { 'x-forwarded-for': xff } : {} });

describe('TRUST_PROXY (QA N1)', () => {
  it('parses false | true | CIDR list; default is false', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy(' FALSE ')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('172.16.0.0/12, 10.0.0.1 ,fd00::/8')).toEqual(['172.16.0.0/12', '10.0.0.1', 'fd00::/8']);
    expect(loadConfig(baseEnv).trustProxy).toBe(false);
    expect(loadConfig({ ...baseEnv, TRUST_PROXY: '172.18.0.0/16' }).trustProxy).toEqual(['172.18.0.0/16']);
  });
  it('rejects invalid values at startup (loadConfig throws)', () => {
    for (const bad of ['yes', 'nginx', '-1', '1.5', '999', '10.0.0.0/33', '::1/129', '10.0.0.0/abc', '10.0.0.0/8,,', '300.1.1.1', '10.0.0.0/8;1']) {
      expect(() => parseTrustProxy(bad), bad).toThrow(/TRUST_PROXY/);
      expect(() => loadConfig({ ...baseEnv, TRUST_PROXY: bad }), bad).toThrow(/TRUST_PROXY/);
    }
  });
  it('a hop count is rejected at startup with an explanation (Fastify 5 treats numbers fail-closed: all clients would share one limit counter)', () => {
    for (const n of ['0', '1', '2', '10', '11']) {
      expect(() => parseTrustProxy(n), n).toThrow(/hop count.*not supported/);
      expect(() => loadConfig({ ...baseEnv, TRUST_PROXY: n }), n).toThrow(/TRUST_PROXY/);
    }
  });
  it('without a trusted proxy 15 logins with different X-Forwarded-For hit the limit (429) – the header cannot bypass the rate limit', async () => {
    h = await createHarness({ env: { RATE_LIMIT_AUTH_MAX: '10', RATE_LIMIT_MAX: '1000' } }); // TRUST_PROXY nie ustawione = false
    expect(h.config.trustProxy).toBe(false);
    const codes: number[] = [];
    for (let i = 0; i < 15; i++) codes.push((await login(h, `203.0.113.${i + 1}`)).status);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429, 429, 429, 429]);
  });
  it('with TRUST_PROXY=true the old behaviour is explicit: each XFF is a separate client (documented as unsafe)', async () => {
    h = await createHarness({ env: { RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_MAX: '1000', TRUST_PROXY: 'true' } });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await login(h, `203.0.113.${i + 1}`)).status);
    expect(codes.filter((c) => c === 429)).toHaveLength(0);
  });
  it('with a trusted proxy (CIDR containing the socket peer) the real client IP from X-Forwarded-For is limited, other clients are not', async () => {
    h = await createHarness({ env: { RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_MAX: '1000', TRUST_PROXY: '127.0.0.1/32' } }); // inject() łączy się z 127.0.0.1
    const a: number[] = [];
    for (let i = 0; i < 5; i++) a.push((await login(h, '198.51.100.7')).status);
    expect(a).toEqual([401, 401, 401, 429, 429]);
    expect((await login(h, '198.51.100.8')).status).toBe(401); // inny klient za proxy ma własny licznik
  });
  it('with a CIDR that does NOT contain the peer, X-Forwarded-For is ignored (spoofing from an untrusted peer)', async () => {
    h = await createHarness({ env: { RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_MAX: '1000', TRUST_PROXY: '10.99.0.0/16' } });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await login(h, `203.0.113.${i + 1}`)).status);
    expect(codes.slice(3)).toEqual([429, 429, 429]);
  });
  it('trusted proxy network (like the staging /22 for the `back` network): the client address is taken from X-Forwarded-For – spoofed leading entries do not help, a different real client has its own counter', async () => {
    h = await createHarness({ env: { RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_MAX: '1000', TRUST_PROXY: '127.0.0.0/22' } }); // inject() łączy się z 127.0.0.1 (peer w zaufanej podsieci)
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await login(h, `203.0.113.${i + 1}, 198.51.100.9`)).status); // fałszywy początek, stały prawy wpis = prawdziwy klient
    expect(codes).toEqual([401, 401, 401, 429, 429]);
    // dowód, że XFF jest honorowany, a nie że wszyscy dzielą jeden licznik (jak przy peerze = adres proxy): inny klient ma świeży limit
    expect((await login(h, '198.51.100.10')).status).toBe(401);
    expect((await login(h, '203.0.113.99, 198.51.100.11')).status).toBe(401);
  });
});

describe('TRUST_PROXY: domyślne wartości i dokumentacja (QA v4 M1)', () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  it('docker-compose.yml: domyślna wartość to lista CIDR (nie liczba skoków) i przechodzi walidację; dokumenty nie zalecają TRUST_PROXY=1', () => {
    const m = /TRUST_PROXY: \$\{TRUST_PROXY:-([^}]+)\}/.exec(read('docker-compose.yml'));
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/\//);
    expect(typeof parseTrustProxy(m![1])).toBe('object');
    for (const f of ['.env.example', 'docs/DEPLOY.md', 'README.md']) {
      expect(read(f), f).toContain('TRUST_PROXY');
      expect(read(f), f).not.toMatch(/TRUST_PROXY=1\b|TRUST_PROXY:-1\b|jeden skok|liczba skoków 1|TRUST_PROXY\s*=\s*[1-9]\b/i);
    }
    expect(read('src/api/app.ts')).not.toMatch(/trustProxy:\s*true/);
  });
});
