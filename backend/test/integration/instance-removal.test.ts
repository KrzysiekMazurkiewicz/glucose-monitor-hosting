import { afterEach, describe, expect, it } from 'vitest';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { StripeFixtures, createHarness, stripeEvent, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const trial = (subdomain: string) => ({ planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card' as const });

async function order(hh: Harness, token: string, subdomain: string) {
  const r = await hh.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': `rm-${subdomain}-0001` }, body: trial(subdomain) });
  await hh.queue.drain();
  return r;
}

/** druga osoba tego samego konta: okres próbny jest jeden na konto (AUD-058), więc płatny Standard opłacony od razu (invoice.paid) */
async function orderPaid(hh: Harness, token: string, subdomain: string) {
  const r = await hh.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': `rm-${subdomain}-0001` }, body: { ...trial(subdomain), planId: 'standard-month-eur' } });
  const at = hh.clock.now();
  await hh.postWebhook(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
    invoiceId: `in_${subdomain}`, subscriptionId: r.json.subscriptionId, providerSubId: `sub_${subdomain}`, amount: 349, currency: 'eur', periodStart: at, periodEnd: new Date(at.getTime() + 31 * 86_400_000),
  }), { created: at }));
  await hh.queue.drain();
  return r;
}

function remove(hh: Harness, token: string, subscriptionId: string, key?: string) {
  return hh.api('POST', `/v1/me/instance/remove?subscriptionId=${subscriptionId}`, {
    token,
    headers: { 'idempotency-key': key ?? `remove-${subscriptionId.slice(0, 8)}` },
    body: { confirm: 'DELETE' },
  });
}

