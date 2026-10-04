export const RESERVED_SUBDOMAINS = new Set([
  'www','api','app','admin','adm','status','mail','smtp','imap','pop','ftp','ns','ns1','ns2','dns','mx','cdn','static','assets',
  'docs','help','support','billing','pay','payments','dashboard','login','auth','account','accounts','blog','stats','db','mongo',
  'redis','postgres','traefik','proxy','git','ci','dev','staging','test','demo','beta','root','system','nightscout','glucohost','glucarehub',
  'webhook','webhooks','orchestrator','internal','monitor','metrics','grafana','security','abuse','postmaster','hostmaster','noreply',
  'send','hello','privacy','autodiscover','webmail','email','mta-sts','panel',
]);

export const SUBDOMAIN_MIN = 3;
export const SUBDOMAIN_MAX = 40; // poniżej limitu DNS (63) – zostaje miejsce na prefiksy techniczne

/** Limit jednej etykiety DNS (RFC 1035). Etykieta hosta instancji = `<subdomena><INSTANCE_HOST_SUFFIX>`. */
export const DNS_LABEL_MAX = 63;
export const HOST_SUFFIX_MAX = 16; // razem z wiodącym '-'; SUBDOMAIN_MAX (40) + 16 = 56 <= 63
/** Sufiks etykiety hosta: pusty albo '-' + [a-z0-9-], bez kropki, bez '-' na końcu i bez '--' (pozycje 3–4 etykiety z '--' są zarezerwowane w DNS/IDN). */
export const HOST_SUFFIX_RE = /^-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isValidHostSuffix = (s: string): boolean => s === '' || (s.length <= HOST_SUFFIX_MAX && HOST_SUFFIX_RE.test(s));
/** Etykieta DNS instancji: `<sub><suffix>`. Pusty sufiks = sama subdomena. */
export const instanceLabel = (subdomain: string, hostSuffix = ''): string => `${subdomain}${hostSuffix}`;

export type SubdomainProblem = 'too_short' | 'too_long' | 'invalid_chars' | 'invalid_edges' | 'reserved';

/** `extraReserved`: dodatkowe nazwy zarezerwowane z configu (RESERVED_SUBDOMAINS_EXTRA), małymi literami. `hostSuffix`: INSTANCE_HOST_SUFFIX (etykieta `<sub><suffix>` musi się mieścić w 63 znakach). */
export function validateSubdomain(raw: string, extraReserved: readonly string[] = [], hostSuffix = ''): { ok: true; name: string } | { ok: false; reason: SubdomainProblem } {
  const name = raw.trim().toLowerCase();
  if (name.length < SUBDOMAIN_MIN) return { ok: false, reason: 'too_short' };
  if (name.length > SUBDOMAIN_MAX || instanceLabel(name, hostSuffix).length > DNS_LABEL_MAX) return { ok: false, reason: 'too_long' };
  if (!/^[a-z0-9-]+$/.test(name)) return { ok: false, reason: 'invalid_chars' }; // bez IDN/unicode/kropek
  if (name.startsWith('-') || name.endsWith('-') || name.includes('--')) return { ok: false, reason: 'invalid_edges' };
  if (RESERVED_SUBDOMAINS.has(name) || extraReserved.includes(name) || extraReserved.includes(instanceLabel(name, hostSuffix)) || name.startsWith('xn--')) return { ok: false, reason: 'reserved' };
  return { ok: true, name };
}
