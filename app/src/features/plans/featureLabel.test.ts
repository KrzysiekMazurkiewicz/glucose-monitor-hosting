import { describe, expect, it } from 'vitest';
import { KNOWN_FEATURES } from '@/api/types';
import { featureLabel } from './offer';

const de: Record<string, string> = {
  backups: 'Datensicherungen',
  export: 'Datenexport',
  support: 'Unterstützung',
  aaps_build: 'AAPS bauen',
};

describe('feature names (DE-1)', () => {
  it('uses Polish and English from the API and a local German name for every known feature', () => {
    expect(KNOWN_FEATURES.map((f) => f.key).sort()).toEqual(['aaps_build', 'backups', 'export', 'support']);
    for (const f of KNOWN_FEATURES) {
      expect(featureLabel(f, 'pl')).toBe(f.labelPl);
      expect(featureLabel(f, 'en')).toBe(f.labelEn);
      expect(featureLabel(f, 'de')).toBe(de[f.key]);
      expect(featureLabel(f, 'de')).not.toBe(f.labelEn);
    }
  });
});
