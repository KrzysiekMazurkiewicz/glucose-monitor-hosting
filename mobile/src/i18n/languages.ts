/*
 * Języki aplikacji (polecenie właściciela 11.10.2026: „wszystkie języki i przełączanie”): te same katalogi co panel WWW (app/src/i18n/languages.ts:
 * polski, angielski, niemiecki). W menu nazwa własna języka, jak w panelu. Czyste dane, bez importów – testy i moduły czytają je bez i18next.
 */

export const LANGUAGES = [
  { code: 'pl', label: 'Polski', tag: 'pl-PL' },
  { code: 'en', label: 'English', tag: 'en-GB' },
  { code: 'de', label: 'Deutsch', tag: 'de-DE' },
] as const;

export type Language = (typeof LANGUAGES)[number]['code'];

export const isLanguage = (v: unknown): v is Language => LANGUAGES.some((l) => l.code === v);

/** znacznik języka i regionu do dat i liczb (Intl) i dla modułu natywnego */
export const localeTagOf = (language: string): string => LANGUAGES.find((l) => l.code === language)?.tag ?? 'en-GB';

/** język na starcie: zapamiętany wybór, potem język telefonu (gdy aplikacja go ma), na końcu angielski – jak panel WWW */
export function startLanguage(stored: string | null | undefined, device: string | null | undefined): Language {
  if (isLanguage(stored)) return stored;
  const d = (device ?? '').slice(0, 2).toLowerCase();
  return isLanguage(d) ? d : 'en';
}

/**
 * nazwa (np. reguły alarmu) w środku zdania: „Zosia: niski cukier”, „Zosia: low glucose” – małą literą; po niemiecku bez zmian, bo rzeczowniki
 * zawsze są wielką literą („Zosia: Niedriger Zucker”, „Sensor läuft ab”)
 */
export function midSentence(text: string, language: string): string {
  return language === 'de' ? text : text.toLocaleLowerCase(localeTagOf(language));
}

/** procent: „90%” po polsku i angielsku, „90 %” po niemiecku (ze spacją nierozdzielającą); część ułamkowa z przecinkiem albo kropką jak w języku */
export function percentText(v: number, language: string, maximumFractionDigits = 0): string {
  const n = new Intl.NumberFormat(localeTagOf(language), { maximumFractionDigits }).format(v);
  return language === 'de' ? `${n}\u00a0%` : `${n}%`;
}

/** skrót minut przy liczbach liczonych w kodzie – ten sam co w tekstach aplikacji: „min” (pl, en), „Min.” (de) */
export const minuteUnit = (language: string): string => (language === 'de' ? 'Min.' : 'min');
