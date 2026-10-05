import type { RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { PlanDto } from '@/api/types';
import { NAV_GROUPS } from '@/features/dashboard/AccountNav';
import { LAST_KNOWN_PLANS } from '@/features/pricing/lastKnownPlans';
import { screenFeatureKey } from '@/features/entitlements/screenCatalog';
import { routes } from '@/router';
import { FORMERLY_SOON_NOW_LIVE, MODULE_ICONS, PERSONAS, availableModules, landingModules, planBadgeFor, soonModules } from './catalog';

/** every full path the router declares, e.g. 'dashboard/ice' (a layout route without a path adds nothing) */
function declaredPaths(list: readonly RouteObject[], parent = ''): string[] {
  return list.flatMap((r) => {
    const own = r.path ? [parent, r.path].filter(Boolean).join('/') : parent;
    return [...(r.path ? [own] : []), ...declaredPaths(r.children ?? [], own)];
  });
}

describe('landing feature catalogue (one source: the account menu; "soon" only for what has no page yet)', () => {
  it('"soon" is whatever the account menu marks soon – today only Integrations; ICE card, Medication & readings and Modes work', () => {
    const fromMenu = NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.soon).map((i) => i.k);
    expect(soonModules().map((m) => m.key)).toEqual(fromMenu);
    expect(fromMenu).toEqual(['integrations']);
    const available = availableModules().map((m) => m.key);
    for (const k of ['ice', 'meds', 'modes']) expect(available, k).toContain(k);
  });

  it('a module is "soon" exactly when the router has no page of its own for it (only the preview route), so a working screen can never be "soon"', () => {
    const paths = new Set(declaredPaths(routes));
    for (const m of landingModules()) {
      const hasOwnPage = paths.has(m.to.replace(/^\//, ''));
      expect(hasOwnPage, `${m.key}: own page under ${m.to}`).toBe(!m.soon);
    }
  });

  it('every module of the account menu is on the page, as available or as soon, never twice', () => {
    const all = landingModules().map((m) => m.key);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining(['today', 'journal', 'reports', 'meals', 'alerts', 'shifts', 'share', 'school', 'ice', 'therapy', 'meds', 'modes', 'sources', 'aaps', 'gear', 'integrations']));
    expect(all).not.toContain('start');
    expect(all).not.toContain('billing');
    expect(all).not.toContain('people');
    for (const k of all) expect(MODULE_ICONS[k], `icon for ${k}`).toBeDefined();
  });

  it('what the old "coming soon" tiles promised (Telegram escalation, link for grandma and school, AGP report, family screen) is now advertised as available', () => {
    const available = availableModules().map((m) => m.key);
    for (const k of FORMERLY_SOON_NOW_LIVE) expect(available, k).toContain(k);
  });

  it('personas point at available modules only, 2–3 each', () => {
    const available = new Set(availableModules().map((m) => m.key));
    for (const p of PERSONAS) {
      expect(p.modules.length).toBeGreaterThanOrEqual(2);
      expect(p.modules.length).toBeLessThanOrEqual(3);
      for (const k of p.modules) expect(available.has(k), `${p.key}: ${k}`).toBe(true);
    }
  });

  it('AAPS is the one region-limited module (eu-central only)', () => {
    expect(landingModules().filter((m) => m.euOnly).map((m) => m.key)).toEqual(['aaps']);
  });

  it('plan badge names the cheapest paid plan that includes the module (trial never counts)', () => {
    const plans = LAST_KNOWN_PLANS.items as PlanDto[];
    expect(planBadgeFor(plans, screenFeatureKey('today'))?.id).toBe('standard');
    expect(planBadgeFor(plans, screenFeatureKey('reports'))?.id).toBe('plus');
    expect(planBadgeFor(plans, 'aaps_build')?.id).toBe('plus');
    expect(planBadgeFor(undefined, screenFeatureKey('today'))).toBeUndefined();
    expect(planBadgeFor(plans, '')).toBeUndefined();
  });
});
