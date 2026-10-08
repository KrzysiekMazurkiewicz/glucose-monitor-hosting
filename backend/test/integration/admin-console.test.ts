import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createHarness, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { SEATS_TECHNICAL_MAX, computeMaxInstances } from '../../src/domain/capacity.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

async function makeAdmin(hh: Harness = h) {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await hh.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id as string;
  await hh.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, hh.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await hh.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, hh.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, email, token: res.json.session.token as string };
}

const GETS = [
  '/v1/admin/servers', '/v1/admin/activity', '/v1/admin/grants', '/v1/admin/revenue', '/v1/admin/payments',
  '/v1/admin/aaps/builds', '/v1/admin/logs', '/v1/admin/settings',
];

describe('admin console routes', () => {
  it('rejects a customer and an anonymous caller on every new route', async () => {
    const u = await h.signup();
    for (const path of GETS) {
      expect((await h.api('GET', path, { token: u.token })).json.code, path).toBe('admin_2fa_required');
      expect((await h.api('GET', path)).status, path).toBe(401);
    }
    const id = randomUUID();
    expect((await h.api('POST', '/v1/admin/grants', { token: u.token, body: { subscriptionId: id, plan: 'plus', instanceIds: null, months: 3, reason: 'tester', notify: false } })).json.code).toBe('admin_2fa_required');
    expect((await h.api('GET', `/v1/admin/clients/${id}`, { token: u.token })).json.code).toBe('admin_2fa_required');
    expect((await h.api('PUT', `/v1/admin/clients/${id}/note`, { token: u.token, body: { note: 'x' } })).json.code).toBe('admin_2fa_required');
    expect((await h.api('PUT', '/v1/admin/settings/seats', { token: u.token, body: { total: 1 } })).json.code).toBe('admin_2fa_required');
  });

  it('a failed APK build shows its error and the host log tail to the admin (GET /v1/admin/aaps/builds/{id})', async () => {
    const o = await placeOrder(h);
    await payRecurring(h, o);
    await h.queue.drain();
    const a = await makeAdmin();
    const acc = (await h.ctx.db.query('SELECT account_id FROM subscriptions WHERE id=$1', [o.subscriptionId])).rows[0].account_id as string;
    const now = h.clock.now();
    const id = (await h.ctx.db.query(
      `INSERT INTO aaps_builds(account_id, subscription_id, key_name, version, variant, android, status, stage, consent_version, consent_at, created_at, started_at, finished_at,
         error_code, error_message, error_ref, logs, admin_diag)
       VALUES ($1,$2,'klucz','3.3.2.1','full','12+','error','compile','v1',$3,$3,$3,$3,'aaps_build_failed','The build failed on our build server','E-ABC123',$4::jsonb,$5::jsonb) RETURNING id`,
      [acc, o.subscriptionId, now, JSON.stringify([{ at: now.toISOString(), text: 'Build failed: The build failed on our build server', level: 'error' }]),
        JSON.stringify({ detail: 'host exit 1', hostTail: ['> Task :app:compileFullReleaseKotlin FAILED', 'e: Unresolved reference: foo'] })],
    )).rows[0].id as string;
    const list = await h.api('GET', '/v1/admin/aaps/builds', { token: a.token });
    expect(list.json.recent.find((r: { id: string }) => r.id === id).error).toEqual({ code: 'aaps_build_failed', message: 'The build failed on our build server', ref: 'E-ABC123' });
    const d = await h.api('GET', `/v1/admin/aaps/builds/${id}`, { token: a.token });
    expect(d.status).toBe(200);
    expect(d.json).toMatchObject({ id, version: '3.3.2.1', status: 'error', stage: 'compile', error: { code: 'aaps_build_failed', ref: 'E-ABC123', detail: 'host exit 1' } });
    expect(d.json.hostTail).toEqual(['> Task :app:compileFullReleaseKotlin FAILED', 'e: Unresolved reference: foo']);
    expect(d.json.logs).toHaveLength(1);
    expect((await h.api('GET', `/v1/admin/aaps/builds/${randomUUID()}`, { token: a.token })).status).toBe(404);
    const u = await h.signup();
    expect((await h.api('GET', `/v1/admin/aaps/builds/${id}`, { token: u.token })).json.code).toBe('admin_2fa_required');
  });

  it('servers, builds, settings and instances match the console contract', async () => {
    const o = await placeOrder(h);
    await payRecurring(h, o);
    await h.queue.drain();
    const a = await makeAdmin();
    const servers = await h.api('GET', '/v1/admin/servers', { token: a.token });
    expect(servers.status).toBe(200);
    expect(servers.json.nodes.map((n: { name: string }) => n.name)).toContain('node-1');
    expect(servers.json.cpu24h).toHaveLength(48);
    expect(servers.json.nodes[0].cpu24h).toHaveLength(48);
    expect(servers.json.storage.map((s: { key: string }) => s.key)).toEqual(['mongo', 'backups', 'apk', 'system', 'free']);
    for (const n of servers.json.nodes) {
      expect(n.cpuPct).toBeGreaterThanOrEqual(0);
      expect(n.cpuPct).toBeLessThanOrEqual(100);
      expect(n.ramTotalGb).toBeGreaterThan(0);
      expect(n.diskTotalGb).toBeGreaterThan(0);
    }
    const builds = await h.api('GET', '/v1/admin/aaps/builds', { token: a.token });
    expect(builds.json.runner).toMatchObject({ name: 'aaps-runner', state: 'off', current: null });
    expect(builds.json.queue).toEqual([]);
    expect(builds.json.stats.queued).toBe(0);
    const settings = await h.api('GET', '/v1/admin/settings', { token: a.token });
    // ZMIANA KONTRAKTU: max to techniczna granica pola (1000), a sufit sprzętowy 5 pokazuje memoryBudget (podpowiedź); total 5 to wartość startowa
    expect(settings.json.seats).toMatchObject({ total: 5, taken: 1, max: SEATS_TECHNICAL_MAX, memoryBudget: 5, frozen: false, version: 0 });
    expect(settings.json.prices).toEqual([
      { plan: 'hosting', amountMinor: 1499, currency: 'PLN' },
      { plan: 'plus', amountMinor: 1499, currency: 'PLN' },
    ]);
    expect(settings.json.trialDays).toBe(14);
    expect(settings.json.admins.map((x: { email: string }) => x.email)).toContain(a.email);
    expect(JSON.stringify(settings.json)).not.toContain('totp');
    const inst = await h.api('GET', '/v1/admin/instances', { token: a.token });
    const row = inst.json.items.find((i: { id: string }) => i.id === o.instanceId);
    expect(row.subscriptionId).toBe(o.subscriptionId);
    expect(row.metrics).toBeNull();
    expect(inst.json.capacity).toMatchObject({ total: 5, taken: 1, used: 1 });
    expect(typeof inst.json.capacity.waitlist).toBe('number');
  });

  it('seat cap can exceed the node default and drop below taken (a ceiling for new signups only), and checkout obeys it', async () => {
    const a = await makeAdmin();
    // ZMIANA KONTRAKTU (właściciel: sufit 10 miał być odblokowany): wartość z panelu zastępuje wartość startową z konfiguracji (tu 5)
    // i może ją przekroczyć; wcześniej total 9 > 5 kończyło się 422 max=5.
    const high = await h.api('PUT', '/v1/admin/settings/seats', { token: a.token, body: { total: 9 } });
    expect(high.status).toBe(200);
    expect(high.json.seats.total).toBe(9);
    expect(high.json.seats.max).toBe(SEATS_TECHNICAL_MAX); // techniczna granica pola, nie limit sprzętu
    const set = await h.api('PUT', '/v1/admin/settings/seats', { token: a.token, body: { total: 1 } });
    expect(set.status).toBe(200);
    expect(set.json.seats.total).toBe(1);
    expect(set.json.seats.max).toBe(SEATS_TECHNICAL_MAX);
    expect((await h.api('GET', '/v1/status')).json.capacity.total).toBe(1);
    const o = await placeOrder(h);
    await payRecurring(h, o);
    await h.queue.drain();
    expect((await h.api('GET', '/v1/admin/settings', { token: a.token })).json.seats.taken).toBe(1);
    const checkout = await h.api('POST', '/v1/checkout', {
      token: (await h.signup()).token,
      headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'standard-month-eur', subdomain: `nsy${randomUUID().slice(0, 6)}`, apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' } },
    });
    expect(checkout.status).toBe(409);
    expect(checkout.json.code).toBe('capacity_full');
    // ZMIANA KONTRAKTU: poniżej zajętych (tu 1) jest dozwolone, to sufit tylko dla nowych rejestracji (wcześniej 422 min)
    const low = await h.api('PUT', '/v1/admin/settings/seats', { token: a.token, body: { total: 0 } });
    expect(low.status).toBe(200);
    expect(low.json.seats).toMatchObject({ total: 0, taken: 1 });
    const audited = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='admin.seats.updated'`)).rows;
    expect(audited.length).toBeGreaterThan(0);
    expect(JSON.stringify(audited)).not.toContain('my-very-secret');
  });

  it('seats.max is the technical bound (1000); saving it works and max+1 is 422 with max (openapi); the node default is only a starting value', async () => {
    const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
    const seats = spec.components.schemas.AdminSettings.properties.seats;
    expect(seats.required).toEqual(expect.arrayContaining(['total', 'taken', 'waitlist', 'max', 'memoryBudget', 'frozen', 'version']));
    expect(seats.properties.max).toMatchObject({ type: 'integer', minimum: 0 });
    expect(spec.components.schemas.Problem.properties.max).toMatchObject({ type: 'integer', minimum: 0 });
    const putDesc = spec.paths['/v1/admin/settings/seats'].put.description as string;
    expect(putDesc).toContain('addytywn');
    expect(putDesc).toContain('errors[{ field: total, code: max, message }]');
    expect(spec.components.schemas.Problem.properties.max.description).toContain('addytywn');
    const diff = readFileSync(new URL('../../CONTRACT-DIFF.md', import.meta.url), 'utf8');
    expect(diff).toContain('seats.max');

    const start = computeMaxInstances(h.config.capacity);
    expect(start).toBe(5);
    const a = await makeAdmin();
    const got = await h.api('GET', '/v1/admin/settings', { token: a.token });
    expect(got.status).toBe(200);
    expect(got.json.seats.max).toBe(SEATS_TECHNICAL_MAX);
    expect(got.json.seats.total).toBe(start); // bez zapisu z panelu: wartość startowa
    const ok = await h.api('PUT', '/v1/admin/settings/seats', { token: a.token, body: { total: SEATS_TECHNICAL_MAX } });
    expect(ok.status).toBe(200);
    expect(ok.json.seats).toMatchObject({ total: SEATS_TECHNICAL_MAX, max: SEATS_TECHNICAL_MAX });
    const over = await h.api('PUT', '/v1/admin/settings/seats', { token: a.token, body: { total: SEATS_TECHNICAL_MAX + 1 } });
    expect(over.status).toBe(422);
    expect(over.headers['content-type']).toContain('application/problem+json');
    expect(over.json).toMatchObject({ code: 'validation_failed', max: SEATS_TECHNICAL_MAX, detail: 'Seat limit is out of range' });
    expect(over.json.errors[0]).toMatchObject({ field: 'total', code: 'max', message: `Must be at most ${SEATS_TECHNICAL_MAX}` });
    expect(JSON.stringify(over.json)).toMatch(/^[\x00-\x7F]*$/); // treść problemu po angielsku

    const h2 = await createHarness({ env: { MAX_INSTANCES: '2' } });
    try {
      const capped = computeMaxInstances(h2.config.capacity);
      expect(capped).toBe(2);
      const a2 = await makeAdmin(h2);
      const g2 = await h2.api('GET', '/v1/admin/settings', { token: a2.token });
      expect(g2.json.seats.max).toBe(SEATS_TECHNICAL_MAX);
      expect(g2.json.seats.total).toBe(2); // MAX_INSTANCES to tylko wartość startowa
      const fit = await h2.api('PUT', '/v1/admin/settings/seats', { token: a2.token, body: { total: 2 } });
      expect(fit.status).toBe(200);
      expect(fit.json.seats.total).toBe(2);
      // ZMIANA KONTRAKTU: total 3 > MAX_INSTANCES 2 dawało 422 max=2; teraz panel może przekroczyć wartość startową
      const more = await h2.api('PUT', '/v1/admin/settings/seats', { token: a2.token, body: { total: 3 } });
      expect(more.status).toBe(200);
      expect(more.json.seats.total).toBe(3);
    } finally {
      await h2.close();
    }
  });

  it('422 over the technical seat bound keeps errors[0] and adds max beside it', async () => {
    const a = await makeAdmin();
    const over = await h.api('PUT', '/v1/admin/settings/seats', { token: a.token, body: { total: SEATS_TECHNICAL_MAX + 1 } });
    expect(over.status).toBe(422);
    expect(over.headers['content-type']).toContain('application/problem+json');
    expect(over.json.errors).toEqual([{ field: 'total', code: 'max', message: `Must be at most ${SEATS_TECHNICAL_MAX}` }]);
    expect(over.json.max).toBe(SEATS_TECHNICAL_MAX);
    expect(Object.keys(over.json.errors[0]).sort()).toEqual(['code', 'field', 'message']);
  });

  it('grants, client note, revenue, payments, activity and logs stay inside the subscription and omit secrets', async () => {
    const o = await placeOrder(h, { subdomain: 'grant-one' });
    const other = await placeOrder(h, { subdomain: 'grant-two' });
    await payRecurring(h, o);
    await payRecurring(h, other);
    await h.queue.drain();
    const login = await h.api('POST', '/v1/auth/login', { body: { email: o.email, password: 'correct horse battery' } });
    expect(login.status).toBe(200);
    await h.ctx.db.query(`INSERT INTO magic_links(token_hash, account_id, expires_at, used_at) VALUES ($1,$2,$3,$3)`, [randomUUID(), o.accountId, h.clock.now()]);
    await h.ctx.db.query(
      `INSERT INTO email_outbox(to_email, template, payload, status, created_at, send_after, sent_at) VALUES ('a@b.test','renewal_reminder','{}','sent',$1,$1,$1)`,
      [h.clock.now()],
    );
    await h.ctx.db.query(
      `INSERT INTO audit_log(at, actor_type, action, entity_type, entity_id, meta) VALUES ($1,'system','glucose.reading','instance',$2,$3::jsonb)`,
      [h.clock.now(), o.instanceId, JSON.stringify({ mgdl: 180, apiSecret: 'my-very-secret-api-123' })],
    );
    const a = await makeAdmin();

    const revenue = await h.api('GET', '/v1/admin/revenue', { token: a.token });
    expect(revenue.json).toMatchObject({ currency: 'EUR', mrrMinor: 349 * 2, paid30dCount: 2 });
    expect(revenue.json.mrr6).toHaveLength(6);
    expect(revenue.json.mrr6[5].minor).toBe(349 * 2);

    const pays = await h.api('GET', '/v1/admin/payments', { token: a.token });
    expect(pays.json.some((p: { subscriptionId: string; status: string; amountMinor: number }) => p.subscriptionId === o.subscriptionId && p.status === 'paid' && p.amountMinor === 349)).toBe(true);

    const foreign = await h.api('POST', '/v1/admin/grants', {
      token: a.token,
      body: { subscriptionId: o.subscriptionId, plan: 'plus', instanceIds: [other.instanceId], months: 3, reason: 'tester', notify: false },
    });
    expect(foreign.status).toBe(422);
    expect(foreign.json.errors[0].field).toBe('instanceIds');

    // grant nie wstrzymuje płatności u dostawcy (AUD-024): subskrypcja z kartą → 409, bez zapisu i bez maila (sprawdzone niżej: jeden mail)
    const card = await h.api('POST', '/v1/admin/grants', {
      token: a.token,
      body: { subscriptionId: other.subscriptionId, plan: 'plus', instanceIds: null, months: 3, reason: 'tester', notify: true },
    });
    expect(card.status).toBe(409);
    expect(card.headers['content-type']).toContain('application/problem+json');
    expect(card.json.code).toBe('grant_recurring_not_supported');
    // `o` płaci ręcznie (manual_renewal, np. BLIK): takiemu klientowi grant naprawdę zastępuje płatność
    await h.ctx.db.query(`UPDATE subscriptions SET billing_mode='manual_renewal', provider_sub_id=NULL WHERE id=$1`, [o.subscriptionId]);

    const created = await h.api('POST', '/v1/admin/grants', {
      token: a.token,
      body: { subscriptionId: o.subscriptionId, plan: 'plus', instanceIds: null, months: 3, reason: 'tester', note: 'secret-note-xyz', notify: true },
    });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ subscriptionId: o.subscriptionId, plan: 'plus', instanceIds: null, people: 1, valueMinor: 1499, currency: 'PLN', email: o.email });
    expect(created.json.until).toBeTruthy();
    const mailed = await h.ctx.db.query(`SELECT template, payload FROM email_outbox WHERE template='admin_access_granted'`);
    expect(mailed.rowCount).toBe(1);
    expect(JSON.stringify(mailed.rows[0].payload)).not.toContain('secret-note-xyz');

    const again = await h.api('POST', '/v1/admin/grants', {
      token: a.token,
      body: { subscriptionId: o.subscriptionId, plan: 'hosting', instanceIds: null, months: null, reason: 'family', notify: false },
    });
    expect(again.status).toBe(200);
    const listed = await h.api('GET', '/v1/admin/grants', { token: a.token });
    expect(listed.json).toHaveLength(1);
    expect(listed.json[0].plan).toBe('hosting');
    expect(listed.json[0].until).toBeNull();
    const zero = await h.api('GET', '/v1/admin/revenue', { token: a.token });
    expect(zero.json.mrrMinor).toBe(349);

    const ext = await h.api('POST', `/v1/admin/grants/${listed.json[0].id}/extend`, { token: a.token, body: { months: 3 } });
    expect(ext.json.until).toBeNull();
    const missing = await h.api('DELETE', `/v1/admin/grants/${randomUUID()}`, { token: a.token });
    expect(missing.json.code).toBe('grant_not_found');
    expect((await h.api('POST', '/v1/admin/grants/not-a-uuid/extend', { token: a.token, body: { months: 3 } })).json.code).toBe('validation_error');
    expect((await h.api('DELETE', `/v1/admin/grants/${listed.json[0].id}`, { token: a.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/admin/grants', { token: a.token })).json).toEqual([]);
    expect((await h.api('DELETE', `/v1/admin/grants/${listed.json[0].id}`, { token: a.token })).json.code).toBe('grant_not_found');

    const client = await h.api('GET', `/v1/admin/clients/${o.subscriptionId}`, { token: a.token });
    expect(client.json.people).toEqual([expect.objectContaining({ instanceId: o.instanceId, subdomain: o.subdomain, metrics: null })]);
    expect(client.json.note).toBe('');
    expect(client.json.payments[0].status).toBe('paid');
    expect((await h.api('GET', `/v1/admin/clients/${randomUUID()}`, { token: a.token })).json.code).toBe('subscription_not_found');
    expect((await h.api('PUT', `/v1/admin/clients/${o.subscriptionId}/note`, { token: a.token, body: { note: 'x'.repeat(2001) } })).status).toBe(422);
    expect((await h.api('PUT', `/v1/admin/clients/${o.subscriptionId}/note`, { token: a.token, body: { note: 'only-admins-see-this' } })).status).toBe(204);
    expect((await h.api('GET', `/v1/admin/clients/${o.subscriptionId}`, { token: a.token })).json.note).toBe('only-admins-see-this');
    const noteAudit = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='admin.note.updated'`)).rows;
    expect(JSON.stringify(noteAudit)).not.toContain('only-admins-see-this');

    const act = await h.api('GET', '/v1/admin/activity', { token: a.token });
    expect(act.json.logins7d).toBeGreaterThanOrEqual(1);
    expect(act.json.linkOpens7d).toBeGreaterThanOrEqual(1);
    expect(act.json.alertsSent7d).toBeGreaterThanOrEqual(1);
    expect(act.json.daily).toHaveLength(30);
    expect(act.json.perSubscription[o.subscriptionId].logins14).toHaveLength(14);
    expect(act.json.perSubscription[o.subscriptionId].logins7d).toBeGreaterThanOrEqual(1);
    expect(act.json.activeToday).toBeGreaterThanOrEqual(1);

    const logs = await h.api('GET', '/v1/admin/logs?who=admin', { token: a.token });
    expect(logs.json.some((l: { text: string; who: string }) => l.who === 'admin' && l.text === 'Granted access')).toBe(true);
    const every = await h.api('GET', '/v1/admin/logs?who=all', { token: a.token });
    const blob = JSON.stringify(every.json);
    expect(every.json.some((l: { text: string }) => l.text === 'glucose.reading')).toBe(true);
    expect(blob).not.toContain('secret-note-xyz');
    expect(blob).not.toContain('only-admins-see-this');
    expect(blob).not.toContain('my-very-secret-api-123');
    expect(blob).not.toContain('mgdl');
    const badWho = await h.api('GET', '/v1/admin/logs?who=bogus', { token: a.token });
    expect(badWho.json.code).toBe('validation_error');
  });
});
