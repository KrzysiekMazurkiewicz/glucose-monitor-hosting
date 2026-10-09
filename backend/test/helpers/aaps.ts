import { checkoutPerson, createHarness, type Harness } from './harness.js';
import { aapsDispatcherTick } from '../../src/services/aaps/dispatcher.js';

export const PW = 'korzystne-haslo-123';
/** 02:30 w Warszawie (CET) – w oknie budowania 02:00–05:00 */
export const IN_WINDOW = '2026-01-15T01:30:00.000Z';
/** 11:00 w Warszawie – poza oknem */
export const OUT_WINDOW = '2026-01-15T10:00:00.000Z';

export interface AapsFixture { h: Harness; token: string; accountId: string; subscriptionId: string; keyId: string }

let seq = 0;
export async function freeOrder(h: Harness, token: string, sub?: string) {
  const subdomain = sub ?? `aaps${++seq}x${Math.random().toString(36).slice(2, 6)}`;
  // kolejna osoba tego samego konta: okres próbny jest jeden na konto (AUD-058), więc płatny Standard opłacony od razu (checkoutPerson, 201)
  const r = await checkoutPerson(h, token, { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card' }, `aaps-order-${subdomain}-0001`);
  if (r.status !== 202 && r.status !== 201) throw new Error(`order failed ${r.status} ${JSON.stringify(r.json)}`);
  await h.queue.drain();
  const subscriptionId = r.json.subscriptionId as string;
  // Istniejące testy AAPS zamawiają trial. Uprawnienie dokładane w helperze, nie w produkcyjnym trialu.
  await h.ctx.db.query(
    `INSERT INTO subscription_entitlements (subscription_id, feature_key, source) VALUES ($1,'aaps_build','grant') ON CONFLICT DO NOTHING`,
    [subscriptionId],
  );
  return subscriptionId;
}

export async function createKey(h: Harness, token: string, subscriptionId: string, name = 'Klucz testowy', password = PW) {
  const r = await h.api('POST', '/v1/me/aaps/keys', { token, body: { subscriptionId, name, password } });
  if (r.status !== 201) throw new Error(`key failed ${r.status} ${JSON.stringify(r.json)}`);
  return r.json as { id: string; fingerprint: string };
}

export async function setup(env: Record<string, string> = {}, start = IN_WINDOW): Promise<AapsFixture> {
  const h = await createHarness({ env: { AAPS_BUILDER_ENABLED: 'true', ...env }, start });
  const u = await h.signup();
  const subscriptionId = await freeOrder(h, u.token);
  const key = await createKey(h, u.token, subscriptionId);
  return { h, token: u.token, accountId: u.accountId, subscriptionId, keyId: key.id };
}

let idem = 0;
export const buildBody = (f: Pick<AapsFixture, 'subscriptionId' | 'keyId'>, o: Record<string, unknown> = {}) => ({
  subscriptionId: f.subscriptionId, version: '3.4.2.0', variant: 'full', android: '12+', keyId: f.keyId,
  consents: { version: '2026-10', accepted: [true, true, true] }, notify: false, ...o,
});
export const postBuild = (f: AapsFixture, o: Record<string, unknown> = {}, key?: string) =>
  f.h.api('POST', '/v1/me/aaps/builds', { token: f.token, headers: { 'idempotency-key': key ?? `build-key-${++idem}-${Math.random().toString(36).slice(2, 8)}` }, body: buildBody(f, o) });

/** doprowadza zlecenie do końca: tik → host → tik … (host atrapa nie działa sam) */
export async function runToEnd(h: Harness, maxRounds = 12) {
  for (let i = 0; i < maxRounds; i++) {
    await aapsDispatcherTick(h.ctx);
    await h.aaps.runner.host.runAll();
    const left = (await h.ctx.db.query(`SELECT count(*)::int AS n FROM aaps_builds WHERE status IN ('queued','building')`)).rows[0].n;
    if (left === 0) return;
  }
}
export const buildRow = async (h: Harness, id: string) => (await h.ctx.db.query('SELECT * FROM aaps_builds WHERE id=$1', [id])).rows[0];

import { randomUUID } from 'node:crypto';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';

/** admin z 2FA (token po /v1/admin/login) i admin bez 2FA (token bez `otp`) */
export async function makeAdmin(h: Harness) {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id as string;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string, tokenNo2fa: await h.tokenFor(id) };
}

import { generateKeystore } from '../../src/services/aaps/keystore.js';

/** kolejna osoba (osobne konto + subskrypcja + klucz) w tym samym harnessie */
export async function addUser(h: Harness): Promise<AapsFixture> {
  const u = await h.signup();
  const subscriptionId = await freeOrder(h, u.token);
  const key = await createKey(h, u.token, subscriptionId);
  return { h, token: u.token, accountId: u.accountId, subscriptionId, keyId: key.id };
}
export const refreshToken = async (f: AapsFixture) => { f.token = await f.h.tokenFor(f.accountId); return f.token; };

/** ciało multipart/form-data dla POST /v1/me/aaps/keys/upload */
export function multipart(fields: Record<string, string>, file?: { name: string; data: Buffer }) {
  const boundary = '----ghTest' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (file) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.data, Buffer.from('\r\n'));
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}
export async function uploadKeyReq(f: AapsFixture, fields: Record<string, string>, file?: { name: string; data: Buffer }, token = f.token) {
  const mp = multipart(fields, file);
  const res = await f.h.app.inject({ method: 'POST', url: '/v1/me/aaps/keys/upload', headers: { authorization: `Bearer ${token}`, 'content-type': mp.contentType }, payload: mp.payload });
  let json: any; try { json = res.body ? JSON.parse(res.body) : undefined; } catch { json = res.body; }
  return { status: res.statusCode, json, headers: res.headers };
}
export const freshKeystore = (pw: string) => generateKeystore(pw, new Date('2026-01-01T00:00:00Z'));
