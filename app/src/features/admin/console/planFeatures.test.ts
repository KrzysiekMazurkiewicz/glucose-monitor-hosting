import { describe, expect, it } from 'vitest';
import { blocksPurchasableAaps, cellChanges, featureMatrix, matrixPlanBlocked, orderedFeatures } from './planFeatures';

describe('feature × plan comparison', () => {
  const trial = { id: 'trial', features: [{ key: 'backups' }, { key: 'export' }, { key: 'support' }] };
  const plus = { id: 'plus', features: [...trial.features, { key: 'aaps_build' }] };

  it('compares only the differentiating catalogue, plan by plan', () => {
    const matrix = featureMatrix([trial, plus]);
    expect(Object.keys(matrix)).toEqual(['backups', 'export', 'support', 'aaps_build']);
    expect(matrix.backups).toEqual({ trial: true, plus: true });
    expect(matrix.export).toEqual({ trial: true, plus: true });
    expect(matrix.support).toEqual({ trial: true, plus: true });
    expect(matrix.aaps_build).toEqual({ trial: false, plus: true });
    expect(cellChanges(['backups', 'export', 'support'], ['backups', 'support', 'aaps_build'])).toBe(2);
  });

  it('keeps keys outside the catalogue when a feature set is saved', () => {
    expect(orderedFeatures(['export', 'custom', 'backups'])).toEqual(['backups', 'export', 'custom']);
  });

  it('blocks putting a plan on sale with AAPS builds while the builder is off', () => {
    const base = { builderOff: true, active: true, wasActive: true, features: ['aaps_build'], hadAaps: true, featuresDirty: false };
    expect(blocksPurchasableAaps({ ...base, featuresDirty: false })).toBe(false);
    expect(blocksPurchasableAaps({ ...base, featuresDirty: true })).toBe(true);
    expect(blocksPurchasableAaps({ ...base, wasActive: false, featuresDirty: false })).toBe(true);
    expect(blocksPurchasableAaps({ ...base, builderOff: false, featuresDirty: true })).toBe(false);
    expect(blocksPurchasableAaps({ ...base, active: false, featuresDirty: true })).toBe(false);
    expect(blocksPurchasableAaps({ ...base, features: ['backups'], featuresDirty: true })).toBe(false);
    expect(matrixPlanBlocked(true, ['backups', 'aaps_build'], true)).toBe(true);
    expect(matrixPlanBlocked(true, ['backups'], true)).toBe(false);
    expect(matrixPlanBlocked(false, ['aaps_build'], true)).toBe(false);
  });
});
