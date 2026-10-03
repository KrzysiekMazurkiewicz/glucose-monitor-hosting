import { describe, expect, it } from 'vitest';
import { REDACTED, pathOnly, scrubText } from '../../src/api/logging.js';

const SCHOOL = 'SzkolnyToken_abc-XYZ0123456789';
const AAPS = 'AapsPobranie_abc-XYZ0123456789';

describe('pathOnly', () => {
  it('zastępuje jeden segment tokenu po /v1/school/ (ukośnik na końcu zostaje; query i fragment odpadają)', () => {
    expect(pathOnly(`/v1/school/${SCHOOL}`)).toBe(`/v1/school/${REDACTED}`);
    expect(pathOnly(`/v1/school/${SCHOOL}/`)).toBe(`/v1/school/${REDACTED}/`);
    expect(pathOnly(`/v1/school/${SCHOOL}?x=1&token=${SCHOOL}`)).toBe(`/v1/school/${REDACTED}`);
    expect(pathOnly(`/v1/school/${SCHOOL}#${SCHOOL}`)).toBe(`/v1/school/${REDACTED}`);
    expect(pathOnly(`/v1/school/${SCHOOL}/extra`)).toBe(`/v1/school/${REDACTED}/extra`);
  });

  it('nadal maskuje token pobrania AAPS i obcina query', () => {
    expect(pathOnly(`/v1/aaps/downloads/${AAPS}`)).toBe(`/v1/aaps/downloads/${REDACTED}`);
    expect(pathOnly(`/v1/aaps/downloads/${AAPS}/`)).toBe(`/v1/aaps/downloads/${REDACTED}/`);
    expect(pathOnly(`/v1/aaps/downloads/${AAPS}?dl=1#frag`)).toBe(`/v1/aaps/downloads/${REDACTED}`);
  });

  it('trasy bez sekretu w segmencie ścieżki zostawia bez zmian (po obcięciu query i fragmentu)', () => {
    expect(pathOnly('/v1/plans')).toBe('/v1/plans');
    expect(pathOnly('/v1/plans?access_token=sekret#x')).toBe('/v1/plans');
    expect(pathOnly('/v1/me/school')).toBe('/v1/me/school');
    expect(pathOnly('/v1/me/school/link')).toBe('/v1/me/school/link');
    expect(pathOnly('/v1/subdomain/zosia/available')).toBe('/v1/subdomain/zosia/available');
    expect(pathOnly('/v1/admin/promo-codes/LATO10')).toBe('/v1/admin/promo-codes/LATO10');
    expect(pathOnly('/v1/auth/magic-link/verify')).toBe('/v1/auth/magic-link/verify');
    expect(pathOnly('/healthz')).toBe('/healthz');
  });

  it('scrubText maskuje ten sam segment w dowolnym tekście (druga linia, obok pathOnly)', () => {
    expect(scrubText(`otwarto /v1/school/${SCHOOL} i /v1/aaps/downloads/${AAPS}/plik`)).toBe(`otwarto /v1/school/${REDACTED} i /v1/aaps/downloads/${REDACTED}/plik`);
    expect(scrubText('/v1/me/school/link')).toBe('/v1/me/school/link');
  });
});
