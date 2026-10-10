/** pairing code: 10 Crockford base32 characters (no I, L, O, U), shown as XXXX-XXXX-XX */
export function formatPairCode(raw: string): string {
  const clean = raw
    .toUpperCase()
    .replace(/[^0-9A-HJKMNP-TV-Z]/g, '')
    .slice(0, 10);
  return [clean.slice(0, 4), clean.slice(4, 8), clean.slice(8, 10)].filter(Boolean).join('-');
}

export const isCompletePairCode = (code: string) => code.replace(/-/g, '').length === 10;
