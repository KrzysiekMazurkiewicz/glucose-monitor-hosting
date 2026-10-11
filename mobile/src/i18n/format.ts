import { useTranslation } from 'react-i18next';
import { minutesSince } from '@/domain/glucose';
import { localeTagOf, percentText } from './languages';

const pad = (n: number) => String(n).padStart(2, '0');

/** data w zwyczaju języka: „1.11.2026” (pl), „01.11.2026” (de), „01/11/2026” (en, jak w Wielkiej Brytanii) */
export function dateText(at: number, language: string): string {
  const d = new Date(at);
  if (language === 'pl') return `${d.getDate()}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
  if (language === 'de') return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** formatting helpers in the current language: "3 min ago", "21:47", and dates as in dateText */
export function useFormat() {
  const { t, i18n } = useTranslation();
  const locale = localeTagOf(i18n.language);
  const ago = (at: number, now: number) => {
    const m = minutesSince(at, now);
    if (m < 1) return t('common.justNow');
    if (m < 60) return t('common.minAgo', { n: m });
    const h = Math.round(m / 60);
    if (h < 48) return t('common.hAgo', { n: h });
    return t('common.dAgo', { n: Math.round(h / 24) });
  };
  const time = (at: number) => {
    const d = new Date(at);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const date = (at: number) => dateText(at, i18n.language);
  const percent = (v: number, fractionDigits = 0) => percentText(v, i18n.language, fractionDigits);
  return { t, language: i18n.language, locale, ago, time, date, percent };
}
