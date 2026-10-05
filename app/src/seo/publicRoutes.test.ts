import { describe, expect, it } from 'vitest';
import { ACTIVE_LANGS } from '@/config';
import { LANGUAGES, SITE_LANGUAGES } from '@/i18n/languages';
import { alternatesOf, robotsTxt, sitemapXml, splitLangPrefix, withLang, SEO_LANGS } from './publicRoutes';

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

  it('the site languages are the registry\'s (no second list that can drift): the ones it publishes on the site, each of them shipped by the app', () => {
    expect([...SEO_LANGS]).toEqual(LANGUAGES.filter((l) => l.site).map((l) => l.code));
    expect([...SEO_LANGS]).toEqual([...SITE_LANGUAGES]);
    for (const lang of SEO_LANGS) expect(ACTIVE_LANGS, lang).toContain(lang);
  });

  it('hreflang set: en, pl, de and x-default = the English version, so every URL of the set is a canonical one', () => {
    expect(alternatesOf(SITE, '')).toEqual([
      { hreflang: 'en', href: 'https://glucarehub.com/en' },
      { hreflang: 'pl', href: 'https://glucarehub.com/pl' },
      { hreflang: 'de', href: 'https://glucarehub.com/de' },
      { hreflang: 'x-default', href: 'https://glucarehub.com/en' },
    ]);
    expect(alternatesOf(SITE, '/migrate').at(-1)).toEqual({ hreflang: 'x-default', href: 'https://glucarehub.com/en/migrate' });
  });

  it('sitemap lists the canonical URLs only: every language version of the landing and migration pages with xhtml alternates, plus the plain pages; no lastmod', () => {
    const xml = sitemapXml(SITE);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual([
      'https://glucarehub.com/en', 'https://glucarehub.com/pl', 'https://glucarehub.com/de',
      'https://glucarehub.com/en/migrate', 'https://glucarehub.com/pl/migrate', 'https://glucarehub.com/de/migrate',
      'https://glucarehub.com/status', 'https://glucarehub.com/terms', 'https://glucarehub.com/privacy', 'https://glucarehub.com/contact',
    ]);
    // not canonical: the unprefixed addresses and the landing sections (the same page again) canonicalise to a language version
    for (const loc of ['https://glucarehub.com/', 'https://glucarehub.com/migrate', 'https://glucarehub.com/pricing', 'https://glucarehub.com/faq', 'https://glucarehub.com/how']) {
      expect(locs, loc).not.toContain(loc);
    }
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="de" href="https://glucarehub.com/de/migrate"/>');
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="x-default" href="https://glucarehub.com/en"/>');
    // every alternate points at a URL that is itself in the sitemap
    for (const m of xml.matchAll(/hreflang="[^"]+" href="([^"]+)"/g)) expect(locs, m[1]).toContain(m[1]);
    expect(xml).not.toContain('<lastmod>');
    expect(xml).not.toContain('/dashboard');
    expect(xml).not.toContain('/admin');
    expect((xml.match(/<url>/g) ?? []).length).toBe(3 * 2 + 4);
  });

  it('robots.txt of an indexable build allows the site, blocks the account, admin, payment, sign-in and tokenised links, and names the sitemap', () => {
    const txt = robotsTxt(SITE, true);
    expect(txt).toMatch(/^User-agent: \*\nAllow: \/\n/);
    for (const p of ['/dashboard', '/admin', '/payment', '/auth', '/s/', '/v/', '/i/']) expect(txt).toContain(`Disallow: ${p}`);
    expect(txt.trim().endsWith('Sitemap: https://glucarehub.com/sitemap.xml')).toBe(true);
  });

  it('robots.txt of a build that is not indexable (the default) blocks everything and names no sitemap', () => {
    expect(robotsTxt(SITE, false)).toBe('User-agent: *\nDisallow: /\n');
  });
});
