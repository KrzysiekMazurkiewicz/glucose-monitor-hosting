/*
 * Keystore bez JDK: generowanie PKCS#12 (samopodpisany certyfikat RSA) i odczyt wgranych JKS / PKCS#12.
 *  - generowany: PBES2 (PBKDF2-HMAC-SHA256 + AES-256-CBC), MAC HMAC-SHA256, alias `aaps`, hasło klucza = hasło magazynu;
 *  - odczyt: JKS (SHA-1 integrity + Sun key protector), PKCS#12 (PBES2, 3DES; RC2-40 odrzucony z podpowiedzią), MAC sprawdzany zawsze;
 *  - wszystko normalizujemy do PKCS#12 (klucz PKCS#8 + certyfikat) – skrypt podpisujący dostaje zawsze ten sam format.
 * Hasła i klucze nigdy nie trafiają do komunikatów błędów.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPair, pbkdf2Sync, randomBytes, sign } from 'node:crypto';
import { promisify } from 'node:util';
import { Asn1Error, asInt, bmp, children, explicit, expectTag, implicitOctet, int, nul, octet, oid, oidOf, parse, seq, set, tlv, utf8, type Node } from './asn1.js';

export class KeystoreError extends Error {
  constructor(public code: 'not_keystore' | 'bad_password' | 'unsupported' | 'no_key', message: string) { super(message); }
}

export interface ParsedKeystore { alias: string; pkcs8: Buffer; certDer: Buffer; fingerprint: string }

const OID = {
  data: '1.2.840.113549.1.7.1', encryptedData: '1.2.840.113549.1.7.6',
  keyBag: '1.2.840.113549.1.12.10.1.1', shroudedKeyBag: '1.2.840.113549.1.12.10.1.2', certBag: '1.2.840.113549.1.12.10.1.3',
  x509: '1.2.840.113549.1.9.22.1', friendlyName: '1.2.840.113549.1.9.20', localKeyId: '1.2.840.113549.1.9.21',
  pbes2: '1.2.840.113549.1.5.13', pbkdf2: '1.2.840.113549.1.5.12', hmacSha256: '1.2.840.113549.2.9', hmacSha1: '1.2.840.113549.2.7', hmacSha512: '1.2.840.113549.2.11', hmacSha384: '1.2.840.113549.2.10',
  aes256cbc: '2.16.840.1.101.3.4.1.42', aes128cbc: '2.16.840.1.101.3.4.1.2', aes192cbc: '2.16.840.1.101.3.4.1.22',
  sha1: '1.3.14.3.2.26', sha256: '2.16.840.1.101.3.4.2.1', sha384: '2.16.840.1.101.3.4.2.2', sha512: '2.16.840.1.101.3.4.2.3',
  p12Des3: '1.2.840.113549.1.12.1.3', p12Rc2_40: '1.2.840.113549.1.12.1.6', p12Rc2_128: '1.2.840.113549.1.12.1.5', p12Rc4: '1.2.840.113549.1.12.1.1',
  sha256WithRsa: '1.2.840.113549.1.1.11', cn: '2.5.4.3',
} as const;
const HASH_BY_OID: Record<string, { name: string; u: number; v: number }> = {
  [OID.sha1]: { name: 'sha1', u: 20, v: 64 }, [OID.sha256]: { name: 'sha256', u: 32, v: 64 },
  [OID.sha384]: { name: 'sha384', u: 48, v: 128 }, [OID.sha512]: { name: 'sha512', u: 64, v: 128 },
};
const PRF_BY_OID: Record<string, string> = { [OID.hmacSha1]: 'sha1', [OID.hmacSha256]: 'sha256', [OID.hmacSha384]: 'sha384', [OID.hmacSha512]: 'sha512' };
const AES_BY_OID: Record<string, { name: string; len: number }> = {
  [OID.aes256cbc]: { name: 'aes-256-cbc', len: 32 }, [OID.aes192cbc]: { name: 'aes-192-cbc', len: 24 }, [OID.aes128cbc]: { name: 'aes-128-cbc', len: 16 },
};

export const DEFAULT_ALIAS = 'aaps';
/*
 * Ochrona przed plikiem, który ma zamulić API (DoS): KDF liczymy synchronicznie, więc każdy plik ma twardy limit pracy.
 *  - MAX_ITERATIONS: najwięcej iteracji pojedynczej KDF (keytool JDK 8 ≈ 50–100 tys., JDK 17+ = 10 tys., openssl 2 tys., my = 100 tys.),
 *  - WORK_BUDGET: suma „jednostek pracy” z całego pliku (iteracje × bloki; PBKDF2 natywne liczone 1/8). Wejście przekraczające budżet = 422 aaps_key_invalid (cause=unsupported)
 *    jeszcze zanim zostanie policzone. Najgorszy przypadek ≈ 0,7 s (pomiar: p12Kdf ≈ 2,2 µs/iterację).
 */
