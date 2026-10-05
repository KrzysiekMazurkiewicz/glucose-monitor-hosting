import type { AppConfig } from '../config.js';
import { isValidHostSuffix } from '../domain/subdomain.js';
import { instanceHost } from './instance-spec.js';

const HOST = /^(?=.{3,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function isHostName(host: string): boolean {
  return HOST.test(host);
}

/** Adres pokazywany klientowi: zapisany `canonical_host`, a gdy go nie ma – host z aktualnego `BASE_DOMAIN`. */
export function publicInstanceUrl(
  cfg: Pick<AppConfig, 'baseDomain'> & Partial<Pick<AppConfig, 'instanceHostSuffix'>>,
  row: { subdomain: string; canonical_host?: string | null },
): string {
  const stored = row.canonical_host?.trim().toLowerCase();
  const host = stored && isHostName(stored) ? stored : instanceHost(cfg, row.subdomain);
  return `https://${host}`;
}

/** `legacyHost` / `legacyUntil` w GET instancji. Po terminie albo bez pary: oba null (stary host już nie jest ogłaszany). */
export function legacyView(
  row: { legacy_host?: string | null; legacy_until?: Date | string | null },
  now: Date,
): { legacyHost: string | null; legacyUntil: string | null } {
  const host = row.legacy_host?.trim().toLowerCase();
  if (!host || !isHostName(host) || row.legacy_until == null) return { legacyHost: null, legacyUntil: null };
  const until = row.legacy_until instanceof Date ? row.legacy_until : new Date(row.legacy_until);
  if (!Number.isFinite(until.getTime()) || until.getTime() <= now.getTime()) return { legacyHost: null, legacyUntil: null };
  return { legacyHost: host, legacyUntil: until.toISOString() };
}

/**
 * Etykieta hosta należy do tej subdomeny: dokładnie `<sub>` albo `<sub>` + sufiks.
 * Sufiks musi być poprawny (`-gh`, bez `--`). Gdy podano niepuste `allowedSuffixes`,
 * liczy się tylko któryś z nich, nie dowolny sufiks. Host musi być nazwą DNS (bez kropki na końcu i bez ścieżki).
 */
export function legacyLabelMatches(subdomain: string, host: string, allowedSuffixes?: readonly string[]): boolean {
  const sub = subdomain.trim().toLowerCase();
  const h = host.trim().toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(sub)) return false;
  if (!isHostName(h)) return false;
  const label = h.split('.')[0] ?? '';
  if (label === sub) return true;
  if (!label.startsWith(`${sub}-`)) return false;
  const suffix = label.slice(sub.length);
  if (!isValidHostSuffix(suffix)) return false;
  const configured = (allowedSuffixes ?? []).map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0);
  if (configured.length === 0) return true;
  return configured.includes(suffix);
}

/** Host jest tą domeną albo jej subdomeną (`anna.glucarehub.com` przy `glucarehub.com`). Pusta domena nie pasuje do niczego. */
export function hostOnDomain(host: string, domain: string): boolean {
  const d = domain.trim().toLowerCase();
  const h = host.trim().toLowerCase();
  return d !== '' && (h === d || h.endsWith(`.${d}`));
}
