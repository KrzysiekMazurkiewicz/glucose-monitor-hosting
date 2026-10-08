import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLoops, loopSettingsFromEnv } from '../../src/orchestrator/loops.js';
import { runCareTick, runTelegramTick } from '../../src/orchestrator/scheduler.js';
import { checkTelegramBot } from '../../src/orchestrator/telegram-check.js';
import { TelegramApiError } from '../../src/ports.js';
import { actionToken } from '../../src/services/alert-channels.js';
import { actWithToken, evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-008 (cofnięty token bota i konflikt getUpdates widoczne dla operatora), AUD-070 (edycje kopii w Telegramie po commicie, bez blokad stanu alarmu).
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; vi.restoreAllMocks(); });

const HB = 'https://hc.example.test/ping/0b6d6f6e-0000-4000-8000-000000000002';
async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `te${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  hh.nightscout.failing.add(subdomain); // odczyty ustawia test
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${r.json.subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  for (const [chatId, name] of [['111', 'Kamil'], ['222', 'Ola']] as const) {
    const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token });
    hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
    await pollTelegram(hh.ctx);
  }
  return { ...u, instanceId: r.json.instanceId as string };
}
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const lowAlarm = async (hh: Harness, instanceId: string) => {
  await setReadings(hh, instanceId, [90, 80, 72, 65]);
  await evaluateAlerts(hh.ctx);
  await flushAlerts(hh.ctx);
  return (await hh.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule='low' ORDER BY id`, [instanceId])).rows[0];
};
const heartbeat = async (hh: Harness, loop: string) => (await hh.ctx.db.query('SELECT failed_tasks FROM orchestrator_heartbeats WHERE loop=$1', [loop])).rows[0]?.failed_tasks as string[] | undefined;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Bot Telegrama: błędy widoczne dla operatora (AUD-008)', () => {
  it('getUpdates 409 (drugi proces z tym samym tokenem) → błąd pętli telegram w heartbeat, nie „brak wiadomości”', async () => {
    h = await createHarness();
    h.telegram.updatesError = new TelegramApiError('conflict', 'getUpdates', 'Conflict: terminated by other getUpdates request');
    const loop = createLoops(h.ctx, loopSettingsFromEnv({})).find((l) => l.name === 'telegram')!;
    const res = await loop.runOnce();
    expect(res!.errors).toEqual([expect.stringMatching(/^telegram: telegram getUpdates: conflict/)]);
    expect(await heartbeat(h, 'telegram')).toEqual(['telegram']);
    // następny przebieg bez błędu czyści stan
    await loop.runOnce();
    expect(await heartbeat(h, 'telegram')).toEqual([]);
  });

  it('cofnięty token (401): getUpdates i wysyłka alarmu → błąd pętli telegram i zadania alertsFlush, ping /fail, log z regułą i kodem bez treści', async () => {
    h = await createHarness({ env: { ALERTS_HEARTBEAT_URL: HB } });
    const a = await family(h);
    h.telegram.revoked = true;
    const tg = await runTelegramTick(h.ctx);
    expect(tg.errors).toEqual([expect.stringMatching(/^telegram: telegram getUpdates: unauthorized/)]);
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('OK'));
    const warn = vi.fn();
    h.ctx.log = { ...h.ctx.log, warn };
    const rep = await runCareTick(h.ctx);
    expect(rep.errors).toContain('alertsFlush: telegram unauthorized');
    expect(fetch.mock.calls[0]![0]).toBe(`${HB}/fail`);
    const fails = warn.mock.calls.filter(([, msg]) => msg === 'alerts: delivery');
    expect(fails).toHaveLength(2); // Kamil i Ola
    expect(fails[0]![0]).toMatchObject({ rule: 'low', channel: 'telegram', outcome: 'failed', error: 'telegram_unauthorized' });
    // bez wartości glikemii i treści alarmu; identyfikatory (alert_id, instance_id, channel_id, tick) to losowe liczby i UUID-y – nie przeszukujemy ich,
    // bo „65” trafiało się w UUID-zie (test niestabilny)
    const logged = fails.map(([o]) => Object.fromEntries(Object.entries(o as Record<string, unknown>).filter(([k]) => !/_id$|^tick$/.test(k))));
    expect(JSON.stringify(logged)).not.toMatch(/\b65\b|mg\/dL|niski/);
    const row = (await h.ctx.db.query(`SELECT last_error, status FROM alert_log WHERE instance_id=$1 AND rule='low'`, [a.instanceId])).rows[0];
    expect(row).toEqual({ last_error: 'telegram_unauthorized', status: 'queued' }); // ponowienia jak dotąd (limit prób bez zmian)
  });

  it('429 z retry_after: getUpdates – pętla czeka retry_after bez błędu; wysyłka alarmu – ponowienie nie wcześniej niż retry_after', async () => {
    h = await createHarness();
    const a = await family(h);
    h.telegram.updatesError = new TelegramApiError('rate_limited', 'getUpdates', 'Too Many Requests: retry after 37', 37);
    const tg = await runTelegramTick(h.ctx);
    expect(tg).toMatchObject({ errors: [], retryAfterMs: 37_000 });
    const loop = createLoops(h.ctx, loopSettingsFromEnv({})).find((l) => l.name === 'telegram')!;
    h.telegram.updatesError = new TelegramApiError('rate_limited', 'getUpdates', 'Too Many Requests: retry after 12', 12);
    expect(await loop.runOnce()).toEqual({ errors: [], nextInMs: 12_000 });

    h.telegram.sendError = { error: 'rate_limited', retryAfterSec: 120 };
    await lowAlarm(h, a.instanceId);
    const row = (await h.ctx.db.query(`SELECT last_error, next_attempt_at FROM alert_log WHERE instance_id=$1 AND rule='low'`, [a.instanceId])).rows[0];
    expect(row.last_error).toBe('telegram_rate_limited');
    expect(row.next_attempt_at.getTime() - h.clock.now().getTime()).toBeGreaterThanOrEqual(120_000);
  });

  it('getMe przy starcie: cofnięty token → log error z kodem, bez tokenu; działający – bez logu', async () => {
    h = await createHarness();
    const error = vi.fn();
    h.ctx.log = { ...h.ctx.log, error };
    expect(await checkTelegramBot(h.ctx)).toBe(true);
    expect(error).not.toHaveBeenCalled();
    h.telegram.revoked = true;
    expect(await checkTelegramBot(h.ctx)).toBe(false);
    expect(error).toHaveBeenCalledWith({ check: 'telegram', code: 'unauthorized' }, expect.stringContaining('Telegram bot token rejected'));
  });
});