export const MAX_ITERATIONS = 100_000;
export const WORK_BUDGET = 300_000;
let workLeft = Number.POSITIVE_INFINITY; // budżet obowiązuje tylko podczas parseKeystore (generowanie własnych kluczy nie jest ograniczane)
function charge(units: number): void {
  workLeft -= units;
  if (workLeft < 0) throw new KeystoreError('unsupported', 'the keystore key derivation is too expensive (too many iterations)');
}

export const certFingerprint = (certDer: Buffer): string =>
  createHash('sha256').update(certDer).digest('hex').toUpperCase().replace(/(..)(?=.)/g, '$1:');

// ---------------------------------------------------------------- PKCS#12 KDF (RFC 7292, dodatek B)
const bmpPassword = (pw: string): Buffer => Buffer.concat([Buffer.from(pw, 'utf16le').swap16(), Buffer.from([0, 0])]);

function p12Kdf(hashOid: string, pw: string, salt: Buffer, iterations: number, id: 1 | 2 | 3, n: number): Buffer {
  const h = HASH_BY_OID[hashOid];
  if (!h) throw new KeystoreError('unsupported', 'unsupported digest in the keystore');
  const { u, v } = h;
  charge(iterations * Math.ceil(n / u));
  const D = Buffer.alloc(v, id);
  const fill = (src: Buffer) => (src.length === 0 ? Buffer.alloc(0) : Buffer.concat(Array.from({ length: Math.ceil(src.length / v) * v }, (_, i) => Buffer.from([src[i % src.length]!]))));
  const I = Buffer.concat([fill(salt), fill(bmpPassword(pw))]);
  const out: Buffer[] = [];
  for (let c = Math.ceil(n / u), i = 0; i < c; i++) {
    let A: Buffer = Buffer.concat([D, I]);
    for (let r = 0; r < iterations; r++) A = createHash(h.name).update(A).digest();
    out.push(A);
    if (i === c - 1) break;
    const B = Buffer.alloc(v);
    for (let k = 0; k < v; k++) B[k] = A[k % u]!;
    for (let j = 0; j < I.length; j += v) {
      let carry = 1;
      for (let k = v - 1; k >= 0; k--) { const s = I[j + k]! + B[k]! + carry; I[j + k] = s & 0xff; carry = s >> 8; }
    }
  }
  return Buffer.concat(out).subarray(0, n);
}

// ---------------------------------------------------------------- szyfrowanie PBES2 / PKCS#12 PBE
function algId(parts: Buffer[]): Buffer { return seq(...parts); }

function pbes2Params(salt: Buffer, iterations: number, iv: Buffer): Buffer {
  return algId([oid(OID.pbes2), seq(
    seq(oid(OID.pbkdf2), seq(octet(salt), int(iterations), int(32), seq(oid(OID.hmacSha256), nul()))),
    seq(oid(OID.aes256cbc), octet(iv)),
  )]);
}

