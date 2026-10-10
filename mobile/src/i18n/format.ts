import { useTranslation } from 'react-i18next';
import { minutesSince } from '@/domain/glucose';

const pad = (n: number) => String(n).padStart(2, '0');

/** formatting helpers in the current language: "3 min ago", "21:47", "12.11.2026" */
export function useFormat() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'en' ? 'en-GB' : 'pl-PL';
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
  const date = (at: number) => {
    const d = new Date(at);
    return locale === 'pl-PL' ? `${d.getDate()}.${pad(d.getMonth() + 1)}.${d.getFullYear()}` : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  };
  return { t, locale, ago, time, date };
}
