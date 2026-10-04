import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `tb${Math.random().toString(36).slice(2, 8)}`;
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

/** message_id atrapy = pozycja w sent (1-based), tak jak przy wysyłce */
function alarmOf(hh: Harness, chatId: string, needle: string) {
  let idx = -1;
  for (let i = hh.telegram.sent.length - 1; i >= 0; i--) {
    const m = hh.telegram.sent[i]!;
    if (m.chatId === chatId && m.text.includes(needle)) {
      idx = i;
      break;
    }
  }
  expect(idx, needle).toBeGreaterThanOrEqual(0);
  const msg = hh.telegram.sent[idx]!;
  return { messageId: idx + 1, text: msg.text, buttons: msg.buttons.map((b) => ({ ...b })) };
}

async function click(hh: Harness, chatId: string, name: string, data: string, messageId: number, id: string) {
  hh.telegram.push({ chatId, name, callback: { id, data, messageId } });
  await pollTelegram(hh.ctx);
}

const stateOf = async (hh: Harness, instanceId: string, rule: string) =>
  (await hh.ctx.db.query(`SELECT acked_by, snooze_until, escalated_at, since FROM alert_state WHERE instance_id=$1 AND rule=$2`, [instanceId, rule])).rows[0] as
    { acked_by: string | null; snooze_until: Date | null; escalated_at: Date | null; since: Date } | undefined;

/** HH:MM w Europe/Warsaw – oczekiwanie testu, niezależne od kodu alarmu */
function warsawHm(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Warsaw' }).formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === 'hour')!.value;
  const m = parts.find((p) => p.type === 'minute')!.value;
  return `${h === '24' ? '00' : h}:${m}`;
}

