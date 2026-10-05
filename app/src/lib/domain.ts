/**
 * Domain and site-origin resolution shared by `src/config.ts` and the build-time sitemap plugin (vite.config.ts).
 * Pure functions over an env object: nothing here reads `import.meta.env`, so the module also loads inside the Vite config.
 */

/** Instance preview domain baked into `vite build` (mode production) when VITE_DOMAIN is unset. */
export const PRODUCTION_DOMAIN = 'glucarehub.com';

/** Dev, Vitest and `vite build --mode e2e` keep the placeholder so tests do not depend on the public domain. */
export function resolveDomain(env: { VITE_DOMAIN?: string | undefined; MODE?: string | undefined }): string {
  return env.VITE_DOMAIN ?? (env.MODE === 'production' ? PRODUCTION_DOMAIN : 'example.test');
}

/**
 * Public origin of the site, for canonical / hreflang links and the generated sitemap (VITE_SITE_URL, no trailing slash).
 * Unset: `https://<domain>` on a production build, the Playwright preview origin everywhere else.
 */
export function resolveSiteUrl(env: { VITE_SITE_URL?: string | undefined; VITE_DOMAIN?: string | undefined; MODE?: string | undefined }): string {
  const raw = env.VITE_SITE_URL?.trim();
  if (raw) return raw.replace(/\/+$/, '');
  return env.MODE === 'production' ? `https://${resolveDomain(env)}` : 'http://localhost:4173';
}

/**
 * Whether search engines may index this build. Only `VITE_SITE_INDEXABLE=true` (or 1) says yes; anything else – unset, false, 0 –
 * keeps the build out of the index (`robots.txt` with `Disallow: /`, `noindex` on the public pages), so a forgotten variable can never
 * put staging or a preview into search results. The build for the public domain (the cutover build) sets it.
 */
export function resolveIndexable(env: { VITE_SITE_INDEXABLE?: string | undefined }): boolean {
  const v = env.VITE_SITE_INDEXABLE?.trim().toLowerCase();
  return v === 'true' || v === '1';
}
