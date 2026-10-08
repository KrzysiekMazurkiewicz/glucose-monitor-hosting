import type { SubdomainReason } from '@/api/types';
import { DNS_LABEL_MAX, config } from '@/config';

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const SUBDOMAIN_MIN = 3;
/** backend limit of the customer's name (backend/src/domain/subdomain.ts) */
export const SUBDOMAIN_MAX = 40;

/** longest name that still gives a valid DNS label: name + host suffix ≤ 63 characters (and never more than the backend's 40) */
export function subdomainMax(suffix: string = config.instanceHostSuffix): number {
  return Math.max(SUBDOMAIN_MIN, Math.min(SUBDOMAIN_MAX, DNS_LABEL_MAX - suffix.length));
}

export function emailOk(e: string): boolean {
  return EMAIL_RE.test(e.trim());
}

/** backend rules (openapi /subdomain/{name}/available): a-z0-9-, 3–40 chars (less with a long host suffix), no hyphen at the edges, no `--` */
export function subdomainValid(v: string, suffix?: string): boolean {
  return subdomainProblem(v, suffix) === null;
}

/** same order of checks as the backend: length, characters, edges (`reserved` / `taken` come from the server) */
export function subdomainProblem(raw: string, suffix?: string): Extract<SubdomainReason, 'too_short' | 'too_long' | 'invalid_chars' | 'invalid_edges'> | null {
  const v = raw.trim().toLowerCase();
  if (v.length < SUBDOMAIN_MIN) return 'too_short';
  if (v.length > subdomainMax(suffix)) return 'too_long';
  if (!/^[a-z0-9-]+$/.test(v)) return 'invalid_chars';
  if (v.startsWith('-') || v.endsWith('-') || v.includes('--')) return 'invalid_edges';
  return null;
}

/** 0 = empty … 4 = strong */
export function passwordStrength(s: string): 0 | 1 | 2 | 3 | 4 {
  if (!s) return 0;
  let score = 0;
  if (s.length >= 12) score++;
  if (s.length >= 16) score++;
  if (/[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) score++;
  if (/[^A-Za-z0-9]/.test(s) || s.length >= 22) score++;
  return Math.max(1, Math.min(4, score)) as 1 | 2 | 3 | 4;
}

/** a new account password (sign-up, „Set a new password”, the Password screen): at least 12 characters and not the weakest strength */
export function newPasswordOk(s: string): boolean {
  return s.length >= 12 && passwordStrength(s) >= 2;
}

const SECRET_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function generateSecret(length = 20): string {
  const a = new Uint32Array(length);
  crypto.getRandomValues(a);
  let out = '';
  for (const n of a) out += SECRET_CHARS.charAt(n % SECRET_CHARS.length);
  return out;
}

/** small non-cryptographic fingerprint (used only to detect "same request" – never for secrets at rest) */
export function fingerprint(value: unknown): string {
  const s = JSON.stringify(value);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
