import { describe, expect, it } from 'vitest';
import { DEFAULT_PUBLIC, PUBLIC_KEYS, iceBody, iceLinkBody, normalizePhone, publicCard, type PublicFields } from '../../src/services/ice.js';

describe('normalizePhone', () => {
  it.each([
    ['600100200', '600100200'],
    ['600 100 200', '600100200'],
    ['600-100-200', '600100200'],
    ['+48 600 100 200', '+48600100200'],
    ['+48-600-100-200', '+48600100200'],
    ['  +48 22 123 45 67  ', '+48221234567'],
    ['+ 48 600 100 200', '+48600100200'],
    ['123456', '123456'],
    ['123456789012345', '123456789012345'],
    ['+123456789012345', '+123456789012345'],
    ['0048 600 100 200', '0048600100200'],
  ])('przyjmuje %j i zapisuje %j', (raw, out) => expect(normalizePhone(raw)).toBe(out));

  it.each([
    [''], ['   '], ['+'], ['-'], ['abc'], ['600abc100'], ['12345'], ['1234567890123456'], ['+1234567890123456'], ['600++100200'], ['600+100200'],
    ['(22) 123 45 67'], ['600.100.200'], ['600 100 200 ext 5'], ['tel: 600100200'], ['١٢٣٤٥٦'], ['600\n100200'],
  ])('odrzuca %j', (raw) => expect(normalizePhone(raw)).toBeNull());
});

const row = (over: Record<string, unknown> = {}) => ({
  instance_id: 'i1', full_name: 'Zosia Testowa', birth_date_text: '2015-03-02', diabetes_type: 'type1' as const, helps_text: 'Glukoza z plecaka', equipment: 'Pompa',
  allergies: 'Penicylina', medications: 'Insulina', doctor_name: 'dr Anna', doctor_phone: '+48221234567',
  contacts: [{ name: 'Kamil', relation: 'tata', phone: '600100200' }], notes: 'Uwaga', lang: 'pl' as const, public_fields: null,
  token_hash: null, token_enc: null, link_created_at: null, last_viewed_at: null, view_count: 0, updated_at: new Date('2026-01-15T10:00:00Z'), ...over,
});

describe('publicCard (jedyna projekcja widoku publicznego i podglądu)', () => {
  it('domyślnie publiczne: imię, typ cukrzycy, co pomaga, sprzęt, alergie, leki, kontakty; ukryte: data urodzenia, lekarz, uwagi', () => {
    const v = publicCard(row());
    expect(v).toMatchObject({
      lang: 'pl', name: 'Zosia Testowa', birthDate: null, diabetesType: 'type1', helps: 'Glukoza z plecaka', equipment: 'Pompa', allergies: 'Penicylina',
      medications: 'Insulina', doctor: null, notes: null, contacts: [{ name: 'Kamil', relation: 'tata', phone: '600100200' }],
    });
    expect(DEFAULT_PUBLIC).toEqual({ name: true, birthDate: false, diabetesType: true, helps: true, equipment: true, allergies: true, medications: true, doctor: false, contacts: true, notes: false });
  });

  it('wszystko wyłączone: nic poza językiem i datą aktualizacji', () => {
    const off = Object.fromEntries(PUBLIC_KEYS.map((k) => [k, false])) as PublicFields;
    expect(publicCard(row({ public_fields: off }))).toEqual({
      lang: 'pl', name: null, birthDate: null, diabetesType: null, helps: null, equipment: null, allergies: null, medications: null, doctor: null, contacts: [], notes: null,
      updatedAt: new Date('2026-01-15T10:00:00Z'),
    });
  });

  it('wszystko włączone: lekarz i uwagi też, data urodzenia też', () => {
    const on = Object.fromEntries(PUBLIC_KEYS.map((k) => [k, true])) as PublicFields;
    expect(publicCard(row({ public_fields: on }))).toMatchObject({ birthDate: '2015-03-02', doctor: { name: 'dr Anna', phone: '+48221234567' }, notes: 'Uwaga' });
  });

  it('puste i białoznakowe pola oraz „nie podano” to null, a lekarz bez imienia i telefonu to null', () => {
    const on = Object.fromEntries(PUBLIC_KEYS.map((k) => [k, true])) as PublicFields;
    const v = publicCard(row({ public_fields: on, diabetes_type: 'unspecified', helps_text: '', equipment: '  ', allergies: '\n', medications: '', doctor_name: ' ', doctor_phone: '', notes: '', full_name: '   ', contacts: [] }));
    expect(v).toMatchObject({ diabetesType: null, helps: null, equipment: null, allergies: null, medications: null, doctor: null, notes: null, name: null, contacts: [] });
  });

  it('brakujące klucze w public_fields (starszy wiersz) przyjmują wartości domyślne, nieznane klucze są ignorowane', () => {
    const v = publicCard(row({ public_fields: { name: false, extra: true } }));
    expect(v.name).toBeNull();
    expect(v.helps).toBe('Glukoza z plecaka');
    expect(v.notes).toBeNull();
    expect(Object.keys(v)).not.toContain('extra');
  });

  it('odpowiedź nigdy nie zawiera kluczy spoza listy (żadnych identyfikatorów, tokenu, adresu)', () => {
    const v = publicCard(row({ token_hash: 'hash', token_enc: 'enc', instance_id: 'inst-123' }));
    expect(Object.keys(v).sort()).toEqual(['allergies', 'birthDate', 'contacts', 'diabetesType', 'doctor', 'equipment', 'helps', 'lang', 'medications', 'name', 'notes', 'updatedAt']);
    expect(JSON.stringify(v)).not.toMatch(/inst-123|hash|enc/);
  });
});

