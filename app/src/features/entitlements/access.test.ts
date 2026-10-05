import { describe, expect, it } from 'vitest';
import { DEFAULT_CATALOG } from '@/api/mock/catalog';
import { hasFeature, lowestPlanForFeature, plansPublishScreens, screenAllowed } from './access';
import { featureKeyForNav, screenFeatureKey, screenRows } from './screenCatalog';
import { NAV_GROUPS } from '@/features/dashboard/AccountNav';

describe('screen entitlements', () => {
  const rows = screenRows(NAV_GROUPS);

  it('lists the 19 menu rows, with start, people and billing locked', () => {
    expect(rows).toHaveLength(19);
    expect(rows.filter((r) => r.locked).map((r) => r.navKey)).toEqual(['start', 'people', 'billing']);
    expect(rows.filter((r) => r.soon).map((r) => r.navKey)).toEqual(['modes', 'integrations']); // ice i meds są prawdziwymi ekranami
    expect(rows.filter((r) => !r.locked && r.featureKey.startsWith('screen_'))).toHaveLength(15);
    expect(featureKeyForNav('aaps')).toBe('aaps_build');
    expect(featureKeyForNav('reports')).toBe('screen_reports');
    expect(featureKeyForNav('billing')).toBeNull();
    expect(rows.some((r) => r.featureKey === 'screen_aaps')).toBe(false);
  });

  it('allows a screen only when the subscription snapshot has its key', () => {
    const keys = ['screen_today', 'backups'];
    expect(screenAllowed({ navKey: 'today', entitlementKeys: keys, plansPublishScreens: true })).toBe(true);
    expect(screenAllowed({ navKey: 'reports', entitlementKeys: keys, plansPublishScreens: true })).toBe(false);
    expect(screenAllowed({ navKey: 'aaps', entitlementKeys: keys, plansPublishScreens: true })).toBe(false);
    expect(screenAllowed({ navKey: 'aaps', entitlementKeys: ['aaps_build'], plansPublishScreens: false })).toBe(true);
    expect(screenAllowed({ navKey: 'billing', entitlementKeys: [], plansPublishScreens: true })).toBe(true);
    expect(hasFeature(keys, 'screen_today', true)).toBe(true);
    expect(hasFeature(keys, screenFeatureKey('reports'), true)).toBe(false);
    expect(hasFeature(keys, 'backups', true)).toBe(true);
  });

  it('does not lock the menu when the catalogue has no screen keys (current backend)', () => {
    expect(plansPublishScreens([{ features: [{ key: 'backups' }] }])).toBe(false);
    expect(screenAllowed({ navKey: 'reports', entitlementKeys: ['backups'], plansPublishScreens: false })).toBe(true);
  });

  it('names the lowest plan that contains the feature, from the catalogue data', () => {
    const plans = [
      { id: 'b', name: 'Wyższy', sortOrder: 20, features: [{ key: 'screen_reports' }] },
      { id: 'a', name: 'Opieka', sortOrder: 5, features: [{ key: 'screen_reports' }, { key: 'screen_today' }] },
      { id: 'c', name: 'Pusty', sortOrder: 1, features: [{ key: 'backups' }] },
    ];
    expect(lowestPlanForFeature(plans, 'screen_reports')?.name).toBe('Opieka');
    expect(lowestPlanForFeature(plans, 'screen_gear')).toBeUndefined();
  });

  it('seeds the higher plan with four screens the others do not have, and stays within 20 keys', () => {
    const byId = Object.fromEntries(DEFAULT_CATALOG.map((p) => [p.id, new Set(p.features.map((f) => f.key))]));
    for (const nav of ['reports', 'meals', 'shifts']) {
      const key = screenFeatureKey(nav);
      expect(byId.plus!.has(key)).toBe(true);
      expect(byId.standard!.has(key)).toBe(false);
      expect(byId.trial!.has(key)).toBe(false);
    }
    expect(byId.plus!.has('aaps_build')).toBe(true);
    expect(byId.standard!.has('aaps_build')).toBe(false);
    expect(byId.standard!.has('screen_today')).toBe(true);
    expect(byId.plus!.has('screen_today')).toBe(true);
    expect(byId.plus!.size).toBe(19);
    expect(byId.plus!.has('screen_aaps')).toBe(false);
    expect(byId.standard!.has('aaps_build')).toBe(false);
    expect(byId.standard!.has('backups')).toBe(true);
    expect(byId.plus!.has('aaps_build')).toBe(true);
  });
});
