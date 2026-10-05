import { describe, expect, it } from 'vitest';
import { resolveLaunched } from '@/config';
import { PRODUCTION_DOMAIN, resolveIndexable, resolveSiteUrl } from './domain';

describe('build flags of the public site', () => {
  it('VITE_SITE_INDEXABLE: only true or 1 lets search engines in – a forgotten variable keeps staging out of the index', () => {
    expect(resolveIndexable({ VITE_SITE_INDEXABLE: 'true' })).toBe(true);
    expect(resolveIndexable({ VITE_SITE_INDEXABLE: ' TRUE ' })).toBe(true);
    expect(resolveIndexable({ VITE_SITE_INDEXABLE: '1' })).toBe(true);
    for (const v of [undefined, '', 'false', '0', 'yes']) expect(resolveIndexable({ VITE_SITE_INDEXABLE: v }), String(v)).toBe(false);
  });

  it('VITE_LAUNCHED: only true or 1 removes the "test prices" note – a forgotten variable can only make the page more cautious', () => {
    expect(resolveLaunched({ VITE_LAUNCHED: 'true' })).toBe(true);
    expect(resolveLaunched({ VITE_LAUNCHED: '1' })).toBe(true);
    for (const v of [undefined, '', 'false', '0']) expect(resolveLaunched({ VITE_LAUNCHED: v }), String(v)).toBe(false);
  });

  it('VITE_SITE_URL wins; otherwise the public domain on a production build and the Playwright preview origin everywhere else', () => {
    expect(resolveSiteUrl({ VITE_SITE_URL: 'https://example.org///' })).toBe('https://example.org');
    expect(resolveSiteUrl({ MODE: 'production' })).toBe(`https://${PRODUCTION_DOMAIN}`);
    expect(resolveSiteUrl({ MODE: 'production', VITE_DOMAIN: 'xyz-365.com' })).toBe('https://xyz-365.com');
    expect(resolveSiteUrl({ MODE: 'e2e' })).toBe('http://localhost:4173');
  });
});
