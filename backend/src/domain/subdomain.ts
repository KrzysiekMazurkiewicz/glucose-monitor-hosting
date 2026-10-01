export const RESERVED_SUBDOMAINS = new Set([
  'www','api','app','admin','adm','status','mail','smtp','imap','pop','ftp','ns','ns1','ns2','dns','mx','cdn','static','assets',
  'docs','help','support','billing','pay','payments','dashboard','login','auth','account','accounts','blog','stats','db','mongo',
  'redis','postgres','traefik','proxy','git','ci','dev','staging','test','demo','beta','root','system','nightscout','glucohost',
  'webhook','webhooks','orchestrator','internal','monitor','metrics','grafana','security','abuse','postmaster','hostmaster','noreply',
]);

export const SUBDOMAIN_MIN = 3;
export const SUBDOMAIN_MAX = 40; // poniżej limitu DNS (63) – zostaje miejsce na prefiksy techniczne

export type SubdomainProblem = 'too_short' | 'too_long' | 'invalid_chars' | 'invalid_edges' | 'reserved';

/** `extraReserved`: dodatkowe nazwy zarezerwowane z configu (RESERVED_SUBDOMAINS_EXTRA), małymi literami. */
export function validateSubdomain(raw: string, extraReserved: readonly string[] = []): { ok: true; name: string } | { ok: false; reason: SubdomainProblem } {
  const name = raw.trim().toLowerCase();
  if (name.length < SUBDOMAIN_MIN) return { ok: false, reason: 'too_short' };
  if (name.length > SUBDOMAIN_MAX) return { ok: false, reason: 'too_long' };
  if (!/^[a-z0-9-]+$/.test(name)) return { ok: false, reason: 'invalid_chars' }; // bez IDN/unicode/kropek
  if (name.startsWith('-') || name.endsWith('-') || name.includes('--')) return { ok: false, reason: 'invalid_edges' };
  if (RESERVED_SUBDOMAINS.has(name) || extraReserved.includes(name) || name.startsWith('xn--')) return { ok: false, reason: 'reserved' };
  return { ok: true, name };
}
