import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertScreenEntitled } from '../../src/services/plans.js';
import { ProblemError } from '../../src/services/errors.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { if (h) await h.close(); });

async function newSub(): Promise<string> {
  const acc = (await h.ctx.db.query(`INSERT INTO accounts(email) VALUES ($1) RETURNING id`, [`screen-${Date.now()}-${Math.random().toString(16).slice(2, 8)}@example.test`])).rows[0].id as string;
  const plan = (await h.ctx.db.query(`SELECT id FROM plans WHERE active ORDER BY sort_order LIMIT 1`)).rows[0].id as string;
  return (await h.ctx.db.query(
    `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,$2,'active','manual_renewal') RETURNING id`,
    [acc, plan],
  )).rows[0].id as string;
}
const grant = (subId: string, key: string, validUntil: Date | null, source = 'plan') =>
  h.ctx.db.query(
    `INSERT INTO subscription_entitlements (subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,$2,$3,$4,now())`,
    [subId, key, source, validUntil],
  );

describe('assertScreenEntitled: ekran menu konta jako funkcja subskrypcji', () => {
  it('bez funkcji screen_<klucz> rzuca 403 screen_not_entitled z polem feature', async () => {
    const sub = await newSub();
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1`, [sub]);
    const err = await assertScreenEntitled(h.ctx.db, sub, 'ice', new Date()).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ProblemError);
    expect((err as ProblemError).status).toBe(403);
    expect((err as ProblemError).code).toBe('screen_not_entitled');
    expect((err as ProblemError).extra).toMatchObject({ feature: 'screen_ice' });
  });

  it('z funkcją (plan, grant albo zachowana) przechodzi, a inny ekran nadal jest zamknięty', async () => {
    const sub = await newSub();
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1`, [sub]);
    await grant(sub, 'screen_meds', null, 'retained');
    await expect(assertScreenEntitled(h.ctx.db, sub, 'meds', new Date())).resolves.toBeUndefined();
    await expect(assertScreenEntitled(h.ctx.db, sub, 'modes', new Date())).rejects.toMatchObject({ code: 'screen_not_entitled' });
  });

  it('wygasła funkcja (valid_until w przeszłości) nie daje dostępu, a przyszła tak', async () => {
    const sub = await newSub();
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1`, [sub]);
    const now = new Date();
    await grant(sub, 'screen_modes', new Date(now.getTime() - 60_000));
    await expect(assertScreenEntitled(h.ctx.db, sub, 'modes', now)).rejects.toMatchObject({ code: 'screen_not_entitled' });
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1`, [sub]);
    await grant(sub, 'screen_modes', new Date(now.getTime() + 3_600_000));
    await expect(assertScreenEntitled(h.ctx.db, sub, 'modes', now)).resolves.toBeUndefined();
  });
});
