import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { deleteAccounts } from '../../src/services/admin-account-deletion.js';
import { checkoutPerson, createHarness, subRow, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness, token: string, subdomain: string) {
  // kolejna osoba tego samego konta: okres próbny jest jeden na konto (AUD-058), więc płatny Standard opłacony od razu (201)
  const r = await checkoutPerson(hh, token, { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card' }, `del-${subdomain}-0001`);
  expect([202, 201]).toContain(r.status);
  await hh.queue.drain();
  return r.json as { subscriptionId: string; instanceId: string };
}

const pendingMails = async (hh: Harness, email: string) =>
  (await hh.ctx.db.query(`SELECT template FROM email_outbox WHERE lower(to_email)=lower($1) AND status='pending' ORDER BY id`, [email])).rows.map((r) => r.template as string);

describe('owner deletes customer accounts (delete-accounts script)', () => {
  it('preview changes nothing and refuses admin, unknown and already deleted accounts', async () => {
    h = await createHarness();
    const u = await h.signup('preview@example.com');
    const t = await trial(h, u.token, 'del-preview');
    await h.ctx.db.query(`INSERT INTO accounts(email, role, consents) VALUES ('boss@example.com','admin','{}')`);
    await h.ctx.db.query(`INSERT INTO accounts(email, role, consents, deleted_at) VALUES ('gone@example.com','customer','{}',now())`);

    const rep = await deleteAccounts(h.ctx, ['Preview@Example.com', 'boss@example.com', 'nobody@example.com', 'gone@example.com'], { apply: false, now: true, mail: false });
    expect(rep.map((e) => [e.email, e.result, e.reason])).toEqual([
      ['preview@example.com', 'would-delete', undefined],
      ['boss@example.com', 'refused', 'admin'],
      ['nobody@example.com', 'refused', 'not_found'],
      ['gone@example.com', 'refused', 'already_deleted'],
    ]);
    expect(rep[0].subscriptions).toEqual([expect.objectContaining({ id: t.subscriptionId, status: 'active', instances: [{ subdomain: 'del-preview', status: 'running' }] })]);
    expect((await subRow(h, t.subscriptionId)).status).toBe('active');
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(200);

    const applied = await deleteAccounts(h.ctx, ['boss@example.com'], { apply: true, now: true, mail: false });
    expect(applied[0]).toMatchObject({ result: 'refused', reason: 'admin' });
    expect((await h.ctx.db.query(`SELECT deleted_at FROM accounts WHERE email='boss@example.com'`)).rows[0].deleted_at).toBeNull();
  });

  it('--now --apply without mail: suspended and retention-scheduled people are purged at the next tick, accounts anonymised, others untouched', async () => {
    h = await createHarness();
    const a = await h.signup('rodo-a@example.com');
    const a1 = await trial(h, a.token, 'del-a1');
    h.clock.advance(1000);
    const a2 = await trial(h, a.token, 'del-a2');
    const b = await h.signup('rodo-b@example.com');
    const b1 = await trial(h, b.token, 'del-b1');
    const keep = await h.signup('keep@example.com');
    const k1 = await trial(h, keep.token, 'del-keep');
    // jak na stagingu: testm/testm1 zawieszone przez admina, qa-stripe w scheduled_deletion z retencji
    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended', suspended_by_admin=true, suspended_at=$2 WHERE id = ANY($1::uuid[])`, [[a1.subscriptionId, a2.subscriptionId], h.clock.now()]);
    await h.ctx.db.query(
      `UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='retention', suspended_at=$2, deletion_warned_at=$2, delete_after=$3 WHERE id=$1`,
      [b1.subscriptionId, h.clock.now(), new Date(h.clock.now().getTime() + 30 * 86400_000)],
    );

    const rep = await deleteAccounts(h.ctx, ['rodo-a@example.com', 'rodo-b@example.com'], { apply: true, now: true, mail: false });
    expect(rep.map((e) => e.result)).toEqual(['scheduled', 'scheduled']);
    for (const id of [a1.subscriptionId, a2.subscriptionId, b1.subscriptionId]) {
      const s = await subRow(h, id);
      expect(s).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'gdpr' });
      expect(new Date(s.delete_after).getTime()).toBe(h.clock.now().getTime());
    }
    expect(await pendingMails(h, 'rodo-a@example.com')).not.toContain('gdpr_deletion_scheduled');
    expect(await pendingMails(h, 'rodo-b@example.com')).not.toContain('gdpr_deletion_scheduled');
    expect((await h.api('GET', '/v1/me', { token: a.token })).status).toBe(401);
    expect(h.mongo.dropped).toEqual([]); // samo zlecenie niczego nie kasuje

    await h.queue.drain();
    const tick = await runSchedulerTick(h.ctx);
    expect(tick.purged).toBe(3);
    for (const id of [a1.subscriptionId, a2.subscriptionId, b1.subscriptionId]) expect((await subRow(h, id)).status).toBe('deleted');
    expect([...h.mongo.dropped].sort()).toEqual(['ns_del_a1', 'ns_del_a2', 'ns_del_b1'].sort());
    for (const c of ['ns-del-a1', 'ns-del-a2', 'ns-del-b1']) expect(h.runtime.removed).toContain(c);
    for (const acc of [a.accountId, b.accountId]) {
      const row = (await h.ctx.db.query('SELECT email, deleted_at FROM accounts WHERE id=$1', [acc])).rows[0];
      expect(row.email).toMatch(/^deleted\+/);
      expect(row.deleted_at).not.toBeNull();
    }
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE to_email LIKE 'rodo-%'`)).rows[0].n).toBe(0);
    // inne konto bez zmian
    expect((await subRow(h, k1.subscriptionId)).status).toBe('active');
    expect(h.runtime.containers.get('ns-del-keep')!.running).toBe(true);
    expect((await h.api('GET', '/v1/me', { token: keep.token })).status).toBe(200);
    const aud = (await h.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='account.deletion_requested_by_owner'`)).rows[0].n;
    expect(aud).toBe(2);
  });

  it('without --now the normal GDPR window applies; --mail keeps the customer mail; an account without subscriptions is erased at once', async () => {
    h = await createHarness();
    const a = await h.signup('window@example.com');
    const t = await trial(h, a.token, 'del-window');
    const lone = await h.signup('lone@example.com');

    const rep = await deleteAccounts(h.ctx, ['window@example.com', 'lone@example.com'], { apply: true, now: false, mail: true });
    expect(rep.map((e) => e.result)).toEqual(['scheduled', 'erased']);
    const s = await subRow(h, t.subscriptionId);
    expect(new Date(s.delete_after).getTime()).toBe(h.clock.now().getTime() + h.config.gdprDeleteDelayHours * 3_600_000);
    expect(await pendingMails(h, 'window@example.com')).toContain('gdpr_deletion_scheduled');
    expect((await h.ctx.db.query('SELECT email FROM accounts WHERE id=$1', [lone.accountId])).rows[0].email).toMatch(/^deleted\+/);

    await h.queue.drain();
    expect((await runSchedulerTick(h.ctx)).purged).toBe(0);
    expect((await subRow(h, t.subscriptionId)).status).toBe('scheduled_deletion');
  });
});

