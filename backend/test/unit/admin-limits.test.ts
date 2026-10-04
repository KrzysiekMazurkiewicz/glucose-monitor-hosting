import { describe, expect, it } from 'vitest';
import { LIMIT_CACHE_MS, cacheFresh, capacityStatus } from '../../src/services/admin-limits.js';

describe('admin limits: cache i progi pojemności', () => {
  it('cache jest świeży poniżej 30 s i przeterminowany na 30 s', () => {
    expect(cacheFresh(0)).toBe(true);
    expect(cacheFresh(LIMIT_CACHE_MS - 1)).toBe(true);
    expect(cacheFresh(LIMIT_CACHE_MS)).toBe(false);
    expect(cacheFresh(-1)).toBe(false);
  });

  it('ok poniżej 70%, warn od 70% do 100% włącznie, over powyżej; capacity 0', () => {
    expect(capacityStatus(69, 100)).toBe('ok');
    expect(capacityStatus(70, 100)).toBe('warn');
    expect(capacityStatus(100, 100)).toBe('warn');
    expect(capacityStatus(101, 100)).toBe('over');
    expect(capacityStatus(1, 0)).toBe('over');
    expect(capacityStatus(0, 0)).toBe('ok');
  });
});
