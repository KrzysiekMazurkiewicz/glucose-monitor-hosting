/**
 * pairing code: 10 Crockford base32 characters (no I, L, O, U), shown as XXXX-XXXX-XX. Typed by hand, O is read as 0 and I or L as 1 (like the server,
 * app-pairing.ts › normalizePairCode); U and anything else is dropped.
 */
export function formatPairCode(raw: string): string {
  const clean = raw
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/[^0-9A-HJKMNP-TV-Z]/g, '')
    .slice(0, 10);
  return [clean.slice(0, 4), clean.slice(4, 8), clean.slice(8, 10)].filter(Boolean).join('-');
}

export const isCompletePairCode = (code: string) => code.replace(/-/g, '').length === 10;
