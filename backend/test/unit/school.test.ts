import { describe, expect, it } from 'vitest';
import { schoolStatus } from '../../src/services/school.js';

const NOW = Date.parse('2026-10-03T10:00:00Z');
describe('schoolStatus – widok nauczycielki', () => {
  it('w porządku / niski / wysoki według progów rodzica; stary odczyt = brak danych', () => {
    expect(schoolStatus([NOW - 60_000, 120, 'Flat'], 70, 250, NOW)).toBe('ok');
    expect(schoolStatus([NOW - 60_000, 65, 'SingleDown'], 70, 250, NOW)).toBe('low');
    expect(schoolStatus([NOW - 60_000, 260, 'Flat'], 70, 250, NOW)).toBe('high');
    expect(schoolStatus([NOW - 25 * 60_000, 120, 'Flat'], 70, 250, NOW)).toBe('stale');
    expect(schoolStatus(undefined, 70, 250, NOW)).toBe('none');
  });
});
