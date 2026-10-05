import { useLocation } from 'react-router';
import { splitLangPrefix } from './publicRoutes';

/**
 * Internal links of a language-prefixed page keep the prefix, so the Polish page links to the Polish migration page and its logo
 * leads to `/pl` (internal links are what crawlers follow to find the language versions). On a page without a prefix a path stays as it is.
 */
export function useLangPath(): (path: string) => string {
  const { lang } = splitLangPrefix(useLocation().pathname);
  return (path) => (lang ? `/${lang}${path === '/' ? '' : path}` : path);
}
