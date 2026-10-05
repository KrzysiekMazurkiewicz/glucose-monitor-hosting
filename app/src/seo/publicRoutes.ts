/**
 * Public, indexable pages of the site and their language versions (P1 §8: hreflang, sitemap per language, titles per market).
 * Pure data + string builders: used by the `useSeo` hook at runtime and by the sitemap plugin at build time (no React, no env here).
 *
 * Language versions live under a prefix: `/en`, `/pl`, `/de` (+ `/en/migrate`, …). The unprefixed path is the `x-default`
 * (language from the browser / stored choice). Section anchors of the landing page (/pricing, /faq, …) are plain pages in the sitemap.
 */
export const SEO_LANGS = ['en', 'pl', 'de'] as const;
export type SeoLang = (typeof SEO_LANGS)[number];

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

/** indexable pages without language versions (one URL, language by the browser) */
export const PLAIN_PAGES: readonly string[] = ['/pricing', '/faq', '/how', '/who', '/features', '/status', '/terms', '/privacy', '/contact'];

/** never indexed: the account, the admin console, payment and sign-in flows, and the tokenised share / school / ICE links */
export const DISALLOWED_PREFIXES: readonly string[] = ['/dashboard', '/admin', '/order', '/payment', '/auth', '/login', '/provision', '/mock', '/emails', '/waitlist', '/s/', '/v/', '/i/', '/aaps'];

export function isSeoLang(v: string | null | undefined): v is SeoLang {
  return !!v && (SEO_LANGS as readonly string[]).includes(v);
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

export function defaultUrl(siteUrl: string, path: LocalizedPage['path']): string {
  return `${siteUrl}${path || '/'}`;
}

export interface Alternate {
  hreflang: SeoLang | 'x-default';
  href: string;
}

/** hreflang set of a localized page: every language + x-default (the unprefixed URL) */
export function alternatesOf(siteUrl: string, path: LocalizedPage['path']): Alternate[] {
  return [...SEO_LANGS.map((lang) => ({ hreflang: lang, href: localizedUrl(siteUrl, lang, path) })), { hreflang: 'x-default' as const, href: defaultUrl(siteUrl, path) }];
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** sitemap with xhtml:link alternates – the way search engines read hreflang from a client-rendered SPA */
export function sitemapXml(siteUrl: string, lastmod: string): string {
  const urls: string[] = [];
  for (const page of LOCALIZED_PAGES) {
    const alts = alternatesOf(siteUrl, page.path).map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${esc(a.href)}"/>`).join('\n');
    const locs = [defaultUrl(siteUrl, page.path), ...SEO_LANGS.map((lang) => localizedUrl(siteUrl, lang, page.path))];
    for (const loc of locs) {
      urls.push(`  <url>\n    <loc>${esc(loc)}</loc>\n${alts}\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority}</priority>\n  </url>`);
    }
  }
  for (const path of PLAIN_PAGES) {
    urls.push(`  <url>\n    <loc>${esc(`${siteUrl}${path}`)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`;
}

export function robotsTxt(siteUrl: string): string {
  return ['User-agent: *', 'Allow: /', ...DISALLOWED_PREFIXES.map((p) => `Disallow: ${p}`), '', `Sitemap: ${siteUrl}/sitemap.xml`, ''].join('\n');
}
