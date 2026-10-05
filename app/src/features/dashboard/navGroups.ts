/**
 * The groups and items of the customer account menu (AccountNav.tsx). A module of its own, without React, because the landing page (its
 * module catalogue), the admin plan matrix and the mock read it too: importing it from AccountNav pulled the whole account menu into
 * the entry chunk of the public site. Screens that do not work yet are `soon`; `beta` screens carry a badge.
 */
type Item = { k: string; to: string; soon?: boolean; beta?: boolean };
export const NAV_GROUPS: { g: string; items: Item[] }[] = [
  { g: 'monitoring', items: [{ k: 'start', to: '/dashboard' }, { k: 'today', to: '/dashboard/today' }, { k: 'journal', to: '/dashboard/journal' }, { k: 'reports', to: '/dashboard/reports' }, { k: 'meals', to: '/dashboard/meals' }] },
  { g: 'care', items: [{ k: 'alerts', to: '/dashboard/alerts' }, { k: 'shifts', to: '/dashboard/shifts' }, { k: 'share', to: '/dashboard/share' }, { k: 'school', to: '/dashboard/school' }, { k: 'ice', to: '/dashboard/ice' }] },
  { g: 'health', items: [{ k: 'therapy', to: '/dashboard/therapy' }, { k: 'meds', to: '/dashboard/meds' }, { k: 'modes', to: '/dashboard/modes' }] },
  { g: 'config', items: [{ k: 'people', to: '/dashboard/people' }, { k: 'sources', to: '/dashboard/sources' }, { k: 'aaps', to: '/dashboard/aaps', beta: true }, { k: 'gear', to: '/dashboard/gear' }, { k: 'integrations', to: '/dashboard/integrations', soon: true }] },
  { g: 'account', items: [{ k: 'billing', to: '/dashboard/billing' }] },
];

/** group of a menu item (the small grey kicker above a screen's title) */
export function groupOf(k: string): string | undefined {
  return NAV_GROUPS.find((g) => g.items.some((i) => i.k === k))?.g;
}
