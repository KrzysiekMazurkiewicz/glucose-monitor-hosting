import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { createHarness, payRecurring, placeOrder, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * PR-19 (AUD-020, AUD-061, AUD-175): „Wymaga uwagi” nie gubi spraw płatniczych czekających na człowieka.
 *  - lista webhooków po statusie, ze stronicowaniem i sumą (zdarzenie spoza 50 najnowszych dalej jest do wzięcia),
 *  - ponowienie zdarzenia `failed` przez admina (rola owner, audyt, jedno przetworzenie przy dwóch żądaniach naraz),
 *  - GET /v1/admin/attention: liczniki z jednej listy źródeł po stronie serwera.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

/** tylko to, co te testy czytają ze specyfikacji */
interface SchemaDoc { $ref?: string; required?: string[]; properties?: Record<string, { type?: string; description?: string }> }
interface OpDoc { parameters?: { $ref?: string; name?: string }[]; responses: Record<string, { content?: Record<string, { schema?: SchemaDoc }> }> }
const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8')) as {
  paths: Record<string, Record<string, OpDoc | undefined>>;
  components: { schemas: Record<string, SchemaDoc> };
}; // wynik parsowania openapi.yaml o tym kształcie (schema.test.ts pilnuje samego dokumentu)
function op(path: string, method: 'get' | 'post'): OpDoc {
  const o = spec.paths[path]?.[method];
  if (!o) throw new Error(`${method.toUpperCase()} ${path} is missing in openapi.yaml`);
  return o;
}
const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);

async function makeAdmin(panelRole: 'owner' | 'support' | 'finance' | null = null) {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled, panel_role) VALUES ($1,$2,'admin',true,$3) RETURNING id`, [email, await hashPassword('admin-password-123'), panelRole])).rows[0].id as string;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string };
}

/** baza odrzuca zapis wpłaty, dopóki `state.on` (jak chwilowa awaria bazy w workerze) */
function paymentWritesFail() {
  const state = { on: false };
  const pool = h.ctx.db;
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => Promise<PoolClient>;
  // rzutowania zachowują sygnatury przeciążeń pg (bind je gubi): owijamy tylko wywołanie bez argumentów, bo Pool.query() woła connect(callback)
  pool.connect = (async (...args: unknown[]) => {
    if (args.length) return connect(...args);
    const c = await connect();
    const q = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>;
    c.query = (async (text: unknown, ...rest: unknown[]) => {
      if (state.on && typeof text === 'string' && text.startsWith('INSERT INTO payments')) throw new Error('db hiccup');
      return q(text, ...rest);
    }) as typeof c.query;
    return c;
  }) as typeof pool.connect;
  return state;
}

/** zamówienie z wpłatą, której zdarzenie wyczerpało próby kolejki (status `failed`): okres się nie przedłużył, subskrypcja czeka na wpłatę */
async function failedPayment(o: { amount?: number } = {}): Promise<{ order: OrderResult; eventRowId: number }> {
  const order = await placeOrder(h);
  const db = paymentWritesFail();
  await payRecurring(h, order, o);
  db.on = true;
  await h.queue.drain(); // 3 próby (maxAttempts harnessu) → recordWebhookFailure(final) → failed
  db.on = false;
  const ev = (await h.ctx.db.query(`SELECT id, status, attempts, last_error FROM webhook_events`)).rows[0];
  expect(ev).toMatchObject({ status: 'failed', attempts: 3, last_error: 'db hiccup' });
  expect(h.queue.deadLetters).toHaveLength(1);
  expect((await subRow(h, order.subscriptionId)).status).toBe('pending_payment');
  expect(await n('SELECT count(*)::int AS n FROM payments')).toBe(0);
  return { order, eventRowId: ev.id as number };
}
const retry = (token: string, id: number | string) => h.api('POST', `/v1/admin/webhooks/${id}/retry`, { token });
const auditRows = async (action: string) => (await h.ctx.db.query(`SELECT actor_type, actor_id, entity_type, entity_id, meta FROM audit_log WHERE action=$1 ORDER BY id`, [action])).rows;

describe('GET /v1/admin/webhooks: status, stronicowanie i suma (AUD-020)', () => {
  it('sprawa manual_review spoza 50 najnowszych zdarzeń jest dostępna po statusie, z offsetem i sumą', async () => {
    const a = await makeAdmin();
    // 5 najstarszych w manual_review, potem 55 przetworzonych: okno 50 najnowszych ich nie obejmuje
    for (let i = 0; i < 5; i++) await h.ctx.db.query(`INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe', $1, 'invoice.paid', '{}', now(), 'manual_review')`, [`evt_review_${i}`]);
    for (let i = 0; i < 55; i++) await h.ctx.db.query(`INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe', $1, 'invoice.paid', '{}', now(), 'processed')`, [`evt_ok_${i}`]);
    const latest = await h.api('GET', '/v1/admin/webhooks?limit=50', { token: a.token });
    expect(latest.json.items).toHaveLength(50);
    expect(latest.json.items.some((w: { status: string }) => w.status === 'manual_review')).toBe(false); // dokładnie ten scenariusz z AUD-020
    expect(latest.json.total).toBe(60);

    const review = await h.api('GET', '/v1/admin/webhooks?status=manual_review', { token: a.token });
    expect(review.status).toBe(200);
    expect(review.json.total).toBe(5);
    expect(review.json.items.map((w: { eventId: string }) => w.eventId)).toEqual(['evt_review_4', 'evt_review_3', 'evt_review_2', 'evt_review_1', 'evt_review_0']); // od najnowszego

    const page2 = await h.api('GET', '/v1/admin/webhooks?status=manual_review&limit=2&offset=2', { token: a.token });
    expect(page2.json.items.map((w: { eventId: string }) => w.eventId)).toEqual(['evt_review_2', 'evt_review_1']);
    expect(page2.json.total).toBe(5); // suma obejmuje wszystkie strony
    expect((await h.api('GET', '/v1/admin/webhooks?status=failed', { token: a.token })).json).toEqual({ items: [], total: 0 });
  });

  it('openapi opisuje offset i total', () => {
    const o = op('/v1/admin/webhooks', 'get');
    expect(o.parameters?.map((p) => p.$ref ?? p.name)).toEqual(expect.arrayContaining(['#/components/parameters/Offset']));
    expect(o.responses['200']?.content?.['application/json']?.schema?.properties?.total).toMatchObject({ type: 'integer' });
  });
});