describe('Edycje kopii w Telegramie po zapisie, bez blokad (AUD-070)', () => {
  it('edycja w fake-telegram trwa długo – evaluateAlerts nie czeka na blokadę stanu alarmu', async () => {
    h = await createHarness();
    const a = await family(h);
    const alarm = await lowAlarm(h, a.instanceId);
    h.telegram.editDelayMs = 2_500;
    const before = h.telegram.edits.length;
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'ack-slow', data: `a:${alarm.id}` } });
    const press = pollTelegram(h.ctx);
    while (h.telegram.edits.length === before) await sleep(10); // edycja kopii już trwa
    // cukier wraca – ocena kończy epizod (DELETE alert_state) i nie może czekać na wolny Telegram
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    const t0 = Date.now();
    await evaluateAlerts(h.ctx);
    expect(Date.now() - t0).toBeLessThan(1_000);
    await press;
    expect((await h.ctx.db.query(`SELECT acked_by FROM alert_log WHERE id=$1`, [alarm.id])).rows[0].acked_by).toBe('Kamil');
  });

  it('ack, a zaraz potem undo – końcowa treść kopii odpowiada undo', async () => {
    h = await createHarness();
    const a = await family(h);
    const alarm = await lowAlarm(h, a.instanceId);
    const ids = h.telegram.sent.flatMap((m, i) => (m.buttons.some((b) => b.data === `a:${alarm.id}`) ? [i] : []));
    expect(ids).toHaveLength(2);
    const original = ids.map((i) => ({ text: h!.telegram.sent[i]!.text, buttons: h!.telegram.sent[i]!.buttons }));
    h.telegram.editDelayMs = 300;
    const before = h.telegram.edits.length;
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'ack-race', data: `a:${alarm.id}` } });
    const press = pollTelegram(h.ctx);
    while (h.telegram.edits.length === before) await sleep(5); // edycje „zajmuje się” w toku
    // Kamil cofa linkiem z e-maila (inny kanał, ten sam proces): zapis od razu, edycje kopii po tych z „Zajmuję się”
    const ch = (await h.ctx.db.query(`SELECT c.id FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id WHERE r.name='Kamil' AND c.kind='telegram'`)).rows[0].id as string;
    expect(await actWithToken(h.ctx, { token: actionToken(h.config.jwtSecret, alarm.id, ch, h.clock.now()), action: 'undo' })).toMatchObject({ ok: true, reason: 'undone' });
    await press;
    // każda kopia (Kamila i Oli) wróciła do treści i przycisków alarmu – starsza edycja „zajmuje się” jej nie nadpisała
    expect(ids.map((i) => ({ text: h!.telegram.sent[i]!.text, buttons: h!.telegram.sent[i]!.buttons }))).toEqual(original);
    expect((await h.ctx.db.query(`SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule='low'`, [a.instanceId])).rows[0].acked_by).toBeNull();
  });
});