function pbes2Encrypt(plain: Buffer, password: string): { params: Buffer; ct: Buffer } {
  const salt = randomBytes(16), iv = randomBytes(16), iterations = 100_000;
  const key = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iterations, 32, 'sha256');
  const c = createCipheriv('aes-256-cbc', key, iv);
  return { params: pbes2Params(salt, iterations, iv), ct: Buffer.concat([c.update(plain), c.final()]) };
}

/** rozszyfrowuje dane zaszyfrowane algorytmem opisanym w `alg` (AlgorithmIdentifier); zły PIN/hasło => bad_password */
function decryptWithAlg(alg: Node, ct: Buffer, password: string): Buffer {
  const [oidNode, params] = children(alg);
  const id = oidOf(expectTag(oidNode, 0x06));
  try {
    if (id === OID.pbes2) {
      const [kdf, enc] = children(expectTag(params, 0x30));
      const [kdfOid, kdfParams] = children(expectTag(kdf, 0x30));
      if (oidOf(kdfOid!) !== OID.pbkdf2) throw new KeystoreError('unsupported', 'unsupported key derivation in the keystore');
      const kp = children(expectTag(kdfParams, 0x30));
      const salt = expectTag(kp[0], 0x04).value, iterations = asInt(kp[1]!);
      if (iterations < 1 || iterations > MAX_ITERATIONS) throw new KeystoreError('unsupported', 'unreasonable iteration count');
      let prf = 'sha1';
      const rest = kp.slice(2);
      for (const x of rest) if (x.tag === 0x30) prf = PRF_BY_OID[oidOf(children(x)[0]!)] ?? (() => { throw new KeystoreError('unsupported', 'unsupported PRF in the keystore'); })();
      const [encOid, iv] = children(expectTag(enc, 0x30));
      const aes = AES_BY_OID[oidOf(encOid!)];
      if (!aes) throw new KeystoreError('unsupported', 'unsupported cipher in the keystore (AES-CBC is supported)');
      charge(Math.ceil(iterations / 8));
      const key = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iterations, aes.len, prf);
      const d = createDecipheriv(aes.name, key, expectTag(iv, 0x04).value);
      return Buffer.concat([d.update(ct), d.final()]);
    }
    if (id === OID.p12Des3) {
      const [saltN, itN] = children(expectTag(params, 0x30));
      const salt = expectTag(saltN, 0x04).value, iterations = asInt(itN!);
      if (iterations < 1 || iterations > MAX_ITERATIONS) throw new KeystoreError('unsupported', 'unreasonable iteration count');
      const key = p12Kdf(OID.sha1, password, salt, iterations, 1, 24), iv = p12Kdf(OID.sha1, password, salt, iterations, 2, 8);
      const d = createDecipheriv('des-ede3-cbc', key, iv);
      return Buffer.concat([d.update(ct), d.final()]);
    }
    if (id === OID.p12Rc2_40 || id === OID.p12Rc2_128 || id === OID.p12Rc4)
      throw new KeystoreError('unsupported', 'the keystore uses an obsolete cipher (RC2/RC4); re-export it as PKCS12 with AES (keytool -importkeystore -deststoretype PKCS12) or as JKS');
    throw new KeystoreError('unsupported', 'unsupported encryption in the keystore');
  } catch (e) {
    if (e instanceof KeystoreError || e instanceof Asn1Error) throw e;
    throw new KeystoreError('bad_password', 'wrong keystore password'); // błąd paddingu przy deszyfrowaniu
  }
}

// ---------------------------------------------------------------- budowa PKCS#12
const attrs = (alias: string, localKeyId: Buffer) => set(
  seq(oid(OID.friendlyName), set(bmp(alias))),
  seq(oid(OID.localKeyId), set(octet(localKeyId))),
);

