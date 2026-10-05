import i18n, { type BackendModule, type ResourceKey } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { config } from '@/config';
import { local } from '@/lib/storage';
import { subdomainMax } from '@/lib/validation';
import { splitLangPrefix } from '@/seo/publicRoutes';
import { SHIPPED_LANGUAGES, isShippedLanguage, type LangCode } from './languages';

/**
 * Each language is its own chunk, fetched only when used (~45 kB each; bundling all three cost every visitor ~130 kB).
 * i18next loads the language before switching, so the UI never renders half-translated.
 */
const loaders: Record<LangCode, () => Promise<{ default: ResourceKey }>> = {
  en: () => import('./locales/en.json'),
  pl: () => import('./locales/pl.json'),
  de: () => import('./locales/de.json'),
};

const lazyLocales: BackendModule = {
  type: 'backend',
  init() {},
  read(lng, _ns, done) {
    const load = loaders[lng as LangCode];
    if (!load) return done(new Error(`unknown language ${lng}`), false);
    load().then((m) => done(null, m.default), (e: Error) => done(e, false));
  },
};

export const LANG_KEY = 'gh-lang';

/** a language the app ships a catalog for (the registry's list, src/i18n/languages.ts) */
export function isLang(v: string | null | undefined): v is LangCode {
  return isShippedLanguage(v);
}

/** language of a language-prefixed address (`/pl`, `/de/migrate`); null for every other path */
export function langFromPath(pathname: string): LangCode | null {
  const { lang } = splitLangPrefix(pathname);
  return isLang(lang) ? lang : null;
}

export function detectLang(): LangCode {
  // a language address is the language of that page, decided before the first render: no flash of another language, <html lang> right from the start
  const fromPath = langFromPath(window.location.pathname);
  if (fromPath) return fromPath;
  const stored = local()?.getItem(LANG_KEY);
  if (isLang(stored)) return stored;
  const urlLang = new URLSearchParams(window.location.search).get('lang');
  if (isLang(urlLang)) return urlLang;
  // English is the default language; only switch automatically for a clearly matching browser language.
  const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return isLang(nav) ? nav : 'en';
}

function remember(lang: LangCode): void {
  try {
    local()?.setItem(LANG_KEY, lang);
  } catch {
    /* ignore */
  }
}

/** a language address only fills an EMPTY choice: a visitor who picked a language keeps it when somebody sends them a link in another one */
function rememberIfNone(lang: LangCode): void {
  try {
    if (!isLang(local()?.getItem(LANG_KEY))) remember(lang);
  } catch {
    /* ignore */
  }
}

/** resolves once the language's messages are loaded – render after it */
export async function initI18n(lang: LangCode = detectLang()) {
  await i18n.use(lazyLocales).use(initReactI18next).init({
    lng: lang,
    // every language has every key (src/i18n/locales.test.ts), so no fallback language has to be downloaded as well
    fallbackLng: false,
    supportedLngs: [...SHIPPED_LANGUAGES],
    interpolation: {
      escapeValue: false, // React escapes
      // subMax: longest customer name (40, less when VITE_INSTANCE_HOST_SUFFIX is long: name + suffix ≤ 63 DNS characters)
      defaultVariables: { brand: config.brand, domain: config.domain, subMax: subdomainMax() },
    },
    returnNull: false,
    react: { useSuspense: false },
  });
  document.documentElement.lang = lang;
  if (langFromPath(window.location.pathname) === lang) rememberIfNone(lang);
  return i18n;
}

/**
 * Switches the UI language. A visitor's own choice (the language menu) is always remembered; a language that only comes from the
 * address (`onlyIfNoneStored`) is remembered only when nothing is stored yet.
 */
export function changeLang(lang: LangCode, o: { onlyIfNoneStored?: boolean } = {}): void {
  // the html lang flips together with the text, after the language chunk has arrived
  void i18n.changeLanguage(lang).then(() => { document.documentElement.lang = lang; });
  if (o.onlyIfNoneStored) rememberIfNone(lang);
  else remember(lang);
}

export default i18n;
