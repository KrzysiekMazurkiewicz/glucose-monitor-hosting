import type { Plugin } from 'vite';
import { resolveSiteUrl } from '../lib/domain';
import { robotsTxt, sitemapXml } from './publicRoutes';

/**
 * Emits `sitemap.xml` and `robots.txt` into `dist/` at build time, from the public route list (src/seo/publicRoutes.ts)
 * and the site origin (VITE_SITE_URL, else https://<VITE_DOMAIN> on a production build). The SPA host serves them as plain
 * files (they have an extension, so the SPA fallback does not catch them – see DEPLOY.md).
 */
export function sitemapPlugin(now: () => Date = () => new Date()): Plugin {
  let siteUrl = '';
  return {
    name: 'gh:sitemap',
    apply: 'build',
    configResolved(config) {
      siteUrl = resolveSiteUrl(config.env);
    },
    generateBundle() {
      const lastmod = now().toISOString().slice(0, 10);
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(siteUrl, lastmod) });
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(siteUrl) });
    },
  };
}
