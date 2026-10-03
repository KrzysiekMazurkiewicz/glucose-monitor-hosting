// Wspólne narzędzia testu kontraktowego: klient HTTP z nagrywaniem, walidacja względem openapi.yaml (Ajv 2020-12), kolektor przypadków.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac, createHash } from 'node:crypto';
import AjvMod from 'ajv/dist/2020.js';
import addFormatsMod from 'ajv-formats';
import YAML from 'yaml';

const Ajv: any = (AjvMod as any).default ?? AjvMod;
const addFormats: any = (addFormatsMod as any).default ?? addFormatsMod;

// układ repo: <root>/{app,backend,qa/contract,smoke}; REPO_ROOT nadpisuje, SPEC_PATH / SMOKE_STATE nadpisują poszczególne pliki
export const DIR = dirname(fileURLToPath(import.meta.url));
export const ROOT = process.env.REPO_ROOT ? resolve(process.env.REPO_ROOT) : resolve(DIR, '..', '..');
export const SPEC_PATH = process.env.SPEC_PATH ?? join(ROOT, 'backend/openapi.yaml');
export const spec: any = YAML.parse(readFileSync(SPEC_PATH, 'utf8'));

export const API = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3000}`;
export const CTRL = `http://127.0.0.1:${process.env.SMOKE_CTRL_PORT ?? 3001}`;
export const PGPORT = Number(process.env.SMOKE_PG_PORT ?? 54777);

export const RUN = Math.random().toString(36).slice(2, 7);
let seq = 0;
export const nextId = () => ++seq;

// ------------------------------------------------------------------ przypadki
export interface Case { id: string; area: string; name: string; ok: boolean; detail: string }
export const cases: Case[] = [];
let caseNo = 0;
export function check(area: string, name: string, ok: boolean, detail = ''): boolean {
  cases.push({ id: `T${String(++caseNo).padStart(3, '0')}`, area, name, ok, detail: ok ? detail : detail || 'asercja nie przeszła' });
  if (!ok) console.log(`  ✗ [${area}] ${name} — ${detail}`);
  return ok;
}
export const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const show = (v: unknown) => JSON.stringify(v);

// ------------------------------------------------------------------ openapi
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: true });
addFormats(ajv);

