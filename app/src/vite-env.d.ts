/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_MODE?: 'mock' | 'http';
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_BRAND?: string;
  /** `true` shows the "working name" bar, `false` hides it; unset = only dev server and mock builds show it */
  readonly VITE_BRAND_DRAFT?: string;
  /** `true`/`false` forces the e-mail template preview (/emails) open to everybody / admins only; unset = open only in the dev server and mock builds */
  readonly VITE_SHOW_EMAIL_TEMPLATES?: string;
  readonly VITE_DOMAIN?: string;
  /** public origin for canonical / hreflang / sitemap links, no trailing slash; unset = https://<VITE_DOMAIN> on a production build */
  readonly VITE_SITE_URL?: string;
  /** `true` (or 1) lets search engines in (robots.txt allows the site, no noindex); unset = the build stays out of the index – set it for the public-domain build only */
  readonly VITE_SITE_INDEXABLE?: string;
  /** `true` (or 1) = launched: removes the "test prices" note on the storefront; unset = the note stays */
  readonly VITE_LAUNCHED?: string;
  /** domain of the customer instances; unset = VITE_DOMAIN */
  readonly VITE_INSTANCE_BASE_DOMAIN?: string;
  /** glued to the name in the same DNS label, e.g. `-gh` → abc-gh.<domain>; unset/empty = no suffix */
  readonly VITE_INSTANCE_HOST_SUFFIX?: string;
  readonly VITE_MOCK_STEP_MS?: string;
  readonly VITE_MOCK_LATENCY_MS?: string;
  readonly VITE_MOCK_BLIK_CONFIRM_MS?: string;
  readonly VITE_MOCK_BLIK_RECURRING?: string;
  readonly VITE_POLL_MS?: string;
  readonly VITE_CSRF_COOKIE?: string;
  readonly VITE_CSRF_HEADER?: string;
  readonly VITE_CONFIRM_TIMEOUT_MS?: string;
  readonly VITE_MOCK_CONFIRM_MS?: string;
  /** Umami website id (UUID); unset = no statistics */
  readonly VITE_UMAMI_WEBSITE_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