export function buildPkcs12(pkcs8: Buffer, certDer: Buffer, alias: string, password: string): Buffer {
  const localKeyId = createHash('sha1').update(certDer).digest();
  const certBag = seq(oid(OID.certBag), explicit(0, seq(oid(OID.x509), explicit(0, octet(certDer)))), attrs(alias, localKeyId));
  const encCerts = pbes2Encrypt(seq(certBag), password);
  const encKey = pbes2Encrypt(pkcs8, password);
  const keyBag = seq(oid(OID.shroudedKeyBag), explicit(0, seq(encKey.params, octet(encKey.ct))), attrs(alias, localKeyId));
  const authSafe = seq(
    seq(oid(OID.encryptedData), explicit(0, seq(int(0), seq(oid(OID.data), encCerts.params, implicitOctet(0, encCerts.ct))))),
    seq(oid(OID.data), explicit(0, octet(seq(keyBag)))),
  );
  const macSalt = randomBytes(20), macIter = 10_000;
  const macKey = p12Kdf(OID.sha256, password, macSalt, macIter, 3, 32);
  const mac = createHmac('sha256', macKey).update(authSafe).digest();
  return seq(
    int(3),
    seq(oid(OID.data), explicit(0, octet(authSafe))),
    seq(seq(seq(oid(OID.sha256), nul()), octet(mac)), octet(macSalt), int(macIter)),
  );
}

// ---------------------------------------------------------------- generowanie
const genKeyPair = promisify(generateKeyPair);
const two = (n: number) => String(n).padStart(2, '0');
function asnTime(d: Date): Buffer {
  const y = d.getUTCFullYear();
  const body = `${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`;
  return y < 2050 ? tlv(0x17, Buffer.from(`${two(y % 100)}${body}`)) : tlv(0x18, Buffer.from(`${y}${body}`));
}

/** nowy klucz RSA-2048 + samopodpisany certyfikat (ważny 30 lat; Google Play/Android wymagają daty po 2033) w PKCS#12 */
export async function generateKeystore(password: string, now: Date, alias = DEFAULT_ALIAS): Promise<{ p12: Buffer; alias: string; fingerprint: string; certDer: Buffer }> {
  const { publicKey, privateKey } = await genKeyPair('rsa', { modulusLength: 2048 });
  const serial = randomBytes(16); serial[0] = serial[0]! & 0x7f; if (serial[0] === 0) serial[0] = 1;
  const name = seq(set(seq(oid(OID.cn), utf8(`AAPS ${randomBytes(4).toString('hex')}`))));
  const sigAlg = seq(oid(OID.sha256WithRsa), nul());
  const notAfter = new Date(now.getTime()); notAfter.setUTCFullYear(notAfter.getUTCFullYear() + 30);
  const tbs = seq(explicit(0, int(2)), int(serial), sigAlg, name, seq(asnTime(new Date(now.getTime() - 3600_000)), asnTime(notAfter)), name, publicKey.export({ type: 'spki', format: 'der' }));
  const certDer = seq(tbs, sigAlg, tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
  return { p12: buildPkcs12(pkcs8, certDer, alias, password), alias, fingerprint: certFingerprint(certDer), certDer };
}

// ---------------------------------------------------------------- odczyt
function checkKeyPair(pkcs8: Buffer, certDer: Buffer): void {
  let priv;
  try { priv = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }); } catch { throw new KeystoreError('not_keystore', 'the private key in the keystore cannot be read'); }
  // certyfikat musi pasować do klucza: porównujemy klucz publiczny z certu z wyprowadzonym z prywatnego
  try {
    const tbs = children(parse(certDer))[0]!;
    const f = children(tbs);
    const spkiNode = f[f[0]!.tag === 0xa0 ? 6 : 5]!;
    const certPub = createPublicKey({ key: spkiNode.raw, format: 'der', type: 'spki' }).export({ type: 'spki', format: 'der' });
    const privPub = createPublicKey(priv).export({ type: 'spki', format: 'der' });
    if (!certPub.equals(privPub)) throw new KeystoreError('not_keystore', 'the certificate in the keystore does not match its private key');
  } catch (e) {
    if (e instanceof KeystoreError) throw e;
    throw new KeystoreError('not_keystore', 'the certificate in the keystore cannot be read');
  }
}

