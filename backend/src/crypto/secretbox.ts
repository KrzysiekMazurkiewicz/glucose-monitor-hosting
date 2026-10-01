import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM. Format: v1:<iv b64url>:<tag b64url>:<ciphertext b64url>.
 * `aad` wiąże szyfrogram z miejscem użycia (tabela.kolumna:id wiersza) – przeniesienie szyfrogramu
 * do innego wiersza/tenanta nie da się odszyfrować.
 */
export class SecretBox {
  private key: Buffer;
  constructor(keyB64: string) {
    this.key = Buffer.from(keyB64, 'base64');
    if (this.key.length !== 32) throw new Error('ENCRYPTION_KEY must be base64 of exactly 32 bytes');
  }
  encrypt(plain: string, aad: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':');
  }
  decrypt(blob: string, aad: string): string {
    const [v, iv, tag, ct] = blob.split(':');
    if (v !== 'v1' || !iv || !tag || !ct) throw new Error('invalid ciphertext format');
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  }
}

export function generateKeyB64(): string {
  return randomBytes(32).toString('base64');
}
