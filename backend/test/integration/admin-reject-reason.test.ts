import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/harness.js';
import { makeAdmin } from '../helpers/aaps.js';

/*
 * R2B-2 (decyzja właściciela z 9.10.2026): „Odrzuć” zdarzenie płatności w `manual_review` wymaga powodu, tak jak „Zatwierdź”, „Zawieś” i „Wznów”.
 * API już tego wymaga: `resolveBody` (schemas.ts) ma `reason` 3–500 znaków dla OBU rozstrzygnięć od pierwszego commita, a PR-21 dodał przycięcie spacji. Brakowało
 * tylko panelu (stała fraza zamiast powodu admina) i testów odrzucenia: był jeden dla zatwierdzenia. Te testy pilnują kontraktu odrzucenia i powodu w audycie;
 * zielone także na kodzie sprzed R2B-2, bo zachowanie już było (patrz opis PR-u). Dane wymyślone.
 */

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const post = (token: string, url: string, body?: unknown) => h.api('POST', url, { token, ...(body === undefined ? {} : { body }) });
const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);

/** zdarzenie wpisane wprost do bazy, czekające na decyzję (spór: reject to jedyny sposób, żeby je zamknąć) */
async function waitingEvent() {
  const eventId = `evt_r2b2_${randomUUID().slice(0, 8)}`;
  const type = 'charge.dispute.created';
  const r = await h.ctx.db.query(
    `INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status, last_error) VALUES ('stripe',$1,$2,$3,$4,'manual_review','dispute_opened') RETURNING id`,
    [eventId, type, JSON.stringify({ id: eventId, object: 'event', type, created: Math.floor(h.clock.now().getTime() / 1000), data: { object: { id: 'dp_r2b2', object: 'dispute', amount: 1499, currency: 'pln' } } }), h.clock.now()],
  );
  return r.rows[0].id as number;
}
const evRow = async (id: number) => (await h.ctx.db.query(`SELECT status, last_error, review_resolution, reviewed_by, reviewed_at, review_reason FROM webhook_events WHERE id=$1`, [id])).rows[0];
const reviewAudits = (id: number) => n(`SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'webhook.review%' AND entity_id=$1`, [String(id)]);