async function makeAdmin(hh: Harness, panelRole: 'owner' | 'support' | 'finance' | null = null) {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await hh.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled, panel_role) VALUES ($1,$2,'admin',true,$3) RETURNING id`, [email, await hashPassword('admin-password-123'), panelRole])).rows[0].id as string;
  await hh.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, hh.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await hh.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, hh.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string };
}

describe('admin panel: POST /v1/admin/clients/{subscriptionId}/delete-account', () => {
  const del = (hh: Harness, token: string, sub: string, confirmEmail: unknown) =>
    hh.api('POST', `/v1/admin/clients/${sub}/delete-account`, { token, body: { confirmEmail } });

  it('only the owner of the panel with the e-mail typed in; the whole account goes at the next tick, no mail to the customer', async () => {
    h = await createHarness();
    const u = await h.signup('panel-del@example.com');
    const t1 = await trial(h, u.token, 'del-panel1');
    h.clock.advance(1000);
    const t2 = await trial(h, u.token, 'del-panel2');
    const keep = await h.signup('panel-keep@example.com');
    const k = await trial(h, keep.token, 'del-panelkeep');
    const owner = await makeAdmin(h);
    const support = await makeAdmin(h, 'support');
    const finance = await makeAdmin(h, 'finance');

    expect((await del(h, u.token, t1.subscriptionId, 'panel-del@example.com')).status).toBe(403); // klient
    for (const staff of [support, finance]) {
      const r = await del(h, staff.token, t1.subscriptionId, 'panel-del@example.com');
      expect(r.status).toBe(403);
      expect(r.json.code).toBe('forbidden');
    }
    const wrong = await del(h, owner.token, t1.subscriptionId, 'panel-keep@example.com');
    expect(wrong.status).toBe(422);
    expect(wrong.json.code).toBe('confirm_mismatch');
    expect((await del(h, owner.token, randomUUID(), 'panel-del@example.com')).status).toBe(404);
    expect((await del(h, owner.token, t1.subscriptionId, '')).status).toBe(422);
    expect((await subRow(h, t1.subscriptionId)).status).toBe('active'); // nic się nie zmieniło

    const ok = await del(h, owner.token, t2.subscriptionId, ' Panel-Del@Example.com ');
    expect(ok.status).toBe(202);
    expect(ok.json).toMatchObject({ result: 'scheduled', people: 2 });
    expect(new Date(ok.json.deleteAfter).getTime()).toBe(h.clock.now().getTime());
    expect(await pendingMails(h, 'panel-del@example.com')).not.toContain('gdpr_deletion_scheduled');
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(401);
    const aud = (await h.ctx.db.query(`SELECT actor_id FROM audit_log WHERE action='account.deletion_requested_by_owner'`)).rows;
    expect(aud).toEqual([{ actor_id: owner.id }]);

    await h.queue.drain();
    expect((await runSchedulerTick(h.ctx)).purged).toBe(2);
    for (const id of [t1.subscriptionId, t2.subscriptionId]) expect((await subRow(h, id)).status).toBe('deleted');
    expect([...h.mongo.dropped].sort()).toEqual(['ns_del_panel1', 'ns_del_panel2']);
    expect((await h.ctx.db.query('SELECT email FROM accounts WHERE id=$1', [u.accountId])).rows[0].email).toMatch(/^deleted\+/);
    expect((await subRow(h, k.subscriptionId)).status).toBe('active');

    // drugi raz: konto już usunięte
    const again = await del(h, owner.token, t1.subscriptionId, 'panel-del@example.com');
    expect(again.status).toBe(422); // e-mail konta jest już zanonimizowany
    const gone = await del(h, owner.token, t1.subscriptionId, `deleted+${u.accountId}@invalid.local`);
    expect(gone.status).toBe(409);
    expect(gone.json).toMatchObject({ code: 'account_not_deletable', reason: 'already_deleted' });
  });
});