describe('POST /v1/admin/webhooks/{id}/retry: ponowienie zdarzenia failed (AUD-061)', () => {
  it('handler rzucił 3 razy → failed; po usunięciu przyczyny akcja admina → processed, okres przedłużony, jedna wpłata, audyt', async () => {
    const { order, eventRowId } = await failedPayment();
    const admin = await makeAdmin();
    const res = await retry(admin.token, eventRowId);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ id: eventRowId, status: 'processed' });
    await h.queue.drain();
    expect(await n('SELECT count(*)::int AS n FROM payments WHERE subscription_id=$1', [order.subscriptionId])).toBe(1);
    const s = await subRow(h, order.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.current_period_end.getTime()).toBeGreaterThan(h.clock.now().getTime());
    const ev = (await h.ctx.db.query(`SELECT status, attempts, last_error FROM webhook_events WHERE id=$1`, [eventRowId])).rows[0];
    expect(ev).toMatchObject({ status: 'processed', attempts: 4, last_error: null });
    expect(await auditRows('webhook.retried')).toEqual([
      { actor_type: 'admin', actor_id: admin.id, entity_type: 'webhook_event', entity_id: String(eventRowId), meta: { outcome: 'processed', type: 'invoice.paid' } },
    ]);
    // the admin's log screen says it in words, with the event id as the target
    const logs = (await h.api('GET', '/v1/admin/logs?who=admin', { token: admin.token })).json as { text: string; target: string }[];
    expect(logs).toContainEqual(expect.objectContaining({ text: 'Processed a failed webhook again', target: String(eventRowId) }));
  });

  it('dwa ponowienia naraz (dwa kliknięcia, dwa żądania) = jedno przetworzenie i jedna wpłata; drugie żądanie dostaje 409 not_failed', async () => {
    const { order, eventRowId } = await failedPayment();
    const admin = await makeAdmin();
    const results = await Promise.all(Array.from({ length: 6 }, () => retry(admin.token, eventRowId)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const rest = results.filter((r) => r.status !== 200);
    expect(rest).toHaveLength(5);
    for (const r of rest) expect(r.json).toMatchObject({ status: 409, code: 'not_failed' });
    await h.queue.drain();
    expect(await n('SELECT count(*)::int AS n FROM payments WHERE subscription_id=$1', [order.subscriptionId])).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND action='subscription.PAYMENT_SUCCEEDED'`, [order.subscriptionId])).toBe(1);
    expect(await auditRows('webhook.retried')).toHaveLength(1);
    // powtórka po fakcie to też 409 i nic nie zmienia
    expect((await retry(admin.token, eventRowId)).status).toBe(409);
    expect(await n('SELECT count(*)::int AS n FROM payments')).toBe(1);
  });

  it('ponowienie, które znowu rzuca: 502 webhook_retry_failed, zdarzenie zostaje failed (attempts rośnie), nic nie zaksięgowane; po naprawie przechodzi', async () => {
    const { order, eventRowId } = await failedPayment();
    const admin = await makeAdmin();
    const db = paymentWritesFail();
    db.on = true;
    const bad = await retry(admin.token, eventRowId);
    expect(bad.status).toBe(502);
    expect(bad.json.code).toBe('webhook_retry_failed');
    db.on = false;
    const ev = (await h.ctx.db.query(`SELECT status, attempts, last_error FROM webhook_events WHERE id=$1`, [eventRowId])).rows[0];
    expect(ev).toMatchObject({ status: 'failed', attempts: 4, last_error: 'db hiccup' });
    expect(await n('SELECT count(*)::int AS n FROM payments')).toBe(0);
    expect((await subRow(h, order.subscriptionId)).status).toBe('pending_payment');
    expect(await auditRows('webhook.retried')).toHaveLength(0);
    expect(await auditRows('webhook.retry_failed')).toMatchObject([{ actor_type: 'admin', actor_id: admin.id, entity_id: String(eventRowId) }]);
    expect((await retry(admin.token, eventRowId)).status).toBe(200);
    expect(await n('SELECT count(*)::int AS n FROM payments')).toBe(1);
  });

  it('reguły manual_review bez zmian: ponowione zdarzenie z niezgodną kwotą trafia do manual_review (nie jest przyjmowane po cichu), a zdarzenia w manual_review ponowić się nie da', async () => {
    const { order, eventRowId } = await failedPayment({ amount: 1 });
    const admin = await makeAdmin();
    const res = await retry(admin.token, eventRowId);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ id: eventRowId, status: 'manual_review' });
    expect((await subRow(h, order.subscriptionId)).status).toBe('pending_payment'); // subskrypcja nietknięta, decyzja należy do człowieka
    expect(await n(`SELECT count(*)::int AS n FROM payments WHERE status='succeeded'`)).toBe(0);
    const again = await retry(admin.token, eventRowId);
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('not_failed');
    // zatwierdzenie zostaje tam, gdzie było
    const approve = await h.api('POST', `/v1/admin/webhooks/${eventRowId}/resolve`, { token: admin.token, body: { resolution: 'approve', reason: 'checked in Stripe' } });
    expect(approve.status).toBe(200);
  });

  it('403 dla ról support i finance (zdarzenie zostaje failed, bez audytu); 404 dla nieznanego; 409 dla przetworzonego; 422 dla nienumerycznego id', async () => {
    const { eventRowId } = await failedPayment();
    for (const role of ['support', 'finance'] as const) {
      const a = await makeAdmin(role);
      const r = await retry(a.token, eventRowId);
      expect(r.status, role).toBe(403);
      expect(r.json.code).toBe('forbidden');
    }
    expect((await h.ctx.db.query(`SELECT status FROM webhook_events WHERE id=$1`, [eventRowId])).rows[0].status).toBe('failed');
    expect(await auditRows('webhook.retried')).toHaveLength(0);
    const owner = await makeAdmin('owner');
    expect((await retry(owner.token, 999999)).status).toBe(404);
    expect((await retry(owner.token, 'abc')).status).toBe(422);
    await h.ctx.db.query(`INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe', 'evt_done', 'invoice.paid', '{}', now(), 'processed')`);
    const done = (await h.ctx.db.query(`SELECT id FROM webhook_events WHERE event_id='evt_done'`)).rows[0].id;
    expect((await retry(owner.token, done)).json).toMatchObject({ status: 409, code: 'not_failed' });
    expect((await h.api('POST', `/v1/admin/webhooks/${eventRowId}/retry`)).status).toBe(401);
    const customer = await h.signup();
    expect((await retry(customer.token, eventRowId)).status).toBe(403);
  });

  it('openapi opisuje trasę (odpowiedzi 200, 401, 403, 404, 409, 422, 502) i kody błędów', () => {
    expect(Object.keys(op('/v1/admin/webhooks/{id}/retry', 'post').responses)).toEqual(expect.arrayContaining(['200', '401', '403', '404', '409', '422', '502']));
    const codes = spec.components.schemas.Problem?.properties?.code?.description ?? '';
    for (const c of ['not_failed', 'webhook_retry_failed']) expect(codes, c).toContain(c);
  });
});

