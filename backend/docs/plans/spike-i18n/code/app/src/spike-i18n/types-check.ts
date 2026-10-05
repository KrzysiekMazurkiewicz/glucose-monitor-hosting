// SPIKE A6: compile-time checks against the REAL repo typing (src/i18n/types.d.ts: legacy en.json merged with a flat dotted-key catalog).
import i18next from 'i18next';
import { useTranslation } from 'react-i18next';

const t = i18next.t;
export const ok1: string = t('account.alerts.rule.low.title');
export const ok2: string = t('account.days', { count: 3 });
export const ok3: string = t('rows', { count: 2 });
export const ok4: string = t('greeting', { name: 'Ann', n: 2 });
export const ok5: string = t('legal.contact');
export const ok6: string = t('days_count', { count: 3 }); // legacy key + count
export const ok7: string = i18next.getFixedT('pl')('account.days', { count: 1 });
export const ok8: string = t('a_signout_done'); // legacy flat key

export function Probe() {
  const { t: tt } = useTranslation();
  return [tt('account.days', { count: 2 }), tt('greeting', { name: 'A', n: 1 }), tt('a_signout_done')];
}

// @ts-expect-error unknown key must be rejected
export const bad1: string = t('does.not.exist');
// @ts-expect-error a prefix of a flat dotted key is not a key
export const bad2: string = t('account.alerts');
