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
    expect(edited.text).toBe(`${alarm.text}\n✋ Kamil zajmuje się od 11:00`);
    expect(edited.buttons).toEqual([{ text: 'Cofnij', data: `u:${logId}` }]);
    expect(Buffer.byteLength(`u:${logId}`)).toBeLessThanOrEqual(64);
    expect(h.telegram.answers.at(-1)).toMatchObject({ id: 'ack1', text: 'Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 30 min.' });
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
    expect(h.telegram.answers.at(-1)?.text).toBe('Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 30 min.');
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
    expect(h.telegram.sent[winter.messageId - 1]!.text.endsWith('\n✋ Kamil zajmuje się od 22:30')).toBe(true);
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
    expect(h.telegram.sent[summer.messageId - 1]!.text.endsWith('\n✋ Kamil zajmuje się od 23:30')).toBe(true);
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
      await client.query(`UPDATE alert_state SET acked_by='Kamil', acked_at=$2 WHERE instance_id=$1 AND rule='low'`, [a.instanceId, h.clock.now()]);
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
    expect(h.telegram.sent[first.messageId - 1]!.text).toContain('Kamil zajmuje się od');

    // zamknięty epizod: cofnięcie nie wskrzesza wiersza i nie czyści historii
    await setReadings(h, a.instanceId, [90, 100, 110, 120]);
    await evaluateAlerts(h.ctx);
    expect(await stateOf(h, a.instanceId, 'low')).toBeUndefined();
    const editsClosed = h.telegram.edits.length;
    await click(h, '111', 'Kamil', `u:${logId}`, first.messageId, 'undo-closed');
    expect(h.telegram.answers.at(-1)?.text).toBe('Nie da się już cofnąć.');
    expect(await stateOf(h, a.instanceId, 'low')).toBeUndefined();
    expect(h.telegram.edits.length).toBe(editsClosed);
    expect(await logAck(h, logId)).toMatchObject({ acked_by: 'Kamil', undone_at: null });
  });
});

const logAck = async (hh: Harness, id: string) =>
  (await hh.ctx.db.query(`SELECT acked_at, acked_by, undone_at, undone_by, snooze_until FROM alert_log WHERE id=$1`, [id])).rows[0] as {
    acked_at: Date | null; acked_by: string | null; undone_at: Date | null; undone_by: string | null; snooze_until: Date | null;
  };

const stateRules = async (hh: Harness, instanceId: string) =>
  (await hh.ctx.db.query(`SELECT rule, acked_by, snooze_until, escalated_at FROM alert_state WHERE instance_id=$1 ORDER BY rule`, [instanceId])).rows as {
    rule: string; acked_by: string | null; snooze_until: Date | null; escalated_at: Date | null;
  }[];

