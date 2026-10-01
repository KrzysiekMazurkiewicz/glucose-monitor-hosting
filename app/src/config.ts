/**
 * Central configuration. The product name and the customer-instance domain are changed HERE ONLY
 * (or through VITE_BRAND / VITE_DOMAIN) – they mirror prototype/assets/config.js.
 * Customer instances live at https://<subdomain>.<domain>.
 */
export type LangCode = 'en' | 'pl' | 'de';
export type SoonLangCode = 'es' | 'fr' | 'nl';

export interface LangOption {
  code: LangCode | SoonLangCode;
  label: string;
  locale: string;
  soon?: boolean;
}

const domain = import.meta.env.VITE_DOMAIN ?? 'glucohost.example';

function intEnv(value: string | undefined, fallback: number): number {
  const n = value === undefined ? NaN : Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export const config = {
  brand: import.meta.env.VITE_BRAND ?? 'GlucoHost',
  /** shows the "working name" notice bar */
  brandIsDraft: true,
  domain,
  supportEmail: `help@${domain}`,
  statusHost: 'status',
  termsVersion: '2026-09-draft-1',
  trialDays: 14,
  apiMode: (import.meta.env.VITE_API_MODE ?? 'mock') as 'mock' | 'http',
  /** origin of the backend ('' = same origin); every path in the http adapter starts with /v1 (see src/api/http.ts) */
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, ''),
  /**
   * Session transport (OPEN question, see src/api/CONTRACT.md): 'cookie' = httpOnly cookie + credentials:'include' + CSRF header (default),
   * 'bearer' = `Authorization: Bearer <token>` from the login/signup response (what the backend implements today).
   */
  // default = bearer: the backend issues a JWT (no Set-Cookie, CORS without credentials / CSRF). `cookie` stays available until the open question in CONTRACT.md is decided
  authMode: (import.meta.env.VITE_AUTH_MODE === 'cookie' ? 'cookie' : 'bearer') as 'cookie' | 'bearer',
  csrfCookie: import.meta.env.VITE_CSRF_COOKIE ?? 'XSRF-TOKEN',
  csrfHeader: import.meta.env.VITE_CSRF_HEADER ?? 'X-CSRF-Token',
  pollMs: intEnv(import.meta.env.VITE_POLL_MS, 1200),
  /** after the Stripe success URL: exponential backoff starting at pollMs (x2, capped at 8 x pollMs) until this timeout */
  confirmTimeoutMs: intEnv(import.meta.env.VITE_CONFIRM_TIMEOUT_MS, 60_000),
  langs: [
    { code: 'en', label: 'English', locale: 'en-GB' },
    { code: 'pl', label: 'Polski', locale: 'pl-PL' },
    { code: 'de', label: 'Deutsch', locale: 'de-DE' },
    { code: 'es', label: 'Español', locale: 'es-ES', soon: true },
    { code: 'fr', label: 'Français', locale: 'fr-FR', soon: true },
    { code: 'nl', label: 'Nederlands', locale: 'nl-NL', soon: true },
  ] satisfies LangOption[],
} as const;

export const ACTIVE_LANGS: readonly LangCode[] = ['en', 'pl', 'de'];

export function localeOf(lang: string): string {
  return config.langs.find((l) => l.code === lang)?.locale ?? 'en-GB';
}

export function instanceHost(subdomain: string): string {
  return `${subdomain}.${config.domain}`;
}

export function instanceUrl(subdomain: string): string {
  return `https://${instanceHost(subdomain)}`;
}
