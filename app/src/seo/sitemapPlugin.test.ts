import type { ResolvedConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import { sitemapPlugin } from './sitemapPlugin';

/** the two hooks of the plugin, typed for what the test passes in (vite types them with its plugin context) */
interface Hooks {
  configResolved: (this: unknown, config: ResolvedConfig) => void;
  generateBundle: (this: { emitFile: (file: { fileName: string; source: string }) => void }) => void;
}

/** runs the hooks like vite does and returns what the plugin emits */
function build(env: Record<string, string>): Record<string, string> {
  const hooks = sitemapPlugin() as unknown as Hooks;
  hooks.configResolved.call(undefined, { env } as unknown as ResolvedConfig);
  const files: Record<string, string> = {};
  hooks.generateBundle.call({ emitFile: (file) => { files[file.fileName] = String(file.source); } });
  return files;
}

describe('sitemap plugin (build output)', () => {
  it('a production build without VITE_SITE_INDEXABLE is not indexable: robots.txt blocks everything, the sitemap names the public origin', () => {
    const files = build({ MODE: 'production' });
    expect(Object.keys(files).sort()).toEqual(['robots.txt', 'sitemap.xml']);
    expect(files['robots.txt']).toBe('User-agent: *\nDisallow: /\n');
    expect(files['sitemap.xml']).toContain('<loc>https://glucarehub.com/pl/migrate</loc>');
  });

  it('VITE_SITE_INDEXABLE=true (the cutover build) opens the site and names the sitemap; anything else keeps it closed', () => {
    const open = build({ MODE: 'production', VITE_SITE_INDEXABLE: 'true' })['robots.txt']!;
    expect(open).toContain('Allow: /');
    expect(open).toContain('Disallow: /dashboard');
    expect(open).toContain('Sitemap: https://glucarehub.com/sitemap.xml');
    for (const v of ['false', '0', '', 'yes']) expect(build({ MODE: 'production', VITE_SITE_INDEXABLE: v })['robots.txt'], v).toBe('User-agent: *\nDisallow: /\n');
  });

  it('VITE_SITE_URL sets the origin of the sitemap (trailing slash dropped)', () => {
    const files = build({ MODE: 'production', VITE_SITE_INDEXABLE: 'true', VITE_SITE_URL: 'https://example.org/' });
    expect(files['sitemap.xml']).toContain('<loc>https://example.org/en</loc>');
    expect(files['robots.txt']).toContain('Sitemap: https://example.org/sitemap.xml');
  });
});
