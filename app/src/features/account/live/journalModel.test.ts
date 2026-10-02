import { describe, expect, it } from 'vitest';
import type { GlucoseItemDto, JournalEntryDto } from '@/api/types';
import { withMicroGroups } from './journalModel';
import { todayTotals } from './TodayChart';

const ns = (min: number, insulin: number, o: Partial<JournalEntryDto> = {}): JournalEntryDto => ({
  id: `ns:${min}`, source: 'nightscout', editable: false, at: new Date(Date.UTC(2026, 9, 2, 8, 0) - min * 60_000).toISOString(), kind: 'insulin',
  title: null, carbs: null, insulin, minutes: null, intensity: null, value: null, tags: [], note: null, ...o,
} as JournalEntryDto);

describe('journal: loop microboluses', () => {
  it('3+ small Nightscout doses at most 30 min apart become one group; bigger doses, named ones and gaps split it', () => {
    const items = [ns(0, 0.2), ns(5, 0.3), ns(10, 0.1), ns(15, 0.2), ns(20, 3), ns(25, 0.1), ns(30, 0.2), ns(120, 0.1), ns(125, 0.1), ns(130, 0.2), ns(135, 0.1, { title: 'Pen' })];
    const out = withMicroGroups(items);
    expect(out.map((x) => (x.type === 'group' ? `g${x.items.length}` : 'e'))).toEqual(['g4', 'e', 'e', 'e', 'g3', 'e']);
  });
  it('own entries are never grouped', () => {
    const own = (min: number) => ns(min, 0.2, { source: 'own', editable: true, id: `own:${min}` });
    expect(withMicroGroups([own(0), own(5), own(10)]).every((x) => x.type === 'entry')).toBe(true);
  });
});

describe('today totals', () => {
  it('sums insulin, doses, carbs and activity since local midnight', () => {
    const now = Date.UTC(2026, 9, 2, 10, 0);
    const g = { treatments: [
      { at: now - 60_000, kind: 'insulin', insulin: 0.2 },
      { at: now - 120_000, kind: 'insulin', insulin: 0.3 },
      { at: now - 3_600_000, kind: 'meal', carbs: 45 },
      { at: now - 7_200_000, kind: 'activity', minutes: 30 },
      { at: now - 30 * 3_600_000, kind: 'insulin', insulin: 9 },
    ] } as unknown as GlucoseItemDto;
    expect(todayTotals(g, now, 'UTC')).toEqual({ insulin: 0.5, doses: 2, carbs: 45, activity: 30 });
  });
});
