import { SITE_LANGUAGES, SOURCE_LANG, isSiteLanguage, type SiteLangCode } from '../i18n/languages.ts';

/**
 * Public, indexable pages of the site and their language versions (P1 §8: hreflang, sitemap per language, titles per market).
 * Pure data + string builders: used by the `useSeo` hook at runtime and by the sitemap plugin at build time (no React, no env here).
 * The languages are the registry's (src/i18n/languages.ts: the ones published on the site), never a list of this file's own; the import is
 * relative and carries its extension because the Vite config loads this file too.
 *
 * Language versions live under a prefix: `/en`, `/pl`, `/de` (+ `/en/migrate`, …). The prefixed URLs are the canonical ones and the only
 * landing and migration URLs in the sitemap. The `x-default` is the English version (`/en`): it is also what a crawler without a stored
 * language gets on an unprefixed address, so every URL of the hreflang set is a canonical one. The unprefixed paths and the section
 * anchors of the landing page (/pricing, /faq, …, the same page again) canonicalise to a language version and stay out of the sitemap.
 */
export const SEO_LANGS: readonly SeoLang[] = SITE_LANGUAGES;
export type SeoLang = SiteLangCode;
/** the language whose version is the `x-default` of every hreflang set: the source language (English) */
export const X_DEFAULT_LANG: SeoLang = SOURCE_LANG;

export interface LocalizedPage {
  /** path without the language prefix: '' for the landing page, '/migrate' for the migration page */
  path: '' | '/migrate';
  changefreq: 'daily' | 'weekly' | 'monthly';
  priority: string;
}

export const LOCALIZED_PAGES: readonly LocalizedPage[] = [
  { path: '', changefreq: 'weekly', priority: '1.0' },
  { path: '/migrate', changefreq: 'monthly', priority: '0.9' },
];

/** indexable pages with one URL that is its own canonical (language by the browser) */
export const PLAIN_PAGES: readonly string[] = ['/status', '/terms', '/privacy', '/contact'];

/** never indexed: the account, the admin console, payment and sign-in flows, and the tokenised share / school / ICE links */
export const DISALLOWED_PREFIXES: readonly string[] = ['/dashboard', '/admin', '/order', '/payment', '/auth', '/login', '/provision', '/mock', '/emails', '/waitlist', '/s/', '/v/', '/i/', '/aaps'];

export function isSeoLang(v: string | null | undefined): v is SeoLang {
  return isSiteLanguage(v);
}

/** `/pl/migrate` → { lang: 'pl', rest: '/migrate' }; `/migrate` → { lang: null, rest: '/migrate' } */
export function splitLangPrefix(pathname: string): { lang: SeoLang | null; rest: string } {
  const m = /^\/([a-z]{2})(?=\/|$)(.*)$/.exec(pathname);
  if (m && isSeoLang(m[1])) return { lang: m[1], rest: m[2] || '' };
  return { lang: null, rest: pathname === '/' ? '' : pathname };
}

/** the same page in another language: `/pl/migrate` + 'de' → `/de/migrate`; an unprefixed path stays unprefixed */
export function withLang(pathname: string, lang: SeoLang): string {
  const { lang: current, rest } = splitLangPrefix(pathname);
  if (!current) return pathname;
  return `/${lang}${rest}`;
}

export function localizedUrl(siteUrl: string, lang: SeoLang, path: LocalizedPage['path']): string {
  return `${siteUrl}/${lang}${path}`;
}

export interface Alternate {
  hreflang: SeoLang | 'x-default';
  href: string;
}

/** hreflang set of a localized page: every language + x-default (the English version) */
export function alternatesOf(siteUrl: string, path: LocalizedPage['path']): Alternate[] {
  return [...SEO_LANGS.map((lang) => ({ hreflang: lang, href: localizedUrl(siteUrl, lang, path) })), { hreflang: 'x-default' as const, href: localizedUrl(siteUrl, X_DEFAULT_LANG, path) }];
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * sitemap with xhtml:link alternates – the way search engines read hreflang from a client-rendered SPA. Canonical URLs only, and no
 * `lastmod`: a build date on every page would claim a change that did not happen.
 */
export function sitemapXml(siteUrl: string): string {
  const urls: string[] = [];
  for (const page of LOCALIZED_PAGES) {
    const alts = alternatesOf(siteUrl, page.path).map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${esc(a.href)}"/>`).join('\n');
    for (const lang of SEO_LANGS) {
      urls.push(`  <url>\n    <loc>${esc(localizedUrl(siteUrl, lang, page.path))}</loc>\n${alts}\n    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority}</priority>\n  </url>`);
    }
  }
  for (const path of PLAIN_PAGES) {
    urls.push(`  <url>\n    <loc>${esc(`${siteUrl}${path}`)}</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`;
}

/**
 * robots.txt. A build that is not indexable (the default: staging, preview, e2e) blocks everything and names no sitemap; only
 * VITE_SITE_INDEXABLE=true (the public-domain build) allows the site and blocks the account, payment and tokenised links.
 */
export function robotsTxt(siteUrl: string, indexable: boolean): string {
  if (!indexable) return ['User-agent: *', 'Disallow: /', ''].join('\n');
  return ['User-agent: *', 'Allow: /', ...DISALLOWED_PREFIXES.map((p) => `Disallow: ${p}`), '', `Sitemap: ${siteUrl}/sitemap.xml`, ''].join('\n');
}