describe('iceBody (schemat zapisu)', () => {
  const ok = {
    fullName: 'Zosia', birthDate: null, diabetesType: 'type1', helps: '', equipment: '', allergies: '', medications: '', doctorName: '', doctorPhone: '', contacts: [], notes: '', lang: 'pl',
  };
  it('przycina białe znaki, normalizuje telefony i zostawia nowe linie w tekście', () => {
    const r = iceBody.parse({ ...ok, fullName: '  Zosia  ', helps: '  linia 1\nlinia 2  ', doctorPhone: ' +48 22 123-45-67 ', contacts: [{ name: ' Kamil ', relation: ' tata ', phone: ' 600 100 200 ' }] });
    expect(r).toMatchObject({ fullName: 'Zosia', helps: 'linia 1\nlinia 2', doctorPhone: '+48221234567', contacts: [{ name: 'Kamil', relation: 'tata', phone: '600100200' }] });
  });
  it('odrzuca brakujące pola, nieznane pola, zły typ i znak NUL', () => {
    expect(iceBody.safeParse({ ...ok, helps: undefined }).success).toBe(false);
    expect(iceBody.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(iceBody.safeParse({ ...ok, diabetesType: 'x' }).success).toBe(false);
    expect(iceBody.safeParse({ ...ok, notes: 'a\u0000b' }).success).toBe(false);
    expect(iceBody.safeParse({ ...ok, fullName: '   ' }).success).toBe(false);
    expect(iceBody.safeParse({ ...ok, birthDate: '2015-02-30' }).success).toBe(false);
    expect(iceBody.safeParse({ ...ok, birthDate: '2016-02-29' }).success).toBe(true);
    expect(iceBody.safeParse({ ...ok, birthDate: '2015-02-29' }).success).toBe(false);
  });
  it('błąd telefonu nie powtarza wpisanej wartości', () => {
    const r = iceBody.safeParse({ ...ok, contacts: [{ name: 'A', relation: '', phone: 'sekretny-numer' }] });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).not.toContain('sekretny-numer');
  });
  it('zgoda na link: tylko dokładnie consent=true', () => {
    expect(iceLinkBody.safeParse({ consent: true }).success).toBe(true);
    for (const b of [{}, { consent: false }, { consent: 'true' }, { consent: 1 }, { consent: true, extra: 1 }]) expect(iceLinkBody.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });
});
