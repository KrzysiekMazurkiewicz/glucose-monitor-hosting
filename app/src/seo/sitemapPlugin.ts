import type { Plugin } from 'vite';
import { resolveIndexable, resolveSiteUrl } from '../lib/domain';
import { robotsTxt, sitemapXml } from './publicRoutes';

/**
 * Emits `sitemap.xml` and `robots.txt` into `dist/` at build time, from the public route list (src/seo/publicRoutes.ts)
 * and the site origin (VITE_SITE_URL, else https://<VITE_DOMAIN> on a production build). The SPA host serves them as plain
 * files (they have an extension, so the SPA fallback does not catch them – see DEPLOY.md). The `robots.txt` blocks the whole site
 * unless the build is indexable (VITE_SITE_INDEXABLE=true, see resolveIndexable): staging and previews never get indexed by accident.
 */
export function sitemapPlugin(): Plugin {
  let siteUrl = '';
  let indexable = false;
  return {
    name: 'gh:sitemap',
    apply: 'build',
    configResolved(config) {
      siteUrl = resolveSiteUrl(config.env);
      indexable = resolveIndexable(config.env);
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(siteUrl) });
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(siteUrl, indexable) });
    },
  };
}
