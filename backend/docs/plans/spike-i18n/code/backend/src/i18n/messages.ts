// SPIKE (throw-away): minimal msg() for the backend. It NEVER throws: recipient language -> EN -> minimal emergency text, every failure is reported.
import { IntlMessageFormat } from 'intl-messageformat';
import cs from './catalog/cs.json' with { type: 'json' };
import de from './catalog/de.json' with { type: 'json' };
import en from './catalog/en.json' with { type: 'json' };
import pl from './catalog/pl.json' with { type: 'json' };
import uk from './catalog/uk.json' with { type: 'json' };

export type Channel = 'text' | 'telegram' | 'email';
export type Loc = { tag: string; lang: string; region?: string };
export type Param = string | number | boolean | null | undefined | Date;
export interface MsgError { key: string; lang: string; tag: string; error: unknown }
export interface MsgOpts { channel?: Channel; market?: string; brand?: string; onError?: (e: MsgError) => void }

const CATALOGS: Record<string, Record<string, string>> = { en, pl, de, cs, uk };
const EN_LOC: Loc = { tag: 'en', lang: 'en' };

/** parsed messages, one per (locale tag, language, key): parsing is the expensive part, formatting is cheap */
const parsed = new Map<string, IntlMessageFormat>();

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
interface Html { html: string }
const isHtml = (v: unknown): v is Html => typeof v === 'object' && v !== null && 'html' in v;

/** tag functions per channel: html channels wrap (and escape the children), text drops the tags */
function tagFns(channel: Channel): Record<string, (chunks: unknown[]) => unknown> {
  if (channel === 'text') return { b: (c) => c.map(String).join(''), i: (c) => c.map(String).join('') };
  const wrap = (tag: string) => (chunks: unknown[]): Html => ({ html: `<${tag}>${chunks.map((c) => (isHtml(c) ? c.html : esc(String(c)))).join('')}</${tag}>` });
  return { b: wrap('b'), i: wrap('i') };
}

function render(text: string, tag: string, key: string, lang: string, vars: Record<string, unknown>, channel: Channel): string {
  const cacheKey = `${tag}\u0000${lang}\u0000${key}`;
  let mf = parsed.get(cacheKey);
  if (!mf) {
    mf = new IntlMessageFormat(text, tag); // throws SyntaxError on broken ICU and RangeError on an invalid locale tag
    parsed.set(cacheKey, mf);
  }
  const parts = mf.formatToParts({ ...vars, ...tagFns(channel) } as never);
  if (channel === 'text') return parts.map((p) => String(p.value)).join('');
  // html channels: literal text AND string values (both are "literal" parts) are escaped, tag output (objects) is kept
  return parts.map((p) => (isHtml(p.value) ? p.value.html : esc(String(p.value)))).join('');
}

let sink: (e: MsgError) => void = (e) => console.error('[i18n]', e.key, e.lang, e.tag, e.error instanceof Error ? `${e.error.name}: ${e.error.message.split('\n')[0]}` : String(e.error));
export function setMsgErrorSink(fn: (e: MsgError) => void): void { sink = fn; }

function emergency(key: string, vars: Record<string, unknown>, channel: Channel): string {
  const rest = Object.entries(vars).filter(([k, v]) => k !== 'brand' && k !== 'market' && (typeof v === 'string' || typeof v === 'number')).map(([, v]) => String(v)).join(' ');
  const out = rest ? `${key}: ${rest}` : key;
  return channel === 'text' ? out : esc(out);
}

export function msg(loc: Loc, key: string, params: Record<string, Param> = {}, opts: MsgOpts = {}): string {
  const channel = opts.channel ?? 'text';
  try {
    const vars: Record<string, unknown> = { brand: opts.brand ?? 'GlucareHub', market: opts.market ?? loc.region ?? 'default', ...(params ?? {}) };
    const report = (e: MsgError) => { try { (opts.onError ?? sink)(e); } catch { /* a broken logger must not break an alarm */ } };
    for (const l of loc.lang === 'en' ? [EN_LOC] : [loc, EN_LOC]) {
      const text = CATALOGS[l.lang]?.[key];
      if (typeof text !== 'string') continue; // no translation: next candidate, not an error (build-time fill / skeleton languages)
      try {
        return render(text, l.tag, key, l.lang, vars, channel);
      } catch (error) {
        report({ key, lang: l.lang, tag: l.tag, error });
      }
    }
    return emergency(key, vars, channel);
  } catch {
    return key; // last resort: params could not even be read
  }
}

export const __test = { parsedSize: () => parsed.size, clear: () => parsed.clear() };
