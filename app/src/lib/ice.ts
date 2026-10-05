import type { IceCardInput, IceContact, IcePublicCardDto, IcePublicFields } from '@/api/types';

/*
 * Karta ICE: shared pure helpers of the mock API and the screens. The rules are the same as in backend/src/services/ice.ts
 * (the server stays the authority: it validates, normalises and builds the public projection; the mock only mirrors it).
 */

/** groups with a "show on the public card" switch, in the order of the card */
export const ICE_PUBLIC_KEYS = ['name', 'birthDate', 'diabetesType', 'helps', 'equipment', 'allergies', 'medications', 'doctor', 'contacts', 'notes'] as const;
export type IcePublicKey = (typeof ICE_PUBLIC_KEYS)[number];

/** public by default: name, diabetes type, what helps, equipment, allergies, medications, contacts; hidden: birth date, doctor, notes */
export const ICE_DEFAULT_PUBLIC: IcePublicFields = {
  name: true, birthDate: false, diabetesType: true, helps: true, equipment: true, allergies: true, medications: true, doctor: false, contacts: true, notes: false,
};

export const ICE_LIMITS = { fullName: 80, helps: 1000, equipment: 300, allergies: 300, medications: 500, doctorName: 80, notes: 500, contacts: 5, contactName: 60, relation: 40 } as const;

/** phone: digits, a leading + optional, spaces and hyphens allowed when typing; stored normalised, 6 to 15 digits (null = invalid) */
export function normalizeIcePhone(raw: string): string | null {
  const s = raw.trim();
  if (!/^\+?[0-9 -]+$/.test(s)) return null;
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  return `${s.startsWith('+') ? '+' : ''}${digits}`;
}

/** readable phone for display (the `tel:` link always uses the normalised number) */
export function formatIcePhone(phone: string): string {
  const pl = /^(\+48)?(\d{3})(\d{3})(\d{3})$/.exec(phone);
  if (pl) return [pl[1], pl[2], pl[3], pl[4]].filter(Boolean).join(' ');
  return phone;
}

export const iceTelHref = (phone: string) => `tel:${phone.replace(/[^0-9+]/g, '')}`;

const nz = (s: string) => (s.trim() ? s : null);

/** the public projection: ONLY the groups switched on; hidden or empty = null (`contacts`: []). Mirrors the server `publicCard`. */
export function icePublicOf(card: IceCardInput & { publicFields: IcePublicFields }, updatedAt: string): IcePublicCardDto {
  const pf = { ...ICE_DEFAULT_PUBLIC, ...card.publicFields };
  const doctorOn = pf.doctor && (card.doctorName.trim() || card.doctorPhone);
  return {
    lang: card.lang,
    name: pf.name ? nz(card.fullName) : null,
    birthDate: pf.birthDate ? card.birthDate : null,
    diabetesType: pf.diabetesType && card.diabetesType !== 'unspecified' ? card.diabetesType : null,
    helps: pf.helps ? nz(card.helps) : null,
    equipment: pf.equipment ? nz(card.equipment) : null,
    allergies: pf.allergies ? nz(card.allergies) : null,
    medications: pf.medications ? nz(card.medications) : null,
    doctor: doctorOn ? { name: card.doctorName, phone: card.doctorPhone } : null,
    contacts: pf.contacts ? card.contacts : [],
    notes: pf.notes ? nz(card.notes) : null,
    updatedAt,
  };
}

/** does the public card have anything to show at all */
export const iceHasContent = (v: IcePublicCardDto): boolean =>
  !!(v.name || v.birthDate || v.diabetesType || v.helps || v.equipment || v.allergies || v.medications || v.doctor || v.contacts.length || v.notes);

export const emptyIceContact = (): IceContact => ({ name: '', relation: '', phone: '' });

/** a short date for the card (`YYYY-MM-DD` → locale) without a time zone shift */
export function iceDay(iso: string, lang: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1)));
}
