/**
 * Country of an account (`accounts.country`, migration 037): who may set it, when, and what it means for ordering.
 * The country is only what the user declares (sign-up, the checkout of an account that has none, `PUT /v1/me/country`) or what support enters
 * (`PUT /v1/admin/clients/{subscriptionId}/country`). It never moves a person that exists: what follows from the country (the region today)
 * is copied onto the person when the person is created, so a new country applies only to the people created after it.
 */
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable, type Tx } from '../db.js';
import { normalizeCountry } from '../domain/country.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { homeRegionOf } from './regions.js';

/**
 * 409 `region_not_open` when the home region of the country does not take people yet (US and CA start as `preparing`): nothing is created.
 * No country, or a country the registry does not list, is the default region, which is open. The problem names the country and the region;
 * the client answers with the waiting-list form (`POST /v1/waitlist` takes the country).
 */
export async function assertCountryOpen(q: Queryable, country: string | null | undefined): Promise<void> {
  if (!country) return;
  const home = await homeRegionOf(q, country);
  if (!home.open) throw regionNotOpen(country, home.region);
}

/** 409 `region_not_open` naming the region and, when there is one, the country (an account without a country has none to name). */
export function regionNotOpen(country: string | null, region: string): ProblemError {
  return new ProblemError(409, 'region_not_open', 'GlucareHub does not serve this country yet: join the waiting list', { ...(country ? { country } : {}), region });
}

/**
 * Data region of a person created now, checked against the host that will run it. The region is the home region of the order's country
 * (`countryForCheckout`): where health data lives follows what the user declared, so it is written on the instance explicitly and never left
 * to the column DEFAULT. The person runs on this process's own host (HOST_ID), and one host serves one region, so a region that is open but
 * has no server here, or a host missing from the registry, is 409 `region_not_open` with nothing written instead of a foreign-key error (500).
 * FOR KEY SHARE holds the server's region as read until the instance row is in: an edit of that region waits for the order.
 */
export async function regionForNewPerson(ctx: Pick<Ctx, 'config' | 'log'>, tx: Tx, country: string | null): Promise<string> {
  const { region } = await homeRegionOf(tx, country);
  const host = (await tx.query('SELECT data_region FROM servers WHERE id=$1 FOR KEY SHARE', [ctx.config.hostId])).rows[0] as { data_region: string } | undefined;
  if (host?.data_region !== region) {
    ctx.log.warn({ hostId: ctx.config.hostId, hostRegion: host?.data_region ?? null, region }, 'order refused: this host is not a server of the region the person belongs to');
    throw regionNotOpen(country, region);
  }
  return region;
}

/** A person exists from the moment of the order: any subscription that is not deleted or failed (an unpaid checkout counts, for at most CHECKOUT_TTL_HOURS). */
async function hasPerson(q: Queryable, accountId: string): Promise<boolean> {
  return ((await q.query(`SELECT 1 FROM subscriptions WHERE account_id=$1 AND status NOT IN ('deleted','failed') LIMIT 1`, [accountId])).rowCount ?? 0) > 0;
}

/**
 * The country an order runs with, decided once per checkout. `checkout()` calls it right after it locked the account row.
 * The account's own country wins. The country in the order body is a declaration for an account that has none yet (created before migration 037,
 * or signed up without one): it is stored, with an audit entry. A country whose region is not open refuses the order before anything is written.
 * Returns the effective country, null when the account has none and the body gave none (the default region, as before).
 */
export async function countryForCheckout(ctx: Pick<Ctx, 'clock'>, tx: Tx, accountId: string, bodyCountry: string | undefined): Promise<string | null> {
  const stored = ((await tx.query('SELECT country FROM accounts WHERE id=$1', [accountId])).rows[0]?.country as string | null | undefined) ?? null;
  const country = stored ?? normalizeCountry(bodyCountry);
  await assertCountryOpen(tx, country);
  if (stored === null && country !== null) {
    await tx.query('UPDATE accounts SET country=$2 WHERE id=$1', [accountId, country]);
    await audit(tx, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'account.country_changed', entityType: 'account', entityId: accountId, meta: { from: null, to: country, via: 'checkout' } });
  }
  return country;
}

/**
 * `PUT /v1/me/country`. Allowed while the account has no country (also with people already: accounts from before the field) or has no person yet
 * (fixing a typo made at sign-up); after that 409 `country_locked`, and support changes it. The same value again is not a change. A country whose
 * region is not open is refused like at sign-up, so an owner cannot lock their own account out of ordering with a country they cannot change back.
 */
export async function setOwnCountry(ctx: Ctx, accountId: string, country: string): Promise<{ country: string }> {
  return withTx(ctx.db, async (tx) => {
    const from = ((await tx.query('SELECT country FROM accounts WHERE id=$1 FOR UPDATE', [accountId])).rows[0]?.country as string | null | undefined) ?? null;
    if (from === country) return { country };
    if (from !== null && (await hasPerson(tx, accountId))) {
      throw new ProblemError(409, 'country_locked', 'The country can no longer be changed here: contact support');
    }
    await assertCountryOpen(tx, country);
    await tx.query('UPDATE accounts SET country=$2 WHERE id=$1', [accountId, country]);
    await audit(tx, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'account.country_changed', entityType: 'account', entityId: accountId, meta: { from, to: country } });
    return { country };
  });
}

/**
 * `PUT /v1/admin/clients/{subscriptionId}/country`: support sets the country of the account that owns the subscription, at any time and to any
 * country (the locks and the closed regions above are for the owner). People that exist stay where they are. Audited like the owner's change.
 */
export async function adminSetCountry(ctx: Ctx, adminId: string, subscriptionId: string, country: string): Promise<{ country: string }> {
  return withTx(ctx.db, async (tx) => {
    const sub = (await tx.query(`SELECT account_id FROM subscriptions WHERE id=$1 AND status <> 'deleted'`, [subscriptionId])).rows[0] as { account_id: string } | undefined;
    if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
    const from = ((await tx.query('SELECT country FROM accounts WHERE id=$1 FOR UPDATE', [sub.account_id])).rows[0]?.country as string | null | undefined) ?? null;
    if (from === country) return { country };
    await tx.query('UPDATE accounts SET country=$2 WHERE id=$1', [sub.account_id, country]);
    await audit(tx, ctx.clock.now(), { actorType: 'admin', actorId: adminId, action: 'account.country_changed', entityType: 'account', entityId: sub.account_id, meta: { from, to: country } });
    return { country };
  });
}
