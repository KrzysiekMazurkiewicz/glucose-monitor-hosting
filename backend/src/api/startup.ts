import type { Ctx } from '../ctx.js';
import { migrate } from '../db.js';
import { ensureLocalServer } from '../services/server-registry.js';

/**
 * Database steps of the API start. A checkout places the new person on this process's host (HOST_ID), so the host has to be in the server
 * registry whatever AUTO_MIGRATE says.
 * - AUTO_MIGRATE unset (the default, and what the deploy files use): migrate, then register the host; either failing stops the start, as before.
 * - AUTO_MIGRATE=false: the schema is someone else's job (the orchestrator migrates at its own start, or `npm run migrate`), so the API may start
 *   before the registry exists or while the database is away. It still registers the host, but a failure is logged and the API serves on, as it
 *   did when it did not touch the database at start: orders get 409 `region_not_open` until the host is registered (the orchestrator registers
 *   the HOST_ID it shares with the API at its own start).
 */
export async function prepareDatabase(ctx: Pick<Ctx, 'db' | 'config' | 'clock' | 'log'>, autoMigrate: boolean): Promise<void> {
  if (autoMigrate) {
    await migrate(ctx.db);
    await ensureLocalServer(ctx);
    return;
  }
  try {
    await ensureLocalServer(ctx);
  } catch (e) {
    ctx.log.error({ err: (e as Error).message, hostId: ctx.config.hostId }, 'AUTO_MIGRATE=false: this host could not be registered in the server registry; orders are refused until it is');
  }
}