describe('Cofnięcie potwierdzenia i alarm testowy', () => {
  it('Cofnij na prawdziwym alarmie zdejmuje historię i przywraca przyciski we wszystkich kopiach; drugie kliknięcie i inny odbiorca są idempotentne', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const alarm = alarmOf(h, '111', 'bardzo niski');
    const olaAlarm = alarmOf(h, '222', 'bardzo niski');
    const logId = alarm.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    const sentBefore = h.telegram.sent.length;

    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack');
    expect((await logAck(h, logId)).acked_by).toBe('Kamil');
    const claimed = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: { id: string }) => x.id === logId);
    expect(claimed.ackedBy).toBe('Kamil');
    expect(h.telegram.sent.length).toBe(sentBefore);
    const olaClaimed = h.telegram.sent[olaAlarm.messageId - 1]!;
    expect(olaClaimed.text).toBe(`${olaAlarm.text}\n✋ Kamil zajmuje się od 11:00`);
    expect(olaClaimed.buttons.some((b) => b.text === 'Cofnij')).toBe(false);

    const beforeUndo = h.telegram.sent.length;
    await click(h, '222', 'Ola', `u:${logId}`, olaAlarm.messageId, 'undo-ola');
    expect(h.telegram.answers.at(-1)?.text).toBe('Cofnięto.');
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: null });
    const cleared = await logAck(h, logId);
    expect(cleared.acked_at).toBeNull();
    expect(cleared.acked_by).toBeNull();
    expect(cleared.undone_by).toBe('Ola');
    expect(cleared.undone_at).toBeInstanceOf(Date);
    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: { id: string }) => x.id === logId);
    expect(hist.ackedAt).toBeNull();
    expect(hist.ackedBy).toBeNull();
    expect(hist.undoneBy).toBe('Ola');
    expect(typeof hist.undoneAt).toBe('string');
    const edited = h.telegram.sent[alarm.messageId - 1]!;
    expect(edited.text).toBe(alarm.text);
    expect(edited.buttons).toEqual(alarm.buttons);
    expect(h.telegram.sent[olaAlarm.messageId - 1]!.text).toBe(olaAlarm.text);
    expect(h.telegram.sent[olaAlarm.messageId - 1]!.buttons).toEqual(olaAlarm.buttons);
    expect(h.telegram.sent.slice(beforeUndo).filter((m) => m.text.includes('cofa potwierdzenie'))).toEqual([]);
    expect(h.telegram.sent.length).toBe(beforeUndo);

    const undoneAt = cleared.undone_at!.toISOString();
    await click(h, '222', 'Ola', `u:${logId}`, alarmOf(h, '222', 'bardzo niski').messageId, 'undo-2');
    expect(h.telegram.answers.at(-1)?.text).toBe('To już zapisane');
    expect((await logAck(h, logId)).undone_at!.toISOString()).toBe(undoneAt);
    expect(h.telegram.sent.filter((m) => m.text.includes('cofa potwierdzenie'))).toHaveLength(0);

    h.clock.advance(16 * 60_000);
    await setReadings(h, a.instanceId, [60, 55, 52, 50]);
    await evaluateAlerts(h.ctx);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_log WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0].n).toBe(2);
  });

  it('po eskalacji Cofnij zostaje „Nie da się już cofnąć” i nie rusza historii', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const alarm = alarmOf(h, '111', 'bardzo niski');
    const logId = alarm.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack');
    await h.ctx.db.query(`UPDATE alert_state SET escalated_at=$2 WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId, h.clock.now()]);
    await click(h, '111', 'Kamil', `u:${logId}`, alarm.messageId, 'undo-esc');
    expect(h.telegram.answers.at(-1)?.text).toBe('Nie da się już cofnąć.');
    expect((await stateOf(h, a.instanceId, 'urgent_low'))?.acked_by).toBe('Kamil');
    expect(await logAck(h, logId)).toMatchObject({ acked_by: 'Kamil', undone_at: null });
    expect(h.telegram.sent[alarm.messageId - 1]!.text).toContain('Kamil zajmuje się od');
  });

  it('wyścig Zajmuję się i Cofnij: Cofnij czeka na transakcję i zdejmuje oba zapisy', async () => {
    h = await createHarness();
    const hh = h;
    const a = await trial(hh);
    await join(hh, a.token, '111', 'Kamil');
    await join(hh, a.token, '222', 'Ola');
    await quietOff(hh, a);
    await setReadings(hh, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(hh.ctx);
    await flushAlerts(hh.ctx);
    const alarm = alarmOf(hh, '111', 'bardzo niski');
    const ola = alarmOf(hh, '222', 'bardzo niski');
    const logId = alarm.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    const sentAtRace = hh.telegram.sent.length;
    const offset = Number((await hh.ctx.db.query(`SELECT value->>'offset' AS o FROM admin_settings WHERE key='telegram_offset'`)).rows[0]?.o ?? 0);
    let undoGo: Promise<unknown> | undefined;
    hh.ctx.hooks = {
      afterAlertButtonLock: async ({ action }) => {
        if (action !== 'ack' || undoGo) return;
        await hh.ctx.db.query(
          `INSERT INTO admin_settings(key, value, updated_at) VALUES ('telegram_offset', $1::jsonb, $2)
           ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at`,
          [JSON.stringify({ offset: offset + 1 }), hh.clock.now()],
        );
        hh.telegram.push({ chatId: '222', name: 'Ola', callback: { id: 'undo-race', data: `u:${logId}`, messageId: ola.messageId } });
        undoGo = pollTelegram(hh.ctx);
        const deadline = Date.now() + 4_000;
        let locked = false;
        while (Date.now() < deadline) {
          const w = await hh.ctx.db.query(
            `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query ILIKE '%alert_log%'`,
          );
          if (w.rowCount) { locked = true; break; }
          await new Promise((r) => setTimeout(r, 15));
        }
        expect(locked, 'Cofnij czeka na blokadzie alert_log').toBe(true);
      },
    };
    await click(hh, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack-race');
    expect(undoGo, 'sejwa po blokadzie').toBeDefined();
    await undoGo;
    expect(await stateOf(hh, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: null });
    expect(await logAck(hh, logId)).toMatchObject({ acked_at: null, acked_by: null, undone_by: 'Ola' });
    expect(hh.telegram.answers.some((x) => x.id === 'undo-race' && x.text === 'Cofnięto.')).toBe(true);
    expect(hh.telegram.sent.length).toBe(sentAtRace);
    expect(hh.telegram.sent[alarm.messageId - 1]!.text).toBe(alarm.text);
    expect(hh.telegram.sent[ola.messageId - 1]!.text).toBe(ola.text);
    expect(hh.telegram.sent[alarm.messageId - 1]!.buttons).toEqual(alarm.buttons);
    expect(hh.telegram.sent[ola.messageId - 1]!.buttons).toEqual(ola.buttons);
    expect(hh.telegram.sent.some((m) => m.text.includes('cofa potwierdzenie') || m.text.includes('zajmuje się'))).toBe(false);
  });

  it('dwóch odbiorców: ack edytuje kopię drugiego bez Cofnij, undo wraca przyciski, późniejszy ack drugiego jest już zapisany', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const aMsg = alarmOf(h, '111', 'bardzo niski');
    const bMsg = alarmOf(h, '222', 'bardzo niski');
    const logId = aMsg.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    const sent = h.telegram.sent.length;

    await click(h, '111', 'Kamil', `a:${logId}`, aMsg.messageId, 'ack-a');
    expect(h.telegram.sent[bMsg.messageId - 1]!.text).toBe(`${bMsg.text}\n✋ Kamil zajmuje się od 11:00`);
    expect(h.telegram.sent[bMsg.messageId - 1]!.buttons).toEqual([]);
    expect(h.telegram.sent[aMsg.messageId - 1]!.buttons).toEqual([{ text: 'Cofnij', data: `u:${logId}` }]);
    expect(h.telegram.sent.length).toBe(sent);

    await click(h, '111', 'Kamil', `u:${logId}`, aMsg.messageId, 'undo-a');
    expect(h.telegram.answers.at(-1)?.text).toBe('Cofnięto.');
    expect(h.telegram.sent[aMsg.messageId - 1]!.text).toBe(aMsg.text);
    expect(h.telegram.sent[aMsg.messageId - 1]!.buttons).toEqual(aMsg.buttons);
    expect(h.telegram.sent[bMsg.messageId - 1]!.text).toBe(bMsg.text);
    expect(h.telegram.sent[bMsg.messageId - 1]!.buttons).toEqual(bMsg.buttons);
    expect(h.telegram.sent.length).toBe(sent);

    await click(h, '111', 'Kamil', `a:${logId}`, aMsg.messageId, 'ack-a2');
    await click(h, '222', 'Ola', `a:${logId}`, bMsg.messageId, 'ack-b');
    expect(h.telegram.answers.at(-1)?.text).toBe('To już zapisane');
    expect((await logAck(h, logId)).acked_by).toBe('Kamil');
    expect(h.telegram.sent[bMsg.messageId - 1]!.buttons.some((b) => b.text === 'Cofnij')).toBe(false);
    expect(h.telegram.sent[aMsg.messageId - 1]!.buttons).toEqual([{ text: 'Cofnij', data: `u:${logId}` }]);
    expect(h.telegram.sent.length).toBe(sent);
    expect(h.telegram.sent.some((m) => m.text.includes('cofa potwierdzenie'))).toBe(false);
  });

  it('alarm testowy: Zajmuję się, Cofnij, Drzemka i Otwórz wykres; bez alert_state i bez wpływu na prawdziwy epizod; throttle 1/min', async () => {
    h = await createHarness({ env: { APP_URL: 'https://app.example.com' } });
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const realBefore = await stateRules(h, a.instanceId);
    expect(realBefore.map((r) => r.rule)).toContain('urgent_low');
    const q = `?subscriptionId=${a.subscriptionId}`;
    const t1 = await h.api('POST', `/v1/me/alerts/test${q}`, { token: a.token });
    expect(t1.status).toBe(202);
    expect((await h.api('POST', `/v1/me/alerts/test${q}`, { token: a.token })).status).toBe(429);
    await flushAlerts(h.ctx);
    const msg = alarmOf(h, '111', 'tak wygląda alarm');
    const olaMsg = alarmOf(h, '222', 'tak wygląda alarm');
    const logId = msg.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    expect(msg.buttons).toEqual([
      { text: '✋ Zajmuję się (60 min)', data: `a:${logId}` },
      { text: '😴 Drzemka 15 min', data: `s:${logId}` },
      { text: '📈 Otwórz wykres', url: 'https://app.example.com/dashboard/today' },
    ]);

    await click(h, '111', 'Kamil', `s:${logId}`, msg.messageId, 'sn');
    expect(h.telegram.sent[msg.messageId - 1]!.text).toBe(`${msg.text}\n😴 Drzemka do 11:15`);
    expect(h.telegram.sent[msg.messageId - 1]!.buttons).toEqual([{ text: 'Cofnij', data: `u:${logId}` }]);
    expect(h.telegram.answers.at(-1)?.text).toBe('Drzemka 15 min.');
    expect(new Date((await logAck(h, logId)).snooze_until!).toISOString()).toBe('2026-01-15T10:15:00.000Z');
    expect(await stateRules(h, a.instanceId)).toEqual(realBefore);
    expect((await h.ctx.db.query(`SELECT 1 FROM alert_state WHERE instance_id=$1 AND rule='test'`, [a.instanceId])).rowCount).toBe(0);

    await click(h, '111', 'Kamil', `s:${logId}`, msg.messageId, 'sn2');
    expect(h.telegram.answers.at(-1)?.text).toBe('To już zapisane');

    await click(h, '111', 'Kamil', `u:${logId}`, msg.messageId, 'un-sn');
    expect(h.telegram.answers.at(-1)?.text).toBe('Cofnięto.');
    expect(h.telegram.sent[msg.messageId - 1]!.text).toBe(msg.text);
    expect(h.telegram.sent[msg.messageId - 1]!.buttons).toEqual(msg.buttons);
    expect(await logAck(h, logId)).toMatchObject({ acked_at: null, snooze_until: null, undone_at: null });
    expect(h.telegram.sent.some((m) => m.text.includes('cofa potwierdzenie'))).toBe(false);

    const beforeAck = h.telegram.sent.length;
    await click(h, '111', 'Kamil', `a:${logId}`, msg.messageId, 'ack');
    expect(h.telegram.sent[msg.messageId - 1]!.text).toBe(`${msg.text}\n✋ Kamil zajmuje się od 11:00`);
    expect(h.telegram.sent[msg.messageId - 1]!.buttons).toEqual([{ text: 'Cofnij', data: `u:${logId}` }]);
    expect(h.telegram.answers.at(-1)?.text).toBe('Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 60 min.');
    expect((await logAck(h, logId)).acked_by).toBe('Kamil');
    expect(h.telegram.sent.length).toBe(beforeAck);
    expect(h.telegram.sent[olaMsg.messageId - 1]!.text).toBe(`${olaMsg.text}\n✋ Kamil zajmuje się od 11:00`);
    expect(h.telegram.sent[olaMsg.messageId - 1]!.buttons).toEqual([{ text: '📈 Otwórz wykres', url: 'https://app.example.com/dashboard/today' }]);
    let hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: { id: string }) => x.id === logId);
    expect(hist).toMatchObject({ rule: 'test', ackedBy: 'Kamil' });

    await click(h, '111', 'Kamil', `u:${logId}`, msg.messageId, 'un-ack');
    expect(h.telegram.answers.at(-1)?.text).toBe('Cofnięto.');
    expect(h.telegram.sent[msg.messageId - 1]!.buttons).toEqual(msg.buttons);
    expect(h.telegram.sent[olaMsg.messageId - 1]!.text).toBe(olaMsg.text);
    expect(h.telegram.sent[olaMsg.messageId - 1]!.buttons).toEqual(olaMsg.buttons);
    expect(await logAck(h, logId)).toMatchObject({ acked_at: null, acked_by: null, undone_by: 'Kamil' });
    hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: { id: string }) => x.id === logId);
    expect(hist.ackedBy).toBeNull();
    expect(hist.undoneBy).toBe('Kamil');
    expect(h.telegram.sent.filter((m) => m.chatId === '222' && m.text.includes('cofa potwierdzenie'))).toHaveLength(0);
    await click(h, '111', 'Kamil', `u:${logId}`, msg.messageId, 'un-2');
    expect(h.telegram.answers.at(-1)?.text).toBe('To już zapisane');

    expect(await stateRules(h, a.instanceId)).toEqual(realBefore);
    expect((await h.ctx.db.query(`SELECT 1 FROM alert_state WHERE rule='test'`)).rowCount).toBe(0);
    h.clock.advance(16 * 60_000);
    await setReadings(h, a.instanceId, [60, 55, 52, 50]);
    await evaluateAlerts(h.ctx);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_log WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0].n).toBe(2);
    expect((await stateOf(h, a.instanceId, 'urgent_low'))?.acked_by).toBeNull();
  });

  it('każde naciśnięcie przycisku loguje info: kto, alarm, akcja, wynik i powód, bez tokenu i bez treści', async () => {
    h = await createHarness();
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await quietOff(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const alarm = alarmOf(h, '111', 'bardzo niski');
    const logId = alarm.buttons.find((b) => b.data?.startsWith('a:'))!.data!.slice(2);
    const logs: { obj: Record<string, unknown>; msg?: string }[] = [];
    h.ctx.log = {
      info(obj, msg) { logs.push({ obj: obj as Record<string, unknown>, msg }); },
      warn() {},
      error() {},
    };
    const token = '123456789:AAHsecret-token-value-not-for-logs';
    h.telegram.editThrow = new Error(`connect ECONNREFUSED https://api.telegram.org/bot${token}/editMessageText`);

    await click(h, '999', 'Obcy', `a:${logId}`, alarm.messageId, 'stranger');
    await click(h, '111', 'Kamil', `a:${'1'.repeat(70)}`, alarm.messageId, 'long');
    await click(h, '111', 'Kamil', 'x:1', alarm.messageId, 'bad');
    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack');
    await click(h, '111', 'Kamil', `a:${logId}`, alarm.messageId, 'ack2');
    h.telegram.editThrow = null;
    await click(h, '111', 'Kamil', `u:${logId}`, alarm.messageId, 'undo');
    await click(h, '111', 'Kamil', `u:${logId}`, alarm.messageId, 'undo2');
    await click(h, '111', 'Kamil', `s:${logId}`, alarm.messageId, 'sn');
    await click(h, '111', 'Kamil', `s:${logId}`, alarm.messageId, 'sn2');

    const presses = logs.filter((l) => l.msg === 'telegram button');
    expect(presses.map((l) => l.obj)).toEqual([
      { user: 'Obcy', chatId: '999', alertId: logId, action: 'ack', result: 'rejected', reason: 'not_recipient', via: 'telegram' },
      { user: 'Kamil', chatId: '111', alertId: null, action: 'invalid', result: 'rejected', reason: 'too_long', via: 'telegram' },
      { user: 'Kamil', chatId: '111', alertId: null, action: 'invalid', result: 'rejected', reason: 'unknown', via: 'telegram' },
      { user: 'Kamil', chatId: '111', alertId: logId, action: 'ack', result: 'ok', reason: 'acked', via: 'telegram' },
      { user: 'Kamil', chatId: '111', alertId: logId, action: 'ack', result: 'rejected', reason: 'already', via: 'telegram' },
      { user: 'Kamil', chatId: '111', alertId: logId, action: 'undo', result: 'ok', reason: 'undone', via: 'telegram' },
      { user: 'Kamil', chatId: '111', alertId: logId, action: 'undo', result: 'rejected', reason: 'already', via: 'telegram' },
      { user: 'Kamil', chatId: '111', alertId: logId, action: 'snooze', result: 'ok', reason: 'snoozed', via: 'telegram' },
      { user: 'Kamil', chatId: '111', alertId: logId, action: 'snooze', result: 'rejected', reason: 'already', via: 'telegram' },
    ]);
    const dump = JSON.stringify(presses);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain('api.telegram.org');
    expect(dump).not.toContain(alarm.text.slice(0, 40));
    expect(dump).not.toContain('mg/dL');
    expect(dump).not.toContain('callback');
  });
});
