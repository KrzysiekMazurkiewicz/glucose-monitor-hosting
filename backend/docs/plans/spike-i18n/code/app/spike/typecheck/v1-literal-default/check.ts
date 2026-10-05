import i18next from 'i18next';
const t = i18next.t;
export const ok1: string = t('account.alerts.rule.low.title');
export const ok2: string = t('account.days', { count: 3 });
export const ok3: string = t('rows', { count: 2 });
export const ok4: string = t('greeting', { name: 'Ann', n: 2 });
export const ok5: string = t('legal.contact');
export const ok6: string = t('account.days', { count: 3, lng: 'pl' });
export const ok7: string = i18next.getFixedT('pl')('account.days', { count: 1 });
// @ts-expect-error unknown key must be rejected
export const bad1: string = t('does.not.exist');
// @ts-expect-error unknown key (prefix of a flat key) must be rejected
export const bad2: string = t('account.alerts');
