import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/harness.js';
import { loadConfig, parseClientIpHeader } from '../../src/config.js';
import { clientIpFromHeader, peerMatcher } from '../../src/api/client-ip.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';

/*
 * CLIENT_IP_HEADER / CLIENT_IP_HEADER_FROM (Traefik-only edge, deploy/TRAEFIK-ONLY-QNAP.md): Cloudflare → Traefik → API.
 * Traefik (fixed address 10.213.66.2 in the edge network, as in docker-compose.traefik-only.yml) keeps Cloudflare's X-Forwarded-For and appends
 * the Cloudflare edge address, so without the header every client of one Cloudflare edge would share a rate-limit counter. The header is taken
 * only from that one address (/32): not from nginx, the LAN, or the network's gateway .1 (the host and containers with network_mode: host).
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
const EDGE = '10.213.66.0/24';
const TRAEFIK = '10.213.66.2';
const GATEWAY = '10.213.66.1'; // Docker gateway of the edge network = the host itself
const CF_EDGE = '162.158.10.20'; // a Cloudflare address as Traefik appends it to X-Forwarded-For
const edgeEnv = { RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_MAX: '1000', TRUST_PROXY: `172.29.28.0/22,${TRAEFIK}/32`, CLIENT_IP_HEADER: 'cf-connecting-ip', CLIENT_IP_HEADER_FROM: `${TRAEFIK}/32` };

const memStream = () => {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _e, cb) { lines.push(...String(chunk).split('\n').filter(Boolean)); cb(); } });
  return { stream, records: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
};

async function login(hh: Harness, remoteAddress: string, headers: Record<string, string> = {}): Promise<number> {
  const res = await hh.app.inject({
    method: 'POST', url: '/v1/auth/login', remoteAddress,
    headers: { 'content-type': 'application/json', ...headers },
    payload: JSON.stringify({ email: 'nobody@example.test', password: 'whatever12345' }),
  });
  return res.statusCode;
}

describe('CLIENT_IP_HEADER: configuration', () => {
  it('both empty (default) = off; both set = header name (lowercase) + list; loadConfig carries it', () => {
    expect(parseClientIpHeader(undefined, undefined)).toBeNull();
    expect(parseClientIpHeader(' ', '')).toBeNull();
    expect(parseClientIpHeader(' CF-Connecting-IP ', '10.213.66.0/24, fd00:ed6e::/64 ,10.0.0.9')).toEqual({ header: 'cf-connecting-ip', from: ['10.213.66.0/24', 'fd00:ed6e::/64', '10.0.0.9'] });
    expect(loadConfig(baseEnv).clientIpHeader).toBeNull();
    expect(loadConfig({ ...baseEnv, CLIENT_IP_HEADER: 'cf-connecting-ip', CLIENT_IP_HEADER_FROM: EDGE }).clientIpHeader).toEqual({ header: 'cf-connecting-ip', from: [EDGE] });
  });
  it('half a configuration, a bad header name, X-Forwarded-For or a bad list stop the start', () => {
    expect(() => parseClientIpHeader('cf-connecting-ip', '')).toThrow(/must be set together/);
    expect(() => parseClientIpHeader('', EDGE)).toThrow(/must be set together/);
    expect(() => loadConfig({ ...baseEnv, CLIENT_IP_HEADER: 'cf-connecting-ip' })).toThrow(/CLIENT_IP_HEADER and CLIENT_IP_HEADER_FROM/);
    for (const bad of ['cf connecting ip', 'cf_connecting_ip', '-cf', 'x'.repeat(65), 'cf:ip']) expect(() => parseClientIpHeader(bad, EDGE), bad).toThrow(/CLIENT_IP_HEADER must be an HTTP header name/);
    expect(() => parseClientIpHeader('X-Forwarded-For', EDGE)).toThrow(/TRUST_PROXY/);
    for (const bad of ['true', 'false', '1', '10.0.0.0/33', '::1/129', '10.0.0.0/8,,', 'edge', '300.1.1.1']) expect(() => parseClientIpHeader('cf-connecting-ip', bad), bad).toThrow(/CLIENT_IP_HEADER_FROM must be/);
  });
});

describe('CLIENT_IP_HEADER: who may set the client address', () => {
  const trusted = peerMatcher([EDGE, 'fd00:ed6e::/64', '192.0.2.1']);
  it('peer matcher: IPv4 subnet, IPv4 on a dual-stack socket (::ffff:), IPv6 subnet, single address; nothing else', () => {
    expect(trusted(TRAEFIK)).toBe(true);
    expect(trusted(`::ffff:${TRAEFIK}`)).toBe(true);
    expect(trusted('fd00:ed6e::5')).toBe(true);
    expect(trusted('192.0.2.1')).toBe(true);
    for (const other of ['192.0.2.2', '10.213.67.1', '172.29.28.5', '::1', '127.0.0.1', 'fd00:ed6f::1', '', undefined]) expect(trusted(other), String(other)).toBe(false);
  });
  it('exactly one valid address from a trusted peer; a list, garbage, a repeated header or an untrusted peer give nothing', () => {
    expect(clientIpFromHeader('198.51.100.7', TRAEFIK, trusted)).toBe('198.51.100.7');
    expect(clientIpFromHeader(' 2001:db8::7 ', TRAEFIK, trusted)).toBe('2001:db8::7');
    expect(clientIpFromHeader('::ffff:198.51.100.7', TRAEFIK, trusted)).toBe('198.51.100.7');
    for (const v of ['198.51.100.7, 203.0.113.1', 'unknown', '', '198.51.100.7:443', ['198.51.100.7', '203.0.113.1'], undefined]) {
      expect(clientIpFromHeader(v as string | string[] | undefined, TRAEFIK, trusted), String(v)).toBeUndefined();
    }
    expect(clientIpFromHeader('198.51.100.7', '172.29.28.5', trusted)).toBeUndefined(); // nginx `web` (network back) or anyone else
    expect(clientIpFromHeader('198.51.100.7', undefined, trusted)).toBeUndefined();
  });
});

describe('CLIENT_IP_HEADER in the API: rate limit and access log', () => {
  it('default (not configured): the header changes nothing – 15 logins with different CF-Connecting-IP from one peer hit the limit', async () => {
    h = await createHarness({ env: { RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_MAX: '1000', TRUST_PROXY: EDGE } });
    expect(h.config.clientIpHeader).toBeNull();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push(await login(h, TRAEFIK, { 'cf-connecting-ip': `198.51.100.${i + 1}` }));
    expect(codes).toEqual([401, 401, 401, 429, 429, 429]);
  });

  it('from the edge network: the client from the header is limited, not the Cloudflare edge; spoofed X-Forwarded-For entries do not matter', async () => {
    h = await createHarness({ env: edgeEnv });
    const a: number[] = [];
    for (let i = 0; i < 5; i++) a.push(await login(h, TRAEFIK, { 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': `203.0.113.${i + 1}, 198.51.100.7, ${CF_EDGE}` }));
    expect(a).toEqual([401, 401, 401, 429, 429]);
    // another client behind the same Cloudflare edge (same X-Forwarded-For tail) has its own counter
    expect(await login(h, TRAEFIK, { 'cf-connecting-ip': '198.51.100.8', 'x-forwarded-for': `198.51.100.8, ${CF_EDGE}` })).toBe(401);
    // IPv4 peer seen on a dual-stack socket
    expect(await login(h, `::ffff:${TRAEFIK}`, { 'cf-connecting-ip': '198.51.100.9' })).toBe(401);
  });

  it('from the gateway of the edge network (the host, containers with network_mode: host): the header is ignored', async () => {
    h = await createHarness({ env: edgeEnv });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push(await login(h, GATEWAY, { 'cf-connecting-ip': `198.51.100.${i + 1}` }));
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });

  it('from outside the edge network (nginx `web`, LAN): the header is ignored, a different value per request does not bypass the limit', async () => {
    h = await createHarness({ env: edgeEnv });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push(await login(h, '192.168.68.50', { 'cf-connecting-ip': `198.51.100.${i + 1}` }));
    expect(codes).toEqual([401, 401, 401, 429, 429, 429]);
    // nginx in the trusted `back` network: X-Forwarded-For (overwritten by nginx) decides, as before; its CF-Connecting-IP does not
    const viaNginx: number[] = [];
    for (let i = 0; i < 5; i++) viaNginx.push(await login(h, '172.29.28.9', { 'x-forwarded-for': '198.51.100.70', 'cf-connecting-ip': `198.51.100.${100 + i}` }));
    expect(viaNginx).toEqual([401, 401, 401, 429, 429]);
  });

  it('from the edge network with an unusable header: falls back to TRUST_PROXY + X-Forwarded-For (the Cloudflare edge, never a spoofed entry)', async () => {
    h = await createHarness({ env: edgeEnv });
    const codes: number[] = [];
    for (const v of ['198.51.100.7, 203.0.113.9', 'unknown', '', 'x']) codes.push(await login(h, TRAEFIK, { 'cf-connecting-ip': v, 'x-forwarded-for': `203.0.113.${codes.length + 1}, ${CF_EDGE}` }));
    codes.push(await login(h, TRAEFIK, { 'x-forwarded-for': `203.0.113.77, ${CF_EDGE}` })); // header missing
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });

  it('access log: `ip` is the client from the header (edge network) and the socket peer otherwise', async () => {
    const m = memStream();
    h = await createHarness({ env: { ...edgeEnv, LOG_LEVEL: 'info' }, logStream: m.stream });
    await login(h, TRAEFIK, { 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': `203.0.113.1, ${CF_EDGE}` });
    await login(h, '192.168.68.50', { 'cf-connecting-ip': '198.51.100.8' });
    const ips = m.records().filter((r) => r.msg === 'request completed' && r.path === '/v1/auth/login').map((r) => r.ip);
    expect(ips).toEqual(['198.51.100.7', '192.168.68.50']);
  });
});
