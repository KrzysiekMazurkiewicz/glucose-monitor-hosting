import { describe, expect, it } from 'vitest';
import { REDACTED, pathOnly, scrubText } from '../../src/api/logging.js';

const SCHOOL = 'SzkolnyToken_abc-XYZ0123456789';
const AAPS = 'AapsPobranie_abc-XYZ0123456789';

describe('pathOnly', () => {
  it('zastępuje token linku z Udostępniania (/v1/share/<token>), ale nie /v1/me/share', () => {
    expect(pathOnly(`/v1/share/${SCHOOL}`)).toBe(`/v1/share/${REDACTED}`);
    expect(scrubText(`GET /v1/share/${SCHOOL}?x=1`)).toBe(`GET /v1/share/${REDACTED}?x=1`);
    expect(pathOnly('/v1/me/share')).toBe('/v1/me/share');
    expect(pathOnly('/v1/me/share/7d3f0c1e-1111-4222-8333-944455556666')).toBe('/v1/me/share/7d3f0c1e-1111-4222-8333-944455556666');
  });
  it('zastępuje token linku awaryjnego Karty ICE (/v1/ice/<token>), ale nie /v1/me/ice', () => {
    expect(pathOnly(`/v1/ice/${SCHOOL}`)).toBe(`/v1/ice/${REDACTED}`);
    expect(pathOnly(`/v1/ice/${SCHOOL}?x=1#frag`)).toBe(`/v1/ice/${REDACTED}`);
    expect(pathOnly(`/v1/ice/${SCHOOL}/`)).toBe(`/v1/ice/${REDACTED}/`);
    expect(scrubText(`GET /v1/ice/${SCHOOL}?x=1`)).toBe(`GET /v1/ice/${REDACTED}?x=1`);
    expect(pathOnly('/v1/me/ice')).toBe('/v1/me/ice');
    expect(pathOnly('/v1/me/ice/link')).toBe('/v1/me/ice/link');
  });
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
