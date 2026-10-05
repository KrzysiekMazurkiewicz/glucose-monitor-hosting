/**
 * Rules that depend on the data region, kept in code and not in the database: a change is a reviewed change, and a region that is only
 * a row in `regions` (migration 037) has nothing switched on until someone writes its entry here.
 * "Lite" scope: feature flags only. Pure: no database, no clock.
 */

/**
 * Features a region can switch off. A new feature needs its key here and an explicit value in EVERY region of `REGION_FEATURES`
 * (the type requires it, and `test/unit/region-rules.test.ts` and `test/integration/region-aaps.test.ts` check the registry too).
 */
export const GATED_FEATURES = ['aaps_build'] as const;
export type GatedFeature = (typeof GATED_FEATURES)[number];
export type RegionFeatures = Readonly<Record<GatedFeature, boolean>>;

/**
 * Flags per region key (`regions.key`). The AAPS builder is offered in eu-central only. A region that has no entry here, and a feature
 * that is not gated, are OFF (fail closed): opening a feature in a region is always an explicit line in this table.
 */
export const REGION_FEATURES: Readonly<Record<string, RegionFeatures>> = {
  'eu-central': { aaps_build: true },
  'us-east': { aaps_build: false },
};

export function isGatedFeature(key: unknown): key is GatedFeature {
  return typeof key === 'string' && (GATED_FEATURES as readonly string[]).includes(key);
}

/** Whether `feature` is on in `region`. A missing region, an unknown region and a feature that is not gated are all off. */
export function featureEnabled(region: string | null | undefined, feature: string): boolean {
  if (typeof region !== 'string' || !isGatedFeature(feature)) return false;
  const flags = Object.hasOwn(REGION_FEATURES, region) ? REGION_FEATURES[region] : undefined;
  return flags?.[feature] === true;
}

/** Every gated feature of a region: the shape of `InstanceDto.regionFeatures` (a region with no entry has them all off). */
export function regionFeaturesOf(region: string | null | undefined): Record<GatedFeature, boolean> {
  return Object.fromEntries(GATED_FEATURES.map((feature) => [feature, featureEnabled(region, feature)])) as Record<GatedFeature, boolean>;
}