describe('Przyciski Telegrama edytują wiadomość alarmu', () => {
  it('„Zajmuję się” dopisuje linię i zostawia „Cofnij”; drugie kliknięcie i obcy czat nic nie zmieniają', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const alarm = alarmOf(h, '111', 'bardzo niski');
    const logId = alarm.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    for (const b of alarm.buttons) {
      if (!b.data) continue;
      expect(Buffer.byteLength(b.data)).toBeLessThanOrEqual(64);
      expect(b.data).toMatch(/^[as]:\d+$/);
      expect(b.data).not.toContain('free-secret');
      expect(b.data).not.toContain('Kamil');
    }

    h.telegram.push({ chatId: '999', name: 'Obcy', callback: { id: 'stranger', data: `a:${logId}`, messageId: alarm.messageId } });
    await pollTelegram(h.ctx);
    expect(h.telegram.answers.at(-1)).toMatchObject({ id: 'stranger', text: '—' });
    expect(h.telegram.edits).toHaveLength(0);
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: null });

    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'long', data: `a:${'1'.repeat(70)}`, messageId: alarm.messageId } });
    await pollTelegram(h.ctx);
    expect(h.telegram.answers.at(-1)?.text).toBe('—');
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: null });

    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack1');
    const edited = h.telegram.sent[alarm.messageId - 1]!;
    expect(edited.text).toBe(`${alarm.text}\n✋ Zajmujesz się tym od 11:00`);
    expect(edited.buttons).toEqual([{ text: 'Cofnij', data: `u:${logId}` }]);
    expect(Buffer.byteLength(`u:${logId}`)).toBeLessThanOrEqual(64);
    expect(h.telegram.answers.at(-1)).toMatchObject({ id: 'ack1', text: 'Zapisano: zajmujesz się tym.' });
    expect((await stateOf(h, a.instanceId, 'urgent_low'))?.acked_by).toBe('Kamil');

    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack2');
    expect(h.telegram.answers.at(-1)).toMatchObject({ id: 'ack2', text: 'To już zapisane' });
    expect(h.telegram.edits).toHaveLength(1);
    expect(h.telegram.sent[alarm.messageId - 1]!.text).toBe(edited.text);
    expect((await stateOf(h, a.instanceId, 'urgent_low'))?.acked_by).toBe('Kamil');
  });

  it('drzemka dopisuje godzinę końca, a „Cofnij” przywraca stan i oryginalną treść', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const alarm = alarmOf(h, '111', 'bardzo niski');
    const logId = alarm.buttons.find((b) => b.data?.startsWith('s:'))!.data!.slice(2);

    await click(h, '111', 'Kamil', `s:${logId}`, alarm.messageId, 'sn1');
    expect(h.telegram.sent[alarm.messageId - 1]!.text).toBe(`${alarm.text}\n😴 Drzemka do 11:15`);
    expect(h.telegram.sent[alarm.messageId - 1]!.buttons).toEqual([{ text: 'Cofnij', data: `u:${logId}` }]);
    expect(h.telegram.answers.at(-1)?.text).toBe('Drzemka 15 min.');
    const snooze = await stateOf(h, a.instanceId, 'urgent_low');
    expect(new Date(snooze!.snooze_until!).toISOString()).toBe('2026-01-15T10:15:00.000Z');
    expect(snooze!.acked_by).toBeNull();

    await click(h, '111', 'Kamil', `s:${logId}`, alarm.messageId, 'sn2');
    expect(h.telegram.answers.at(-1)?.text).toBe('To już zapisane');
    expect(h.telegram.edits).toHaveLength(1);
    expect(new Date((await stateOf(h, a.instanceId, 'urgent_low'))!.snooze_until!).toISOString()).toBe('2026-01-15T10:15:00.000Z');

    await click(h, '111', 'Kamil', `u:${logId}`, alarm.messageId, 'undo');
    expect(h.telegram.sent[alarm.messageId - 1]!.text).toBe(alarm.text);
    expect(h.telegram.sent[alarm.messageId - 1]!.buttons).toEqual(alarm.buttons);
    expect(h.telegram.answers.at(-1)?.text).toBe('Cofnięto.');
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: null, snooze_until: null });

    await click(h, '111', 'Kamil', `u:${logId}`, alarm.messageId, 'undo2');
    expect(h.telegram.answers.at(-1)?.text).toBe('To już zapisane');
    expect(h.telegram.edits).toHaveLength(2);
    expect(h.telegram.sent[alarm.messageId - 1]!.text).toBe(alarm.text);
  });

  it('błąd edycji (usunięta / wyjątek z tokenem w URL) nie cofa zapisu i nie trafia do logu', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const alarm = alarmOf(h, '111', 'bardzo niski');
    const logId = alarm.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    const logs: { obj: unknown; msg?: string }[] = [];
    h.ctx.log = { info() {}, error() {}, warn(obj, msg) { logs.push({ obj, msg }); } };
    const token = '123456789:AAHsecret-token-value-not-for-logs';

    h.telegram.editError = 'gone';
    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack-gone');
    expect((await stateOf(h, a.instanceId, 'urgent_low'))?.acked_by).toBe('Kamil');
    expect(h.telegram.sent[alarm.messageId - 1]!.text).toBe(alarm.text);
    expect(h.telegram.answers.at(-1)?.text).toBe('Zapisano: zajmujesz się tym.');
    expect(logs).toEqual([{ obj: { chatId: '111', messageId: alarm.messageId, error: 'gone' }, msg: 'telegram message edit failed' }]);
    expect(JSON.stringify(logs)).not.toContain(token);

    await h.ctx.db.query(`UPDATE alert_state SET acked_by=NULL WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId]);
    await h.ctx.db.query(`UPDATE alert_log SET acked_at=NULL, acked_by=NULL WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId]);
    logs.length = 0;
    h.telegram.editError = null;
    h.telegram.editThrow = new Error(`connect ECONNREFUSED https://api.telegram.org/bot${token}/editMessageText`);
    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack-throw');
    expect((await stateOf(h, a.instanceId, 'urgent_low'))?.acked_by).toBe('Kamil');
    expect(h.telegram.sent[alarm.messageId - 1]!.text).toBe(alarm.text);
    expect(logs).toEqual([{ obj: { chatId: '111', messageId: alarm.messageId, error: 'failed' }, msg: 'telegram message edit failed' }]);
    expect(JSON.stringify(logs)).not.toContain(token);
    expect(JSON.stringify(logs)).not.toContain('api.telegram.org');
  });

  it('godzina jest w strefie klienta: zima 22:30, lato 23:30 (Europe/Warsaw), nie UTC', async () => {
    expect(warsawHm('2026-01-15T21:30:00.000Z')).toBe('22:30');
    expect(warsawHm('2026-07-15T21:30:00.000Z')).toBe('23:30');
    h = await createHarness({ start: '2026-01-15T21:30:00.000Z' });
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const winter = alarmOf(h, '111', 'bardzo niski');
    const winterId = winter.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    await click(h, '111', 'Kamil', `a:${winterId}`, winter.messageId, 'w-ack');
    expect(h.telegram.sent[winter.messageId - 1]!.text.endsWith('\n✋ Zajmujesz się tym od 22:30')).toBe(true);
    expect(h.telegram.sent[winter.messageId - 1]!.text).not.toContain('od 21:30');
    await click(h, '111', 'Kamil', `u:${winterId}`, winter.messageId, 'w-undo');
    await click(h, '111', 'Kamil', `s:${winterId}`, winter.messageId, 'w-sn');
    expect(h.telegram.sent[winter.messageId - 1]!.text.endsWith('\n😴 Drzemka do 22:45')).toBe(true);

    h.clock.set('2026-07-15T21:30:00.000Z');
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await h.ctx.db.query(`DELETE FROM alert_state WHERE instance_id=$1`, [a.instanceId]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const summer = alarmOf(h, '111', 'bardzo niski');
    expect(summer.messageId).not.toBe(winter.messageId);
    const summerId = summer.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    await click(h, '111', 'Kamil', `a:${summerId}`, summer.messageId, 's-ack');
    expect(h.telegram.sent[summer.messageId - 1]!.text.endsWith('\n✋ Zajmujesz się tym od 23:30')).toBe(true);
    expect(h.telegram.sent[summer.messageId - 1]!.text).not.toContain('od 21:30');
  });

  it('wyścig: ack zapisany pod blokadą wiersza wygrywa z eskalacją; po eskalacji „Cofnij” nie czyści stanu', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await h.api('PUT', `/v1/me/alerts?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' }, rules: [{ rule: 'urgent_low', enabled: false, telegram: true, email: false }] } });
    const rec = (await h.api('GET', '/v1/me/shifts', { token: a.token })).json.recipients.map((r: { id: string }) => r.id);
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, escalateMin: 10, week: Array.from({ length: 7 }, () => ({ day: rec[0], night: rec[1] })) } })).status).toBe(200);

    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const first = alarmOf(h, '111', 'niski cukier');
    h.clock.advance(11 * 60_000);
    await setReadings(h, a.instanceId, [80, 72, 66, 64]);

    const client = await h.ctx.db.connect();
    let pending: Promise<unknown> = Promise.resolve();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT 1 FROM alert_state WHERE instance_id=$1 AND rule='low' FOR UPDATE`, [a.instanceId]);
      pending = evaluateAlerts(h.ctx);
      const deadline = Date.now() + 5_000;
      let locked = false;
      while (Date.now() < deadline) {
        const w = await h.ctx.db.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE '%SET escalated_at%'`,
        );
        if (w.rowCount) { locked = true; break; }
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(locked, 'eskalacja czeka na wiersz alert_state').toBe(true);
      await client.query(`UPDATE alert_state SET acked_by='Kamil' WHERE instance_id=$1 AND rule='low'`, [a.instanceId]);
      await client.query('COMMIT');
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      await pending;
    }
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_log WHERE instance_id=$1 AND rule='low' AND escalated`, [a.instanceId])).rows[0].n).toBe(0);
    expect((await stateOf(h, a.instanceId, 'low'))?.acked_by).toBe('Kamil');
    expect((await stateOf(h, a.instanceId, 'low'))?.escalated_at).toBeNull();

    // eskalacja, która już weszła, zostaje: ack ją zapisuje, „Cofnij” nie czyści acked_by ani nie przywraca przycisków
    await h.ctx.db.query(`UPDATE alert_state SET acked_by=NULL, escalated_at=$2 WHERE instance_id=$1 AND rule='low'`, [a.instanceId, h.clock.now()]);
    const editsBefore = h.telegram.edits.length;
    const logId = first.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    await click(h, '111', 'Kamil', `a:${logId}`, first.messageId, 'ack-esc');
    expect((await stateOf(h, a.instanceId, 'low'))?.acked_by).toBe('Kamil');
    expect((await stateOf(h, a.instanceId, 'low'))?.escalated_at).not.toBeNull();
    expect(h.telegram.edits.length).toBe(editsBefore + 1);
    await click(h, '111', 'Kamil', `u:${logId}`, first.messageId, 'undo-esc');
    expect(h.telegram.answers.at(-1)?.text).toBe('Nie da się już cofnąć.');
    expect((await stateOf(h, a.instanceId, 'low'))?.acked_by).toBe('Kamil');
    expect(h.telegram.edits.length).toBe(editsBefore + 1);
    expect(h.telegram.sent[first.messageId - 1]!.text).toContain('Zajmujesz się tym od');

    // zamknięty epizod: cofnięcie nie wskrzesza wiersza
    await setReadings(h, a.instanceId, [90, 100, 110, 120]);
    await evaluateAlerts(h.ctx);
    expect(await stateOf(h, a.instanceId, 'low')).toBeUndefined();
    const editsClosed = h.telegram.edits.length;
    await click(h, '111', 'Kamil', `u:${logId}`, first.messageId, 'undo-closed');
    expect(h.telegram.answers.at(-1)?.text).toBe('Nie da się już cofnąć.');
    expect(await stateOf(h, a.instanceId, 'low')).toBeUndefined();
    expect(h.telegram.edits.length).toBe(editsClosed);
  });
});
