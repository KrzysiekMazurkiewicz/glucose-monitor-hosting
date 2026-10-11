import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlerts, flushAlerts, notifyRecipients, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Alarmy po niemiecku (polecenie właściciela 11.10.2026): odbiorca z językiem `de` w polskim koncie dostaje wszystko po niemiecku – powitanie bota,
 * alarm, przyciski, odpowiedź na przycisk, dopisek „X kümmert sich darum” w swojej kopii i notki do rodziny – a reszta rodziny dalej po polsku.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const OMA_CHAT = '8001';
const TOMEK_CHAT = '8002';

async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `de${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${r.json.subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  const accountId = (await hh.ctx.db.query('SELECT id FROM accounts WHERE email=$1', [u.email])).rows[0].id as string;
  return { ...u, accountId, instanceId: r.json.instanceId as string };
}

/** odbiorca z językiem (albo bez: jak konto) i jego czat Telegrama */
async function recipient(hh: Harness, token: string, name: string, chatId: string, locale: string | null) {
  const made = await hh.api('POST', '/v1/me/alerts/recipients', { token, body: { name, locale } });
  expect(made.status).toBe(201);
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token, body: { recipientId: made.json.id } });
  hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  return made.json.id as string;
}

const toChat = (hh: Harness, chatId: string, from = 0) => hh.telegram.sent.slice(from).filter((m) => m.chatId === chatId);

describe('alarmy po niemiecku w polskim koncie', () => {
  it('babcia z niemieckim dostaje wszystko po niemiecku, tata bez ustawienia – po polsku (jak konto)', async () => {
    h = await createHarness();
    const a = await family(h);
    await recipient(h, a.token, 'Oma Erika', OMA_CHAT, 'de');
    await recipient(h, a.token, 'Tomek', TOMEK_CHAT, null);

    // powitanie bota w języku osoby, dla której był link
    expect(toChat(h, OMA_CHAT)[0]!.text).toContain('Mit GlucareHub verbunden.');
    expect(toChat(h, OMA_CHAT)[0]!.text).toContain('✋ <b>Ich kümmere mich</b>');
    expect(toChat(h, TOMEK_CHAT)[0]!.text).toContain('Połączono z GlucareHub.');

    // niski cukier: treść i przyciski w języku każdego czatu
    const from = h.telegram.sent.length;
    const now = h.clock.now().getTime();
    const readings = [80, 66, 62].map((v, i) => [now - 60_000 - (2 - i) * 300_000, v, 'FortyFiveDown']);
    await h.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [a.instanceId, JSON.stringify(readings)]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const alarm = (await h.ctx.db.query(`SELECT id FROM alert_log WHERE instance_id=$1 AND rule='low' ORDER BY id DESC LIMIT 1`, [a.instanceId])).rows[0] as { id: string };
    const oma = toChat(h, OMA_CHAT, from);
    const tomek = toChat(h, TOMEK_CHAT, from);
    expect(oma).toHaveLength(1);
    expect(oma[0]!.text).toContain('· niedriger Zucker</b>');
    expect(oma[0]!.text).toContain('Messwert vor 1 Min.');
    expect(oma[0]!.buttons.map((b) => b.text)).toEqual(['✋ Ich kümmere mich (60 Min.)', '😴 Schlummern 15 Min.']);
    expect(tomek[0]!.text).toContain('· niski cukier</b>');
    expect(tomek[0]!.buttons.map((b) => b.text)).toEqual(['✋ Zajmuję się (60 min)', '😴 Drzemka 15 min']);

    // babcia klika „Ich kümmere mich”: odpowiedź po niemiecku, a dopisek w każdej kopii w języku tej kopii
    const omaMessage = h.telegram.sent.indexOf(oma[0]!) + 1;
    const tomekMessage = h.telegram.sent.indexOf(tomek[0]!) + 1;
    h.telegram.push({ chatId: OMA_CHAT, name: 'Oma Erika', callback: { id: 'cb-oma', data: `a:${alarm.id}`, messageId: omaMessage } });
    await pollTelegram(h.ctx);
    expect(h.telegram.answers.at(-1)).toEqual({ id: 'cb-oma', text: 'Gespeichert: Du kümmerst dich darum. Wiederholungen pausieren 60 Min.' });
    const edits = (chat: string, mid: number) => h!.telegram.edits.filter((e) => e.chatId === chat && e.messageId === mid);
    expect(edits(OMA_CHAT, omaMessage).at(-1)!.text).toMatch(/\n✋ Oma Erika kümmert sich seit \d\d:\d\d darum$/);
    expect(edits(OMA_CHAT, omaMessage).at(-1)!.buttons.map((b) => b.text)).toEqual(['Rückgängig']);
    expect(edits(TOMEK_CHAT, tomekMessage).at(-1)!.text).toMatch(/\n✋ Oma Erika zajmuje się od \d\d:\d\d$/);
  });

  it('wiadomości do rodziny (raport z nocy, limit SMS) składane w języku każdego odbiorcy', async () => {
    h = await createHarness();
    const a = await family(h);
    await recipient(h, a.token, 'Oma Erika', OMA_CHAT, 'de');
    await recipient(h, a.token, 'Tomek', TOMEK_CHAT, null);
    const from = h.telegram.sent.length;
    expect(await notifyRecipients(h.ctx, a.accountId, null, { build: (loc) => ({ html: `<b>${loc}</b>`, title: loc }) })).toBe(2);
    expect(toChat(h, OMA_CHAT, from).map((m) => m.text)).toEqual(['<b>de</b>']);
    expect(toChat(h, TOMEK_CHAT, from).map((m) => m.text)).toEqual(['<b>pl</b>']);
  });
});
