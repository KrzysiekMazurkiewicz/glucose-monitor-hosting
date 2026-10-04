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
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
