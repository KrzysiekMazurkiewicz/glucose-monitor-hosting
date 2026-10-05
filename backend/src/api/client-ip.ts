import { BlockList, isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { ClientIpHeaderConfig } from '../config.js';

/** `::ffff:10.0.0.1` (IPv4 peer on a dual-stack socket) → `10.0.0.1`, so IPv4 entries of the list match it. */
function unmapped(addr: string): string {
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(addr);
  return m ? m[1]! : addr;
}

/** Matcher for the CLIENT_IP_HEADER_FROM list (IP or CIDR entries, already validated by parseClientIpHeader). */
export function peerMatcher(from: string[]): (addr: string | undefined) => boolean {
  const list = new BlockList();
  for (const item of from) {
    const [ip, bits] = item.split('/') as [string, string | undefined];
    const type = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
    if (bits === undefined) list.addAddress(ip, type);
    else list.addSubnet(ip, Number(bits), type);
  }
  return (addr) => {
    if (!addr) return false;
    const a = unmapped(addr);
    const v = isIP(a);
    return v !== 0 && list.check(a, v === 6 ? 'ipv6' : 'ipv4');
  };
}

/**
 * Client address carried by the edge header, or undefined when it must not be used: the direct peer (socket address) is not one of the trusted
 * edge proxies, or the header is missing, repeated, or not exactly one IP address. Undefined keeps Fastify's own `req.ip` (TRUST_PROXY + X-Forwarded-For).
 */
export function clientIpFromHeader(value: string | string[] | undefined, peer: string | undefined, trusted: (addr: string | undefined) => boolean): string | undefined {
  if (typeof value !== 'string' || !trusted(peer)) return undefined;
  const ip = value.trim();
  return isIP(ip) ? unmapped(ip) : undefined;
}

/**
 * CLIENT_IP_HEADER (e.g. `cf-connecting-ip`): Cloudflare → Traefik → API. Traefik appends the Cloudflare edge address to X-Forwarded-For and cannot
 * copy CF-Connecting-IP there without a plugin, so the API takes the header itself – only from CLIENT_IP_HEADER_FROM (the fixed address of the edge Traefik); the edge
 * lets nothing but Cloudflare in (ipAllowList), and Cloudflare overwrites the header with the address of the connecting client.
 * Runs before the rate limiter (its hooks are route-level, registered later), so `req.ip` – rate-limit keys and the access log – is the client.
 * Not configured (default): no hook at all.
 */
export function registerClientIpHeader(app: FastifyInstance, cfg: ClientIpHeaderConfig | null): void {
  if (!cfg) return;
  const trusted = peerMatcher(cfg.from);
  app.addHook('onRequest', (req, _reply, done) => {
    const ip = clientIpFromHeader(req.headers[cfg.header], req.raw.socket?.remoteAddress, trusted);
    // own property over Fastify's `ip` getter (computed from X-Forwarded-For on every read)
    if (ip) Object.defineProperty(req, 'ip', { value: ip, enumerable: true, configurable: true });
    done();
  });
}
