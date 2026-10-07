import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertHostIdKnown } from '../../src/orchestrator/host-id-check.js';
import { ensureLocalServer } from '../../src/services/server-registry.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/* AUD-092: orchestrator z nowym HOST_ID nie startuje, gdy instancje innego hosta zostałyby bez sond, alarmów, kopii i routingu. */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/** jedna działająca instancja na hoście `old-host` (bez orchestratora: brak heartbeatu) */
async function instanceOnOldHost(hh: Harness) {
  const u = await hh.signup();
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain: `hi${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await hh.ctx.db.query(`INSERT INTO servers(id, data_region, status) SELECT 'old-host', data_region, 'active' FROM servers WHERE id=$1 ON CONFLICT DO NOTHING`, [hh.config.hostId]);
  await hh.ctx.db.query(`UPDATE instances SET host_id='old-host' WHERE id=$1`, [r.json.instanceId]);
}
const withHost = (hh: Harness, hostId: string, extra: Record<string, unknown> = {}) => {
  const warn = vi.fn();
  return { ctx: { ...hh.ctx, config: { ...hh.ctx.config, hostId, ...extra }, log: { ...hh.ctx.log, warn } }, warn };
};
const heartbeat = (hh: Harness, hostId: string, finishedAt: Date) => hh.ctx.db.query(
  `INSERT INTO orchestrator_heartbeats(host_id, loop, interval_ms, stale_after_ms, started_at, finished_at, duration_ms, failed_tasks, updated_at)
   VALUES ($1,'care',60000,180000,$2,$2,10,'{}',$2) ON CONFLICT (host_id, loop) DO UPDATE SET finished_at=EXCLUDED.finished_at`,
  [hostId, finishedAt],
);

describe('Start orchestratora a zmiana HOST_ID (AUD-092)', () => {
  it('nowy HOST_ID przy instancjach na starym hoście bez heartbeatu → odmowa; z flagą → start (ostrzeżenie)', async () => {
    h = await createHarness();
    await instanceOnOldHost(h);
    const fresh = withHost(h, 'new-host');
    await expect(assertHostIdKnown(fresh.ctx)).rejects.toThrow(/^Refusing to start: HOST_ID=new-host is not an active server in the registry, while 1 instance\(s\) on host\(s\) old-host have no live orchestrator heartbeat\..*ALLOW_HOST_ID_CHANGE=true/);
    // API zarejestrowało już nowy HOST_ID jako pending – to nie wystarcza
    await ensureLocalServer(fresh.ctx);
    expect((await h.ctx.db.query(`SELECT status FROM servers WHERE id='new-host'`)).rows[0].status).toBe('pending');
    await expect(assertHostIdKnown(fresh.ctx)).rejects.toThrow(/HOST_ID=new-host/);
    // świadoma zmiana
    const allowed = withHost(h, 'new-host', { allowHostIdChange: true });
    await expect(assertHostIdKnown(allowed.ctx)).resolves.toBeUndefined();
    expect(allowed.warn).toHaveBeenCalledWith(expect.objectContaining({ check: 'host-id', hostId: 'new-host', otherHosts: ['old-host'], instances: 1 }), expect.stringContaining('ALLOW_HOST_ID_CHANGE=true'));
  });

  it('stary host żyje (świeży heartbeat) albo HOST_ID jest aktywnym serwerem → start bez ostrzeżeń; pusta baza też', async () => {
    h = await createHarness();
    await expect(assertHostIdKnown(withHost(h, 'brand-new-host').ctx)).resolves.toBeUndefined(); // brak instancji
    await instanceOnOldHost(h);
    await heartbeat(h, 'old-host', h.clock.now());
    await expect(assertHostIdKnown(withHost(h, 'second-host').ctx)).resolves.toBeUndefined(); // drugi węzeł obok żywego
    await heartbeat(h, 'old-host', new Date(h.clock.now().getTime() - 10 * 60_000)); // heartbeat starszy niż stale_after_ms (3 min)
    await expect(assertHostIdKnown(withHost(h, 'second-host').ctx)).rejects.toThrow(/HOST_ID=second-host/);
    const own = withHost(h, h.config.hostId);
    await expect(assertHostIdKnown(own.ctx)).resolves.toBeUndefined(); // aktywny serwer w rejestrze
    expect(own.warn).not.toHaveBeenCalled();
  });
});
