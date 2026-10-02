import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { SecretBox } from './secretbox.js';

/**
 * Szyfrowanie kopertowe (envelope): osobny klucz DEK (AES-256) na każdy sekret, DEK opakowany kluczem głównym (SecretBox / ENCRYPTION_KEY).
 * Dane: [iv 12 B][tag 16 B][szyfrogram]; AAD wiąże szyfrogram z wierszem (np. `aaps_keys:<id>`), więc przeniesienie do innego wiersza nie zadziała.
 * Usunięcie wiersza (razem z opakowanym DEK) = kryptograficzne zniszczenie sekretu.
 */
export interface Sealed { wrappedDek: string; blob: Buffer }

export function seal(box: SecretBox, plain: Buffer, aad: string): Sealed {
  const dek = randomBytes(32);
  try {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', dek, iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plain), c.final()]);
    return { wrappedDek: box.encrypt(dek.toString('base64'), `${aad}:dek`), blob: Buffer.concat([iv, c.getAuthTag(), ct]) };
  } finally { dek.fill(0); }
}

export function open(box: SecretBox, sealed: Sealed, aad: string): Buffer {
  const dek = Buffer.from(box.decrypt(sealed.wrappedDek, `${aad}:dek`), 'base64');
  try {
    if (dek.length !== 32 || sealed.blob.length < 29) throw new Error('invalid sealed blob');
    const d = createDecipheriv('aes-256-gcm', dek, sealed.blob.subarray(0, 12));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(sealed.blob.subarray(12, 28));
    return Buffer.concat([d.update(sealed.blob.subarray(28)), d.final()]);
  } finally { dek.fill(0); }
}
