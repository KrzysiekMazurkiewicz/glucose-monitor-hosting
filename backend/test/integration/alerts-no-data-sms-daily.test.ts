import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from '../../src/infra/web-push.js';
import { updateDeliveryByProvider } from '../../src/services/alert-channels.js';
import { evaluateAlerts, flushAlerts, handleSmsInbound, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { CHANNELS_ENV, createHarness, type Harness } from '../helpers/harness.js';

/*
 * "No readings" (no_data) repeats every hour until someone taps "On it". Owner's decisions: after the first day of an episode, SMS at
 * most once a day (6 Oct 2026); on the first day, SMS at most every 3 hours instead of every hour (8 Oct 2026, PR-12 / AUD-073) – the plan's
 * monthly SMS limit must not run out on one broken sensor. Telegram and push keep repeating every hour; the first alarm of an episode
 * always goes by SMS.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const MIN = 60_000;
const HOUR = 60 * MIN;
const SMS_NUMBER = '+48500100200';
const PUSH = { endpoint: 'https://fcm.googleapis.com/fcm/send/kamil-phone', keys: { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) }, device: 'iPhone' };

/** a trial person with Kamil (the account owner) on push, SMS and Telegram; quiet hours off */
async function setup() {
  h = await createHarness({ env: CHANNELS_ENV });
  const u = await h.signup();
  const subdomain = `sd${Math.random().toString(36).slice(2, 8)}`;
  const r = await h.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await h.queue.drain();
  await pollGlucose(h.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await h.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: PUSH })).status).toBe(200);
  const owner = ((await h.api('GET', '/v1/me/alerts', { token: u.token })).json.recipients as { id: string; isOwner: boolean }[]).find((x) => x.isOwner)!;
  expect((await h.api('PATCH', `/v1/me/alerts/recipients/${owner.id}`, { token: u.token, body: { name: 'Kamil' } })).status).toBe(200);
  expect((await h.api('POST', `/v1/me/alerts/recipients/${owner.id}/channels`, { token: u.token, body: { kind: 'sms', address: '+48 500 100 200' } })).status).toBe(201);
  await h.confirmChannels();
  const link = await h.api('POST', '/v1/me/alerts/telegram/link', { token: u.token, body: { recipientId: owner.id } });
  h.telegram.push({ chatId: '111', name: 'Kamil', text: `/start ${new URL(link.json.url).searchParams.get('start')!}` });
  expect((await pollTelegram(h.ctx)).linked).toBe(1);

  // the sensor stops: Nightscout keeps what it has, nothing newer arrives
  const stoppedAt = h.clock.now().getTime() - MIN;
  const get = h.nightscout.get.bind(h.nightscout);
  h.nightscout.get = async (i, path) => {
    const out = await get(i, path);
    return path.startsWith('/api/v1/entries') && Array.isArray(out) ? out.filter((e: Record<string, unknown>) => Number(e.date) <= stoppedAt) : out;
  };
  const resume = () => { h!.nightscout.get = get; };
  return { hh: h, instanceId: r.json.instanceId as string, resume };
}

/** one care tick an hour later; what went out in it */
async function hour(hh: Harness) {
  const before = { sms: hh.sms.sent.length, tg: hh.telegram.sent.filter((m) => m.chatId === '111').length, push: hh.push.sent.length };
  hh.clock.advance(HOUR);
  await pollGlucose(hh.ctx);
  await evaluateAlerts(hh.ctx);
  await flushAlerts(hh.ctx);
  return {
    sms: hh.sms.sent.slice(before.sms),
    tg: hh.telegram.sent.filter((m) => m.chatId === '111').length - before.tg,
    push: hh.push.sent.length - before.push,
  };
}

const noDataRows = async (hh: Harness, instanceId: string) =>
  (await hh.ctx.db.query(`SELECT id, value, sms, telegram, push, status FROM alert_log WHERE instance_id=$1 AND rule='no_data' ORDER BY id`, [instanceId])).rows as
    { id: string; value: number; sms: boolean; telegram: boolean; push: boolean; status: string }[];