describe('one trial Nightscout can be removed; the login stays', () => {
  it('POST /v1/me/cancel on trial-14d sets cancel_at_period_end and the person stays listed', async () => {
    h = await createHarness();
    const u = await h.signup();
    const a = await order(h, u.token, 'trial-keep');
    expect(a.status).toBe(202);
    const c = await h.api('POST', `/v1/me/cancel?subscriptionId=${a.json.subscriptionId}`, { token: u.token });
    expect(c.status).toBe(200);
    expect(c.json).toMatchObject({ cancelAtPeriodEnd: true, plan: { id: 'trial-14d' } });
    const me = await h.api('GET', '/v1/me', { token: u.token });
    expect(me.json.email).toBe(u.email);
    expect(me.json.instances.map((x: { instance: { subdomain: string } }) => x.instance.subdomain)).toEqual(['trial-keep']);
    expect((await h.ctx.db.query('SELECT status FROM subscriptions WHERE id=$1', [a.json.subscriptionId])).rows[0].status).toBe('active');
  });

  it('removing one of two schedules only that subscription; sibling, session and email stay; container stops now and is not deleted yet', async () => {
    h = await createHarness();
    const u = await h.signup();
    const other = await h.signup();
    const a = await order(h, u.token, 'rm-one');
    h.clock.advance(1000);
    const b = await orderPaid(h, u.token, 'rm-two');

    const stolen = await h.api('POST', `/v1/me/instance/remove?subscriptionId=${a.json.subscriptionId}`, {
      token: other.token, headers: { 'idempotency-key': 'remove-other-01' }, body: { confirm: 'DELETE' },
    });
    expect(stolen.status).toBe(404);
    expect(stolen.json.code).toBe('subscription_not_found');

    const cancel = await h.api('POST', `/v1/me/cancel?subscriptionId=${a.json.subscriptionId}`, { token: u.token });
    expect(cancel.status).toBe(200);
    expect(cancel.json.cancelAtPeriodEnd).toBe(true);

    const del = await remove(h, u.token, a.json.subscriptionId);
    expect(del.status).toBe(202);
    expect(del.json.subscriptionId).toBe(a.json.subscriptionId);
    expect(new Date(del.json.deleteAfter).getTime()).toBe(h.clock.now().getTime() + h.config.gdprDeleteDelayHours * 3_600_000);

    const rowA = (await h.ctx.db.query('SELECT status, deletion_reason FROM subscriptions WHERE id=$1', [a.json.subscriptionId])).rows[0];
    const rowB = (await h.ctx.db.query('SELECT status, deletion_reason FROM subscriptions WHERE id=$1', [b.json.subscriptionId])).rows[0];
    expect(rowA).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'gdpr' });
    expect(rowB).toMatchObject({ status: 'active', deletion_reason: null });

    await h.queue.drain();
    expect(h.runtime.containers.get('ns-rm-one')!.running).toBe(false);
    expect(h.runtime.containers.has('ns-rm-one')).toBe(true);
    expect(h.runtime.removed).not.toContain('ns-rm-one');
    expect(h.runtime.containers.get('ns-rm-two')!.running).toBe(true);
    expect(h.mongo.dropped).toEqual([]);

    const me = await h.api('GET', '/v1/me', { token: u.token });
    expect(me.status).toBe(200);
    expect(me.json.email).toBe(u.email);
    expect(me.json.instances.map((x: { instance: { subdomain: string } }) => x.instance.subdomain)).toEqual(['rm-two']);
    expect(me.json.subscription.id).toBe(b.json.subscriptionId);

    const acc = (await h.ctx.db.query('SELECT email, deleted_at, erase_on_last_purge FROM accounts WHERE id=$1', [u.accountId])).rows[0];
    expect(acc).toMatchObject({ email: u.email, deleted_at: null, erase_on_last_purge: false });

    const mail = (await h.ctx.db.query(`SELECT template, payload::text AS payload FROM email_outbox`)).rows as { template: string; payload: string }[];
    expect(mail.map((m) => m.template)).toContain('instance_removal_scheduled');
    expect(mail.map((m) => m.template)).not.toContain('gdpr_deletion_scheduled');
    expect(mail.map((m) => m.payload).join('\n')).not.toContain('free-secret-1234567');

    const replay = await remove(h, u.token, a.json.subscriptionId);
    expect(replay.status).toBe(202);
    expect(replay.json.subscriptionId).toBe(a.json.subscriptionId);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect((await h.ctx.db.query('SELECT status FROM subscriptions WHERE id=$1', [b.json.subscriptionId])).rows[0].status).toBe('active');
  });

  it('the last person can be removed; purge deletes the container and does not clear the account email', async () => {
    h = await createHarness();
    const u = await h.signup();
    const a = await order(h, u.token, 'rm-last');
    expect((await remove(h, u.token, a.json.subscriptionId)).status).toBe(202);
    await h.queue.drain();
    expect(h.runtime.containers.get('ns-rm-last')!.running).toBe(false);

    const me = await h.api('GET', '/v1/me', { token: u.token });
    expect(me.status).toBe(200);
    expect(me.json.email).toBe(u.email);
    expect(me.json.instances).toEqual([]);
    expect(me.json.subscription).toBeNull();

    expect(await purgeSubscription(h.ctx, a.json.subscriptionId)).toBe('not_due');
    h.clock.advance((h.config.gdprDeleteDelayHours + 1) * 3_600_000);
    expect(await purgeSubscription(h.ctx, a.json.subscriptionId)).toBe('deleted');
    expect(h.runtime.removed).toContain('ns-rm-last');
    expect(h.mongo.dropped).toEqual(['ns_rm_last']);

    const acc = (await h.ctx.db.query('SELECT email, deleted_at, password_hash, token_version FROM accounts WHERE id=$1', [u.accountId])).rows[0];
    expect(acc.email).toBe(u.email);
    expect(acc.deleted_at).toBeNull();
    expect(acc.password_hash).not.toBeNull();
    // Removal does not log the account out. The signup JWT is past SESSION_TTL_HOURS after the retention clock jump; a token for the same version still works.
    expect(acc.token_version).toBe(0);
    expect((await h.api('GET', '/v1/me', { token: await h.tokenFor(u.accountId) })).status).toBe(200);
    expect((await h.ctx.db.query('SELECT status FROM subscriptions WHERE id=$1', [a.json.subscriptionId])).rows[0].status).toBe('deleted');
  });

  it('requires Idempotency-Key, confirm DELETE and a uuid subscriptionId', async () => {
    h = await createHarness();
    const u = await h.signup();
    const a = await order(h, u.token, 'rm-val');
    const missing = await h.api('POST', '/v1/me/instance/remove', { token: u.token, headers: { 'idempotency-key': 'remove-noval-1' }, body: { confirm: 'DELETE' } });
    expect(missing.status).toBe(422);
    expect(missing.json.errors[0].field).toBe('subscriptionId');
    const bad = await h.api('POST', `/v1/me/instance/remove?subscriptionId=${a.json.subscriptionId}`, { token: u.token, headers: { 'idempotency-key': 'remove-badc-01' }, body: { confirm: 'yes' } });
    expect(bad.status).toBe(422);
    expect(bad.json.code).toBe('validation_error');
    const nokey = await h.api('POST', `/v1/me/instance/remove?subscriptionId=${a.json.subscriptionId}`, { token: u.token, body: { confirm: 'DELETE' } });
    expect(nokey.status).toBe(400);
    expect(nokey.json.code).toBe('idempotency_key_required');
    expect((await h.ctx.db.query('SELECT status FROM subscriptions WHERE id=$1', [a.json.subscriptionId])).rows[0].status).toBe('active');
  });

  it('a cookie session without CSRF is rejected; the matching token removes only that instance', async () => {
    h = await createHarness();
    const email = `csrf-rm-${Math.random().toString(36).slice(2, 8)}@example.test`;
    const signup = await h.app.inject({
      method: 'POST', url: '/v1/signup',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ email, password: 'correct horse battery', locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } }),
    });
    expect(signup.statusCode).toBe(201);
    await h.confirmEmail(email); // płatność dopiero po potwierdzeniu adresu (AUD-001)
    const setCookie = ([] as string[]).concat(signup.headers['set-cookie'] as string | string[]);
    const session = setCookie.find((c) => c.startsWith('gh_session='))!.split(';')[0]!;
    const csrfRes = await h.app.inject({ method: 'GET', url: '/v1/auth/csrf', headers: { cookie: session } });
    const csrf = csrfRes.json().csrfToken as string;
    const csrfCookie = ([] as string[]).concat(csrfRes.headers['set-cookie'] as string | string[]).find((c) => c.startsWith('gh_csrf='))!.split(';')[0]!;
    const token = signup.json().session.token as string;
    const a = await order(h, token, 'rm-csrf');

    const denied = await h.app.inject({
      method: 'POST', url: `/v1/me/instance/remove?subscriptionId=${a.json.subscriptionId}`,
      headers: { cookie: `${session}; ${csrfCookie}`, 'content-type': 'application/json', 'idempotency-key': 'remove-csrf-no' },
      payload: JSON.stringify({ confirm: 'DELETE' }),
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().code).toBe('csrf_invalid');
    expect((await h.ctx.db.query('SELECT status FROM subscriptions WHERE id=$1', [a.json.subscriptionId])).rows[0].status).toBe('active');

    const ok = await h.app.inject({
      method: 'POST', url: `/v1/me/instance/remove?subscriptionId=${a.json.subscriptionId}`,
      headers: { cookie: `${session}; ${csrfCookie}`, 'content-type': 'application/json', 'idempotency-key': 'remove-csrf-ok', 'x-csrf-token': csrf },
      payload: JSON.stringify({ confirm: 'DELETE' }),
    });
    expect(ok.statusCode).toBe(202);
    expect((await h.ctx.db.query('SELECT status FROM subscriptions WHERE id=$1', [a.json.subscriptionId])).rows[0].status).toBe('scheduled_deletion');
    const acc = (await h.ctx.db.query('SELECT email, deleted_at FROM accounts WHERE email=$1', [email])).rows[0];
    expect(acc.deleted_at).toBeNull();
  });
});
