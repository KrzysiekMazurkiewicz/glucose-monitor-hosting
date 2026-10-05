import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';
import { syncGrantFeatures } from '../../src/services/plans.js';

/* P2.1: `access` – jedno źródło prawdy o stanie planu osoby w GET /v1/me i /v1/me/subscription */

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const view = async (token: string) => (await h.api('GET', '/v1/me/subscription', { token })).json;

describe('access', () => {
  it('okres próbny: source trial, until = koniec próby, ekrany planu enabled z powodem plan, reszta not_included', async () => {
    const o = await placeOrder(h, { planId: 'trial-14d' });
    const s = await view(o.token);
    expect(s.access).toMatchObject({ source: 'trial', tier: 'trial', until: s.currentPeriodEnd });
    const keys = s.access.features.map((f: { key: string }) => f.key);
    expect(keys).toEqual([...keys].sort());
    expect(keys).toEqual(expect.arrayContaining(['screen_today', 'screen_alerts', 'aaps_build', 'backups']));
    const today = s.access.features.find((f: { key: string }) => f.key === 'screen_today');
    expect(today).toEqual({ key: 'screen_today', enabled: true, reason: 'plan' });
    for (const f of s.access.features) expect(f.enabled ? ['plan', 'grant', 'retained'] : ['not_included']).toContain(f.reason);
    // to samo pole w GET /v1/me (subscription i instances[])
    const me = (await h.api('GET', '/v1/me', { token: o.token })).json;
    expect(me.subscription.access).toEqual(s.access);
    expect(me.instances[0].subscription.access).toEqual(s.access);
  });

  it('opłacony plan: source paid, tier standard, until = koniec okresu', async () => {
    const o = await placeOrder(h);
    expect((await view(o.token)).access.source).toBe('none'); // pending_payment: nic jeszcze nie ma
    await payRecurring(h, o);
    await h.queue.drain();
    const s = await view(o.token);
    expect(s.access).toMatchObject({ source: 'paid', tier: 'standard', until: s.currentPeriodEnd });
    expect(s.access.features.find((f: { key: string }) => f.key === 'screen_today')).toMatchObject({ enabled: true, reason: 'plan' });
  });

  it('grant wygrywa z próbą: source grant, tier z grantu, until grantu (null = bezterminowo), funkcje z grantu z powodem grant', async () => {
    const o = await placeOrder(h, { planId: 'trial-14d' });
    const admin = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role) VALUES ('granter@example.test', 'x', 'admin') RETURNING id`)).rows[0].id as string;
    await h.ctx.db.query(
      `INSERT INTO admin_grants(subscription_id, plan, instance_ids, reason, note, notify, granted_by, granted_at, until) VALUES ($1,'plus',NULL,'family',NULL,false,$2,$3,NULL)`,
      [o.subscriptionId, admin, h.clock.now()],
    );
    await syncGrantFeatures(h.ctx.db, o.subscriptionId, 'plus', h.clock.now());
    const s = await view(o.token);
    expect(s.access).toMatchObject({ source: 'grant', tier: 'plus', until: null });
    expect(s.grant).toMatchObject({ plan: 'plus', until: null });
    expect(s.access.features.some((f: { reason: string }) => f.reason === 'grant')).toBe(true);
    // ekran, który próba już dawała, zostaje z powodem plan (grant tylko dokłada brakujące)
    expect(s.access.features.find((f: { key: string }) => f.key === 'screen_today')).toMatchObject({ enabled: true, reason: 'plan' });
  });
});
