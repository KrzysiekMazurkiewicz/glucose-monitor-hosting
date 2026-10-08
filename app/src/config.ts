/**
 * Central configuration. The product name and the customer-instance domain are changed HERE ONLY
 * (or through VITE_BRAND / VITE_DOMAIN) – they mirror prototype/assets/config.js.
 * Customer instances live at https://<subdomain><VITE_INSTANCE_HOST_SUFFIX>.<instance base domain> (see instanceHost()).
 * VITE_INSTANCE_BASE_DOMAIN = the domain of the instances (falls back to VITE_DOMAIN); VITE_INSTANCE_HOST_SUFFIX (default empty, e.g. `-gh`) is glued
 * to the customer's name in the same DNS label: `abc` + `-gh` → `abc-gh.example.test` (backend: INSTANCE_HOST_SUFFIX + BASE_DOMAIN).
 * Public contact mailboxes use CONTACT_DOMAIN below, not VITE_DOMAIN. Change that one constant to move every inbox.
 */
import { SHIPPED_LANGUAGES, isLanguageCode, localeTagOf, type LangCode } from '@/i18n/languages';
import { PRODUCTION_DOMAIN, resolveDomain, resolveIndexable, resolveSiteUrl } from '@/lib/domain';

/** the languages the app ships a catalog for: defined by the language registry (src/i18n/languages.ts), kept under this name for its importers */
export type { LangCode };

/** API origin baked into `vite build` (mode production) when the variable is unset. The domain lives in lib/domain.ts (shared with the sitemap plugin). */
export const PRODUCTION_API_ORIGIN = 'https://api.glucarehub.com';
export { PRODUCTION_DOMAIN, resolveDomain, resolveIndexable, resolveSiteUrl };

/**
 * LAUNCHED flag (P1): until launch the storefront says the prices are test prices. VITE_LAUNCHED=true removes that note.
 * Anything else (unset, false, 0) keeps it – a forgotten variable can only make the page more cautious, never less.
 */
export function resolveLaunched(env: { VITE_LAUNCHED?: string | undefined; MODE?: string | undefined }): boolean {
  const v = env.VITE_LAUNCHED?.trim().toLowerCase();
  return v === 'true' || v === '1';
}

/** Empty string stays empty (same origin). Only an unset variable on a production build points at the public API. */
export function resolveApiBaseUrl(env: { VITE_API_BASE_URL?: string | undefined; MODE?: string | undefined }): string {
  const raw = env.VITE_API_BASE_URL ?? (env.MODE === 'production' ? PRODUCTION_API_ORIGIN : '');
  return raw.replace(/\/+$/, '');
}

const domain = resolveDomain(import.meta.env);

/**
 * Domain of the addresses people write to. One value: every entry in CONTACT_EMAILS is built from it.
 * Not the instance / staging domain (VITE_DOMAIN, VITE_INSTANCE_BASE_DOMAIN).
 */
export const CONTACT_DOMAIN = 'glucarehub.com';

/** Public inboxes. No noreply@ — that technical sender is not shown in the UI. */
export const CONTACT_EMAILS = {
  support: `support@${CONTACT_DOMAIN}`,
  hello: `hello@${CONTACT_DOMAIN}`,
  billing: `billing@${CONTACT_DOMAIN}`,
  privacy: `privacy@${CONTACT_DOMAIN}`,
  security: `security@${CONTACT_DOMAIN}`,
} as const;

export type ContactMailboxId = keyof typeof CONTACT_EMAILS;

/** a DNS label is at most 63 characters – the customer's name and the suffix share one label */
export const DNS_LABEL_MAX = 63;

