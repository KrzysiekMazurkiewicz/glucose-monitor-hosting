import type { IceCardInput, IceContact, IcePublicCardDto, IcePublicFields } from '@/api/dto';

/*
 * Karta ICE w aplikacji (polecenie właściciela 11.10.2026: „telefon ma obsługiwać kartę ICE tak samo jak strona WWW”): zasady formularza, projekcja
 * publiczna dla danych przykładowych i data urodzenia wpisywana po polsku (DD.MM.RRRR). Te same reguły co panel (app/src/lib/ice.ts); rozstrzyga serwer
 * (backend/src/services/ice.ts): sprawdza, normalizuje i buduje to, co widzi obca osoba po linku.
 */

/** grupy z przełącznikiem „pokazuj na karcie publicznej”, w kolejności karty */
export const ICE_PUBLIC_KEYS = ['name', 'birthDate', 'diabetesType', 'helps', 'equipment', 'allergies', 'medications', 'doctor', 'contacts', 'notes'] as const;
export type IcePublicKey = (typeof ICE_PUBLIC_KEYS)[number];

/** domyślnie publiczne: imię, typ cukrzycy, co pomaga, sprzęt, alergie, leki, kontakty; ukryte: data urodzenia, lekarz, uwagi */
export const ICE_DEFAULT_PUBLIC: IcePublicFields = {
  name: true, birthDate: false, diabetesType: true, helps: true, equipment: true, allergies: true, medications: true, doctor: false, contacts: true, notes: false,
};

export const ICE_LIMITS = { fullName: 80, helps: 1000, equipment: 300, allergies: 300, medications: 500, doctorName: 80, notes: 500, contacts: 5, contactName: 60, relation: 40, phone: 30 } as const;

/** telefon: cyfry, opcjonalny + na początku, przy wpisie spacje i myślniki; zapis znormalizowany, 6–15 cyfr (null = zły) */
export function normalizeIcePhone(raw: string): string | null {
  const s = raw.trim();
  if (!/^\+?[0-9 -]+$/.test(s)) return null;
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  return `${s.startsWith('+') ? '+' : ''}${digits}`;
}

/** czytelny telefon (+48 600 100 200); połączenie zawsze z numerem znormalizowanym */
export function formatIcePhone(phone: string): string {
  const pl = /^(\+48)?(\d{3})(\d{3})(\d{3})$/.exec(phone);
  if (pl) return [pl[1], pl[2], pl[3], pl[4]].filter(Boolean).join(' ');
  return phone;
}

const nz = (s: string) => (s.trim() ? s : null);

/** projekcja publiczna: TYLKO grupy włączone, ukryte albo puste = null (`contacts`: []); jak `publicCard` serwera – dla wersji pokazowej */
export function icePublicOf(card: IceCardInput, updatedAt: string): IcePublicCardDto {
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

/** czy karta publiczna ma cokolwiek do pokazania */
export const iceHasContent = (v: IcePublicCardDto): boolean =>
  !!(v.name || v.birthDate || v.diabetesType || v.helps || v.equipment || v.allergies || v.medications || v.doctor || v.contacts.length || v.notes);

export const emptyIceContact = (): IceContact => ({ name: '', relation: '', phone: '' });

/** data urodzenia wpisana w aplikacji (DD.MM.RRRR; kropki, myślniki albo ukośniki) → `YYYY-MM-DD`; pusto → null; zła → undefined */
export function parseBirthDate(raw: string): string | null | undefined {
  const s = raw.trim();
  if (!s) return null;
  const m = /^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})$/.exec(s);
  if (!m) return undefined;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  const at = new Date(Date.UTC(y, mo - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return undefined;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** `YYYY-MM-DD` → DD.MM.RRRR do pola formularza */
export function formatBirthDate(iso: string | null): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return y && m && d ? `${d}.${m}.${y}` : '';
}

/** pisanie daty samymi cyframi: kropki same po dniu i miesiącu (12042016 → 12.04.2016); wpisane kropki zostają */
export function typeBirthDate(raw: string): string {
  if (/[.\-/]/.test(raw)) return raw.replace(/[^0-9.\-/]/g, '').slice(0, 10);
  const digits = raw.replace(/[^0-9]/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`;
}

/** formularz w aplikacji: jak karta, tylko data urodzenia jako tekst wpisany przez człowieka */
export type IceForm = Omit<IceCardInput, 'birthDate'> & { birthDate: string };

export const iceFormOf = (card: IceCardInput): IceForm => ({ ...card, birthDate: formatBirthDate(card.birthDate), contacts: card.contacts.map((c) => ({ ...c })), publicFields: { ...card.publicFields } });

export interface IceErrors {
  fullName?: 'required';
  birthDate?: 'bad';
  doctorPhone?: 'bad';
  contacts: { name?: 'required'; phone?: 'bad' }[];
  any: boolean;
}

/** sprawdzenie jak w panelu (serwer i tak rozstrzyga): imię wymagane, data od 1900-01-01 do jutra, telefony 6–15 cyfr, wiersz kontaktu z czymkolwiek = imię i telefon */
export function checkIce(f: IceForm, now: number): IceErrors {
  const e: IceErrors = { contacts: f.contacts.map(() => ({})), any: false };
  if (!f.fullName.trim()) e.fullName = 'required';
  const birth = parseBirthDate(f.birthDate);
  const maxDay = new Date(now + 86_400_000).toISOString().slice(0, 10);
  if (birth === undefined || (birth && (birth < '1900-01-01' || birth > maxDay))) e.birthDate = 'bad';
  if (f.doctorPhone.trim() && normalizeIcePhone(f.doctorPhone) === null) e.doctorPhone = 'bad';
  f.contacts.forEach((c, i) => {
    if (!c.name.trim() && !c.phone.trim()) return; // pusty wiersz po prostu znika przy zapisie
    if (!c.name.trim()) e.contacts[i]!.name = 'required';
    if (normalizeIcePhone(c.phone) === null) e.contacts[i]!.phone = 'bad';
  });
  e.any = !!(e.fullName || e.birthDate || e.doctorPhone || e.contacts.some((c) => c.name || c.phone));
  return e;
}

/** to, co dostaje serwer: przycięte imiona, puste wiersze kontaktów pominięte, data jako `YYYY-MM-DD` (po checkIce) */
export function icePayload(f: IceForm): IceCardInput {
  return {
    ...f,
    fullName: f.fullName.trim(),
    birthDate: parseBirthDate(f.birthDate) ?? null,
    contacts: f.contacts.filter((c) => c.name.trim() || c.phone.trim()).map((c) => ({ name: c.name.trim(), relation: c.relation.trim(), phone: c.phone.trim() })),
  };
}
