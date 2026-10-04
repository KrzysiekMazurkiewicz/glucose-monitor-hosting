import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../../src/db.js';
import { SCREEN_FEATURES } from '../../src/seed.js';
import { createHarness, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';
import { makeAdmin } from '../helpers/aaps.js';

/**
 * Zawartość planów ustawiana w panelu admina i ochrona kupionych planów. Ekrany menu konta są funkcjami planu (screen_*, migracja 030):
 * admin zdejmuje ekran planowi, cennik publiczny to pokazuje, a kto już kupił plan, zachowuje ekran do końca umowy.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { if (h) await h.close(); });

const SCREEN_KEYS: string[] = SCREEN_FEATURES.map((f) => f.key);
const MODULES = ['backups', 'export', 'support'];
const STANDARD_ALL = [...MODULES, ...SCREEN_KEYS];

type EntRow = { feature_key: string; source: string; valid_until: Date | null };
const entRows = async (subscriptionId: string) => (await h.ctx.db.query(
  `SELECT feature_key, source, valid_until FROM subscription_entitlements WHERE subscription_id=$1 ORDER BY feature_key`,
  [subscriptionId],
)).rows as EntRow[];
const entRow = async (subscriptionId: string, key: string) => (await entRows(subscriptionId)).find((r) => r.feature_key === key);
const publicKeys = async (planId: string) => {
  const items = (await h.api('GET', '/v1/plans')).json.items as { id: string; features: { key: string }[] }[];
  return (items.find((x) => x.id === planId)?.features ?? []).map((f) => f.key);
};
const meKeys = async (accountId: string) => {
  const me = (await h.api('GET', '/v1/me', { token: await h.tokenFor(accountId) })).json;
  return (me.subscription.entitlements as { key: string }[]).map((e) => e.key);
};
async function paidStandard() {
  const o = await placeOrder(h);
  await payRecurring(h, o, { amount: 349 });
  await h.queue.drain();
  return o;
}
const periodRow = async (subscriptionId: string, key: string) => (await h.ctx.db.query(
  `SELECT e.source, e.valid_until, s.current_period_end FROM subscription_entitlements e JOIN subscriptions s ON s.id=e.subscription_id
    WHERE e.subscription_id=$1 AND e.feature_key=$2`,
  [subscriptionId, key],
)).rows[0] as { source: string; valid_until: Date | null; current_period_end: Date };

describe('ekrany menu jako funkcje planu', () => {
  it('katalog, cennik publiczny i nowa subskrypcja mają wszystkie 15 ekranów, a nikt niczego nie traci', async () => {
    const feats = (await h.ctx.db.query(`SELECT key FROM features WHERE starts_with(key, 'screen_')`)).rows.map((r) => r.key as string).sort();
    expect(feats).toEqual([...SCREEN_KEYS].sort());
    for (const id of ['trial', 'standard', 'plus']) {
      const n = (await h.ctx.db.query(`SELECT count(*)::int AS n FROM plan_features WHERE plan_id=$1 AND starts_with(feature_key, 'screen_')`, [id])).rows[0].n;
      expect(n, id).toBe(15);
    }
    expect(await publicKeys('trial')).toEqual(expect.arrayContaining(SCREEN_KEYS));
    expect(await publicKeys('standard')).toEqual(expect.arrayContaining(STANDARD_ALL));
    const o = await placeOrder(h);
    const rows = await entRows(o.subscriptionId);
    expect(rows.map((r) => r.feature_key)).toEqual(expect.arrayContaining(STANDARD_ALL));
    expect(rows.every((r) => r.source === 'plan' && r.valid_until === null)).toBe(true);
  });

  it('odebranie ekranu planowi: obecny klient zachowuje go do końca subskrypcji, nowy nie dostaje, cennik pokazuje zmianę z panelu', async () => {
    const admin = await makeAdmin(h);
    const live = await paidStandard();
    const without = STANDARD_ALL.filter((k) => k !== 'screen_reports');
    const preview = await h.api('POST', '/v1/admin/plans/standard/features/preview', { token: admin.token, body: { features: without, featureRemoval: 'retain' } });
    expect(preview.status).toBe(200);
    expect(preview.json.affectedCustomers).toBe(1);
    const put = await h.api('PUT', '/v1/admin/plans/standard', { token: admin.token, body: { features: without, featureRemoval: 'retain' } });
    expect(put.status).toBe(200);

    // cennik publiczny czyta z katalogu: Standard nie ma już ekranu, Trial nadal ma
    expect(await publicKeys('standard')).not.toContain('screen_reports');
    expect(await publicKeys('trial')).toContain('screen_reports');

    // kto kupił, zachowuje ekran (retained, bez terminu), a reszta planu jest bez zmian
    const mine = await entRows(live.subscriptionId);
    expect(mine.find((r) => r.feature_key === 'screen_reports')).toMatchObject({ source: 'retained', valid_until: null });
    expect(mine.filter((r) => r.source === 'plan').map((r) => r.feature_key).sort()).toEqual([...without].sort());
    expect(await meKeys(live.accountId)).toContain('screen_reports');

    // nowy klient już go nie dostaje
    const fresh = await placeOrder(h);
    expect((await entRows(fresh.subscriptionId)).map((r) => r.feature_key)).not.toContain('screen_reports');

    // przywrócenie ekranu w panelu zamienia zachowany z powrotem w zwykły element planu
    expect((await h.api('PUT', '/v1/admin/plans/standard', { token: admin.token, body: { features: STANDARD_ALL } })).status).toBe(200);
    expect(await entRow(live.subscriptionId, 'screen_reports')).toMatchObject({ source: 'plan', valid_until: null });
  });

  it('end_of_period: ekran działa do końca opłaconego okresu, potem znika; nowy klient go nie dostaje', async () => {
    const admin = await makeAdmin(h);
    const live = await paidStandard();
    const without = STANDARD_ALL.filter((k) => k !== 'screen_meals');
    expect((await h.api('PUT', '/v1/admin/plans/standard', { token: admin.token, body: { features: without, featureRemoval: 'end_of_period' } })).status).toBe(200);
    const row = await periodRow(live.subscriptionId, 'screen_meals');
    expect(row.source).toBe('plan');
    expect(new Date(row.valid_until!).toISOString()).toBe(new Date(row.current_period_end).toISOString());
    expect(await meKeys(live.accountId)).toContain('screen_meals');
    const fresh = await placeOrder(h);
    expect((await entRows(fresh.subscriptionId)).map((r) => r.feature_key)).not.toContain('screen_meals');
    h.clock.advanceDays(40);
    expect(await meKeys(live.accountId)).not.toContain('screen_meals');
  });

  it('anulowanie odnowienia nie zabiera zachowanej funkcji przed końcem okresu, wznowienie ją przywraca, po końcu okresu znika', async () => {
    const admin = await makeAdmin(h);
    const live = await paidStandard();
    const without = STANDARD_ALL.filter((k) => k !== 'screen_share');
    expect((await h.api('PUT', '/v1/admin/plans/standard', { token: admin.token, body: { features: without, featureRemoval: 'retain' } })).status).toBe(200);
    const token = await h.tokenFor(live.accountId);

    expect((await h.api('POST', '/v1/me/cancel', { token })).status).toBe(200);
    const held = await periodRow(live.subscriptionId, 'screen_share');
    expect(held.source).toBe('retained');
    expect(new Date(held.valid_until!).toISOString()).toBe(new Date(held.current_period_end).toISOString());
    expect(await meKeys(live.accountId)).toContain('screen_share');

    expect((await h.api('POST', '/v1/me/resume', { token })).status).toBe(200);
    expect(await entRow(live.subscriptionId, 'screen_share')).toMatchObject({ source: 'retained', valid_until: null });

    expect((await h.api('POST', '/v1/me/cancel', { token })).status).toBe(200);
    h.clock.advanceDays(40);
    expect(await meKeys(live.accountId)).not.toContain('screen_share');
  });
});

describe('migracja 030 na istniejących danych', () => {
  it('istniejące subskrypcje dostają wszystkie ekrany jako plan, a drugie uruchomienie nie przywraca tego, co panel usunął', async () => {
    const admin = await makeAdmin(h);
    const live = await paidStandard();
    const sql = readFileSync(join(MIGRATIONS_DIR, '030_screen_features.sql'), 'utf8');

    // stan sprzed 030: brak funkcji ekranów w katalogu, planach i uprawnieniach; snapshot z samymi modułami
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE starts_with(feature_key, 'screen_')`);
    await h.ctx.db.query(`DELETE FROM plan_features WHERE starts_with(feature_key, 'screen_')`);
    await h.ctx.db.query(`UPDATE subscriptions SET locked_feature_keys = ARRAY['backups','export','support'] WHERE id=$1`, [live.subscriptionId]);
    await h.ctx.db.query(`DELETE FROM features WHERE starts_with(key, 'screen_')`);

    await h.ctx.db.query(sql);
    const feats = (await h.ctx.db.query(`SELECT key FROM features WHERE starts_with(key, 'screen_')`)).rows.map((r) => r.key as string).sort();
    expect(feats).toEqual([...SCREEN_KEYS].sort());
    for (const id of ['trial', 'standard', 'plus']) {
      expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM plan_features WHERE plan_id=$1 AND starts_with(feature_key, 'screen_')`, [id])).rows[0].n, id).toBe(15);
    }
    const rows = await entRows(live.subscriptionId);
    expect(rows.filter((r) => r.feature_key.startsWith('screen_'))).toHaveLength(15);
    expect(rows.every((r) => r.source === 'plan' && r.valid_until === null)).toBe(true);
    const snap = (await h.ctx.db.query(`SELECT locked_feature_keys FROM subscriptions WHERE id=$1`, [live.subscriptionId])).rows[0].locked_feature_keys as string[];
    expect([...snap].sort()).toEqual([...STANDARD_ALL].sort());

    // admin zdejmuje ekran, a ponowne wykonanie SQL migracji (drugie uruchomienie) niczego nie cofa
    const without = STANDARD_ALL.filter((k) => k !== 'screen_reports');
    expect((await h.api('PUT', '/v1/admin/plans/standard', { token: admin.token, body: { features: without, featureRemoval: 'retain' } })).status).toBe(200);
    await h.ctx.db.query(sql);
    expect(await publicKeys('standard')).not.toContain('screen_reports');
    expect(await entRow(live.subscriptionId, 'screen_reports')).toMatchObject({ source: 'retained' });
  });
});
