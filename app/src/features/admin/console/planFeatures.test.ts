import { describe, expect, it } from 'vitest';
import { blocksPurchasableAaps, cellChanges, featureMatrix, matrixPlanBlocked, orderedFeatures } from './planFeatures';

describe('feature × plan comparison', () => {
  const standard = { id: 'standard', features: [{ key: 'screen_today' }, { key: 'backups' }] };
  const plus = { id: 'plus', features: [{ key: 'screen_today' }, { key: 'screen_reports' }, { key: 'backups' }] };

  it('compares toggleable menu screens, plan by plan, and ignores module keys', () => {
    const matrix = featureMatrix([standard, plus]);
    expect(Object.keys(matrix)).toHaveLength(16);
    expect(matrix.aaps_build).toEqual({ standard: false, plus: false });
    expect(matrix.screen_aaps).toBeUndefined();
    expect(matrix.screen_today).toEqual({ standard: true, plus: true });
    expect(matrix.screen_reports).toEqual({ standard: false, plus: true });
    expect(matrix.backups).toBeUndefined();
    expect(cellChanges(['screen_today', 'backups'], ['screen_reports', 'backups'])).toBe(2);
  });

  it('keeps module keys when a screen set is saved, in menu order', () => {
    expect(orderedFeatures(['screen_reports', 'custom', 'screen_today'])).toEqual(['screen_today', 'screen_reports', 'custom']);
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
