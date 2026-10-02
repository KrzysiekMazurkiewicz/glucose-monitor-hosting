import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { open, seal } from '../../src/crypto/envelope.js';
import { SecretBox, generateKeyB64 } from '../../src/crypto/secretbox.js';
import { KeystoreError, buildJksForTest, buildPkcs12, certFingerprint, generateKeystore, parseKeystore } from '../../src/services/aaps/keystore.js';

const hasOpenssl = spawnSync('openssl', ['version']).status === 0;
const PW = 'correct horse battery';

describe('envelope (szyfrowanie kopertowe)', () => {
  it('seal/open round-trip; zły AAD albo inny klucz główny = błąd; szyfrogram nie zawiera jawnego tekstu', () => {
    const box = new SecretBox(generateKeyB64());
    const plain = Buffer.from('tajny-keystore-bytes-0123456789');
    const s = seal(box, plain, 'aaps_keys:abc');
    expect(s.blob.includes(plain)).toBe(false);
    expect(open(box, s, 'aaps_keys:abc').equals(plain)).toBe(true);
    expect(() => open(box, s, 'aaps_keys:other')).toThrow();
    expect(() => open(new SecretBox(generateKeyB64()), s, 'aaps_keys:abc')).toThrow();
    const tampered = { ...s, blob: Buffer.from(s.blob) }; tampered.blob[40] = tampered.blob[40]! ^ 1;
    expect(() => open(box, tampered, 'aaps_keys:abc')).toThrow();
  });
});