describe('R2B-2: „Odrzuć” wymaga powodu (POST /v1/admin/webhooks/{id}/resolve, resolution: reject)', () => {
  const BAD: Array<[string, unknown, string]> = [
    ['bez ciała', undefined, ''],
    ['pusty obiekt', {}, 'reason'],
    ['tylko rozstrzygnięcie, bez powodu', { resolution: 'reject' }, 'reason'],
    ['pusty powód', { resolution: 'reject', reason: '' }, 'reason'],
    ['same spacje', { resolution: 'reject', reason: '       ' }, 'reason'],
    ['za krótki po przycięciu', { resolution: 'reject', reason: ' ab ' }, 'reason'],
    ['za długi (501 znaków)', { resolution: 'reject', reason: 'x'.repeat(501) }, 'reason'],
    ['powód nie jest tekstem', { resolution: 'reject', reason: 5 }, 'reason'],
    ['powód null', { resolution: 'reject', reason: null }, 'reason'],
    ['obce pole', { resolution: 'reject', reason: 'Spór załatwiony poza systemem', extra: true }, '(body)'],
  ];
  it.each(BAD)('odrzucenie – %s: 422 validation_error, zdarzenie dalej czeka, nic nie trafia do audytu', async (_name, body, field) => {
    const id = await waitingEvent();
    const admin = await makeAdmin(h);
    const before = await evRow(id);
    const r = await post(admin.token, `/v1/admin/webhooks/${id}/resolve`, body);
    expect(r.status).toBe(422);
    expect(r.json.code).toBe('validation_error');
    expect(r.headers['content-type']).toContain('application/problem+json');
    if (field) expect((r.json.errors as Array<{ field: string }>).map((e) => e.field)).toContain(field);
    expect(await evRow(id)).toEqual(before);
    expect(before).toMatchObject({ status: 'manual_review', review_resolution: null, reviewed_by: null, reviewed_at: null, review_reason: null });
    expect(await reviewAudits(id)).toBe(0);
  });

  // to samo złe `reason` wysłane do odrzucenia i do zawieszenia (PR-21): kod, tytuł, opis, kształt i lista błędów mają być identyczne
  const SAME_AS_SUSPEND: Array<[string, Record<string, unknown> | undefined, Record<string, unknown> | undefined, string]> = [
    ['brak powodu', { resolution: 'reject' }, {}, 'reason'],
    ['za krótki powód', { resolution: 'reject', reason: 'x' }, { reason: 'x' }, 'reason'],
    ['same spacje', { resolution: 'reject', reason: '    ' }, { reason: '    ' }, 'reason'],
    ['za długi powód', { resolution: 'reject', reason: 'x'.repeat(501) }, { reason: 'x'.repeat(501) }, 'reason'],
    ['bez ciała', undefined, undefined, '(body)'],
  ];
  it.each(SAME_AS_SUSPEND)('%s przy odrzuceniu daje ten sam kod i ten sam kształt błędu co zawieszenie bez powodu (PR-21)', async (_name, rejectBody, suspendBody, field) => {
    const id = await waitingEvent();
    const admin = await makeAdmin(h);
    const o = await h.signup('rodzina-r2b2@example.test');
    const sub = (await h.api('POST', '/v1/checkout', {
      token: o.token, headers: { 'idempotency-key': 'r2b2-ksztalt-0001' },
      body: { planId: 'trial-14d', subdomain: 'ksztalt-r2b2', apiSecret: 'free-secret-1234567', method: 'card' },
    })).json.subscriptionId as string;
    await h.queue.drain();
    const reject = await post(admin.token, `/v1/admin/webhooks/${id}/resolve`, rejectBody);
    const suspend = await post(admin.token, `/v1/admin/subscriptions/${sub}/suspend`, suspendBody);
    expect(reject.status).toBe(422);
    expect(suspend.status).toBe(422);
    for (const k of ['type', 'title', 'status', 'code', 'detail'] as const) expect(reject.json[k], k).toEqual(suspend.json[k]);
    expect(Object.keys(reject.json).sort()).toEqual(Object.keys(suspend.json).sort());
    expect(reject.json.errors).toEqual(suspend.json.errors); // jedno pole, ten sam kod i komunikat
    expect(reject.json.errors).toHaveLength(1);
    expect(reject.json.errors[0].field).toBe(field);
  });

  it('odrzucenie z powodem: 200, powód (przycięty) jest w zdarzeniu i w audycie `webhook.review_rejected` z id admina', async () => {
    const id = await waitingEvent();
    const admin = await makeAdmin(h);
    const r = await post(admin.token, `/v1/admin/webhooks/${id}/resolve`, { resolution: 'reject', reason: '  Spór załatwiony poza systemem, klient zapłacił przelewem  ' });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ id, status: 'rejected', resolution: 'rejected', lastError: 'dispute_opened' });
    const row = await evRow(id);
    expect(row).toMatchObject({ status: 'rejected', review_resolution: 'rejected', reviewed_by: admin.id, review_reason: 'Spór załatwiony poza systemem, klient zapłacił przelewem' });
    expect(row.reviewed_at).toBeInstanceOf(Date);
    const aud = (await h.ctx.db.query(`SELECT actor_type, actor_id, entity_type, meta FROM audit_log WHERE action='webhook.review_rejected' AND entity_id=$1`, [String(id)])).rows;
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ actor_type: 'admin', actor_id: admin.id, entity_type: 'webhook_event' });
    expect(aud[0].meta).toEqual({ reason: 'Spór załatwiony poza systemem, klient zapłacił przelewem' });
  });

  it('powód o granicznej długości (3 i 500 znaków) przechodzi; drugie odrzucenie tego samego zdarzenia to 409 i nie nadpisuje pierwszego powodu', async () => {
    const admin = await makeAdmin(h);
    const shortId = await waitingEvent();
    expect((await post(admin.token, `/v1/admin/webhooks/${shortId}/resolve`, { resolution: 'reject', reason: 'abc' })).status).toBe(200);
    const longId = await waitingEvent();
    expect((await post(admin.token, `/v1/admin/webhooks/${longId}/resolve`, { resolution: 'reject', reason: 'x'.repeat(500) })).status).toBe(200);
    expect((await evRow(longId)).review_reason).toHaveLength(500);
    const again = await post(admin.token, `/v1/admin/webhooks/${shortId}/resolve`, { resolution: 'reject', reason: 'Jeszcze raz' });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('not_in_review');
    expect((await evRow(shortId)).review_reason).toBe('abc');
    expect(await reviewAudits(shortId)).toBe(1);
    // nieznane zdarzenie: 404 (powód poprawny)
    expect((await post(admin.token, '/v1/admin/webhooks/999999/resolve', { resolution: 'reject', reason: 'Nieznane zdarzenie' })).status).toBe(404);
  });
});
