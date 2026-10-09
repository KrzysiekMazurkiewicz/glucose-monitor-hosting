import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { adminCreateGrant } from '../../src/services/admin-console.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Decyzja właściciela z 9.10.2026 (R2B-1, B): konto z aktywnym grantem (wiersz `admin_grants` bez `until` albo z `until` w przyszłości) na żywej
 * subskrypcji zakłada kolejny okres próbny dla kolejnej osoby, np. drugiego dziecka. Zwykłe konta dalej mają jeden okres próbny (AUD-058),
 * a tryb FREE_PLAN_ONLY_TEST_MODE dalej nie ma limitu (renewal-after-end.test.ts). Dane wymyślone.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const DAY = 86_400_000;
const orderTrial = async (accountId: string, subdomain: string) => {
  const r = await h.api('POST', '/v1/checkout', {
    token: await h.tokenFor(accountId), headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  await h.queue.drain();
  return r;
};
/** grant z panelu admina (ta sama ścieżka co POST /v1/admin/grants): `months` null = bez daty końca */
async function grant(subscriptionId: string, months: 1 | null) {
  const admin: string = (await h.ctx.db.query(`INSERT INTO accounts(email, role) VALUES ($1, 'admin') RETURNING id`, [`admin-${randomUUID().slice(0, 6)}@example.test`])).rows[0].id;
  return adminCreateGrant(h.ctx, admin, { subscriptionId, plan: 'hosting', instanceIds: null, months, reason: 'family', notify: false });
}
const people = async (accountId: string) =>
  (await h.ctx.db.query(`SELECT status FROM subscriptions WHERE account_id=$1 ORDER BY created_at`, [accountId])).rows.map((r) => r.status);

describe('Okres próbny kolejnej osoby przy aktywnym grancie (decyzja właściciela 9.10.2026)', () => {
  it('grant bez daty końca: konto zakłada okres próbny drugiej osoby; konto obok bez grantu dostaje 409 jak dotąd', async () => {
    const fam = await h.signup();
    const first = await orderTrial(fam.accountId, 'r2b1-pierwsza');
    expect(first.status).toBe(202);
    await grant(first.json.subscriptionId, null);
    const second = await orderTrial(fam.accountId, 'r2b1-druga');
    expect(second.status).toBe(202);
    expect(second.json.payment).toMatchObject({ method: 'none', amountMinor: 0 });
    expect(await people(fam.accountId)).toEqual(['active', 'active']);

    const plain = await h.signup();
    expect((await orderTrial(plain.accountId, 'r2b1-zwykla')).status).toBe(202);
    const again = await orderTrial(plain.accountId, 'r2b1-zwykla-2');
    expect([again.status, again.json.code]).toEqual([409, 'trial_already_used']);
    expect(await people(plain.accountId)).toEqual(['active']);
  });

  it('grant z datą końca: przed nią kolejny okres próbny przechodzi, po wygaśnięciu grantu 409 trial_already_used i nic nie powstaje', async () => {
    const fam = await h.signup();
    const first = await orderTrial(fam.accountId, 'r2b1-data-1');
    await grant(first.json.subscriptionId, 1);
    expect((await orderTrial(fam.accountId, 'r2b1-data-2')).status).toBe(202);
    h.clock.advance(31 * DAY); // grant na miesiąc (30 dni) wygasł
    const late = await orderTrial(fam.accountId, 'r2b1-data-3');
    expect([late.status, late.json.code]).toEqual([409, 'trial_already_used']);
    expect(await people(fam.accountId)).toHaveLength(2);
  });

  it('grant osoby zgłoszonej do usunięcia (RODO) albo już usuniętej się nie liczy: 409 jak bez grantu', async () => {
    const fam = await h.signup();
    const first = await orderTrial(fam.accountId, 'r2b1-usunieta');
    await grant(first.json.subscriptionId, null);
    const rm = await h.api('POST', `/v1/me/instance/remove?subscriptionId=${first.json.subscriptionId}`, {
      token: await h.tokenFor(fam.accountId), headers: { 'idempotency-key': randomUUID() }, body: { confirm: 'DELETE' },
    });
    expect(rm.status).toBe(202);
    const waiting = await orderTrial(fam.accountId, 'r2b1-w-oknie-rodo'); // okno RODO: osoby już nie ma na koncie
    expect([waiting.status, waiting.json.code]).toEqual([409, 'trial_already_used']);
    h.clock.advance((h.config.gdprDeleteDelayHours + 1) * 3_600_000);
    expect(await purgeSubscription(h.ctx, first.json.subscriptionId)).toBe('deleted');
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM admin_grants WHERE subscription_id=$1`, [first.json.subscriptionId])).rows[0].n).toBe(1); // wiersz zostaje
    const r = await orderTrial(fam.accountId, 'r2b1-po-usunieciu');
    expect([r.status, r.json.code]).toEqual([409, 'trial_already_used']);
  });
});
