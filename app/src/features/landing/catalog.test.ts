import { describe, expect, it } from 'vitest';
import type { PlanDto } from '@/api/types';
import { LAST_KNOWN_PLANS } from '@/features/pricing/lastKnownPlans';
import { screenFeatureKey } from '@/features/entitlements/screenCatalog';
import { FORMERLY_SOON_NOW_LIVE, MODULE_ICONS, PERSONAS, SOON, availableModules, landingModules, planBadgeFor, soonModules } from './catalog';

describe('landing feature catalogue (P1 §1: one source, "soon" only for what does not work)', () => {
  it('"soon" is exactly ICE card, Medication & readings, Modes and Integrations', () => {
    expect([...SOON].sort()).toEqual(['ice', 'integrations', 'meds', 'modes']);
    expect(soonModules().map((m) => m.key).sort()).toEqual(['ice', 'integrations', 'meds', 'modes']);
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
