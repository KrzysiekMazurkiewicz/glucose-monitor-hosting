/** Minimalny parser multipart/form-data (jedno ciało w pamięci, twarde limity). Wystarcza dla uploadu klucza: pola tekstowe + jeden plik. */
import { ProblemError } from '../errors.js';

export interface MultipartResult { fields: Record<string, string>; files: Record<string, { filename: string; data: Buffer }> }
export const MAX_PARTS = 8;
export const MAX_FIELD_BYTES = 2048;
export const MAX_FILE_BYTES = 256 * 1024;

const bad = (msg: string) => new ProblemError(400, 'bad_request', `Malformed multipart body: ${msg}`);

export function boundaryOf(contentType: string | undefined): string {
  const m = /boundary=(?:"([^"]{1,70})"|([^\s;]{1,70}))/i.exec(contentType ?? '');
  const b = m?.[1] ?? m?.[2];
  if (!b) throw bad('missing boundary');
  return b;
}

export function parseMultipart(body: Buffer, contentType: string | undefined): MultipartResult {
  const boundary = boundaryOf(contentType);
  const delim = Buffer.from(`--${boundary}`);
  const out: MultipartResult = { fields: {}, files: {} };
  let pos = body.indexOf(delim);
  if (pos < 0) throw bad('no parts');
  let parts = 0;
  for (;;) {
    pos += delim.length;
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break; // koniec
    if (body[pos] !== 0x0d || body[pos + 1] !== 0x0a) throw bad('bad delimiter');
    pos += 2;
    const headEnd = body.indexOf('\r\n\r\n', pos);
    if (headEnd < 0 || headEnd - pos > 2048) throw bad('bad part headers');
    const headers = body.subarray(pos, headEnd).toString('utf8');
    const next = body.indexOf(Buffer.concat([Buffer.from('\r\n'), delim]), headEnd + 4);
    if (next < 0) throw bad('unterminated part');
    const data = body.subarray(headEnd + 4, next);
    if (++parts > MAX_PARTS) throw bad('too many parts');
    const cd = /^content-disposition:\s*form-data;(.*)$/im.exec(headers)?.[1] ?? '';
    const name = /\bname="([^"\r\n]{1,64})"/i.exec(cd)?.[1];
    if (!name) throw bad('part without a name');
    const filename = /\bfilename="([^"\r\n]{0,255})"/i.exec(cd)?.[1];
    if (filename !== undefined) {
      if (data.length > MAX_FILE_BYTES) throw new ProblemError(413, 'payload_too_large', `The file exceeds ${MAX_FILE_BYTES / 1024} KiB`);
      if (name in out.files) throw bad('duplicate file');
      out.files[name] = { filename, data: Buffer.from(data) };
    } else {
      if (data.length > MAX_FIELD_BYTES) throw bad('field too long');
      if (name in out.fields) throw bad('duplicate field');
      out.fields[name] = data.toString('utf8');
    }
    pos = next + 2; // przeskocz CRLF, pos na delimiterze
  }
  return out;
}
