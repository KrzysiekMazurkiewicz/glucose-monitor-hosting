import { describe, expect, it } from 'vitest';
import { suggestCountry, suggestCurrency } from '../../src/services/plans.js';

describe('suggestCountry (GET /v1/plans → suggestedCountry, P1)', () => {
  it('bierze CF-IPCountry, normalizuje do wielkich liter; XX i T1 to brak', () => {
    expect(suggestCountry('PL', undefined)).toBe('PL');
    expect(suggestCountry(' de ', undefined)).toBe('DE');
    expect(suggestCountry('XX', undefined)).toBeNull();
    expect(suggestCountry('T1', undefined)).toBeNull();
    expect(suggestCountry('POL', undefined)).toBeNull();
  });
  it('bez kraju bierze region z Accept-Language; sam język bez regionu daje null', () => {
    expect(suggestCountry(undefined, 'en-GB,en;q=0.8')).toBe('GB');
    expect(suggestCountry('XX', 'cs-CZ,cs;q=0.9,en;q=0.5')).toBe('CZ');
    expect(suggestCountry(undefined, 'pl')).toBeNull();
    expect(suggestCountry(undefined, undefined)).toBeNull();
  });
  it('kraj i waluta są spójne dla rynków docelowych', () => {
    expect(suggestCurrency('PL', undefined)).toBe('PLN');
    expect(suggestCurrency('CZ', undefined)).toBe('EUR');
    expect(suggestCurrency('US', undefined)).toBe('USD');
  });
});
