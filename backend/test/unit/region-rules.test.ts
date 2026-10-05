import { describe, expect, it } from 'vitest';
import { GATED_FEATURES, REGION_FEATURES, featureEnabled, isGatedFeature, regionFeaturesOf } from '../../src/domain/region-rules.js';
import { assertFeatureInRegion } from '../../src/services/region-features.js';

describe('region rules: feature flags', () => {
  it('the registry decides every gated feature in every region, with an explicit boolean (a new feature cannot be left undecided)', () => {
    expect(GATED_FEATURES).toContain('aaps_build');
    for (const [region, flags] of Object.entries(REGION_FEATURES)) {
      expect(Object.keys(flags).sort(), region).toEqual([...GATED_FEATURES].sort());
      for (const feature of GATED_FEATURES) expect(typeof flags[feature], `${region}.${feature}`).toBe('boolean');
    }
  });

  it('AAPS is offered in eu-central and not in us-east', () => {
    expect(featureEnabled('eu-central', 'aaps_build')).toBe(true);
    expect(featureEnabled('us-east', 'aaps_build')).toBe(false);
  });

  it('fails closed: a region without an entry, no region at all and a feature that is not gated are all off', () => {
    for (const region of ['test-region', 'mars-1', 'EU-CENTRAL', ' eu-central', 'eu-central ', '', null, undefined]) {
      expect(featureEnabled(region, 'aaps_build'), String(region)).toBe(false);
    }
    // names that exist on every object are no regions and no features
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(featureEnabled(name, 'aaps_build'), `region ${name}`).toBe(false);
      expect(featureEnabled('eu-central', name), `feature ${name}`).toBe(false);
    }
    for (const feature of ['screen_alerts', 'backups', 'export', 'support', '', 'AAPS_BUILD']) expect(featureEnabled('eu-central', feature), feature).toBe(false);
  });

  it('isGatedFeature accepts only the listed keys', () => {
    expect(isGatedFeature('aaps_build')).toBe(true);
    for (const key of ['screen_aaps', 'constructor', '', 'AAPS_BUILD', null, undefined, 42, {}]) expect(isGatedFeature(key), String(key)).toBe(false);
  });

  it('regionFeaturesOf has one boolean per gated feature and agrees with featureEnabled (the shape of InstanceDto.regionFeatures)', () => {
    expect(regionFeaturesOf('eu-central')).toEqual({ aaps_build: true });
    expect(regionFeaturesOf('us-east')).toEqual({ aaps_build: false });
    expect(regionFeaturesOf('test-region')).toEqual({ aaps_build: false });
    expect(regionFeaturesOf(null)).toEqual({ aaps_build: false });
    for (const region of [...Object.keys(REGION_FEATURES), 'test-region']) {
      expect(Object.keys(regionFeaturesOf(region)).sort(), region).toEqual([...GATED_FEATURES].sort());
      for (const feature of GATED_FEATURES) expect(regionFeaturesOf(region)[feature], `${region}.${feature}`).toBe(featureEnabled(region, feature));
    }
  });
});

function thrown(fn: () => void): unknown {
  try { fn(); } catch (e) { return e; }
  return undefined;
}

describe('assertFeatureInRegion', () => {
  it('passes where the region offers the feature', () => {
    expect(thrown(() => assertFeatureInRegion('eu-central', 'aaps_build'))).toBeUndefined();
  });

  it('throws 403 feature_not_in_region with the feature and the region where it does not (also for a region the code does not know)', () => {
    for (const region of ['us-east', 'test-region']) {
      expect(thrown(() => assertFeatureInRegion(region, 'aaps_build')), region).toMatchObject({
        status: 403, code: 'feature_not_in_region', extra: { feature: 'aaps_build', region },
      });
    }
  });
});
