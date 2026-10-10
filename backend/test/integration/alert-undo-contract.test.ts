import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { Ajv } from 'ajv';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const historyItem = spec.components.schemas.Alerts.properties.history.items;

function historyValidator() {
  const ajv = new Ajv({ strict: false, allErrors: true, validateSchema: false, allowUnionTypes: true });
  return ajv.compile(historyItem);
}

/** Linie po znaczniku `-- down:` w komentarzu migracji (runner ich nie wykonuje). */
function downStatements(sql: string): string[] {
  const lines = sql.split('\n');
  const at = lines.findIndex((l) => l.trim() === '-- down:');
  if (at < 0) return [];
  return lines.slice(at + 1).map((l) => {
    const m = /^--\s*(ALTER|UPDATE|DROP)\b/.exec(l.trim());
    return m ? l.trim().replace(/^--\s*/, '') : '';
  }).filter((l) => l.length > 0);
}

describe('kontrakt cofnięcia potwierdzenia', () => {
  it('historia alarmu zgadza się z openapi: po cofnięciu nie ma ackedBy, jest undoneBy', async () => {
    expect(historyItem.properties.undoneAt).toMatchObject({ type: ['string', 'null'], format: 'date-time' });
    expect(historyItem.properties.undoneBy).toMatchObject({ type: ['string', 'null'] });
    expect(historyItem.required).toEqual(expect.arrayContaining(['ackedAt', 'ackedBy', 'undoneAt', 'undoneBy', 'events']));
    // CONTRACT CHANGE (6.75, „Wycisz ten alarm”): dochodzi `mute`
    expect(historyItem.properties.events.items.properties.action.enum).toEqual(['ack', 'undo', 'snooze', 'mute', 'delivered']);
    expect(historyItem.properties.events.items.properties.channel.enum).toEqual(['telegram', 'email', 'sms', 'push']);
    expect(historyItem.properties.events.items.required).toEqual(['action', 'by', 'at']);
    expect(historyItem.properties.events.items.additionalProperties).toBe(false);
    expect(historyItem.additionalProperties).toBe(false);
    const validate = historyValidator();

    h = await createHarness();
    const u = await h.signup();
    const subdomain = `ct${Math.random().toString(36).slice(2, 8)}`;
    const r = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
    });
    expect(r.status).toBe(202);
    await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, delivered, acked_at, acked_by, undone_at, undone_by)
       VALUES ($1,'urgent_low',$2,52,true,false,'sent','Ola · Telegram',NULL,NULL,$2,'Ola')`,
      [r.json.instanceId, h.clock.now()],
    );
    const body = (await h.api('GET', '/v1/me/alerts', { token: u.token })).json;
    const row = body.history.find((x: { rule: string }) => x.rule === 'urgent_low');
    expect(validate(row), JSON.stringify(validate.errors)).toBe(true);
    expect(row).toMatchObject({ ackedAt: null, ackedBy: null, undoneBy: 'Ola' });
    expect(row.undoneAt).toEqual(expect.any(String));
    expect(row.events).toEqual([
      { action: 'delivered', by: 'Ola', channel: 'telegram', at: row.at },
      { action: 'undo', by: 'Ola', at: row.undoneAt },
    ]);
    const fresh = { ...row, ackedAt: row.undoneAt, ackedBy: 'Ola', undoneAt: null, undoneBy: null };
    expect(validate(fresh)).toBe(true);
    expect(validate({ ...row, secret: 'nope' })).toBe(false);
  });

  it('migracja 026 ma cofnięcie (down) i da się je wykonać, a potem nałożyć z powrotem', async () => {
    const sql = readFileSync(new URL('../../migrations/026_alert_undo.sql', import.meta.url), 'utf8');
    const down = downStatements(sql);
    expect(down.map((s) => s.replace(/\s+/g, ' '))).toEqual([
      'ALTER TABLE alert_log DROP COLUMN IF EXISTS snooze_until;',
      'ALTER TABLE alert_log DROP COLUMN IF EXISTS undone_by;',
      'ALTER TABLE alert_log DROP COLUMN IF EXISTS undone_at;',
    ]);
    h = await createHarness();
    const cols = async () => (await h!.ctx.db.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name='alert_log' AND column_name IN ('undone_at','undone_by','snooze_until') ORDER BY column_name`,
    )).rows.map((r) => r.column_name);
    expect(await cols()).toEqual(['snooze_until', 'undone_at', 'undone_by']);
    for (const stmt of down) await h.ctx.db.query(stmt);
    expect(await cols()).toEqual([]);
    await h.ctx.db.query(sql);
    expect(await cols()).toEqual(['snooze_until', 'undone_at', 'undone_by']);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain('026_alert_undo.sql');
  });
});