/** `-gh` (or `gh`-like) suffix glued to the name; only a-z0-9- are kept, anything else (a dot, spaces, an upper case) is dropped so a typo cannot break every address */
export function normalizeHostSuffix(raw: string | undefined): string {
  return (raw ?? '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
}

/** domain of the customer instances; leading/trailing dots and spaces are tolerated */
export function normalizeBaseDomain(raw: string | undefined, fallback: string): string {
  const v = (raw ?? '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  return v === '' ? fallback : v;
}

const instanceBaseDomain = normalizeBaseDomain(import.meta.env.VITE_INSTANCE_BASE_DOMAIN, domain);
const instanceHostSuffix = normalizeHostSuffix(import.meta.env.VITE_INSTANCE_HOST_SUFFIX);

function intEnv(value: string | undefined, fallback: number): number {
  const n = value === undefined ? NaN : Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * "Working name" notice bar. Build-time switch VITE_BRAND_DRAFT=true|false; when it is not set the bar is shown only for the dev server and the mock/demo
 * build (VITE_API_MODE=mock) – a build against the real API (staging / production, VITE_API_MODE=http) never shows it.
 */
export function resolveBrandIsDraft(env: { VITE_BRAND_DRAFT?: string | undefined; VITE_API_MODE?: string | undefined; DEV?: boolean | undefined }): boolean {
  const v = env.VITE_BRAND_DRAFT?.trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return env.DEV === true || (env.VITE_API_MODE ?? 'mock') !== 'http';
}

/**
 * The e-mail template preview (/emails and the links that lead to it). Build-time switch
 * VITE_SHOW_EMAIL_TEMPLATES=true|false. Unset = open to every visitor on the dev server and in mock/demo builds;
 * a build against the real API (VITE_API_MODE=http, not DEV) is admins only. The route still checks the runtime API mode.
 */
export function resolveEmailTemplatesPublic(env: { VITE_SHOW_EMAIL_TEMPLATES?: string | undefined; VITE_API_MODE?: string | undefined; DEV?: boolean | undefined }): boolean {
  const v = env.VITE_SHOW_EMAIL_TEMPLATES?.trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return env.DEV === true || (env.VITE_API_MODE ?? 'mock') !== 'http';
}

/** `true` / `false` when VITE_SHOW_EMAIL_TEMPLATES forces the preview open or shut; `null` = no override */
export function emailTemplatesOverride(env: { VITE_SHOW_EMAIL_TEMPLATES?: string | undefined }): boolean | null {
  const v = env.VITE_SHOW_EMAIL_TEMPLATES?.trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return null;
}

/** Who runs the service in the eyes of the law (Art. 13(1)(a) GDPR). Every field is free text; an empty one is not shown. */
export interface LegalController {
  name: string;
  address: string;
  /** tax and company numbers as the owner wants them printed (NIP / REGON / KRS …) */
  registerIds: string;
  email: string;
}

/**
 * The controller of the personal data, shown in section 1 of the privacy policy (features/legal/PrivacyDetails.tsx), next to the version of the
 * document (`config.termsVersion` below). THE OWNER FILLS THIS IN: nobody guesses a company name, an address or a tax number, so the values stay empty
 * until the owner enters them here (the lawyer confirms the form). While all four are empty the policy keeps its general sentence (`privacy_p1`).
 * The version of the document is bumped together with the publication of the version the lawyer approved, not here.
 */
export const LEGAL_CONTROLLER: LegalController = {
  name: '',
  address: '',
  registerIds: '',
  email: '',
};

export const config = {
  /** the e-mail template preview is open to every visitor at build time (see resolveEmailTemplatesPublic) */
  emailTemplatesPublic: resolveEmailTemplatesPublic(import.meta.env),
  brand: import.meta.env.VITE_BRAND ?? 'GlucareHub',
  /** shows the "working name" notice bar (see resolveBrandIsDraft) */
  brandIsDraft: resolveBrandIsDraft(import.meta.env),
  domain,
  /** domain of the customer instances (VITE_INSTANCE_BASE_DOMAIN, default = domain) */
  instanceBaseDomain,
  /** appended to the name inside the DNS label (VITE_INSTANCE_HOST_SUFFIX, default '') */
  instanceHostSuffix,
  /** Public support inbox. Alias of CONTACT_EMAILS.support (not help@VITE_DOMAIN). */
  supportEmail: CONTACT_EMAILS.support,
  contactEmails: CONTACT_EMAILS,
  statusHost: 'status',
  /** version of the terms and of the privacy policy accepted at the order; stays a draft until the lawyer approves (the controller data: LEGAL_CONTROLLER above) */
  termsVersion: '2026-09-draft-1',
  trialDays: 14,
  apiMode: (import.meta.env.VITE_API_MODE ?? 'mock') as 'mock' | 'http',
  /** public origin for canonical / hreflang / sitemap links (see resolveSiteUrl) */
  siteUrl: resolveSiteUrl(import.meta.env),
  /** false unless VITE_SITE_INDEXABLE=true: the build stays out of search engines (robots.txt Disallow: /, noindex; see resolveIndexable) */
  indexable: resolveIndexable(import.meta.env),
  /** false until launch: the storefront labels prices as test prices (see resolveLaunched) */
  launched: resolveLaunched(import.meta.env),
  /** origin of the backend ('' = same origin); every path in the http adapter starts with /v1 (see src/api/http.ts) */
  apiBaseUrl: resolveApiBaseUrl(import.meta.env),
  /**
   * Session = httpOnly cookie `gh_session` (set by the backend, invisible to JS) + CSRF double submit: the backend sets the JS-readable cookie `gh_csrf`
   * (GET /v1/auth/csrf) and wants its value back in `X-CSRF-Token` on every POST/PUT/PATCH/DELETE (openapi, CONTRACT-DIFF §6.6). The front stores no token.
   */
  csrfCookie: import.meta.env.VITE_CSRF_COOKIE ?? 'gh_csrf',
  csrfHeader: import.meta.env.VITE_CSRF_HEADER ?? 'X-CSRF-Token',
  pollMs: intEnv(import.meta.env.VITE_POLL_MS, 1200),
  /** after the Stripe success URL: exponential backoff starting at pollMs (x2, capped at 8 x pollMs) until this timeout */
  confirmTimeoutMs: intEnv(import.meta.env.VITE_CONFIRM_TIMEOUT_MS, 60_000),
} as const;

/** the languages the app ships a catalog for, in registry order: the registry's, not a list of its own (kept under this name for its importers) */
export const ACTIVE_LANGS: readonly LangCode[] = SHIPPED_LANGUAGES;

/** the default locale tag of a language (`pl-PL`): the registry's `${code}-${regions[0]}`; English (GB) for anything the registry does not know */
export function localeOf(lang: string): string {
  return isLanguageCode(lang) ? localeTagOf(lang) : 'en-GB';
}

/**
 * Host of an instance for a PREVIEW (before it exists): `<sub><suffix>.<base domain>`. Once the API has answered (`instance.url`, `instanceUrl`
 * of the checkout response) the address from the API is what is shown and linked – never this function.
 */
export function instanceHost(subdomain: string, o: { suffix?: string; baseDomain?: string } = {}): string {
  return `${subdomain}${o.suffix ?? config.instanceHostSuffix}.${o.baseDomain ?? config.instanceBaseDomain}`;
}

export function instanceUrl(subdomain: string): string {
  return `https://${instanceHost(subdomain)}`;
}

/**
 * Address shown in the landing-page illustration only: the target instance scheme `<name>.ns.<domain>` of the regions model (P14 / P5),
 * never a real customer address. Real instances keep `instanceHost()` until that migration lands.
 */
export const DEMO_INSTANCE_LABEL = 'ns';

export function demoInstanceHost(name: string): string {
  return `${name.toLowerCase()}.${DEMO_INSTANCE_LABEL}.${config.domain}`;
}
