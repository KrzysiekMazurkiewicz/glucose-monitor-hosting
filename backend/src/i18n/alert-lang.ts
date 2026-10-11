/*
 * Język treści alarmów i wiadomości do rodziny (Telegram, SMS, push, e-mail alarmu, notki „X zajmuje się”, raport z nocy, kody potwierdzeń):
 * polski, angielski i niemiecki. Każdy inny język odbiorcy (cs, uk, …) dostaje angielski, jak dotąd.
 *
 * Niemiecki: polecenie właściciela 11.10.2026 („zmień po stronie serwera, jak trzeba” – po informacji, że osoba z niemieckim dostaje alarmy
 * po angielsku). Tłumaczenie bez sprawdzenia przez native speakera: dla treści alarmów to świadome odstępstwo od ustalenia z 5.10.2026
 * (niemieckie komunikaty bezpieczeństwa jako `draft`). Menu języków panelu dalej pokazuje język dopiero kompletny (languages.ts).
 * Wycofanie do angielskiego: usunąć 'de' z ALERT_LANGS.
 *
 * Teksty mieszkają przy kodzie, który je wysyła: T(loc, pl, en, de) – każdy tekst alarmu ma wszystkie trzy wersje (wymusza to typ).
 * Przeniesienie ich do katalogów i msg() (messages.ts) to osobny krok IB3.
 */

export type AlertLang = 'pl' | 'en' | 'de';

/** języki, w których serwer pisze alarmy; reszta po angielsku */
export const ALERT_LANGS: readonly AlertLang[] = ['pl', 'en', 'de'];

/** język alarmu z zapisanego locale (`pl`, `de-AT`, `en-US`, null): pierwszy z ALERT_LANGS, którym zaczyna się locale; inaczej angielski */
export function alertLang(locale: string | null | undefined): AlertLang {
  const l = (locale ?? '').trim().toLowerCase();
  return ALERT_LANGS.find((code) => l === code || l.startsWith(`${code}-`) || l.startsWith(`${code}_`)) ?? 'en';
}

/** tekst w języku alarmu */
export const T = (loc: AlertLang, pl: string, en: string, de: string): string => (loc === 'pl' ? pl : loc === 'de' ? de : en);

/** znacznik języka i regionu do Intl (godziny, daty) */
export const alertLocaleTag = (loc: AlertLang): string => (loc === 'pl' ? 'pl-PL' : loc === 'de' ? 'de-DE' : 'en-GB');

/** przecinek dziesiętny („4,1 mmol/L”) po polsku i niemiecku, kropka po angielsku */
export const decimalComma = (loc: AlertLang): boolean => loc !== 'en';
