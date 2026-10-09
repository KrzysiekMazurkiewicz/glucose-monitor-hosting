import { describe, expect, it } from 'vitest';
import type { AdminGrantRequest } from '@/api/types';
import { MockApi } from './mockApi';
import { emptyDb, seedAdmin } from './seed';

/* the demo backend keeps the contract of POST/GET /v1/admin/grants (AUD-017, AUD-024, AUD-182) */

function api() {
  const mock = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
  seedAdmin(mock.getDb());
  return mock;
}
const req = (subscriptionId: string, months: AdminGrantRequest['months'] = 3): AdminGrantRequest => ({ subscriptionId, plan: 'plus', instanceIds: null, months, reason: 'tester', notify: false });
const DAY = 86_400_000;

describe('mock admin grants', () => {
  it('the list leaves out a grant that has ended', async () => {
    const mock = api();
    const first = (await mock.listAdminGrants())[0]!;
    const stored = mock.getDb().adminConsole!.grants.find((g) => g.id === first.id)!;
    stored.until = new Date(Date.now() - 60_000).toISOString();
    expect((await mock.listAdminGrants()).map((g) => g.id)).not.toContain(first.id);
    stored.until = null;
    expect((await mock.listAdminGrants()).map((g) => g.id)).toContain(first.id);
  });

  it('a client who pays by card → 409 grant_recurring_not_supported, an unpaid order → 409 grant_not_allowed; nothing is saved', async () => {
    const mock = api();
    const rows = mock.getDb().adminCustomers;
    const before = (await mock.listAdminGrants()).length;
    const card = rows.find((c) => c.billingMode === 'recurring' && c.accountStatus === 'active')!;
    await expect(mock.createAdminGrant(req(card.id))).rejects.toMatchObject({ problem: { status: 409, code: 'grant_recurring_not_supported' } });
    const order = rows.find((c) => c.billingMode === 'manual_renewal' && c.accountStatus === 'active')!;
    order.accountStatus = 'pending';
    await expect(mock.createAdminGrant(req(order.id))).rejects.toMatchObject({ problem: { status: 409, code: 'grant_not_allowed' } });
    expect(await mock.listAdminGrants()).toHaveLength(before);
    expect(card.accountStatus).toBe('active');
    expect(order.accountStatus).toBe('pending');
  });

  it('a grant brings an unpaid or suspended client who pays by hand back to active', async () => {
    const mock = api();
    const rows = mock.getDb().adminCustomers;
    const unpaid = rows.find((c) => c.billingMode === 'manual_renewal' && c.accountStatus === 'past_due')!;
    await mock.createAdminGrant(req(unpaid.id, null));
    expect(unpaid.accountStatus).toBe('active');
    const held = rows.find((c) => c.billingMode === 'manual_renewal' && c.accountStatus === 'suspended' && c.suspendedByAdmin)!;
    await mock.createAdminGrant(req(held.id));
    expect(held).toMatchObject({ accountStatus: 'active', suspendedByAdmin: false, instanceState: 'online' });
  });

  it('extending works like granting: 409 for a client who pays by card, a grant that has ended counts from now', async () => {
    const mock = api();
    const rows = mock.getDb().adminCustomers;
    const cardGrant = (await mock.listAdminGrants()).find((g) => rows.find((c) => c.id === g.subscriptionId)?.billingMode === 'recurring' && g.until)!;
    const until = cardGrant.until;
    await expect(mock.extendAdminGrant(cardGrant.id, 3)).rejects.toMatchObject({ problem: { status: 409, code: 'grant_recurring_not_supported' } });
    expect(mock.getDb().adminConsole!.grants.find((g) => g.id === cardGrant.id)!.until).toBe(until);

    const byHand = rows.find((c) => c.billingMode === 'manual_renewal' && c.accountStatus === 'active')!;
    const g = await mock.createAdminGrant(req(byHand.id, 1));
    mock.getDb().adminConsole!.grants.find((x) => x.id === g.id)!.until = new Date(Date.now() - 2 * DAY).toISOString();
    byHand.accountStatus = 'past_due';
    const ext = await mock.extendAdminGrant(g.id, 3);
    expect(Date.parse(ext.until!)).toBeGreaterThan(Date.now() + 89 * DAY);
    expect(byHand.accountStatus).toBe('active');
  });
});
