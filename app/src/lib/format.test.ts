import { describe, expect, it } from 'vitest';
import { mb } from '@/features/admin/console/shared';
import { formatBytes, formatNumber, formatPercent } from './format';

describe('finite number and byte formatting', () => {
  it('shows an em dash for NaN, Infinity and null, and keeps finite values', () => {
    const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, undefined];
    for (const v of bad) {
      expect(formatNumber(v, 'en')).toBe('—');
      expect(formatBytes(v, 'en')).toBe('—');
      expect(formatPercent(v, 'en')).toBe('—');
      expect(mb(v, 'en')).toBe('—');
      expect(mb(v, 'pl')).toBe('—');
    }
    expect(formatNumber(12.5, 'en', 1)).toBe('12.5');
    expect(formatNumber(1_000_000, 'en', 0)).toBe('1,000,000');
    expect(mb(512, 'en')).toBe('512 MB');
    expect(mb(2048, 'en')).toBe('2 GB');
    expect(mb(Math.round(8.2 * 1024), 'pl')).toBe('8,2 GB');
    expect(formatBytes(1024 * 1024, 'en')).toBe('1.0 MB');
    expect(formatBytes(0, 'en')).toBe('0.0 MB');
  });
});
