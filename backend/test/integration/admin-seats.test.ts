import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { SEATS_TECHNICAL_MAX, memoryBudgetInstances } from '../../src/domain/capacity.js';
import { effectiveMaxInstances } from '../../src/orchestrator/capacity.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';

/**
 * Miejsca w becie edytowalne z panelu (Ustawienia → Miejsca w becie). Harness: budżet pamięci 4000 − 3000 MB przy 192 MB na instancję = 5 miejsc
 * jako wartość STARTOWA. Wartość z panelu ją zastępuje i może ją przekroczyć (do 1000); MAX_INSTANCES=0 to zamrożenie.
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function makeAdmin(hh: Harness, panelRole?: 'support' | 'finance') {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await hh.ctx.db.query(
    `INSERT INTO accounts(email, password_hash, role, totp_enabled, panel_role) VALUES ($1,$2,'admin',true,$3) RETURNING id`,
    [email, await hashPassword('admin-password-123'), panelRole ?? null],
  )).rows[0].id as string;
  await hh.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, hh.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await hh.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, hh.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, email, token: res.json.session.token as string };
}

const putSeats = (hh: Harness, token: string, body: unknown) => hh.api('PUT', '/v1/admin/settings/seats', { token, body: body as Record<string, unknown> });
const getSettings = (hh: Harness, token: string) => hh.api('GET', '/v1/admin/settings', { token });
const status = async (hh: Harness) => (await hh.api('GET', '/v1/status')).json.capacity as { total: number; taken: number; free: number };
const seatsRow = async (hh: Harness) => (await hh.ctx.db.query(`SELECT value FROM admin_settings WHERE key='beta_seats'`)).rows[0] as { value: { total: number; version: number } } | undefined;

async function checkoutNew(hh: Harness) {
  const u = await hh.signup();
  return hh.api('POST', '/v1/checkout', {
    token: u.token,
    headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'standard-month-eur', subdomain: `ns${randomUUID().slice(0, 8)}`, apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' } },
  });
}

describe('miejsca w becie: odczyt', () => {
  it('GET /v1/admin/settings: total z konfiguracji, max = granica techniczna, memoryBudget, frozen=false, version 0', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const s = await getSettings(h, a.token);
    expect(s.status).toBe(200);
    expect(s.json.seats).toEqual({ total: 5, taken: 0, waitlist: 0, max: SEATS_TECHNICAL_MAX, memoryBudget: 5, frozen: false, version: 0 });
    expect(memoryBudgetInstances(h.config.capacity)).toBe(5);
    expect(SEATS_TECHNICAL_MAX).toBe(1000);
  });
});

describe('miejsca w becie: granice zapisu', () => {
  it('0, 1 i granica techniczna 1000 przechodzą; zapisują się i dochodzą do /v1/status', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    for (const total of [0, 1, 7, SEATS_TECHNICAL_MAX]) {
      const r = await putSeats(h, a.token, { total });
      expect(r.status, `total=${total}`).toBe(200);
      expect(r.json.seats.total).toBe(total);
      expect((await status(h)).total).toBe(total);
    }
    expect((await seatsRow(h))!.value.total).toBe(SEATS_TECHNICAL_MAX);
  });

  it('1001 → 422 validation_failed z polem max i errors[0] w dotychczasowym kształcie; nic się nie zapisuje', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const over = await putSeats(h, a.token, { total: SEATS_TECHNICAL_MAX + 1 });
    expect(over.status).toBe(422);
    expect(over.headers['content-type']).toContain('application/problem+json');
    expect(over.json).toMatchObject({ code: 'validation_failed', max: SEATS_TECHNICAL_MAX, detail: 'Seat limit is out of range' });
    expect(over.json.errors).toEqual([{ field: 'total', code: 'max', message: `Must be at most ${SEATS_TECHNICAL_MAX}` }]);
    expect(Object.keys(over.json.errors[0]).sort()).toEqual(['code', 'field', 'message']);
    expect(JSON.stringify(over.json)).toMatch(/^[\x00-\x7F]*$/); // treść problemu po angielsku
    expect(await seatsRow(h)).toBeUndefined();
    expect((await getSettings(h, a.token)).json.seats.total).toBe(5);
  });

  it('ujemna, ułamek, napis, brak pola, dodatkowe pole i powyżej 10000 → 422, bez zapisu', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    for (const body of [{ total: -1 }, { total: 2.5 }, { total: '7' }, {}, { total: 3, extra: true }, { total: 10_001 }, { total: 3, version: -1 }, { total: 3, version: 1.5 }]) {
      const r = await putSeats(h, a.token, body);
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.headers['content-type']).toContain('application/problem+json');
    }
    expect(await seatsRow(h)).toBeUndefined();
  });
});

describe('miejsca w becie: wartość z panelu zastępuje wartość startową z konfiguracji', () => {
  it('można przekroczyć budżet pamięci i MAX_INSTANCES z konfiguracji; checkout i /v1/status widzą nowy limit', async () => {
    h = await createHarness({ env: { MAX_INSTANCES: '2' } });
    const a = await makeAdmin(h);
    expect((await getSettings(h, a.token)).json.seats).toMatchObject({ total: 2, memoryBudget: 5, max: SEATS_TECHNICAL_MAX });
    const up = await putSeats(h, a.token, { total: 9 }); // wyżej niż MAX_INSTANCES (2) i niż budżet pamięci (5)
    expect(up.status).toBe(200);
    expect(up.json.seats).toMatchObject({ total: 9, memoryBudget: 5, frozen: false });
    expect(await status(h)).toEqual({ total: 9, taken: 0, free: 9 });
    expect(await effectiveMaxInstances(h.ctx)).toBe(9);
    expect((await checkoutNew(h)).status).toBeLessThan(300);
  });

  it('bez zapisu z panelu działa dotychczasowa wartość startowa min(budżet pamięci, MAX_INSTANCES)', async () => {
    h = await createHarness({ env: { MAX_INSTANCES: '2' } });
    expect(await effectiveMaxInstances(h.ctx)).toBe(2);
    expect((await status(h)).total).toBe(2);
    delete h.ctx.config.capacity.maxInstances;
    expect(await effectiveMaxInstances(h.ctx)).toBe(5);
  });

  it('nieprawidłowa wartość w bazie (ułamek, ujemna, napis, ponad granicę) nie psuje limitu: wraca wartość startowa albo granica techniczna', async () => {
    h = await createHarness();
    const set = (value: unknown) => h!.ctx.db.query(
      `INSERT INTO admin_settings(key, value, updated_at) VALUES ('beta_seats', $1::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
      [JSON.stringify(value)],
    );
    for (const bad of [{ total: 2.5 }, { total: -3 }, { total: '7' }, { total: null }, {}]) {
      await set(bad);
      expect(await effectiveMaxInstances(h.ctx), JSON.stringify(bad)).toBe(5);
    }
    await set({ total: 5000 });
    expect(await effectiveMaxInstances(h.ctx)).toBe(SEATS_TECHNICAL_MAX);
    await set({ total: 0 });
    expect(await effectiveMaxInstances(h.ctx)).toBe(0);
  });
});

describe('miejsca w becie: obniżenie poniżej liczby zajętych', () => {
  it('jest dozwolone jako sufit dla NOWYCH rejestracji: istniejąca instancja działa dalej, nowy checkout = 409 capacity_full, podniesienie przywraca rejestrację', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const o = await placeOrder(h);
    await payRecurring(h, o);
    await h.queue.drain();
    expect((await getSettings(h, a.token)).json.seats).toMatchObject({ taken: 1, total: 5 });

    const low = await putSeats(h, a.token, { total: 0 }); // poniżej zajętego 1
    expect(low.status).toBe(200);
    expect(low.json.seats).toMatchObject({ total: 0, taken: 1 });
    expect(await status(h)).toEqual({ total: 0, taken: 1, free: 0 });
    const inst = (await h.ctx.db.query(`SELECT status FROM instances WHERE id=$1`, [o.instanceId])).rows[0];
    expect(inst.status).toBe('running'); // istniejąca instancja nietknięta
    const full = await checkoutNew(h);
    expect(full.status).toBe(409);
    expect(full.json.code).toBe('capacity_full');
    expect((await h.api('GET', '/v1/me', { token: o.token })).status).toBe(200); // konto istniejącej instancji działa

    expect((await putSeats(h, a.token, { total: 3 })).status).toBe(200);
    expect(await status(h)).toEqual({ total: 3, taken: 1, free: 2 });
    expect((await checkoutNew(h)).status).toBeLessThan(300);
  });

  it('zapłacona, czekająca instancja dostaje miejsce po podniesieniu limitu (tick schedulera)', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    await putSeats(h, a.token, { total: 2 });
    const first = await placeOrder(h, { subdomain: 'seat-one' });
    await payRecurring(h, first);
    await h.queue.drain();
    const second = await placeOrder(h, { subdomain: 'seat-two' }); // checkout przechodzi przy limicie 2
    await putSeats(h, a.token, { total: 1 }); // limit obniżony przed płatnością: zostaje 1 zajęte z 1
    await payRecurring(h, second);
    await h.queue.drain();
    const row = async () => (await h!.ctx.db.query(`SELECT status FROM instances WHERE id=$1`, [second.instanceId])).rows[0].status as string;
    expect(await row()).toBe('waitlisted');
    expect((await getSettings(h, a.token)).json.seats).toMatchObject({ taken: 1, waitlist: 1 });

    expect((await putSeats(h, a.token, { total: 2 })).status).toBe(200);
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.waitlistInvited).toBe(1);
    await h.queue.drain();
    expect(await row()).toBe('running');
    expect((await getSettings(h, a.token)).json.seats).toMatchObject({ taken: 2, waitlist: 0, total: 2 });
  });
});

describe('miejsca w becie: wersja (współbieżna edycja)', () => {
  it('zgodna wersja zapisuje i podbija seats.version; niezgodna = 409 stale_version z aktualną wersją i bez zapisu; brak wersji = ostatni zapis wygrywa', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    expect((await getSettings(h, a.token)).json.seats.version).toBe(0);
    const ok = await putSeats(h, a.token, { total: 4, version: 0 });
    expect(ok.status).toBe(200);
    expect(ok.json.seats).toMatchObject({ total: 4, version: 1 });

    const stale = await putSeats(h, a.token, { total: 8, version: 0 });
    expect(stale.status).toBe(409);
    expect(stale.headers['content-type']).toContain('application/problem+json');
    expect(stale.json).toMatchObject({ code: 'stale_version', version: 1 });
    expect((await seatsRow(h))!.value).toEqual({ total: 4, version: 1 });

    const last = await putSeats(h, a.token, { total: 6 });
    expect(last.status).toBe(200);
    expect(last.json.seats).toMatchObject({ total: 6, version: 2 });
    const retry = await putSeats(h, a.token, { total: 8, version: 2 });
    expect(retry.json.seats).toMatchObject({ total: 8, version: 3 });
  });

  it('dwa równoległe zapisy z tą samą wersją: dokładnie jeden przechodzi, drugi dostaje 409', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const [x, y] = await Promise.all([putSeats(h, a.token, { total: 11, version: 0 }), putSeats(h, a.token, { total: 12, version: 0 })]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect((await seatsRow(h))!.value.version).toBe(1);
  });
});

describe('miejsca w becie: role i audyt', () => {
  it('zapis tylko dla właściciela: support i finance dostają 403 forbidden i nic się nie zmienia; odczyt ustawień zostaje', async () => {
    h = await createHarness();
    const owner = await makeAdmin(h);
    for (const role of ['support', 'finance'] as const) {
      const staff = await makeAdmin(h, role);
      const denied = await putSeats(h, staff.token, { total: 9 });
      expect(denied.status, role).toBe(403);
      expect(denied.json.code, role).toBe('forbidden');
      expect((await getSettings(h, staff.token)).status, role).toBe(200);
    }
    expect(await seatsRow(h)).toBeUndefined();
    expect((await putSeats(h, owner.token, { total: 9 })).status).toBe(200);
  });

  it('klient i brak sesji nie zapiszą limitu', async () => {
    h = await createHarness();
    const u = await h.signup();
    expect((await putSeats(h, u.token, { total: 9 })).json.code).toBe('admin_2fa_required');
    expect((await h.api('PUT', '/v1/admin/settings/seats', { body: { total: 9 } })).status).toBe(401);
    expect(await seatsRow(h)).toBeUndefined();
  });

  it('audyt admin.seats.updated niesie from, to i wersję, bez sekretów', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    await putSeats(h, a.token, { total: 12 });
    await putSeats(h, a.token, { total: 3 });
    const rows = (await h.ctx.db.query(`SELECT actor_id, meta FROM audit_log WHERE action='admin.seats.updated' ORDER BY id`)).rows as { actor_id: string; meta: Record<string, number> }[];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.meta).toMatchObject({ from: 5, to: 12, total: 12, version: 1 });
    expect(rows[1]!.meta).toMatchObject({ from: 12, to: 3, total: 3, version: 2 });
    expect(rows[0]!.actor_id).toBe(a.id);
    expect(JSON.stringify(rows)).not.toMatch(/secret|password|token/i);
  });
});

describe('miejsca w becie: MAX_INSTANCES=0 to zamrożenie z konfiguracji (runbook cutoveru, tryb testowy)', () => {
  it('panel go nie obchodzi: frozen=true, total=0, nowe instancje nie powstają, zapis z panelu zostaje zapisany na później', async () => {
    h = await createHarness({ env: { MAX_INSTANCES: '0' } });
    const a = await makeAdmin(h);
    expect((await getSettings(h, a.token)).json.seats).toMatchObject({ total: 0, frozen: true, version: 0 });
    const up = await putSeats(h, a.token, { total: 7 });
    expect(up.status).toBe(200);
    expect(up.json.seats).toMatchObject({ total: 0, frozen: true, version: 1 });
    expect((await seatsRow(h))!.value).toEqual({ total: 7, version: 1 });
    expect(await effectiveMaxInstances(h.ctx)).toBe(0);
    expect(await status(h)).toEqual({ total: 0, taken: 0, free: 0 });
    const c = await checkoutNew(h);
    expect(c.status).toBe(409);
    expect(c.json.code).toBe('capacity_full');
    delete h.ctx.config.capacity.maxInstances; // zdjęcie zamrożenia z konfiguracji: wartość z panelu zaczyna działać
    expect(await effectiveMaxInstances(h.ctx)).toBe(7);
  });
});

describe('kalkulator „Czy się zmieści?”: pamięć przy zadanej liczbie miejsc', () => {
  const preview = (hh: Harness, token: string, body?: Record<string, unknown>) =>
    hh.api('POST', '/v1/admin/settings/limits/preview', { token, ...(body ? { body } : {}) });

  it('blok memory: bez seats liczy z aktualnego limitu, z seats z żądania; status ok/warn/over względem budżetu (1000 MB, 192 MB na instancję)', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const base = await preview(h, a.token);
    expect(base.status).toBe(200);
    expect(base.json.memory).toEqual({ seats: 5, instancesNow: 0, perInstanceMb: 192, usedMb: 0, worstCaseMb: 960, budgetMb: 1000, status: 'warn' });
    const small = await preview(h, a.token, { seats: 2 });
    expect(small.json.memory).toMatchObject({ seats: 2, worstCaseMb: 384, status: 'ok' });
    const big = await preview(h, a.token, { seats: 40 });
    expect(big.json.memory).toMatchObject({ seats: 40, worstCaseMb: 7680, budgetMb: 1000, status: 'over' });
    const zero = await preview(h, a.token, { seats: 0 });
    expect(zero.json.memory).toMatchObject({ seats: 0, worstCaseMb: 0, status: 'ok' });
  });

  it('pamięć nie zmienia statusu dysku i builderów (nie blokuje zapisu limitów APK)', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const small = await preview(h, a.token, { seats: 1 });
    const huge = await preview(h, a.token, { seats: 900 });
    expect(huge.json.memory.status).toBe('over');
    expect(huge.json.disk).toEqual(small.json.disk);
    expect(huge.json.builders).toEqual(small.json.builders);
  });

  it('seats: granice i typy → 422 z errors[].field=seats; support i finance → 403', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const over = await preview(h, a.token, { seats: SEATS_TECHNICAL_MAX + 1 });
    expect(over.status).toBe(422);
    expect(over.json.errors).toEqual([{ field: 'seats', code: 'max', message: `Must be at most ${SEATS_TECHNICAL_MAX}` }]);
    for (const bad of [-1, 1.5, '3']) expect((await preview(h, a.token, { seats: bad })).status, String(bad)).toBe(422);
    expect((await preview(h, a.token, { seats: SEATS_TECHNICAL_MAX })).status).toBe(200);
    const staff = await makeAdmin(h, 'support');
    expect((await preview(h, staff.token, { seats: 3 })).json.code).toBe('forbidden');
  });
});
