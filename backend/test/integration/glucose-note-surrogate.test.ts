import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlerts } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `ns${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, instanceId: r.json.instanceId as string, subdomain };
}

describe('a note with an emoji cut at 120 units does not stop the glucose snapshot (and the alarms behind it)', () => {
  it('the snapshot is written, the low reading is there and urgent_low is evaluated', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const now = h.clock.now().getTime();
    // a parent's note from the phone: 119 characters, then an emoji that straddles the old cut (slice(0, 120) left half of it)
    h.nightscout.written.set(a.subdomain, [{ _id: 'note1', eventType: 'Note', notes: `${'x'.repeat(119)}🍕 pizza`, created_at: new Date(now - 10 * 60_000).toISOString() }]);
    h.nightscout.curves.set(a.subdomain, () => 50);
    h.clock.advance(5 * 60_000);

    const r = await pollGlucose(h.ctx);
    expect(r).toEqual({ polled: 1, failed: 0 });
    const snap = (await h.ctx.db.query('SELECT data, error FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(snap.error).toBeNull();
    expect(snap.data.readings.at(-1)[1]).toBe(50);
    expect(snap.data.treatments.filter((t: { kind: string }) => t.kind === 'note')).toEqual([expect.objectContaining({ kind: 'note', text: 'x'.repeat(119) })]);

    await evaluateAlerts(h.ctx);
    const rules = (await h.ctx.db.query('SELECT rule FROM alert_log WHERE instance_id=$1', [a.instanceId])).rows.map((x: { rule: string }) => x.rule);
    expect(rules).toContain('urgent_low');
    expect(rules).not.toContain('no_data');
  });

  it('a note with U+0000 (refused by Postgres in text and jsonb) does not stop the snapshot either', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const now = h.clock.now().getTime();
    h.nightscout.written.set(a.subdomain, [{ _id: 'note2', eventType: 'Note', notes: 'pizza\u0000 i sok', created_at: new Date(now - 10 * 60_000).toISOString() }]);
    h.nightscout.curves.set(a.subdomain, () => 50);
    h.clock.advance(5 * 60_000);

    expect(await pollGlucose(h.ctx)).toEqual({ polled: 1, failed: 0 });
    const snap = (await h.ctx.db.query('SELECT data, error FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(snap.error).toBeNull();
    expect(snap.data.readings.at(-1)[1]).toBe(50);
    expect(snap.data.treatments.filter((t: { kind: string }) => t.kind === 'note')).toEqual([expect.objectContaining({ text: 'pizza\uFFFD i sok' })]);
    const archived = (await h.ctx.db.query(`SELECT text FROM ns_treatments WHERE instance_id=$1 AND kind='note'`, [a.instanceId])).rows.map((x: { text: string }) => x.text);
    expect(archived).toEqual(['pizza\uFFFD i sok']);
  });

  it('an error whose message carries U+0000 (e.g. a JSON parse error of a broken reply) is recorded, and the other instances are polled', async () => {
    h = await createHarness();
    const a = await trial(h);
    const b = await trial(h);
    const get = h.nightscout.get.bind(h.nightscout);
    h.nightscout.get = async (i, path) => {
      if (i.subdomain === a.subdomain) throw new SyntaxError('Unexpected token \u0000 in JSON at position 0');
      return get(i, path);
    };
    expect(await pollGlucose(h.ctx)).toEqual({ polled: 1, failed: 1 });
    const err = (await h.ctx.db.query('SELECT error FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId])).rows[0].error as string;
    expect(err).toBe('Unexpected token \uFFFD in JSON at position 0');
    expect((await h.ctx.db.query('SELECT data FROM glucose_snapshots WHERE instance_id=$1', [b.instanceId])).rows[0].data.readings.length).toBeGreaterThan(0);
  });
});
