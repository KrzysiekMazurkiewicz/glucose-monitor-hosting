import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';
import en from './en.json';
import pl from './pl.json';

/* Polish and English for now (German when the web panel finishes it). Strings never live in components. */

export const LANGUAGES = ['pl', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

const device = getLocales()[0]?.languageCode;
const initial: Language = device === 'en' ? 'en' : 'pl';

void i18n.use(initReactI18next).init({
  resources: { pl: { translation: pl }, en: { translation: en } },
  lng: initial,
  fallbackLng: 'pl',
  interpolation: { escapeValue: false },
  returnNull: false,
});

export default i18n;
