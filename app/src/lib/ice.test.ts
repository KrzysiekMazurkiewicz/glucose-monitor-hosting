import { describe, expect, it } from 'vitest';
import type { IceCardInput, IcePublicFields } from '@/api/types';
import { ICE_DEFAULT_PUBLIC, ICE_PUBLIC_KEYS, formatIcePhone, iceDay, iceHasContent, icePublicOf, iceTelHref, normalizeIcePhone } from './ice';

/* Karta ICE: the pure helpers shared by the mock API and the screens (same rules as backend/src/services/ice.ts) */

const card: IceCardInput & { publicFields: IcePublicFields } = {
  fullName: 'Zosia Kowalska', birthDate: '2012-05-01', diabetesType: 'type1', helps: '3 tabletki glukozy', equipment: 'pompa, sensor', allergies: 'penicylina',
  medications: 'insulina szybka', doctorName: 'dr Nowak', doctorPhone: '+48221234567', contacts: [{ name: 'Kamil', relation: 'tata', phone: '600100200' }],
  notes: 'tajna uwaga', lang: 'pl', publicFields: { ...ICE_DEFAULT_PUBLIC },
};
const UPDATED = '2026-10-05T10:00:00.000Z';

describe('normalizeIcePhone', () => {
  it('keeps digits and a leading plus, drops spaces and hyphens', () => {
    expect(normalizeIcePhone('600 100 200')).toBe('600100200');
    expect(normalizeIcePhone('+48 600-100-200')).toBe('+48600100200');
    expect(normalizeIcePhone('  22 123 45 67  ')).toBe('221234567');
    expect(normalizeIcePhone('112345')).toBe('112345'); // 6 digits is the lower bound
    expect(normalizeIcePhone('+123456789012345')).toBe('+123456789012345'); // 15 digits is the upper bound
  });

  it('rejects letters, a misplaced plus, too few and too many digits, and an empty value', () => {
    for (const bad of ['', '   ', 'abc', '600 abc 200', '12345', '1234567890123456', '+', '60+0100200', '(22) 123 45 67', '600.100.200', '++48600100200']) {
      expect(normalizeIcePhone(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('phone display', () => {
  it('spaces a Polish number in groups of three and leaves other numbers as stored', () => {
    expect(formatIcePhone('600100200')).toBe('600 100 200');
    expect(formatIcePhone('+48600100200')).toBe('+48 600 100 200');
    expect(formatIcePhone('221234567')).toBe('221 234 567');
    expect(formatIcePhone('+4915112345678')).toBe('+4915112345678');
  });

  it('builds a tel: link from the digits and the plus only', () => {
    expect(iceTelHref('+48600100200')).toBe('tel:+48600100200');
    expect(iceTelHref('600 100-200')).toBe('tel:600100200');
  });
});

describe('icePublicOf: only what the owner switched on', () => {
  it('by default shows name, type, helps, equipment, allergies, medication and contacts, and hides birth date, doctor and notes', () => {
    const v = icePublicOf(card, UPDATED);
    expect(v).toEqual({
      lang: 'pl', name: 'Zosia Kowalska', birthDate: null, diabetesType: 'type1', helps: '3 tabletki glukozy', equipment: 'pompa, sensor', allergies: 'penicylina',
      medications: 'insulina szybka', doctor: null, contacts: [{ name: 'Kamil', relation: 'tata', phone: '600100200' }], notes: null, updatedAt: UPDATED,
    });
    expect(JSON.stringify(v)).not.toContain('tajna uwaga');
    expect(JSON.stringify(v)).not.toContain('2012');
    expect(JSON.stringify(v)).not.toContain('Nowak');
  });

  it('each switch exposes exactly its own group', () => {
    const none: IcePublicFields = { name: false, birthDate: false, diabetesType: false, helps: false, equipment: false, allergies: false, medications: false, doctor: false, contacts: false, notes: false };
    const field: Record<(typeof ICE_PUBLIC_KEYS)[number], (v: ReturnType<typeof icePublicOf>) => unknown> = {
      name: (v) => v.name, birthDate: (v) => v.birthDate, diabetesType: (v) => v.diabetesType, helps: (v) => v.helps, equipment: (v) => v.equipment,
      allergies: (v) => v.allergies, medications: (v) => v.medications, doctor: (v) => v.doctor, contacts: (v) => (v.contacts.length ? v.contacts : null), notes: (v) => v.notes,
    };
    expect(iceHasContent(icePublicOf({ ...card, publicFields: none }, UPDATED))).toBe(false);
    for (const k of ICE_PUBLIC_KEYS) {
      const v = icePublicOf({ ...card, publicFields: { ...none, [k]: true } }, UPDATED);
      expect(field[k](v), `${k} on`).not.toBeNull();
      for (const other of ICE_PUBLIC_KEYS.filter((x) => x !== k)) expect(field[other](v), `${k} on, ${other} stays hidden`).toBeNull();
    }
  });

  it('an empty or unspecified group is null, so a hidden field is indistinguishable from an empty one', () => {
    const v = icePublicOf({ ...card, helps: '   ', diabetesType: 'unspecified', contacts: [], publicFields: { ...ICE_DEFAULT_PUBLIC, doctor: true } }, UPDATED);
    expect(v.helps).toBeNull();
    expect(v.diabetesType).toBeNull();
    expect(v.contacts).toEqual([]);
    expect(v.doctor).toEqual({ name: 'dr Nowak', phone: '+48221234567' });
    expect(icePublicOf({ ...card, doctorName: '', doctorPhone: '', publicFields: { ...ICE_DEFAULT_PUBLIC, doctor: true } }, UPDATED).doctor).toBeNull();
  });
});

describe('iceDay', () => {
  it('formats a calendar date without a time zone shift', () => {
    expect(iceDay('2012-05-01', 'pl')).toBe('1 maja 2012');
    expect(iceDay('2012-05-01', 'en')).toBe('May 1, 2012');
  });
});
