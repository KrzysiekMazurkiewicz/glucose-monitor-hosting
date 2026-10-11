import type { IceCardInput } from '@/api/dto';
import { checkIce, formatBirthDate, formatIcePhone, ICE_DEFAULT_PUBLIC, iceFormOf, iceHasContent, icePayload, icePublicOf, normalizeIcePhone, parseBirthDate, typeBirthDate } from './ice';

const now = Date.UTC(2026, 9, 11, 10, 0);

const card = (over: Partial<IceCardInput> = {}): IceCardInput => ({
  fullName: 'Zosia Kowalska', birthDate: '2016-04-12', diabetesType: 'type1', helps: 'Sok', equipment: 'Pompa', allergies: '', medications: 'Insulina',
  doctorName: 'dr Nowak', doctorPhone: '+48221234567', contacts: [{ name: 'Anna', relation: 'mama', phone: '+48600100200' }], notes: 'Uwaga', lang: 'pl',
  publicFields: { ...ICE_DEFAULT_PUBLIC }, ...over,
});

describe('phones like the web panel and the server', () => {
  it('normalises 6 to 15 digits with an optional plus; spaces and hyphens only while typing', () => {
    expect(normalizeIcePhone(' +48 600-100-200 ')).toBe('+48600100200');
    expect(normalizeIcePhone('600100200')).toBe('600100200');
    expect(normalizeIcePhone('12345')).toBeNull();
    expect(normalizeIcePhone('600 100 200 ext')).toBeNull();
    expect(normalizeIcePhone('1234567890123456')).toBeNull();
  });

  it('shows a Polish number in groups of three', () => {
    expect(formatIcePhone('+48600100200')).toBe('+48 600 100 200');
    expect(formatIcePhone('600100200')).toBe('600 100 200');
    expect(formatIcePhone('+4930123456')).toBe('+4930123456');
  });
});

describe('birth date typed as DD.MM.RRRR', () => {
  it('reads day, month and year and refuses dates that do not exist', () => {
    expect(parseBirthDate('12.04.2016')).toBe('2016-04-12');
    expect(parseBirthDate('1.4.2016')).toBe('2016-04-01');
    expect(parseBirthDate('12-04-2016')).toBe('2016-04-12');
    expect(parseBirthDate('')).toBeNull();
    expect(parseBirthDate('31.02.2016')).toBeUndefined();
    expect(parseBirthDate('2016-04-12')).toBeUndefined();
    expect(parseBirthDate('12.04.16')).toBeUndefined();
  });

  it('puts the dots in while typing digits and turns ISO back into the form', () => {
    expect(typeBirthDate('1')).toBe('1');
    expect(typeBirthDate('1204')).toBe('12.04');
    expect(typeBirthDate('12042016')).toBe('12.04.2016');
    expect(typeBirthDate('120420169')).toBe('12.04.2016');
    expect(typeBirthDate('1.4.2016')).toBe('1.4.2016');
    expect(formatBirthDate('2016-04-12')).toBe('12.04.2016');
    expect(formatBirthDate(null)).toBe('');
  });
});

describe('checkIce', () => {
  it('a full card passes', () => {
    expect(checkIce(iceFormOf(card()), now).any).toBe(false);
  });

  it('needs the name, a real birth date from 1900 to tomorrow and good phones; an empty contact row is fine', () => {
    const f = iceFormOf(card({ fullName: '  ', doctorPhone: 'abc', contacts: [{ name: '', relation: 'tata', phone: '+48600100300' }, { name: 'Babcia', relation: '', phone: '12' }, { name: '', relation: '', phone: '' }] }));
    const e = checkIce({ ...f, birthDate: '30.02.2016' }, now);
    expect(e).toMatchObject({ fullName: 'required', birthDate: 'bad', doctorPhone: 'bad', any: true });
    expect(e.contacts).toEqual([{ name: 'required' }, { phone: 'bad' }, {}]);
    expect(checkIce({ ...iceFormOf(card()), birthDate: '01.01.1899' }, now).birthDate).toBe('bad');
    expect(checkIce({ ...iceFormOf(card()), birthDate: '13.10.2026' }, now).birthDate).toBe('bad');
    expect(checkIce({ ...iceFormOf(card()), birthDate: '12.10.2026' }, now).birthDate).toBeUndefined();
    expect(checkIce({ ...iceFormOf(card()), birthDate: '' }, now).any).toBe(false);
  });
});

describe('icePayload', () => {
  it('trims, drops empty contact rows and sends the birth date as YYYY-MM-DD (or null)', () => {
    const f = { ...iceFormOf(card({ fullName: ' Zosia ', contacts: [{ name: ' Anna ', relation: ' mama ', phone: ' +48600100200 ' }, { name: '', relation: '', phone: '' }] })), birthDate: '1.4.2016' };
    expect(icePayload(f)).toMatchObject({ fullName: 'Zosia', birthDate: '2016-04-01', contacts: [{ name: 'Anna', relation: 'mama', phone: '+48600100200' }] });
    expect(icePayload({ ...f, birthDate: '' }).birthDate).toBeNull();
  });
});

describe('icePublicOf (what a stranger sees, for the sample data)', () => {
  it('only the groups switched on; the birth date, the doctor and the notes are hidden by default', () => {
    const v = icePublicOf(card(), '2026-10-11T10:00:00.000Z');
    expect(v).toMatchObject({ name: 'Zosia Kowalska', diabetesType: 'type1', helps: 'Sok', birthDate: null, doctor: null, notes: null, allergies: null });
    expect(v.contacts).toHaveLength(1);
    const all = icePublicOf(card({ publicFields: { ...ICE_DEFAULT_PUBLIC, birthDate: true, doctor: true, notes: true, contacts: false } }), '2026-10-11T10:00:00.000Z');
    expect(all).toMatchObject({ birthDate: '2016-04-12', doctor: { name: 'dr Nowak', phone: '+48221234567' }, notes: 'Uwaga', contacts: [] });
  });

  it('a card with everything hidden has nothing to show', () => {
    const off: IceCardInput['publicFields'] = { name: false, birthDate: false, diabetesType: false, helps: false, equipment: false, allergies: false, medications: false, doctor: false, contacts: false, notes: false };
    expect(iceHasContent(icePublicOf(card({ publicFields: off }), '2026-10-11T10:00:00.000Z'))).toBe(false);
  });
});
