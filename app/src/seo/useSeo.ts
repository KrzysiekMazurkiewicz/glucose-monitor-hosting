import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { config } from '@/config';
import { localeTagOf } from '@/i18n/languages';
import { tl } from '@/lib/i18nHelpers';
import { alternatesOf, isSeoLang, localizedUrl, splitLangPrefix, type LocalizedPage } from './publicRoutes';

const MARK = 'data-seo';

/**
 * <head> of an indexable page: title and meta description from the locale (per language = per market), canonical pointing at
 * the language-prefixed URL (`/pl`, `/de/migrate`; on an unprefixed address the version in the page's language), and the hreflang set
 * (en, pl, de, x-default = the English version), so every URL of the set is a canonical one. Everything it adds is tagged and
 * removed on unmount, so the next page starts clean. Client-side only (SPA) – the sitemap carries the same alternates for crawlers.
 */
export function useSeo(page: LocalizedPage['path'], o: { titleKey: string; descriptionKey: string; /** values for the placeholders of the title and the description */ vars?: Record<string, unknown> }) {
  const { t, i18n } = useTranslation();
  const loc = useLocation();
  const lang = isSeoLang(i18n.language) ? i18n.language : 'en';
  const title = tl(t, o.titleKey, o.vars);
  const description = tl(t, o.descriptionKey, o.vars);
  const { lang: inPath } = splitLangPrefix(loc.pathname);
  useEffect(() => {
    document.title = title;
    const head = document.head;
    const made: Element[] = [];
    const add = (tag: 'meta' | 'link', attrs: Record<string, string>) => {
      const el = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      el.setAttribute(MARK, '');
      head.appendChild(el);
      made.push(el);
    };
    // the static description of index.html is replaced for this page
    const staticDesc = head.querySelector<HTMLMetaElement>('meta[name="description"]:not([data-seo])');
    const previous = staticDesc?.content;
    if (staticDesc) staticDesc.content = description;
    else add('meta', { name: 'description', content: description });
    add('meta', { property: 'og:title', content: title });
    add('meta', { property: 'og:description', content: description });
    add('meta', { property: 'og:type', content: 'website' });
    // Open Graph writes the locale with an underscore (en_GB): the registry's default locale tag of the page's language
    add('meta', { property: 'og:locale', content: localeTagOf(lang).replace('-', '_') });
    add('link', { rel: 'canonical', href: localizedUrl(config.siteUrl, inPath ?? lang, page) });
    for (const a of alternatesOf(config.siteUrl, page)) add('link', { rel: 'alternate', hreflang: a.hreflang, href: a.href });
    // a build that is not indexable (staging, previews, e2e) says so on the page as well as in robots.txt
    if (!config.indexable) add('meta', { name: 'robots', content: 'noindex, nofollow' });
    return () => {
      made.forEach((el) => el.remove());
      if (staticDesc && previous !== undefined) staticDesc.content = previous;
    };
  }, [title, description, lang, inPath, page]);
}
