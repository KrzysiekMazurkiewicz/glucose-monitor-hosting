import { currentShifts, nextShiftOf, weekdayIndex } from './shifts';

const week: [string, string][] = [
  ['Anna', 'Tomek'],
  ['Anna', 'Anna'],
  ['Tomek', 'Tomek'],
  ['Anna', 'Tomek'],
  ['Babcia Ela', 'Anna'],
  ['Anna', 'Tomek'],
  ['Anna', 'Tomek'],
];

// Saturday 10.10.2026 in the local time zone
const sat = (h: number, m = 0) => new Date(2026, 9, 10, h, m).getTime();

describe('currentShifts', () => {
  it('Saturday is row 5 (Monday first)', () => {
    expect(weekdayIndex(new Date(sat(12)))).toBe(5);
  });

  it('day shift 07–19 belongs to today, next is tonight', () => {
    const { current, next } = currentShifts(sat(12), week);
    expect(current).toMatchObject({ day: 5, kind: 'day', who: 'Anna' });
    expect(new Date(current.end).getHours()).toBe(19);
    expect(next).toMatchObject({ day: 5, kind: 'night', who: 'Tomek' });
  });

  it('the evening is tonight’s night shift, next is tomorrow’s day', () => {
    const { current, next } = currentShifts(sat(21, 48), week);
    expect(current).toMatchObject({ day: 5, kind: 'night', who: 'Tomek' });
    expect(next).toMatchObject({ day: 6, kind: 'day', who: 'Anna' });
  });

  it('after midnight the night still belongs to the previous day', () => {
    const { current } = currentShifts(sat(3), week);
    expect(current).toMatchObject({ day: 4, kind: 'night', who: 'Anna' });
    expect(new Date(current.end).getHours()).toBe(7);
  });
});

describe('nextShiftOf', () => {
  it('finds the next slot of a person, wrapping over the week', () => {
    const slot = nextShiftOf('Babcia Ela', sat(21, 48), week);
    expect(slot).toMatchObject({ day: 4, kind: 'day' });
    expect(new Date(slot!.start).getDay()).toBe(5); // Friday 16.10
  });

  it('returns the running slot when the person is on call now', () => {
    expect(nextShiftOf('Tomek', sat(21, 48), week)).toMatchObject({ day: 5, kind: 'night' });
  });

  it('returns null for someone who is never on call', () => {
    expect(nextShiftOf('Pani Kasia', sat(12), week)).toBeNull();
  });
});