describe('no_data: SMS every 3 h on the first day of an episode, then at most once a day', () => {
  it('first day: SMS every 3 h (the first alarm, then hours 4 and 7), Telegram and push every hour', async () => {
    const { hh, instanceId } = await setup();
    const perHour: { sms: number; tg: number; push: number }[] = [];
    for (let k = 1; k <= 7; k++) {
      const out = await hour(hh);
      perHour.push({ sms: out.sms.length, tg: out.tg, push: out.push });
    }
    expect(perHour.map((x) => x.sms)).toEqual([1, 0, 0, 1, 0, 0, 1]);
    expect(perHour.map((x) => x.tg)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(perHour.map((x) => x.push)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect((await noDataRows(hh, instanceId)).map((x) => x.sms)).toEqual([true, false, false, true, false, false, true]);
  }, 60_000);

  // CHANGE (PR-12, owner's decision 8 Oct 2026): on day 1 SMS went every hour (hours 1–24, then 48); now every 3 h (1, 4, …, 22), then 24 h after the last one (46)
  it('50 h without readings: SMS every 3 h on day 1, then once per 24 h; Telegram and push every hour; the age grows; "1" pauses the repeats for 30 min; "alarm over" without SMS', async () => {
    const { hh, instanceId, resume } = await setup();
    const perHour: { sms: number; tg: number; push: number; smsText: string | null }[] = [];
    for (let k = 1; k <= 50; k++) {
      const out = await hour(hh);
      perHour.push({ sms: out.sms.length, tg: out.tg, push: out.push, smsText: out.sms[0]?.text ?? null });
    }
    // the episode starts in hour 1 (no reading for 61 min); SMS every 3 h on day 1 (hours 1, 4, …, 22), then 24 h after the last SMS (hour 46)
    const smsHours = perHour.flatMap((x, i) => (x.sms ? [i + 1] : []));
    const day1 = Array.from({ length: 8 }, (_, i) => 1 + 3 * i);
    expect(smsHours).toEqual([...day1, 46]);
    expect(perHour.every((x) => x.sms <= 1)).toBe(true);
    expect(perHour.map((x) => x.tg)).toEqual(Array.from({ length: 50 }, () => 1));
    expect(perHour.map((x) => x.push)).toEqual(Array.from({ length: 50 }, () => 1));
    const rows = await noDataRows(hh, instanceId);
    expect(rows).toHaveLength(50);
    expect(rows.every((x) => x.telegram && x.push && x.status === 'sent')).toBe(true);
    expect(rows.map((x) => x.sms)).toEqual(Array.from({ length: 50 }, (_, i) => day1.includes(i + 1) || i + 1 === 46));
    // the age in the alarm keeps growing (minutes since the last reading), also in the daily SMS
    expect(rows.every((x, i) => i === 0 || x.value === rows[i - 1]!.value + 60)).toBe(true);
    const age = (t: string | null) => Number(/(\d+) min/.exec(t ?? '')?.[1]);
    expect(age(perHour[45]!.smsText)).toBe(rows[45]!.value);
    expect(age(perHour[45]!.smsText)).toBe(age(perHour[21]!.smsText) + 24 * 60);

    // "1" in reply to the daily SMS: the repeats pause for 30 min (AUD-007 – the acknowledgement expires while the condition lasts), so the
    // next hourly check sends again on Telegram and push; SMS stays at once a day
    expect((await handleSmsInbound(hh.ctx, { sid: 'SMack', from: SMS_NUMBER, body: '1' })).handled).toMatch(/^ack:ok:acked/);
    expect((await hh.ctx.db.query(`SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule='no_data'`, [instanceId])).rows[0].acked_by).not.toBeNull();
    for (let k = 0; k < 3; k++) expect(await hour(hh)).toEqual({ sms: [], tg: 1, push: 1 });
    expect(await noDataRows(hh, instanceId)).toHaveLength(53);

    // readings come back: "alarm over" on Telegram and push, without SMS (as before)
    resume();
    const back = await hour(hh);
    expect(back.sms).toEqual([]);
    expect(back.tg).toBe(1);
    const resolved = (await hh.ctx.db.query(`SELECT sms, telegram, push, status FROM alert_log WHERE instance_id=$1 AND rule='resolved' AND of_rule='no_data'`, [instanceId])).rows;
    expect(resolved).toEqual([{ sms: false, telegram: true, push: true, status: 'sent' }]);
  }, 180_000);

  it('the daily SMS that was not delivered (Twilio "undelivered") is tried again in the next hourly repeat, then the daily rhythm goes on', async () => {
    const { hh, instanceId } = await setup();
    const smsHours: number[] = [];
    for (let k = 1; k <= 52; k++) {
      const out = await hour(hh);
      if (out.sms.length) smsHours.push(k);
      // Twilio's status callback reports the hour-46 SMS (the first daily one) as undelivered
      if (k === 46) {
        expect(out.sms).toHaveLength(1);
        expect(await updateDeliveryByProvider(hh.ctx.db, out.sms[0]!.providerRef, { status: 'failed', error: 'undelivered' }, hh.clock.now())).toBe(true);
      }
    }
    expect(smsHours).toEqual([...Array.from({ length: 8 }, (_, i) => 1 + 3 * i), 46, 47]);
    expect((await noDataRows(hh, instanceId)).map((x) => x.sms).slice(45)).toEqual([true, true, false, false, false, false, false]);
  }, 180_000);
});