function parsePkcs12(file: Buffer, password: string): ParsedKeystore {
  const pfx = children(parse(file));
  if (asInt(expectTag(pfx[0], 0x02)) !== 3) throw new KeystoreError('not_keystore', 'unsupported PKCS#12 version');
  const authContent = children(expectTag(pfx[1], 0x30));
  if (oidOf(authContent[0]!) !== OID.data) throw new KeystoreError('unsupported', 'unsupported PKCS#12 (password-integrity only)');
  const authSafe = expectTag(children(expectTag(authContent[1], 0xa0))[0], 0x04).value;
  const macData = pfx[2];
  if (!macData) throw new KeystoreError('unsupported', 'PKCS#12 without MAC is not supported');
  const [digestInfo, macSaltN, macIterN] = children(expectTag(macData, 0x30));
  const [dAlg, dVal] = children(expectTag(digestInfo, 0x30));
  const hashOid = oidOf(children(dAlg!)[0]!);
  const h = HASH_BY_OID[hashOid];
  if (!h) throw new KeystoreError('unsupported', 'unsupported MAC digest');
  const macIter = macIterN ? asInt(macIterN) : 1;
  if (macIter < 1 || macIter > MAX_ITERATIONS) throw new KeystoreError('unsupported', 'unreasonable iteration count');
  const macKey = p12Kdf(hashOid, password, expectTag(macSaltN, 0x04).value, macIter, 3, h.u);
  const mac = createHmac(h.name, macKey).update(authSafe).digest();
  const want = expectTag(dVal, 0x04).value;
  if (mac.length !== want.length || !mac.equals(want)) throw new KeystoreError('bad_password', 'wrong keystore password');

  const certs: { der: Buffer; keyId: Buffer | null }[] = [];
  const keys: { pkcs8: Buffer; keyId: Buffer | null; alias: string | null }[] = [];
  const bagAttrs = (bag: Node[]) => {
    let keyId: Buffer | null = null, alias: string | null = null;
    if (bag[2]?.tag === 0x31) for (const a of children(bag[2])) {
      const [aOid, aVals] = children(a);
      const v = aVals ? children(aVals)[0] : undefined;
      if (!v) continue;
      const id = oidOf(aOid!);
      if (id === OID.localKeyId && v.tag === 0x04) keyId = Buffer.from(v.value);
      if (id === OID.friendlyName && v.tag === 0x1e) alias = Buffer.from(v.value).swap16().toString('utf16le');
    }
    return { keyId, alias };
  };
  const readBags = (safeContents: Buffer) => {
    for (const bagNode of children(parse(safeContents))) {
      const bag = children(expectTag(bagNode, 0x30));
      const type = oidOf(bag[0]!);
      const val = children(expectTag(bag[1], 0xa0))[0]!;
      const a = bagAttrs(bag);
      if (type === OID.certBag) {
        const [ctype, cval] = children(val);
        if (oidOf(ctype!) === OID.x509) certs.push({ der: Buffer.from(expectTag(children(expectTag(cval, 0xa0))[0], 0x04).value), keyId: a.keyId });
      } else if (type === OID.shroudedKeyBag) {
        const [alg, enc] = children(expectTag(val, 0x30));
        keys.push({ pkcs8: decryptWithAlg(alg!, expectTag(enc, 0x04).value, password), ...a });
      } else if (type === OID.keyBag) keys.push({ pkcs8: Buffer.from(val.raw), ...a });
    }
  };
  for (const ci of children(parse(authSafe))) {
    const [typ, content] = children(ci);
    const t = oidOf(typ!);
    const inner = children(expectTag(content, 0xa0))[0]!;
    if (t === OID.data) readBags(expectTag(inner, 0x04).value);
    else if (t === OID.encryptedData) {
      const [, eci] = children(expectTag(inner, 0x30));
      const [, alg, ct] = children(expectTag(eci, 0x30));
      if (!ct || ct.tag !== 0x80) throw new KeystoreError('unsupported', 'unsupported encrypted content');
      readBags(decryptWithAlg(alg!, ct.value, password));
    }
  }
  const key = keys[0];
  if (!key) throw new KeystoreError('no_key', 'the keystore contains no private key');
  const cert = certs.find((c) => c.keyId && key.keyId && c.keyId.equals(key.keyId)) ?? certs[0];
  if (!cert) throw new KeystoreError('no_key', 'the keystore contains no certificate for the key');
  checkKeyPair(key.pkcs8, cert.der);
  return { alias: key.alias ?? DEFAULT_ALIAS, pkcs8: key.pkcs8, certDer: cert.der, fingerprint: certFingerprint(cert.der) };
}