const pathTemplates = Object.keys(spec.paths).map((tpl) => ({
  tpl,
  re: new RegExp('^' + tpl.replace(/\{[^}]+\}/g, '[^/]+') + '$'),
}));
export function templateOf(p: string): string | undefined {
  const clean = p.split('?')[0]!;
  return pathTemplates.find((t) => t.re.test(clean))?.tpl;
}
function resolveRef(s: any): any {
  let n = 0;
  while (s && typeof s === 'object' && s.$ref && n++ < 20) {
    const ptr = String(s.$ref).replace(/^#\//, '').split('/').map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~'));
    let cur: any = spec;
    for (const k of ptr) cur = cur?.[k];
    s = cur;
  }
  return s;
}
const compiled = new Map<string, any>();
function compileSchema(key: string, schema: any) {
  let v = compiled.get(key);
  if (!v) {
    v = ajv.compile({ components: spec.components, ...schema }); // $ref '#/components/...' względem korzenia opakowania
    compiled.set(key, v);
  }
  return v;
}

function typeMatches(s: any, v: unknown): boolean {
  const t = s?.type;
  if (!t) return true;
  const ts = Array.isArray(t) ? t : [t];
  const vt = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;
  return ts.some((x: string) => x === vt || (x === 'number' && vt === 'integer'));
}
/** pola obecne w odpowiedzi, ale nieopisane w schemacie (tylko tam, gdzie schemat ma `properties`) */
function undocumented(schema: any, val: any, path: string, out: Set<string>) {
  schema = resolveRef(schema);
  if (!schema || typeof schema !== 'object') return;
  if (Array.isArray(schema.oneOf)) {
    for (const alt of schema.oneOf) {
      const r = resolveRef(alt);
      if (typeMatches(r, val)) { undocumented(r, val, path, out); return; }
    }
    return;
  }
  if (Array.isArray(val)) { if (schema.items) for (const v of val) undocumented(schema.items, v, `${path}[]`, out); return; }
  if (val && typeof val === 'object' && schema.properties) {
    for (const k of Object.keys(val)) {
      if (!(k in schema.properties)) out.add(`${path}.${k}`);
      else undocumented(schema.properties[k], val[k], `${path}.${k}`, out);
    }
  }
}

export interface Validation { op: string; status: number; issues: string[]; notes: string[]; schemaChecked: boolean }

export function validateResponse(method: string, path: string, status: number, ctype: string, headers: Headers, bodyText: string, body: unknown): Validation {
  const m = method.toLowerCase();
  const tpl = templateOf(path);
  const op = `${method.toUpperCase()} ${tpl ?? path.split('?')[0]}`;
  const out: Validation = { op, status, issues: [], notes: [], schemaChecked: false };
  if (!tpl) { out.issues.push('ścieżka nie istnieje w openapi.yaml'); return out; }
  const opSpec = spec.paths[tpl][m];
  if (!opSpec) { out.issues.push('operacja nie istnieje w openapi.yaml'); return out; }
  const respSpec = resolveRef(opSpec.responses?.[String(status)]);
  if (!respSpec) { out.issues.push(`status ${status} nie jest zadeklarowany w openapi (zadeklarowane: ${Object.keys(opSpec.responses ?? {}).join(', ')})`); return out; }
  const content = respSpec.content;
  if (!content) {
    if (bodyText.length > 0) out.issues.push(`odpowiedź ${status} nie ma content w openapi, a ma ciało (${bodyText.slice(0, 60)})`);
    return out;
  }
  const mime = Object.keys(content)[0]!;
  if (!ctype.toLowerCase().startsWith(mime)) out.issues.push(`Content-Type: oczekiwano ${mime}, jest "${ctype}"`);
  const sch = content[mime].schema;
  if (sch) {
    out.schemaChecked = true;
    const v = compileSchema(`${op}|${status}`, sch);
    if (!v(body)) for (const e of v.errors ?? []) out.issues.push(`schemat: ${e.instancePath || '(root)'} ${e.message}${e.params && Object.keys(e.params).length ? ' ' + JSON.stringify(e.params) : ''}`);
    const ex = new Set<string>();
    undocumented(sch, body, '', ex);
    for (const p of ex) out.notes.push(`pole ${p} nieopisane w openapi`);
  }
  for (const [h, hs] of Object.entries<any>(respSpec.headers ?? {})) {
    const hv = headers.get(h);
    const rh = resolveRef(hs);
    if (hv === null && h === 'Cache-Control') out.issues.push(`brak nagłówka ${h}`);
    if (hv !== null && rh?.schema?.const !== undefined && hv !== rh.schema.const) out.issues.push(`nagłówek ${h}: oczekiwano ${rh.schema.const}, jest ${hv}`);
  }
  return out;
}

export function validateRequestBody(method: string, path: string, body: unknown): string[] {
  const tpl = templateOf(path);
  const rb = resolveRef(tpl && spec.paths[tpl]?.[method.toLowerCase()]?.requestBody);
  const sch = rb?.content?.['application/json']?.schema;
  if (!sch) return [];
  const v = compileSchema(`REQ ${method} ${tpl}`, sch);
  return v(body) ? [] : (v.errors ?? []).map((e: any) => `żądanie: ${e.instancePath || '(root)'} ${e.message}`);
}

export function specRequired(schemaName: string): string[] { return spec.components.schemas[schemaName].required ?? []; }

// ------------------------------------------------------------------ klient HTTP
export interface Rec {
  n: number; label: string; method: string; path: string; status: number; ctype: string; reqBody?: unknown; body: any; bodyText: string;
  auth: string; validation: Validation; reqIssues: string[]; replayed: boolean;
}
export const recs: Rec[] = [];

export interface CallOpts { token?: string; body?: unknown; raw?: string; headers?: Record<string, string>; key?: string; role?: string; noReqValidation?: boolean; expectInvalidRequest?: boolean }
export async function call(label: string, method: string, path: string, o: CallOpts = {}): Promise<Rec> {
  const headers: Record<string, string> = { accept: 'application/json, application/problem+json', ...(o.headers ?? {}) };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  if (o.key) headers['idempotency-key'] = o.key;
  let payload: string | undefined;
  if (o.raw !== undefined) { payload = o.raw; headers['content-type'] ??= 'application/json'; }
  else if (o.body !== undefined) { payload = JSON.stringify(o.body); headers['content-type'] = 'application/json'; }
  const res = await fetch(`${API}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let body: any = undefined;
  if (text) { try { body = JSON.parse(text); } catch { body = undefined; } }
  const ctype = res.headers.get('content-type') ?? '';
  const validation = validateResponse(method, path, res.status, ctype, res.headers, text, body);
  const reqIssues = o.body !== undefined && !o.noReqValidation && res.status < 400 ? validateRequestBody(method, path, o.body) : [];
  const rec: Rec = {
    n: nextId(), label, method, path, status: res.status, ctype, reqBody: o.body, body, bodyText: text,
    auth: o.role ?? (o.token ? 'bearer' : 'none'), validation, reqIssues, replayed: res.headers.get('idempotent-replayed') === 'true',
  };
  (rec as any).headers = Object.fromEntries(res.headers.entries());
  recs.push(rec);
  return rec;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function waitFor<T>(fn: () => Promise<T | undefined | false>, ms = 20000, step = 400): Promise<T | undefined> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v as T;
    await sleep(step);
  }
  return undefined;
}

export async function ctrl(pathname: string, method = 'GET'): Promise<any> {
  const r = await fetch(`${CTRL}${pathname}`, { method });
  return r.json();
}

// ------------------------------------------------------------------ webhooki (podpis jak Stripe, jak FakePaymentProvider.sign)
export const sign = (secret: string, body: string, ts = Math.floor(Date.now() / 1000)) =>
  `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');

// ------------------------------------------------------------------ fetch nagrywający dla prawdziwego adaptera HTTP frontu
// Node fetch nie trzyma ciasteczek. Adapter (app/src/api/http.ts) liczy na cookie `gh_session` / `gh_csrf`
// (`credentials: 'include'`), więc każdy recordingFetch ma własny słoik i odtwarza Set-Cookie, także Max-Age=0.
function absorbSetCookie(jar: Map<string, string>, res: Response): void {
  const lines = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const line of lines) {
    const semi = line.indexOf(';');
    const pair = (semi === -1 ? line : line.slice(0, semi)).trim();
    const attrs = semi === -1 ? '' : line.slice(semi + 1);
    const eq = pair.indexOf('=');
    if (eq < 1) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const maxAge = /(?:^|;)\s*max-age=(\d+)/i.exec(attrs);
    if ((maxAge && Number(maxAge[1]) === 0) || value === '') jar.delete(name);
    else jar.set(name, value);
  }
}

export function recordingFetch(labelOf: () => string): typeof fetch {
  const jar = new Map<string, string>();
  return (async (input: any, init: any) => {
    const url = String(input);
    const path = url.replace(API, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers ?? undefined);
    if (jar.size > 0) headers.set('cookie', [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; '));
    const sentSession = jar.has('gh_session');
    const res = await fetch(url, { ...init, headers });
    absorbSetCookie(jar, res);
    const text = await res.text();
    let body: any;
    if (text) { try { body = JSON.parse(text); } catch { body = undefined; } }
    const ctype = res.headers.get('content-type') ?? '';
    let reqBody: any;
    try { reqBody = init?.body ? JSON.parse(init.body) : undefined; } catch { /* ignore */ }
    const rec: Rec = {
      n: nextId(), label: `[adapter frontu] ${labelOf()}`, method, path, status: res.status, ctype, reqBody, body, bodyText: text,
      auth: headers.get('authorization') ? 'bearer' : sentSession ? 'cookie' : 'none', validation: validateResponse(method, path, res.status, ctype, res.headers, text, body),
      reqIssues: res.status < 400 && reqBody !== undefined ? validateRequestBody(method, path, reqBody) : [], replayed: res.headers.get('idempotent-replayed') === 'true',
    };
    (rec as any).headers = Object.fromEntries(res.headers.entries());
    recs.push(rec);
    return new Response(res.status === 204 ? null : text, { status: res.status, headers: res.headers });
  }) as typeof fetch;
}
