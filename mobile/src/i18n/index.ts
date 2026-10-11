import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';
import * as SecureStore from 'expo-secure-store';
import { liveNative } from '../../modules/glucose-live';
import de from './de.json';
import en from './en.json';
import pl from './pl.json';
import { isLanguage, startLanguage, type Language } from './languages';

export { isLanguage, LANGUAGES, localeTagOf, midSentence, minuteUnit, percentText, type Language } from './languages';

/*
 * Polski, angielski i niemiecki – te same języki co panel WWW (polecenie właściciela 11.10.2026: „wszystkie języki i przełączanie, profesjonalnie”).
 * Wybór (ekran Język): na Androidzie 13+ to język aplikacji w systemie – ten sam co w Ustawienia › Aplikacje › GlucareHub › Język, w obie strony;
 * na starszym Androidzie zapamiętany w aplikacji. Bez wyboru: język telefonu, a gdy aplikacja go nie ma – angielski (jak panel).
 * Teksty nigdy nie mieszkają w komponentach.
 */

const KEY_LANG = 'gh.lang';

const short = (tag: string | null | undefined) => (tag ?? '').slice(0, 2).toLowerCase();

/** język wybrany w aplikacji albo w ustawieniach systemu; null = jak telefon */
export function chosenLanguage(): Language | null {
  const system = liveNative?.appLanguage();
  if (typeof system === 'string') {
    const code = short(system);
    return isLanguage(code) ? code : null;
  }
  try {
    const stored = SecureStore.getItem(KEY_LANG);
    return isLanguage(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** język telefonu, niezależnie od wyboru w aplikacji (dwuliterowy kod) */
export function phoneLanguage(): string {
  return short(liveNative?.systemLanguage() ?? getLocales()[0]?.languageCode);
}

void i18n.use(initReactI18next).init({
  resources: { pl: { translation: pl }, en: { translation: en }, de: { translation: de } },
  lng: startLanguage(chosenLanguage(), phoneLanguage()),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnNull: false,
});

/**
 * Wybór z ekranu Język (`null` = jak telefon): od razu w aplikacji, zapamiętany na kolejne uruchomienia i – na Androidzie 13+ – ustawiony jako język
 * aplikacji w systemie. Zwraca język, którym aplikacja mówi po zmianie.
 */
export async function chooseLanguage(choice: Language | null): Promise<Language> {
  liveNative?.setAppLanguage(choice ?? '');
  try {
    if (choice) SecureStore.setItem(KEY_LANG, choice);
    else await SecureStore.deleteItemAsync(KEY_LANG);
  } catch {
    // bez zapamiętania: wybór działa do zamknięcia aplikacji
  }
  const next = startLanguage(choice, phoneLanguage());
  await i18n.changeLanguage(next);
  return next;
}

/** zmiana języka poza aplikacją (język telefonu albo aplikacji w ustawieniach systemu): aplikacja mówi tym samym językiem bez ponownego uruchomienia */
export function followSystemLanguage(): void {
  const next = startLanguage(chosenLanguage(), phoneLanguage());
  if (next !== i18n.language) void i18n.changeLanguage(next);
}

export default i18n;
