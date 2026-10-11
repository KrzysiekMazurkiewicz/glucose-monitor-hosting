import type { JournalEntryDto } from '@/api/dto';
import { byDay, emptyForm, filterEntries, insulinTotal, journalBody, num } from './journal';
import { agpPaths, tirChange } from './report';

const now = new Date(2026, 9, 10, 13, 30).getTime();

describe('journal entry from the phone', () => {
  it('numbers with a comma or a dot; empty or text is no number', () => {
    expect(num('3,5')).toBe(3.5);
    expect(num(' 45 ')).toBe(45);
    expect(num('')).toBeNull();
    expect(num('dużo')).toBeNull();
  });

  it('meal: carbs or a name; time "15 min ago"', () => {
    expect(journalBody('meal', { ...emptyForm(), carbs: '45', ago: 15 }, now)).toEqual({
      body: { kind: 'meal', at: new Date(now - 15 * 60_000).toISOString(), title: null, carbs: 45 },
    });
    expect(journalBody('meal', { ...emptyForm(), title: 'Obiad' }, now)).toMatchObject({ body: { title: 'Obiad', carbs: null } });
    expect(journalBody('meal', emptyForm(), now)).toEqual({ missing: 'meal' });
  });

  it('insulin needs units above zero; activity minutes or a name; a note needs text', () => {
    expect(journalBody('insulin', { ...emptyForm(), insulin: '3,5' }, now)).toMatchObject({ body: { kind: 'insulin', insulin: 3.5 } });
    expect(journalBody('insulin', { ...emptyForm(), insulin: '0' }, now)).toEqual({ missing: 'insulin' });
    expect(journalBody('activity', { ...emptyForm(), minutes: '40.4' }, now)).toMatchObject({ body: { kind: 'activity', minutes: 40 } });
    expect(journalBody('activity', emptyForm(), now)).toEqual({ missing: 'activity' });
    expect(journalBody('note', { ...emptyForm(), note: '  katar ' }, now)).toMatchObject({ body: { kind: 'note', note: 'katar' } });
    expect(journalBody('note', emptyForm(), now)).toEqual({ missing: 'note' });
  });

  it('values outside the server ranges are caught before sending', () => {
    expect(journalBody('meal', { ...emptyForm(), carbs: '900' }, now)).toEqual({ missing: 'range' });
    expect(journalBody('insulin', { ...emptyForm(), insulin: '-1' }, now)).toEqual({ missing: 'range' });
  });

  it('groups entries by day, newest first', () => {
    const e = (id: string, at: number): JournalEntryDto => ({ id, source: 'own', editable: true, at: new Date(at).toISOString(), kind: 'note', title: null, carbs: null, insulin: null, minutes: null, value: null, note: 'x', tags: [] });
    const days = byDay([e('a', now - 26 * 3_600_000), e('b', now - 3_600_000), e('c', now)]);
    expect(days.map((d) => d.items.map((i) => i.id))).toEqual([['c', 'b'], ['a']]);
  });
});

describe('a long journal (AAPS: ~70 small doses a day)', () => {
  const e = (id: string, kind: JournalEntryDto['kind'], insulin: number | null = null): JournalEntryDto => ({ id, source: 'nightscout', editable: false, at: new Date(now).toISOString(), kind, title: null, carbs: null, insulin, minutes: null, value: null, note: null, tags: [] });
  const day = [e('m', 'meal'), e('i1', 'insulin', 0.15), e('i2', 'insulin', 3.5), e('n', 'note'), e('a', 'activity'), e('h', 'hba1c')];
  it('filters by kind; "other" = notes, activity and HbA1c', () => {
    expect(filterEntries(day, 'all')).toHaveLength(6);
    expect(filterEntries(day, 'meal').map((x) => x.id)).toEqual(['m']);
    expect(filterEntries(day, 'insulin').map((x) => x.id)).toEqual(['i1', 'i2']);
    expect(filterEntries(day, 'other').map((x) => x.id)).toEqual(['n', 'a', 'h']);
  });
  it('insulin of the day sums every dose, rounded to 0.1 u; a day without insulin has none', () => {
    expect(insulinTotal(day)).toBe(3.7);
    expect(insulinTotal([e('m', 'meal')])).toBeNull();
  });
});

describe('report', () => {
  it('AGP: bands and the median break where a half-hour has no data', () => {
    const slot = [60, 90, 120, 160, 220];
    const agp = [slot, slot, null, slot, slot];
    const p = agpPaths(agp, 400, 200);
    expect(p.median.match(/M/g)).toHaveLength(2);
    expect(p.outer.match(/Z/g)).toHaveLength(2);
    expect(p.inner.startsWith('M0.0,')).toBe(true);
    expect(agpPaths(Array(48).fill(null), 400, 200)).toEqual({ outer: '', inner: '', median: '' });
  });

  it('time in range against the previous period, in percentage points', () => {
    expect(tirChange([1, 3, 72, 18, 6], [2, 4, 65, 20, 9])).toBe(7);
    expect(tirChange([1, 3, 72, 18, 6], null)).toBeNull();
  });
});
