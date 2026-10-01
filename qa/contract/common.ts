// Wspólny stan i pomocniki obszarów testowych. Wyniki częściowe zapisywane po każdym obszarze (partial/*.json + REPORT.partial.md).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import pg from 'pg';
import { join } from 'node:path';
import { DIR, ROOT, API, PGPORT, RUN, spec, cases, check, eq, show, call, recs, ctrl, waitFor, sign, sha256Hex, specRequired, type Rec } from './lib.ts';
export { API, RUN, spec, cases, check, eq, show, call, recs, ctrl, waitFor, sign, sha256Hex, specRequired };
export type { Rec };
export { DIR, ROOT };

const state = JSON.parse(readFileSync(process.env.SMOKE_STATE ?? join(ROOT, 'smoke/state.json'), 'utf8'));
export const WH_SECRET: string = state.webhookSecret;
export const ADMIN = { email: state.ADMIN_EMAIL as string, password: state.ADMIN_PASSWORD as string };
export const PASSWORD = 'qa-correct-horse-battery';
export const emails: string[] = [];
export const secretsApi: string[] = [];
export const magicTokens: string[] = [];
export const jwts: string[] = [];
export const HEALTH_NUMBERS = ['3.3', '4.7', '10.3', '14.7'];
export const db = new pg.Client({ connectionString: `postgres://postgres:pw@localhost:${PGPORT}/smoke` });
export const S: Record<string, any> = {}; // współdzielone konta/subskrypcje między obszarami

export const iso = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) && !Number.isNaN(Date.parse(v));
export const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const isProblem = (r: Rec, status: number, code: string) => r.status === status && r.ctype.startsWith('application/problem+json') && r.body?.code === code;

export async function signup(label: string, tag: string, withPassword = true) {
  const email = `qa-${tag}-${RUN}@example.test`;
  emails.push(email);
  const r = await call(label, 'POST', '/v1/signup', {
    body: { email, ...(withPassword ? { password: PASSWORD } : {}), locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'beta-1' } },
  });
  const token: string = r.body?.session?.token;
  if (token) jwts.push(token);
  return { r, email, token, accountId: r.body?.accountId as string, sub: '' as string };
}
let keyN = 0;
export const idem = (p: string) => `qa-${RUN}-${p}-${++keyN}`;
export const sub = (tag: string) => `qa-${tag}-${RUN}`.toLowerCase();
export async function checkoutC(label: string, token: string, planId: string, method: string | undefined, subdomain: string, extra: Record<string, unknown> = {}, key = idem('co')) {
  const apiSecret = (extra.apiSecret as string) ?? `qa-api-secret-${RUN}-x${keyN}`;
  secretsApi.push(apiSecret);
  return call(label, 'POST', '/v1/checkout', { token, key, body: { planId, subdomain, ...(method ? { method } : {}), ...extra, apiSecret } });
}
export const me = (label: string, token: string) => call(label, 'GET', '/v1/me', { token });
export const msub = (label: string, token: string) => call(label, 'GET', '/v1/me/subscription', { token });
async function pollJson(path: string, token: string, pred: (b: any) => boolean, ms: number) {
  return waitFor(async () => {
    const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) return undefined;
    const b: any = await r.json();
    return pred(b) ? b : undefined;
  }, ms, 500);
}
export const pollSub = (token: string, pred: (b: any) => boolean, ms = 25000) => pollJson('/v1/me/subscription', token, pred, ms);
export const pollMe = (token: string, pred: (b: any) => boolean, ms = 25000) => pollJson('/v1/me', token, pred, ms);
export async function webhook(label: string, event: object, o: { secret?: string; sig?: string | null; raw?: string } = {}) {
  const body = o.raw ?? JSON.stringify(event);
  const headers: Record<string, string> = {};
  if (o.sig !== null) headers['stripe-signature'] = o.sig ?? sign(o.secret ?? WH_SECRET, body);
  return call(label, 'POST', '/v1/webhooks/stripe', { raw: body, headers, role: 'stripe-signature' });
}
let evN = 0;
export const ev = (type: string, object: Record<string, unknown>, created = new Date()) => ({ id: `evt_qa_${RUN}_${++evN}`, object: 'event', type, created: Math.floor(created.getTime() / 1000), data: { object } });
export const piSucceeded = (piId: string, subscriptionId: string, amount: number, currency: string, kind: 'initial' | 'renewal' = 'initial') => ({
  id: piId, object: 'payment_intent', amount, amount_received: amount, currency: currency.toLowerCase(), invoice: null, payment_method_types: ['blik'],
  metadata: { gh_subscription_id: subscriptionId, gh_billing_mode: 'manual_renewal', gh_kind: kind, gh_method: 'blik' },
});
export async function outboxMails(to: string, template: string): Promise<any[]> {
  return ((await ctrl('/outbox-db')) as any[]).filter((m) => m.to_email === to && m.template === template);
}
export async function newMagicToken(email: string, seen: Set<number>): Promise<string | undefined> {
  const m = await waitFor(async () => (await outboxMails(email, 'magic_link')).find((x) => !seen.has(x.id)), 15000, 400);
  if (!m) return undefined;
  seen.add(m.id);
  const t = String(m.payload.link).split('token=')[1]!;
  magicTokens.push(t);
  return t;
}

// ------------------------------------------------------------------ zapis częściowy
export let areaCount = 0;
export function savePartial(area: string, note = '') {
  mkdirSync(`${DIR}/partial`, { recursive: true });
  const mine = cases.filter((c) => c.area === area || true);
  writeFileSync(`${DIR}/partial/progress.json`, JSON.stringify({ lastArea: area, note, at: new Date().toISOString(), total: cases.length, passed: cases.filter((c) => c.ok).length, failed: cases.filter((c) => !c.ok) }, null, 1));
  const lines = [`# Raport częściowy (po obszarze: ${area})`, '', `Przypadków: ${cases.length}, przeszło: ${cases.filter((c) => c.ok).length}, nie: ${cases.filter((c) => !c.ok).length}`, '',
    '| ID | Obszar | Przypadek | Wynik | Szczegół |', '|---|---|---|---|---|',
    ...mine.map((c) => `| ${c.id} | ${c.area} | ${c.name.replace(/\|/g, '\\|')} | ${c.ok ? 'przeszedł' : '**NIE**'} | ${c.ok ? '' : c.detail.replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 300)} |`)];
  writeFileSync(`${DIR}/REPORT.partial.md`, lines.join('\n') + '\n');
  areaCount++;
  console.log(`-- zapisano raport częściowy po obszarze "${area}": ${cases.filter((c) => c.ok).length}/${cases.length}`);
}
