import i18n, { type BackendModule, type ResourceKey } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { ACTIVE_LANGS, config, type LangCode } from '@/config';
import { local } from '@/lib/storage';
import { subdomainMax } from '@/lib/validation';
import { adaptLegacy } from './legacyAdapter';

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
    load().then((m) => done(null, adaptLegacy(m.default as Record<string, string>)), (e: Error) => done(e, false));
  },
};

export const LANG_KEY = 'gh-lang';

export function isLang(v: string | null | undefined): v is LangCode {
  return !!v && (ACTIVE_LANGS as readonly string[]).includes(v);
}

export function detectLang(): LangCode {
  const stored = local()?.getItem(LANG_KEY);
  if (isLang(stored)) return stored;
  const urlLang = new URLSearchParams(window.location.search).get('lang');
  if (isLang(urlLang)) return urlLang;
  // English is the default language; only switch automatically for a clearly matching browser language.
  const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return isLang(nav) ? nav : 'en';
}

/** resolves once the language's messages are loaded – render after it */
export async function initI18n(lang: LangCode = detectLang()) {
  // lazy ICU: both chunks (formatter + language) are requested at the same time
  const icu = import('i18next-icu');
  void loaders[lang]?.();
  const { default: ICU } = await icu;
  await i18n.use(lazyLocales).use(ICU).use(initReactI18next).init({
    lng: lang,
    // every language has every key (src/i18n/locales.test.ts), so no fallback language has to be downloaded as well
    fallbackLng: false,
    keySeparator: false,
    nsSeparator: false,
    supportedLngs: [...ACTIVE_LANGS],
    interpolation: {
      escapeValue: false, // React escapes
      // subMax: longest customer name (40, less when VITE_INSTANCE_HOST_SUFFIX is long: name + suffix ≤ 63 DNS characters)
      defaultVariables: { brand: config.brand, domain: config.domain, subMax: subdomainMax() },
    },
    returnNull: false,
    react: { useSuspense: false },
  });
  document.documentElement.lang = lang;
  return i18n;
}

export function changeLang(lang: LangCode): void {
  // the html lang flips together with the text, after the language chunk has arrived
  void i18n.changeLanguage(lang).then(() => { document.documentElement.lang = lang; });
  try {
    local()?.setItem(LANG_KEY, lang);
  } catch {
    /* ignore */
  }
}

export default i18n;