describe('POST /v1/admin/subscriptions/{id}/retry-provisioning: kontrakt, na którym stoi „Ponów tworzenie” w panelu (AUD-175)', () => {
  it('nieudane tworzenie po wpłacie: konto ma stan wewnętrzny failed (klient widzi tylko pending), ponowienie → provisioning → active z audytem admina; poza failed 409', async () => {
    const o = await placeOrder(h);
    h.runtime.probeOk = false; // sonda nie przechodzi → rollback → subskrypcja failed
    await payRecurring(h, o);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
    const admin = await makeAdmin();
    // to, z czego konsola poznaje nieudane tworzenie i odróżnia je od „w toku”
    const row = (await h.api('GET', '/v1/admin/accounts', { token: admin.token })).json.items.find((a: { subscription: { id: string } | null }) => a.subscription?.id === o.subscriptionId);
    expect(row.subscription).toMatchObject({ status: 'failed', clientStatus: 'pending' });

    h.runtime.probeOk = true;
    const retryProv = () => h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/retry-provisioning`, { token: admin.token });
    const r = await retryProv();
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ id: o.subscriptionId, status: 'pending' });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(await auditRows('subscription.PROVISION_RETRY')).toMatchObject([{ actor_type: 'admin', actor_id: admin.id, entity_type: 'subscription', entity_id: o.subscriptionId }]);
    const again = await retryProv();
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('transition_not_allowed');
  });
});

describe('GET /v1/admin/attention: liczniki z jednej listy źródeł (PR-19)', () => {
  it('liczy zdarzenia manual_review i failed, subskrypcje z nieudanym tworzeniem oraz nieudane zlecenia do dostawcy; admin only', async () => {
    const a = await makeAdmin();
    expect((await h.api('GET', '/v1/admin/attention', { token: a.token })).json).toEqual({
      total: 0,
      sources: [{ key: 'manualReview', count: 0 }, { key: 'failedWebhooks', count: 0 }, { key: 'failedProvisioning', count: 0 }, { key: 'failedCancellations', count: 0 }, { key: 'reconcileFailed', count: 0 }],
    });
    const ins = (id: string, status: string) => h.ctx.db.query(`INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe', $1, 'invoice.paid', '{}', now(), $2)`, [id, status]);
    await ins('evt_m1', 'manual_review');
    await ins('evt_m2', 'manual_review');
    await ins('evt_f1', 'failed');
    await ins('evt_p1', 'processed');
    const o1 = await placeOrder(h);
    await h.ctx.db.query(`UPDATE subscriptions SET status='failed' WHERE id=$1`, [o1.subscriptionId]);
    const o2 = await placeOrder(h);
    await h.ctx.db.query(
      `INSERT INTO provider_cancellations(subscription_id, provider_sub_id, action, reason, status, attempts, next_attempt_at, created_at) VALUES ($1, 'sub_x1', 'cancel', 'purge_gdpr', 'failed', 5, now(), now()), ($1, 'sub_x2', 'pause', 'provision_failed', 'pending', 1, now(), now())`,
      [o2.subscriptionId],
    );
    // integracja z PR-17: kontener, którego nie udało się odtworzyć 3 razy z rzędu, to sprawa; 2 porażki jeszcze nie, instancja usunięta też nie
    const o3 = await placeOrder(h);
    const o4 = await placeOrder(h);
    const o5 = await placeOrder(h);
    await h.ctx.db.query(`UPDATE instances SET reconcile_failures=3, reconcile_failed_at=now() WHERE id=$1`, [o3.instanceId]);
    await h.ctx.db.query(`UPDATE instances SET reconcile_failures=2, reconcile_failed_at=now() WHERE id=$1`, [o4.instanceId]);
    await h.ctx.db.query(`UPDATE instances SET reconcile_failures=5, status='deleted' WHERE id=$1`, [o5.instanceId]);
    const r = await h.api('GET', '/v1/admin/attention', { token: a.token });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      total: 6,
      sources: [{ key: 'manualReview', count: 2 }, { key: 'failedWebhooks', count: 1 }, { key: 'failedProvisioning', count: 1 }, { key: 'failedCancellations', count: 1 }, { key: 'reconcileFailed', count: 1 }],
    });
    // udany reconcile zeruje licznik (orchestrator/reconcile.ts), więc sprawa znika sama
    await h.ctx.db.query(`UPDATE instances SET reconcile_failures=0, reconcile_failed_at=NULL WHERE id=$1`, [o3.instanceId]);
    expect((await h.api('GET', '/v1/admin/attention', { token: a.token })).json.sources.at(-1)).toEqual({ key: 'reconcileFailed', count: 0 });
    expect((await h.api('GET', '/v1/admin/attention')).status).toBe(401);
    expect((await h.api('GET', '/v1/admin/attention', { token: (await h.signup()).token })).status).toBe(403);
  });

  it('nowe źródło to jeden wpis na liście (tak doszła awaria odtwarzania kontenera z PR-17)', async () => {
    const { ATTENTION_SOURCES, RECONCILE_ATTENTION_AFTER, attentionCounts } = await import('../../src/services/admin-attention.js'); // moduł powstaje w tym PR-ze: reszta pliku ładuje się też na starym kodzie
    expect(ATTENTION_SOURCES.map((s) => s.key)).toEqual(['manualReview', 'failedWebhooks', 'failedProvisioning', 'failedCancellations', 'reconcileFailed']);
    // próg sprawy = próg wpisu audytu instance.reconcile_failed w orchestratorze (PR-17)
    const { RECONCILE_FAILED_AFTER } = await import('../../src/orchestrator/reconcile.js');
    expect(RECONCILE_ATTENTION_AFTER).toBe(RECONCILE_FAILED_AFTER);
    const extra = { key: 'futureSource', count: async () => 2 };
    const r = await attentionCounts(h.ctx.db, [...ATTENTION_SOURCES, extra]);
    expect(r.sources.at(-1)).toEqual({ key: 'futureSource', count: 2 });
    expect(r.total).toBe(2);
  });

  it('openapi opisuje trasę', () => {
    const o = op('/v1/admin/attention', 'get');
    expect(Object.keys(o.responses)).toEqual(expect.arrayContaining(['200', '401', '403']));
    expect(o.responses['200']?.content?.['application/json']?.schema).toEqual({ $ref: '#/components/schemas/AdminAttention' });
    expect(spec.components.schemas.AdminAttention?.required).toEqual(['total', 'sources']);
  });
});
