import { formatPairCode, isCompletePairCode } from './pairing';

describe('formatPairCode', () => {
  it('groups 10 characters as XXXX-XXXX-XX and upper-cases them', () => {
    expect(formatPairCode('k7xr48pdq2')).toBe('K7XR-48PD-Q2');
  });

  it('drops separators, spaces and letters outside Crockford base32; reads O as 0 and I or L as 1 like the server', () => {
    expect(formatPairCode('K7XR - 48PD - Q2')).toBe('K7XR-48PD-Q2');
    expect(formatPairCode('ILOU1234')).toBe('1101-234');
    expect(formatPairCode('k7xr-48pd-q2'.replace('4', 'l'))).toBe('K7XR-18PD-Q2');
    expect(formatPairCode('UUU')).toBe('');
  });

  it('cuts after 10 characters and formats partial input', () => {
    expect(formatPairCode('K7XR48PDQ2ZZZ')).toBe('K7XR-48PD-Q2');
    expect(formatPairCode('K7XR4')).toBe('K7XR-4');
  });

  it('knows when the code is complete', () => {
    expect(isCompletePairCode('K7XR-48PD-Q2')).toBe(true);
    expect(isCompletePairCode('K7XR-48PD')).toBe(false);
  });
});
