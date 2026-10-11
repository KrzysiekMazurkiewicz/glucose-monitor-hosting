import type { SchoolCardInput } from '@/api/dto';
import { SCHOOL_LOWS, schoolLinkExpired, schoolPayload, teacherPreview, thresholdChoices } from './school';

const now = Date.UTC(2026, 9, 11, 10, 0);
const card = (over: Partial<SchoolCardInput> = {}): SchoolCardInput => ({
  childName: 'Zosia', className: '3b', condition: 'Cukrzyca typu 1', lowText: '3 tabletki glukozy', highText: 'Woda', glucagon: 'Plecak',
  contacts: [{ name: 'Anna', phone: '+48600100200' }], lowThreshold: 70, highThreshold: 250, showValue: true, ...over,
});

describe('school pack', () => {
  it('threshold choices keep a value set elsewhere', () => {
    expect(thresholdChoices(SCHOOL_LOWS, 70)).toEqual(SCHOOL_LOWS);
    expect(thresholdChoices(SCHOOL_LOWS, 72)).toEqual([60, 65, 70, 72, 75, 80, 90, 100]);
  });

  it('the payload drops empty phone rows and trims the rest', () => {
    expect(schoolPayload(card({ contacts: [{ name: ' Anna ', phone: ' 600 ' }, { name: '', phone: '' }] })).contacts).toEqual([{ name: 'Anna', phone: '600' }]);
  });

  it('a link stops working at its expiry time', () => {
    const link = { url: 'https://x/s/t', createdAt: null, viewedAt: null, expiresAt: new Date(now).toISOString() };
    expect(schoolLinkExpired(link, now - 1)).toBe(false);
    expect(schoolLinkExpired(link, now)).toBe(true);
  });

  it('the teacher preview: fine with a sample value, low with the parent’s instructions; without the number when the parent hides it', () => {
    const p = teacherPreview(card(), 'mg/dl', now);
    expect(p.ok).toMatchObject({ status: 'ok', value: 128, direction: 'Flat', instruction: '' });
    expect(p.low).toMatchObject({ status: 'low', value: 62, direction: 'FortyFiveDown', instruction: '3 tabletki glukozy', glucagon: 'Plecak' });
    const hidden = teacherPreview(card({ showValue: false }), 'mg/dl', now);
    expect(hidden.ok.value).toBeNull();
    expect(hidden.low?.value).toBeNull();
    expect(teacherPreview(card({ lowText: '  ' }), 'mg/dl', now).low).toBeNull();
  });
});