describe('keystore: generator i parser', () => {
  it('wygenerowany PKCS#12 czyta własny parser i odbicie odszyfrowuje się tym samym odciskiem', async () => {
    const g = await generateKeystore(PW, new Date('2026-10-01T00:00:00Z'));
    const p = parseKeystore(g.p12, PW);
    expect(p.alias).toBe('aaps');
    expect(p.fingerprint).toBe(g.fingerprint);
    expect(p.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(certFingerprint(p.certDer)).toBe(g.fingerprint);
  }, 30_000);

  it('zły hasło => bad_password; plik nie-keystore => not_keystore; zbyt krótki plik => not_keystore', async () => {
    const g = await generateKeystore(PW, new Date());
    expect(() => parseKeystore(g.p12, 'zle-haslo-123')).toThrowError(expect.objectContaining({ code: 'bad_password' }));
    expect(() => parseKeystore(Buffer.from('to nie jest keystore, tylko zwykły tekst o dłuższej treści'), PW)).toThrowError(expect.objectContaining({ code: 'not_keystore' }));
    expect(() => parseKeystore(Buffer.from('x'), PW)).toThrowError(KeystoreError);
    expect(() => parseKeystore(Buffer.concat([Buffer.from([0xca, 0xfe, 0xfe, 0xed]), Buffer.alloc(40)]), PW)).toThrowError(expect.objectContaining({ code: 'unsupported' }));
  }, 30_000);

  it('komunikaty błędów nie zawierają hasła ani materiału klucza', async () => {
    const g = await generateKeystore(PW, new Date());
    try { parseKeystore(g.p12, 'sekretne-haslo-xyz'); } catch (e) { expect((e as Error).message).not.toContain('sekretne-haslo-xyz'); }
  }, 30_000);

  it('JKS (wektor zbudowany w teście: Sun key protector + SHA-1) – odczyt, zły PIN, uszkodzenie', async () => {
    const g = await generateKeystore(PW, new Date());
    const parsed = parseKeystore(g.p12, PW);
    const jks = buildJksForTest(parsed.pkcs8, parsed.certDer, 'mojklucz', PW);
    const p = parseKeystore(jks, PW);
    expect(p.alias).toBe('mojklucz');
    expect(p.fingerprint).toBe(g.fingerprint);
    expect(() => parseKeystore(jks, 'zle-haslo-123')).toThrowError(expect.objectContaining({ code: 'bad_password' }));
    const broken = Buffer.from(jks); broken[60] = broken[60]! ^ 0xff;
    expect(() => parseKeystore(broken, PW)).toThrowError(KeystoreError);
  }, 30_000);

  it.skipIf(!hasOpenssl)('openssl odczytuje wygenerowany PKCS#12 (hasło OK, MAC OK, odcisk zgodny)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ks-'));
    try {
      const g = await generateKeystore(PW, new Date());
      writeFileSync(join(dir, 'a.p12'), g.p12);
      const out = execFileSync('openssl', ['pkcs12', '-in', join(dir, 'a.p12'), '-passin', `pass:${PW}`, '-nodes'], { encoding: 'utf8' });
      expect(out).toContain('BEGIN PRIVATE KEY');
      expect(out).toContain('BEGIN CERTIFICATE');
      expect(out).toMatch(/friendlyName: aaps/);
      writeFileSync(join(dir, 'c.pem'), out.slice(out.indexOf('-----BEGIN CERTIFICATE-----')));
      const fp = execFileSync('openssl', ['x509', '-in', join(dir, 'c.pem'), '-noout', '-fingerprint', '-sha256'], { encoding: 'utf8' }).split('=')[1]!.trim();
      expect(fp).toBe(g.fingerprint);
      const bad = spawnSync('openssl', ['pkcs12', '-in', join(dir, 'a.p12'), '-passin', 'pass:wrong-password', '-nodes']);
      expect(bad.status).not.toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it.skipIf(!hasOpenssl)('parser czyta PKCS#12 z openssl: domyślny (AES-256 + SHA-256) oraz stary (3DES + SHA-1)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ks-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-subj', '/CN=test', '-days', '3650'], { stdio: 'ignore' });
      const fp = execFileSync('openssl', ['x509', '-in', join(dir, 'c.pem'), '-noout', '-fingerprint', '-sha256'], { encoding: 'utf8' }).split('=')[1]!.trim();
      execFileSync('openssl', ['pkcs12', '-export', '-inkey', join(dir, 'k.pem'), '-in', join(dir, 'c.pem'), '-name', 'ossl', '-passout', `pass:${PW}`, '-out', join(dir, 'new.p12')]);
      const p1 = parseKeystore(readFileSync(join(dir, 'new.p12')), PW);
      expect(p1.fingerprint).toBe(fp);
      expect(p1.alias).toBe('ossl');
      const legacy = spawnSync('openssl', ['pkcs12', '-export', '-legacy', '-certpbe', 'PBE-SHA1-3DES', '-keypbe', 'PBE-SHA1-3DES', '-macalg', 'sha1', '-inkey', join(dir, 'k.pem'), '-in', join(dir, 'c.pem'), '-name', 'old', '-passout', `pass:${PW}`, '-out', join(dir, 'old.p12')]);
      if (legacy.status === 0) {
        const p2 = parseKeystore(readFileSync(join(dir, 'old.p12')), PW);
        expect(p2.fingerprint).toBe(fp);
        expect(() => parseKeystore(readFileSync(join(dir, 'old.p12')), 'zle-haslo-123')).toThrowError(expect.objectContaining({ code: 'bad_password' }));
      }
      // RC2-40 (bardzo stary format) => czytelny błąd z podpowiedzią, nie crash
      const rc2 = spawnSync('openssl', ['pkcs12', '-export', '-legacy', '-certpbe', 'PBE-SHA1-RC2-40', '-keypbe', 'PBE-SHA1-RC2-40', '-macalg', 'sha1', '-inkey', join(dir, 'k.pem'), '-in', join(dir, 'c.pem'), '-passout', `pass:${PW}`, '-out', join(dir, 'rc2.p12')]);
      if (rc2.status === 0) expect(() => parseKeystore(readFileSync(join(dir, 'rc2.p12')), PW)).toThrowError(expect.objectContaining({ code: 'unsupported' }));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it('buildPkcs12 z kluczem niepasującym do certyfikatu nie jest akceptowany przy odczycie', async () => {
    const a = await generateKeystore(PW, new Date());
    const b = await generateKeystore(PW, new Date());
    const pa = parseKeystore(a.p12, PW), pb = parseKeystore(b.p12, PW);
    const mixed = buildPkcs12(pa.pkcs8, pb.certDer, 'x', PW);
    expect(() => parseKeystore(mixed, PW)).toThrowError(expect.objectContaining({ code: 'not_keystore' }));
  }, 30_000);
});
