/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_MODE?: 'mock' | 'http';
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_BRAND?: string;
  readonly VITE_DOMAIN?: string;
  readonly VITE_MOCK_STEP_MS?: string;
  readonly VITE_MOCK_LATENCY_MS?: string;
  readonly VITE_MOCK_BLIK_CONFIRM_MS?: string;
  readonly VITE_MOCK_BLIK_RECURRING?: string;
  readonly VITE_POLL_MS?: string;
  readonly VITE_AUTH_MODE?: 'cookie' | 'bearer';
  readonly VITE_CSRF_COOKIE?: string;
  readonly VITE_CSRF_HEADER?: string;
  readonly VITE_CONFIRM_TIMEOUT_MS?: string;
  readonly VITE_MOCK_CONFIRM_MS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
