import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `ev${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};

async function join(hh: Harness, token: string, chatId: string, name: string) {
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token });
  hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
}

async function quietOff(hh: Harness, a: { token: string; subscriptionId: string }) {
  const put = await hh.api('PUT', `/v1/me/alerts?subscriptionId=${a.subscriptionId}`, {
    token: a.token,
    body: { quiet: { enabled: false, start: '22:00', end: '07:00' }, rules: [{ rule: 'low', enabled: false, telegram: true, email: false }, { rule: 'loop_stale', enabled: false, telegram: true, email: false }] },
  });
  expect(put.status).toBe(200);
}

async function click(hh: Harness, chatId: string, name: string, data: string, messageId: number, id: string) {
  hh.telegram.push({ chatId, name, callback: { id, data, messageId } });
  await pollTelegram(hh.ctx);
}

function alarmOf(hh: Harness, chatId: string, needle: string) {
  let idx = -1;
  for (let i = hh.telegram.sent.length - 1; i >= 0; i--) {
    const m = hh.telegram.sent[i]!;
    if (m.chatId === chatId && m.text.includes(needle)) { idx = i; break; }
  }
  expect(idx, needle).toBeGreaterThanOrEqual(0);
  return { messageId: idx + 1, text: hh.telegram.sent[idx]!.text };
}

const eventsOf = async (hh: Harness, alertId: string) =>
  (await hh.ctx.db.query(
    `SELECT action, actor_name, channel, at FROM alert_events WHERE alert_id=$1 ORDER BY at ASC, id ASC`,
    [alertId],
  )).rows as { action: string; actor_name: string; channel: string | null; at: Date }[];

/** Linie po znaczniku `-- down:` (runner ich nie wykonuje). */
function downStatements(sql: string): string[] {
  const lines = sql.split('\n');
  const at = lines.findIndex((l) => l.trim() === '-- down:');
  if (at < 0) return [];
  return lines.slice(at + 1).map((l) => {
    const m = /^--\s*(ALTER|UPDATE|DROP)\b/.exec(l.trim());
    return m ? l.trim().replace(/^--\s*/, '') : '';
  }).filter((l) => l.length > 0);
}

describe('oś zdarzeń alarmu', () => {
  it('Zajmuję się, Cofnij, Zajmuję się zapisuje trzy zdarzenia w kolejności; drugie kliknięcie i drzemka drugi raz nie dublują', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const alarm = alarmOf(h, '111', 'bardzo niski');
    const logId = (await h.ctx.db.query(`SELECT id FROM alert_log WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0].id as string;

    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack1');
    h.clock.advance(60_000);
    await click(h, '111', 'Kamil', `u:${logId}`, alarm.messageId, 'undo1');
    h.clock.advance(60_000);
    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack2');
    h.clock.advance(60_000);
    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack3');

    const ev = await eventsOf(h, String(logId));
    expect(ev.map((e) => e.action)).toEqual(['delivered', 'ack', 'undo', 'ack']);
    expect(ev[0]).toMatchObject({ actor_name: 'Kamil', channel: 'telegram' });
    const clicks = ev.filter((e) => e.action !== 'delivered');
    expect(clicks.map((e) => e.actor_name)).toEqual(['Kamil', 'Kamil', 'Kamil']);
    expect(clicks[0]!.at.getTime()).toBeLessThan(clicks[1]!.at.getTime());
    expect(clicks[1]!.at.getTime()).toBeLessThan(clicks[2]!.at.getTime());

    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: { id: string }) => x.id === String(logId));
    expect(hist.events.map((e: { action: string }) => e.action)).toEqual(['delivered', 'ack', 'undo', 'ack']);
    expect(hist.events[0]).toEqual({ action: 'delivered', by: 'Kamil', channel: 'telegram', at: ev[0]!.at.toISOString() });
    expect(hist.events[1]).not.toHaveProperty('channel');
    expect(hist.events.slice(1).map((e: { by: string }) => e.by)).toEqual(['Kamil', 'Kamil', 'Kamil']);
    expect(hist.events.map((e: { at: string }) => e.at)).toEqual(ev.map((e) => e.at.toISOString()));
    // kolumny zostają ostatnim stanem wiersza: jest i ponowny ack, i ślad cofnięcia
    expect(hist.ackedBy).toBe('Kamil');
    expect(hist.ackedAt).toBe(clicks[2]!.at.toISOString());
    expect(hist.undoneBy).toBe('Kamil');
    expect(hist.undoneAt).toBe(clicks[1]!.at.toISOString());

    await click(h, '111', 'Kamil', `s:${logId}`, alarm.messageId, 'sn1');
    await click(h, '111', 'Kamil', `s:${logId}`, alarm.messageId, 'sn2');
    expect((await eventsOf(h, String(logId))).map((e) => e.action)).toEqual(['delivered', 'ack', 'undo', 'ack', 'snooze']);
  });

  it('wiersz sprzed zdarzeń: oś z kolumn ack i undo, po czasach; pusta, gdy nikt nie odpowiadał', async () => {
    h = await createHarness();
    const a = await trial(h);
    const tUndo = new Date('2026-01-15T09:00:00.000Z');
    const tAck = new Date('2026-01-15T09:05:00.000Z');
    const both = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, acked_at, acked_by, undone_at, undone_by)
       VALUES ($1,'low',$2,66,true,false,'sent',$3,'Kamil',$4,'Ola') RETURNING id`,
      [a.instanceId, h.clock.now(), tAck, tUndo],
    )).rows[0].id;
    const onlyUndo = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, undone_at, undone_by)
       VALUES ($1,'high',$2,220,true,false,'sent',$3,'Ola') RETURNING id`,
      [a.instanceId, h.clock.now(), tUndo],
    )).rows[0].id;
    const none = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status)
       VALUES ($1,'no_data',$2,20,true,false,'sent') RETURNING id`,
      [a.instanceId, h.clock.now()],
    )).rows[0].id;
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM alert_events WHERE alert_id = ANY($1::bigint[])', [[both, onlyUndo, none]])).rows[0].n).toBe(0);

    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history as { id: string; events: { action: string; by: string; at: string }[] }[];
    const row = (id: unknown) => hist.find((x) => x.id === String(id))!;
    expect(row(both).events).toEqual([
      { action: 'undo', by: 'Ola', at: tUndo.toISOString() },
      { action: 'ack', by: 'Kamil', at: tAck.toISOString() },
    ]);
    expect(row(onlyUndo).events).toEqual([{ action: 'undo', by: 'Ola', at: tUndo.toISOString() }]);
    expect(row(none).events).toEqual([]);
  });

  it('stary wiersz: delivered z tekstu, śmieci pominięte; sam ack w tabeli nie gubi dostarczeń i nie dubluje kliknięcia', async () => {
    h = await createHarness();
    const a = await trial(h);
    const tSent = new Date('2026-01-15T09:00:00.000Z');
    const tAck = new Date('2026-01-15T09:05:00.000Z');
    const parsed = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, sent_at, value, telegram, email, status, delivered, acked_at, acked_by)
       VALUES ($1,'low',$2,$3,66,true,true,'sent','Kamil, Ola · Telegram; e-mail',$4,'Kamil') RETURNING id`,
      [a.instanceId, tSent, tSent, tAck],
    )).rows[0].id;
    const garbage = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, delivered, acked_at, acked_by)
       VALUES ($1,'high',$2,220,true,false,'sent','doręczono inaczej',$2,'Ola') RETURNING id`,
      [a.instanceId, tAck],
    )).rows[0].id;
    const storedAck = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, sent_at, value, telegram, email, status, delivered, acked_at, acked_by)
       VALUES ($1,'fast_drop',$2,$3,-20,true,false,'sent','Ola · Telegram',$4,'Ola') RETURNING id`,
      [a.instanceId, tSent, tSent, tAck],
    )).rows[0].id;
    await h.ctx.db.query(
      `INSERT INTO alert_events(alert_id, action, actor_name, at) VALUES ($1,'ack','Ola',$2)`,
      [storedAck, tAck],
    );
    const storedWins = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, sent_at, value, telegram, email, status, delivered)
       VALUES ($1,'no_data',$2,$3,20,true,false,'sent','Kamil · Telegram') RETURNING id`,
      [a.instanceId, tSent, tSent],
    )).rows[0].id;
    await h.ctx.db.query(
      `INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered','Basia','telegram',$2)`,
      [storedWins, tSent],
    );

    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history as { id: string; events: { action: string; by: string; channel?: string; at: string }[] }[];
    const row = (id: unknown) => hist.find((x) => x.id === String(id))!;
    expect(row(parsed).events).toEqual([
      { action: 'delivered', by: 'Kamil', channel: 'telegram', at: tSent.toISOString() },
      { action: 'delivered', by: 'Ola', channel: 'telegram', at: tSent.toISOString() },
      { action: 'delivered', by: a.email, channel: 'email', at: tSent.toISOString() },
      { action: 'ack', by: 'Kamil', at: tAck.toISOString() },
    ]);
    expect(row(garbage).events).toEqual([{ action: 'ack', by: 'Ola', at: tAck.toISOString() }]);
    expect(row(storedAck).events).toEqual([
      { action: 'delivered', by: 'Ola', channel: 'telegram', at: tSent.toISOString() },
      { action: 'ack', by: 'Ola', at: tAck.toISOString() },
    ]);
    expect(row(storedWins).events).toEqual([{ action: 'delivered', by: 'Basia', channel: 'telegram', at: tSent.toISOString() }]);
  });

  it('ponowienie dopisuje delivered tylko nowym odbiorcom', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await quietOff(h, a);
    h.telegram.failing.add('222');
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const id = (await h.ctx.db.query(`SELECT id FROM alert_log WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0].id as string;
    expect((await eventsOf(h, String(id))).map((e) => [e.action, e.actor_name, e.channel])).toEqual([['delivered', 'Kamil', 'telegram']]);
    h.telegram.failing.delete('222');
    h.clock.advance(60_000);
    await flushAlerts(h.ctx);
    expect((await eventsOf(h, String(id))).map((e) => [e.action, e.actor_name, e.channel])).toEqual([
      ['delivered', 'Kamil', 'telegram'],
      ['delivered', 'Ola', 'telegram'],
    ]);
  });

  it('migracja 027: down kasuje tabelę, ponowne nałożenie ją przywraca', async () => {
    const sql = readFileSync(new URL('../../migrations/027_alert_events.sql', import.meta.url), 'utf8');
    const down = downStatements(sql);
    expect(down).toEqual(['DROP TABLE IF EXISTS alert_events;']);
    h = await createHarness();
    const exists = async () => (await h!.ctx.db.query(`SELECT to_regclass('public.alert_events') AS t`)).rows[0].t;
    expect(await exists()).toBe('alert_events');
    for (const stmt of down) await h.ctx.db.query(stmt);
    expect(await exists()).toBeNull();
    await h.ctx.db.query(sql);
    expect(await exists()).toBe('alert_events');
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain('027_alert_events.sql');
  });
});

describe('test alarmu wychodzi od razu', () => {
  it('POST wysyła test raz; flushAlerts nie powtarza; prawdziwy alarm zostaje w kolejce', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    const queued = (await h.ctx.db.query(`SELECT id, status FROM alert_log WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0];
    expect(queued.status).toBe('queued');
    await h.ctx.db.query(
      `INSERT INTO email_outbox(dedupe_key, to_email, template, payload, status, created_at, send_after)
       VALUES ('other-mail','other@example.test','magic_link','{}','pending',$1,$1)`,
      [h.clock.now()],
    );

    const tests = () => h!.telegram.sent.filter((m) => m.text.includes('Test'));
    const t1 = await h.api('POST', `/v1/me/alerts/test?subscriptionId=${a.subscriptionId}`, { token: a.token });
    expect(t1.status).toBe(202);
    expect(t1.json).toMatchObject({ queued: true });
    const testRow = (await h.ctx.db.query(`SELECT id, status, delivered FROM alert_log WHERE instance_id=$1 AND rule='test'`, [a.instanceId])).rows[0];
    expect(testRow.status).toBe('sent');
    expect(String(testRow.id)).toBe(t1.json.id);
    expect(tests()).toHaveLength(1);
    expect(h.mailer.sent.filter((m) => m.template === 'glucose_alert')).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT status FROM email_outbox WHERE dedupe_key=$1`, [`alert:${t1.json.id}`])).rows[0].status).toBe('sent');
    expect((await h.ctx.db.query(`SELECT status FROM alert_log WHERE id=$1`, [queued.id])).rows[0].status).toBe('queued');
    expect((await h.ctx.db.query(`SELECT status FROM email_outbox WHERE dedupe_key='other-mail'`)).rows[0].status).toBe('pending');
    expect(h.telegram.sent.some((m) => m.text.includes('52 mg/dL'))).toBe(false);

    expect((await h.api('POST', `/v1/me/alerts/test?subscriptionId=${a.subscriptionId}`, { token: a.token })).status).toBe(429);
    await flushAlerts(h.ctx);
    expect(tests()).toHaveLength(1);
    expect(h.mailer.sent.filter((m) => m.template === 'glucose_alert')).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT status FROM alert_log WHERE id=$1`, [queued.id])).rows[0].status).toBe('sent');
    expect(h.telegram.sent.filter((m) => m.text.includes('52 mg/dL'))).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT status FROM email_outbox WHERE dedupe_key='other-mail'`)).rows[0].status).toBe('pending');

    const msg = alarmOf(h, '111', 'Test');
    await click(h, '111', 'Kamil', `s:${t1.json.id}`, msg.messageId, 'sn');
    await click(h, '111', 'Kamil', `s:${t1.json.id}`, msg.messageId, 'sn2');
    expect((await eventsOf(h, t1.json.id)).map((e) => [e.action, e.actor_name, e.channel])).toEqual([
      ['delivered', 'Kamil', 'telegram'],
      ['delivered', a.email, 'email'],
      ['snooze', 'Kamil', null],
    ]);
  });
});
