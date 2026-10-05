import { describe, expect, it } from 'vitest';
import { alternatesOf, robotsTxt, sitemapXml, splitLangPrefix, withLang } from './publicRoutes';

const SITE = 'https://glucarehub.com';

describe('public routes, hreflang and sitemap (P1 §8)', () => {
  it('splits and swaps the language prefix', () => {
    expect(splitLangPrefix('/')).toEqual({ lang: null, rest: '' });
    expect(splitLangPrefix('/pl')).toEqual({ lang: 'pl', rest: '' });
    expect(splitLangPrefix('/de/migrate')).toEqual({ lang: 'de', rest: '/migrate' });
    expect(splitLangPrefix('/migrate')).toEqual({ lang: null, rest: '/migrate' });
    expect(splitLangPrefix('/plans')).toEqual({ lang: null, rest: '/plans' }); // "pl" followed by letters is not a prefix
    expect(withLang('/pl/migrate', 'de')).toBe('/de/migrate');
    expect(withLang('/en', 'pl')).toBe('/pl');
    expect(withLang('/migrate', 'pl')).toBe('/migrate');
  });

  it('hreflang set: en, pl, de and x-default pointing at the unprefixed URL', () => {
    expect(alternatesOf(SITE, '')).toEqual([
      { hreflang: 'en', href: 'https://glucarehub.com/en' },
      { hreflang: 'pl', href: 'https://glucarehub.com/pl' },
      { hreflang: 'de', href: 'https://glucarehub.com/de' },
      { hreflang: 'x-default', href: 'https://glucarehub.com/' },
    ]);
    expect(alternatesOf(SITE, '/migrate').at(-1)).toEqual({ hreflang: 'x-default', href: 'https://glucarehub.com/migrate' });
  });

  it('sitemap lists every language version of the landing and migration pages with xhtml alternates, plus the plain pages', () => {
    const xml = sitemapXml(SITE, '2026-10-05');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    for (const loc of ['https://glucarehub.com/', 'https://glucarehub.com/en', 'https://glucarehub.com/pl', 'https://glucarehub.com/de', 'https://glucarehub.com/migrate', 'https://glucarehub.com/pl/migrate', 'https://glucarehub.com/pricing', 'https://glucarehub.com/status']) {
      expect(xml, loc).toContain(`<loc>${loc}</loc>`);
    }
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="de" href="https://glucarehub.com/de/migrate"/>');
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="x-default" href="https://glucarehub.com/"/>');
    expect(xml).not.toContain('/dashboard');
    expect(xml).not.toContain('/admin');
    expect((xml.match(/<url>/g) ?? []).length).toBe(2 * 4 + 9);
  });

  it('robots.txt allows the site, blocks the account, admin, payment, sign-in and tokenised links, and names the sitemap', () => {
    const txt = robotsTxt(SITE);
    expect(txt).toMatch(/^User-agent: \*\nAllow: \/\n/);
    for (const p of ['/dashboard', '/admin', '/payment', '/auth', '/s/', '/v/', '/i/']) expect(txt).toContain(`Disallow: ${p}`);
    expect(txt.trim().endsWith('Sitemap: https://glucarehub.com/sitemap.xml')).toBe(true);
  });
});
