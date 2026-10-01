import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { ACTIVE_LANGS, config, type LangCode } from '@/config';
import { local } from '@/lib/storage';
import de from './locales/de.json';
import en from './locales/en.json';
import pl from './locales/pl.json';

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

export function initI18n(lang: LangCode = detectLang()) {
  void i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, pl: { translation: pl }, de: { translation: de } },
    lng: lang,
    fallbackLng: 'en',
    supportedLngs: [...ACTIVE_LANGS],
    interpolation: {
      escapeValue: false, // React escapes
      defaultVariables: { brand: config.brand, domain: config.domain },
    },
    returnNull: false,
  });
  document.documentElement.lang = lang;
  return i18n;
}

export function changeLang(lang: LangCode): void {
  void i18n.changeLanguage(lang);
  document.documentElement.lang = lang;
  try {
    local()?.setItem(LANG_KEY, lang);
  } catch {
    /* ignore */
  }
}

export default i18n;
