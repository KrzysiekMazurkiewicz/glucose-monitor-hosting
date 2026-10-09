import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { createHarness, payRecurring, placeOrder, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * AUD-184: teksty w panelu i w regulaminie (locales: bk_susp, susp_p2, del_p, del_cd_p*, del_sched_p, cancel_p2, terms_p4, privacy_p4, act_export_csv)
 * mówią, że pliki CSV z Raportów i z Leków i pomiarów da się pobrać także po zawieszeniu i w oknie przed usunięciem danych.
 * Obie trasy czytają Postgresa (archiwum odczytów, dziennik, leki), nie kontener Nightscouta, więc działają przy zatrzymanej instancji.
 * Ten test przypina to zachowanie: gdyby ktoś dołożył do tras CSV bramkę na status subskrypcji, teksty przestałyby być prawdziwe.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const NOTE = 'notatka-aud184';
const MED = 'Lek-aud184';

async function makeAdmin(hh: Harness) {
  const secret = generateTotpSecret();
  const email = `a-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await hh.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id;
  await hh.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, hh.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await hh.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, hh.clock.now()) } });
  return res.json.session.token as string;
}

/** płatny plan, uruchomiona instancja, w archiwum kilka odczytów, wpis dziennika i lek z przyjęciem (dane wymyślone) */
async function personWithData(hh: Harness): Promise<OrderResult> {
  const o = await placeOrder(hh);
  await payRecurring(hh, o, { providerSubId: `sub_${o.subdomain}` });
  await hh.queue.drain();
  const now = hh.clock.now().getTime();
  for (let i = 0; i < 6; i++) {
    await hh.ctx.db.query('INSERT INTO glucose_readings(instance_id, at, mgdl) VALUES ($1,$2,$3)', [o.instanceId, new Date(now - (i + 1) * 5 * 60_000), 100 + i]);
  }
  const token = await hh.tokenFor(o.accountId);
  const idem = () => ({ 'idempotency-key': randomUUID() });
  const note = await hh.api('POST', '/v1/me/journal', { token, headers: idem(), body: { kind: 'note', at: new Date(now - 60_000).toISOString(), note: NOTE } });
  expect(note.status, JSON.stringify(note.json)).toBe(201);
  const med = await hh.api('POST', '/v1/me/meds/medications', { token, headers: idem(), body: { name: MED, kind: 'oral', unit: 'tab', defaultDose: 1 } });
  expect(med.status, JSON.stringify(med.json)).toBe(201);
  const intake = await hh.api('POST', '/v1/me/meds/intakes', { token, headers: idem(), body: { medicationId: med.json.id } });
  expect(intake.status, JSON.stringify(intake.json)).toBe(201);
  return o;
}

/** CSV tak, jak woła je panel: z `subscriptionId` osoby i oknem 90 dni */
async function csv(hh: Harness, o: OrderResult, kind: 'reports' | 'meds') {
  const url = kind === 'reports' ? `/v1/me/reports/export.csv?days=90&subscriptionId=${o.subscriptionId}` : `/v1/me/meds/export.csv?days=90&subscriptionId=${o.subscriptionId}`;
  return hh.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${await hh.tokenFor(o.accountId)}` } });
}

async function expectBothCsv(hh: Harness, o: OrderResult, phase: string) {
  const r = await csv(hh, o, 'reports');
  expect(r.statusCode, `${phase}: raport ${r.body.slice(0, 160)}`).toBe(200);
  expect(r.headers['content-type']).toMatch(/^text\/csv/);
  expect(r.body, `${phase}: odczyty z archiwum`).toContain(',glucose,');
  expect(r.body, `${phase}: wpis dziennika`).toContain(NOTE);
  const m = await csv(hh, o, 'meds');
  expect(m.statusCode, `${phase}: leki ${m.body.slice(0, 160)}`).toBe(200);
  expect(m.headers['content-type']).toMatch(/^text\/csv/);
  expect(m.body, `${phase}: przyjęcie leku`).toContain(MED);
}

describe('AUD-184: pliki CSV z panelu po zawieszeniu i przed usunięciem danych', () => {
  it('Raporty i Leki i pomiary: 200 z danymi przy zatrzymanej instancji (zawieszenie przez admina i okno przed usunięciem), uprawnienia ekranów zostają', async () => {
    h = await createHarness({ env: { RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } });
    const o = await personWithData(h);
    await expectBothCsv(h, o, 'aktywne konto');

    // zawieszenie (admin): kontener stoi, status suspended
    const admin = await makeAdmin(h);
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: admin, body: { reason: 'test: zawieszenie przed eksportem CSV' } })).status).toBe(200); // od PR-21 powód jest wymagany
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
    const sub = await h.api('GET', `/v1/me/subscription?subscriptionId=${o.subscriptionId}`, { token: await h.tokenFor(o.accountId) });
    expect(sub.status).toBe(200);
    expect((sub.json.entitlements as { key: string }[]).map((e) => e.key)).toEqual(expect.arrayContaining(['screen_reports', 'screen_meds']));
    await expectBothCsv(h, o, 'zawieszone');

    // koniec okresu przechowywania: ostrzeżenie i scheduled_deletion (powód retention), dane jeszcze są
    const s = await subRow(h, o.subscriptionId);
    h.clock.set(new Date((s.warn_deletion_at as Date).getTime() + 60_000));
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    const w = await subRow(h, o.subscriptionId);
    expect(w).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'retention' });
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
    await expectBothCsv(h, o, 'okno przed usunięciem (retencja)');
  });

  it('po żądaniu usunięcia konta (RODO) osoby nie ma już na liście panelu, więc CSV trzeba pobrać PRZED usunięciem (del_p), a pełną kopię zamówić przed nim', async () => {
    h = await createHarness();
    const o = await personWithData(h);
    const before = await h.api('GET', '/v1/me/instances', { token: await h.tokenFor(o.accountId) });
    expect(before.json.items).toHaveLength(1);
    const old = await h.tokenFor(o.accountId);
    const del = await h.api('DELETE', '/v1/me', { token: old, body: { confirm: 'DELETE' } });
    expect(del.status).toBe(202);
    const s = await subRow(h, o.subscriptionId);
    expect(s).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'gdpr' });
    // sesje unieważnione; po ponownym logowaniu osoba nie jest już na liście (liveSubscriptionSql), więc Raporty i Leki nie mają kogo pokazać
    expect((await h.api('GET', '/v1/me/instances', { token: old })).status).toBe(401);
    const after = await h.api('GET', '/v1/me/instances', { token: await h.tokenFor(o.accountId) });
    expect(after.status).toBe(200);
    expect(after.json.items).toEqual([]);
  });
});