// ---- JKS (Sun): FEEDFEED, integralność SHA-1(hasło UTF-16BE + "Mighty Aphrodite" + dane), klucz chroniony "Sun key protector"
const utf16be = (s: string) => Buffer.from(s, 'utf16le').swap16();
const SUN_PROTECTOR = '1.3.6.1.4.1.42.2.17.1.1';

function jksUnprotect(encrypted: Buffer, password: string): Buffer {
  const epki = children(parse(encrypted));
  const alg = children(expectTag(epki[0], 0x30));
  if (oidOf(alg[0]!) !== SUN_PROTECTOR) throw new KeystoreError('unsupported', 'unsupported JKS key protection');
  const data = expectTag(epki[1], 0x04).value;
  if (data.length < 40 + 1) throw new KeystoreError('not_keystore', 'broken JKS key entry');
  const salt = data.subarray(0, 20), body = data.subarray(20, data.length - 20), check = data.subarray(data.length - 20);
  const pw = utf16be(password);
  const plain = Buffer.alloc(body.length);
  let digest = createHash('sha1').update(pw).update(salt).digest();
  for (let i = 0, o = 0; o < body.length; i++) {
    for (let k = 0; k < 20 && o < body.length; k++, o++) plain[o] = body[o]! ^ digest[k]!;
    digest = createHash('sha1').update(pw).update(digest).digest();
    void i;
  }
  const calc = createHash('sha1').update(pw).update(plain).digest();
  if (!calc.equals(check)) throw new KeystoreError('bad_password', 'wrong key password');
  return plain;
}

function parseJks(file: Buffer, password: string): ParsedKeystore {
  const magic = file.readUInt32BE(0);
  if (magic !== 0xfeedfeed) throw new KeystoreError('not_keystore', 'not a JKS keystore');
  if (file.length < 12 + 20) throw new KeystoreError('not_keystore', 'truncated JKS');
  const body = file.subarray(0, file.length - 20), digest = file.subarray(file.length - 20);
  const calc = createHash('sha1').update(utf16be(password)).update('Mighty Aphrodite', 'utf8').update(body).digest();
  if (!calc.equals(digest)) throw new KeystoreError('bad_password', 'wrong keystore password or damaged JKS');
  let p = 4;
  const u16 = () => { const v = body.readUInt16BE(p); p += 2; return v; };
  const u32 = () => { const v = body.readUInt32BE(p); p += 4; return v; };
  const bytes = (n: number) => { if (n < 0 || p + n > body.length) throw new KeystoreError('not_keystore', 'truncated JKS'); const b = body.subarray(p, p + n); p += n; return b; };
  try {
    const version = u32();
    if (version !== 1 && version !== 2) throw new KeystoreError('not_keystore', 'unsupported JKS version');
    const count = u32();
    if (count > 1000) throw new KeystoreError('not_keystore', 'unreasonable number of JKS entries');
    for (let i = 0; i < count; i++) {
      const tag = u32();
      const alias = bytes(u16()).toString('utf8');
      p += 8; // timestamp
      if (tag === 1) {
        const enc = Buffer.from(bytes(u32()));
        const chainLen = u32();
        const chain: Buffer[] = [];
        for (let c = 0; c < chainLen; c++) {
          if (version === 2) bytes(u16()); // typ certyfikatu ("X.509")
          chain.push(Buffer.from(bytes(u32())));
        }
        if (chain.length === 0) throw new KeystoreError('no_key', 'the JKS key has no certificate');
        const pkcs8 = jksUnprotect(enc, password); // hasło klucza = hasło magazynu (jedno pole w formularzu)
        checkKeyPair(pkcs8, chain[0]!);
        return { alias, pkcs8, certDer: chain[0]!, fingerprint: certFingerprint(chain[0]!) };
      }
      if (tag === 2) { if (version === 2) bytes(u16()); bytes(u32()); } else throw new KeystoreError('not_keystore', 'unknown JKS entry');
    }
  } catch (e) {
    if (e instanceof KeystoreError) throw e;
    throw new KeystoreError('not_keystore', 'broken JKS file');
  }
  throw new KeystoreError('no_key', 'the keystore contains no private key');
}

