/** Minimalny koder/dekoder DER (tylko to, czego potrzebuje keystore.ts). Nie obsługuje BER z nieokreśloną długością. */

export class Asn1Error extends Error {}

export interface Node { tag: number; value: Buffer; /** pełny TLV */ raw: Buffer }

function lenBytes(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const b: number[] = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) b.unshift(x & 0xff);
  return Buffer.from([0x80 | b.length, ...b]);
}
export const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), lenBytes(body.length), body]);
};
export const seq = (...p: Buffer[]) => tlv(0x30, ...p);
export const set = (...p: Buffer[]) => tlv(0x31, ...p);
export const octet = (b: Buffer) => tlv(0x04, b);
export const nul = () => Buffer.from([0x05, 0x00]);
export const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
export const bmp = (s: string) => tlv(0x1e, Buffer.from(s, 'utf16le').swap16());
export const explicit = (n: number, ...p: Buffer[]) => tlv(0xa0 | n, ...p);
export const implicitOctet = (n: number, b: Buffer) => tlv(0x80 | n, b);

export function int(n: number | Buffer): Buffer {
  let b: Buffer;
  if (typeof n === 'number') {
    const bytes: number[] = [];
    for (let x = n; ; x = Math.floor(x / 256)) { bytes.unshift(x & 0xff); if (x < 256) break; }
    b = Buffer.from(bytes);
  } else b = n;
  if (b[0]! & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

export function oid(dotted: string): Buffer {
  const a = dotted.split('.').map(Number);
  const out: number[] = [a[0]! * 40 + a[1]!];
  for (const x of a.slice(2)) {
    const t: number[] = [x & 0x7f];
    for (let y = Math.floor(x / 128); y > 0; y = Math.floor(y / 128)) t.unshift((y & 0x7f) | 0x80);
    out.push(...t);
  }
  return tlv(0x06, Buffer.from(out));
}

export function oidOf(n: Node): string {
  if (n.tag !== 0x06 || n.value.length === 0) throw new Asn1Error('expected OID');
  const out: number[] = [Math.floor(n.value[0]! / 40), n.value[0]! % 40];
  let acc = 0;
  for (const b of n.value.subarray(1)) { acc = acc * 128 + (b & 0x7f); if (!(b & 0x80)) { out.push(acc); acc = 0; } }
  return out.join('.');
}

export function readNode(buf: Buffer, off = 0): { node: Node; end: number } {
  if (off + 2 > buf.length) throw new Asn1Error('truncated');
  const tag = buf[off]!;
  if ((tag & 0x1f) === 0x1f) throw new Asn1Error('high tag numbers not supported');
  let len = buf[off + 1]!;
  let p = off + 2;
  if (len === 0x80) throw new Asn1Error('indefinite length (BER) not supported');
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4 || p + n > buf.length) throw new Asn1Error('bad length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[p + i]!;
    p += n;
  }
  if (p + len > buf.length) throw new Asn1Error('truncated');
  return { node: { tag, value: buf.subarray(p, p + len), raw: buf.subarray(off, p + len) }, end: p + len };
}

export function parse(buf: Buffer): Node {
  const { node, end } = readNode(buf, 0);
  if (end !== buf.length) throw new Asn1Error('trailing data');
  return node;
}

export function children(n: Node): Node[] {
  const out: Node[] = [];
  for (let off = 0; off < n.value.length;) { const r = readNode(n.value, off); out.push(r.node); off = r.end; }
  return out;
}

export const asInt = (n: Node): number => {
  if (n.tag !== 0x02 || n.value.length > 6) throw new Asn1Error('expected small INTEGER');
  let x = 0;
  for (const b of n.value) x = x * 256 + b;
  return x;
};
export function expectTag(n: Node | undefined, tag: number): Node {
  if (!n || n.tag !== tag) throw new Asn1Error(`expected tag 0x${tag.toString(16)}`);
  return n;
}