/** Wgrany plik (.jks/.keystore/.p12) + hasło → klucz i certyfikat. Wyjątki: KeystoreError (kody not_keystore | bad_password | unsupported | no_key). */
export function parseKeystore(file: Buffer, password: string): ParsedKeystore {
  workLeft = WORK_BUDGET; // synchroniczne wywołanie – budżet jest per plik
  try { return parseKeystoreUnbudgeted(file, password); } finally { workLeft = Number.POSITIVE_INFINITY; }
}

function parseKeystoreUnbudgeted(file: Buffer, password: string): ParsedKeystore {
  if (file.length < 16) throw new KeystoreError('not_keystore', 'not a keystore file');
  if (file.readUInt32BE(0) === 0xcafefeed) throw new KeystoreError('unsupported', 'JCEKS is not supported; convert it to PKCS12 or JKS');
  try {
    return file.readUInt32BE(0) === 0xfeedfeed ? parseJks(file, password) : parsePkcs12(file, password);
  } catch (e) {
    if (e instanceof KeystoreError) throw e;
    if (e instanceof Asn1Error || e instanceof RangeError) throw new KeystoreError('not_keystore', 'not a valid JKS/PKCS12 keystore');
    throw new KeystoreError('not_keystore', 'not a valid JKS/PKCS12 keystore');
  }
}

/** Zapis JKS do testów/narzędzi (Sun key protector) – tylko do budowy wektorów w testach. */
export function buildJksForTest(pkcs8: Buffer, certDer: Buffer, alias: string, password: string): Buffer {
  const pw = utf16be(password);
  const salt = randomBytes(20);
  const enc = Buffer.alloc(pkcs8.length);
  let digest = createHash('sha1').update(pw).update(salt).digest();
  for (let o = 0; o < pkcs8.length;) {
    for (let k = 0; k < 20 && o < pkcs8.length; k++, o++) enc[o] = pkcs8[o]! ^ digest[k]!;
    digest = createHash('sha1').update(pw).update(digest).digest();
  }
  const check = createHash('sha1').update(pw).update(pkcs8).digest();
  const epki = seq(seq(oid(SUN_PROTECTOR), nul()), octet(Buffer.concat([salt, enc, check])));
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
  const al = Buffer.from(alias, 'utf8'), x509 = Buffer.from('X.509');
  const body = Buffer.concat([u32(0xfeedfeed), u32(2), u32(1), u32(1), u16(al.length), al, Buffer.alloc(8), u32(epki.length), epki, u32(1), u16(x509.length), x509, u32(certDer.length), certDer]);
  return Buffer.concat([body, createHash('sha1').update(pw).update('Mighty Aphrodite', 'utf8').update(body).digest()]);
}
