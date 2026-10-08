import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { renderMail } from '../../src/infra/mail-templates.js';
import { actionToken } from '../../src/services/alert-channels.js';
import { evaluateAlerts, flushAlerts, handleSmsInbound } from '../../src/services/alerts.js';
import { flushOutbox } from '../../src/services/outbox.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { runMaintenanceTick } from '../../src/orchestrator/scheduler.js';
import { withTx } from '../../src/db.js';
import { eraseAccount } from '../../src/services/retention.js';
import { CHANNELS_ENV, createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-006 (PR-13): kanał e-mail i SMS odbiorcy dostaje alarmy dopiero po potwierdzeniu na tym adresie (e-mail: link z jednorazowym tokenem, SMS: kod z limitem
 * prób); akcje z linku i odpowiedzi SMS tylko z potwierdzonego kanału; mail alarmu z linkiem wypisu i List-Unsubscribe; limity testów i maili na adres.
 * Kanały sprzed migracji 056 (decyzja właściciela 8.10.2026): alarmy idą dalej, jedna prośba o potwierdzenie, po 14 dniach bez potwierdzenia kanał wyłączony.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `vf${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card' },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  // bardzo niski cukier także e-mailem i SMS-em (domyślnie e-mail ma tylko brak danych i koniec sensora)
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: true, sms: true, push: true }] } })).status).toBe(200);
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain, q };
}
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
/** nowy epizod bardzo niskiego cukru: koniec poprzedniego (odczyty w normie), potem spadek; wysyłka i outbox */
async function alarm(hh: Harness, instanceId: string) {
  await setReadings(hh, instanceId, [120, 130, 140, 150]);
  await evaluateAlerts(hh.ctx);
  await flushAlerts(hh.ctx);
  hh.clock.advance(5 * 60_000);
  await setReadings(hh, instanceId, [90, 75, 62, 52]);
  await evaluateAlerts(hh.ctx);
  await flushAlerts(hh.ctx);
  await flushOutbox(hh.ctx);
  return (await hh.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule='urgent_low' ORDER BY id DESC LIMIT 1`, [instanceId])).rows[0];
}
const alertMails = (hh: Harness, to: string) => hh.mailer.sent.filter((m) => m.template === 'glucose_alert' && m.to === to);
const deliveriesOf = async (hh: Harness, alertId: string) => (await hh.ctx.db.query('SELECT kind, status, recipient_name, error FROM alert_deliveries WHERE alert_id=$1 ORDER BY id', [alertId])).rows as { kind: string; status: string; recipient_name: string; error: string | null }[];
const channelOf = async (hh: Harness, token: string, name: string, kind: string) => {
  const r = ((await hh.api('GET', '/v1/me/alerts', { token })).json.recipients as any[]).find((x) => x.name === name)!;
  return { recipientId: r.id as string, ...(r.channels as any[]).find((c) => c.kind === kind)! };
};
const tokenFromLink = (link: string) => new URLSearchParams(link.split('?')[1] ?? '').get('token')!;

describe('AUD-006: potwierdzanie kanałów e-mail i SMS odbiorców', () => {
  it('nowy e-mail odbiorcy → alarm nie wychodzi przed kliknięciem linku; po potwierdzeniu alarm wychodzi', async () => {
    h = await createHarness();
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'Babcia@Example.test' } } })).status).toBe(201);
    let ch = await channelOf(h, a.token, 'Babcia', 'email');
    expect(ch).toMatchObject({ verified: false, verifyStatus: 'pending' });
    expect(ch.verifySentAt).toBe(h.clock.now().toISOString());
    // prośba o potwierdzenie: tylko link (bez imienia osoby, wartości, adresu konta)
    await flushOutbox(h.ctx);
    const ask = h.mailer.sent.filter((m) => m.template === 'alert_channel_verification');
    expect(ask).toHaveLength(1);
    expect(ask[0]!.to).toBe('babcia@example.test');
    expect(Object.keys(ask[0]!.payload).sort()).toEqual(['expiresInDays', 'link', 'locale']);
    expect(String(ask[0]!.payload.link)).toMatch(/\/#\/alerts\/confirm\?token=[A-Za-z0-9_-]{43}$/);
    const rendered = renderMail(ask[0]!);
    expect(`${rendered.subject}\n${rendered.text}`).not.toMatch(new RegExp(a.subdomain, 'i'));
    expect(rendered.text).not.toContain(a.email);

    const first = await alarm(h, a.instanceId);
    expect(alertMails(h, 'babcia@example.test')).toHaveLength(0);
    expect(await deliveriesOf(h, first.id)).toContainEqual({ kind: 'email', status: 'skipped', recipient_name: 'Babcia', error: 'unverified' });

    const token = tokenFromLink(String(ask[0]!.payload.link));
    const ok = await h.api('POST', '/v1/alerts/confirm', { body: { token } });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ ok: true, kind: 'email' });
    expect((await h.api('POST', '/v1/alerts/confirm', { body: { token } })).json.code).toBe('token_used');
    expect((await h.api('POST', '/v1/alerts/confirm', { body: { token: 'x'.repeat(43) } })).json.code).toBe('invalid_token');
    ch = await channelOf(h, a.token, 'Babcia', 'email');
    expect(ch).toMatchObject({ verified: true, verifyStatus: 'verified', enabled: true });
    expect((await h.ctx.db.query(`SELECT action FROM audit_log WHERE action='alerts.channel_verified'`)).rowCount).toBe(1);

    h.clock.advance(30 * 60_000);
    const second = await alarm(h, a.instanceId);
    const mails = alertMails(h, 'babcia@example.test');
    expect(mails).toHaveLength(1);
    expect(String(mails[0]!.payload.ackUrl)).toContain('/alerts/act?token=');
    expect(await deliveriesOf(h, second.id)).toContainEqual({ kind: 'email', status: 'sent', recipient_name: 'Babcia', error: null });
  });

  it('link potwierdzający wygasa po 7 dniach; adres konta dodany jako kanał właściciela jest potwierdzony od razu (AUD-001), bez prośby', async () => {
    h = await createHarness();
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ja', channel: { kind: 'email', address: a.email.toUpperCase() } } })).status).toBe(201);
    expect(await channelOf(h, a.token, 'Ja', 'email')).toMatchObject({ verified: true, verifyStatus: 'verified' });
    await flushOutbox(h.ctx);
    const ask = h.mailer.sent.filter((m) => m.template === 'alert_channel_verification');
    expect(ask.map((m) => m.to)).toEqual(['babcia@example.test']);
    h.clock.advance(7 * 86_400_000 + 60_000);
    expect((await h.api('POST', '/v1/alerts/confirm', { body: { token: tokenFromLink(String(ask[0]!.payload.link)) } })).json.code).toBe('token_expired');
    expect(await channelOf(h, await h.tokenFor(a.accountId), 'Babcia', 'email')).toMatchObject({ verified: false, verifyStatus: 'pending' });
    // anonimizacja konta (RODO) usuwa też prośby (skróty adresów)
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM alert_channel_verifications')).rows[0].n).toBe(1);
    await withTx(h.ctx.db, (tx) => eraseAccount(tx, a.accountId, h!.clock.now()));
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM alert_channel_verifications')).rows[0].n).toBe(0);
  });

  it('5 błędnych kodów SMS → blokada; nowy kod (ponowne wysłanie z limitem) potwierdza numer, potem alarm wychodzi SMS-em', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48 600 100 200' } } })).status).toBe(201);
    expect(h.sms.sent).toHaveLength(1);
    const codeSms = h.sms.sent[0]!;
    expect(codeSms.to).toBe('+48600100200');
    const code = /\b(\d{6})\b/.exec(codeSms.text)![1]!;
    expect(codeSms.text).not.toMatch(new RegExp(`Ola|${a.subdomain}`, 'i'));
    const ch = await channelOf(h, a.token, 'Ola', 'sms');
    const url = `/v1/me/alerts/recipients/${ch.recipientId}/channels/${ch.id}`;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 1; i <= 4; i++) {
      const r = await h.api('POST', `${url}/verify`, { token: a.token, body: { code: wrong } });
      expect(r.status).toBe(422);
      expect(r.json).toMatchObject({ code: 'invalid_code', attemptsLeft: 5 - i });
    }
    const fifth = await h.api('POST', `${url}/verify`, { token: a.token, body: { code: wrong } });
    expect(fifth.status).toBe(409);
    expect(fifth.json.code).toBe('code_locked');
    const late = await h.api('POST', `${url}/verify`, { token: a.token, body: { code } });
    expect(late.status).toBe(409);
    expect(late.json.code).toBe('code_locked');
    expect(await channelOf(h, a.token, 'Ola', 'sms')).toMatchObject({ verified: false, verifyStatus: 'pending' });

    // ponowne wysłanie: najwyżej raz na minutę
    expect((await h.api('POST', `${url}/resend`, { token: a.token })).json.code).toBe('verification_resend_throttled');
    h.clock.advance(61_000);
    const resent = await h.api('POST', `${url}/resend`, { token: a.token });
    expect(resent.status).toBe(202);
    expect(h.sms.sent).toHaveLength(2);
    const code2 = /\b(\d{6})\b/.exec(h.sms.sent[1]!.text)![1]!;
    const ok = await h.api('POST', `${url}/verify`, { token: a.token, body: { code: code2 } });
    expect(ok.status).toBe(200);
    expect(ok.json.channels.find((c: any) => c.id === ch.id)).toMatchObject({ verified: true, verifyStatus: 'verified' });

    const row = await alarm(h, a.instanceId);
    expect(h.sms.sent.length).toBeGreaterThan(2); // bardzo niski i niski cukier (SMS domyślnie przy obu)
    expect(new Set(h.sms.sent.slice(2).map((s) => s.to))).toEqual(new Set(['+48600100200']));
    expect(await deliveriesOf(h, row.id)).toContainEqual({ kind: 'sms', status: 'sent', recipient_name: 'Ola', error: null });
  });

  it('ack z linku niepotwierdzonego kanału → rejected (nic nie zapisane); „1” SMS-em z niepotwierdzonego numeru → unverified; STOP działa zawsze', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    const row = await alarm(h, a.instanceId);
    const babcia = await channelOf(h, a.token, 'Babcia', 'email');
    const act = await h.api('POST', '/v1/alerts/act', { body: { token: actionToken(h.config.jwtSecret, row.id, babcia.id, h.clock.now()), action: 'ack' } });
    expect(act.status).toBe(200);
    expect(act.json).toMatchObject({ ok: false, reason: 'unverified' });
    expect((await h.ctx.db.query(`SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0].acked_by).toBeNull();
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_events WHERE alert_id=$1 AND action='ack'`, [row.id])).rows[0].n).toBe(0);
    // numer niepotwierdzony nie dostał alarmu, a jego „1” nie zatrzymuje ponowień
    await h.ctx.db.query(`INSERT INTO alert_deliveries(alert_id, account_id, channel_id, kind, recipient_name, status, at, updated_at) SELECT $1, $2, id, 'sms', 'Ola', 'sent', $3, $3 FROM alert_channels WHERE kind='sms'`, [row.id, a.accountId, h.clock.now()]);
    const reply = await handleSmsInbound(h.ctx, { sid: 'SM-unverified-1', from: '+48600100200', body: '1' });
    expect(reply.handled).toBe('unverified');
    expect(reply.reply).toMatch(/potwierdz/i);
    expect((await h.ctx.db.query(`SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0].acked_by).toBeNull();
    expect((await handleSmsInbound(h.ctx, { sid: 'SM-unverified-2', from: '+48600100200', body: 'STOP' })).handled).toBe('stopped');
  });

  it('21. test w dobie → 429 test_daily_limit (Retry-After); po dobie znowu można', async () => {
    h = await createHarness();
    const a = await trial(h);
    for (let i = 0; i < 20; i++) {
      expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
      h.clock.advance(61_000);
    }
    const r = await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    expect(r.status).toBe(429);
    expect(r.json.code).toBe('test_daily_limit');
    expect(Number(r.headers['retry-after'])).toBe(r.json.retryAfterSeconds);
    expect(r.json.retryAfterSeconds).toBeGreaterThan(0);
    h.clock.advance(r.json.retryAfterSeconds * 1000);
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: await h.tokenFor(a.accountId) })).status).toBe(202);
  });

  it('test pomija niepotwierdzony e-mail i SMS (w historii: pominięte, niepotwierdzony)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    const sent = h.sms.sent.length;
    const t = await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    expect(t.status).toBe(202);
    await flushOutbox(h.ctx);
    expect(alertMails(h, 'babcia@example.test')).toHaveLength(0);
    expect(h.sms.sent).toHaveLength(sent);
    const d = await deliveriesOf(h, t.json.id);
    expect(d).toContainEqual({ kind: 'email', status: 'skipped', recipient_name: 'Babcia', error: 'unverified' });
    expect(d).toContainEqual({ kind: 'sms', status: 'skipped', recipient_name: 'Ola', error: 'unverified' });
  });

  it('mail alarmu ma List-Unsubscribe (one-click), link wypisu; wypis wyłącza kanał i zapisuje audyt; kolejny alarm nie idzie na ten adres', async () => {
    h = await createHarness();
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    await flushOutbox(h.ctx);
    const ask = h.mailer.sent.find((m) => m.template === 'alert_channel_verification')!;
    expect((await h.api('POST', '/v1/alerts/confirm', { body: { token: tokenFromLink(String(ask.payload.link)) } })).status).toBe(200);
    await alarm(h, a.instanceId);
    const [mail] = alertMails(h, 'babcia@example.test');
    const r = renderMail(mail!);
    expect(r.headers?.['List-Unsubscribe']).toMatch(/^<https?:\/\/[^>]+\/v1\/alerts\/unsubscribe\?token=[^>]+>$/);
    expect(r.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(String(mail!.payload.unsubscribeUrl)).toMatch(/\/#\/alerts\/unsubscribe\?token=/);
    expect(r.text).toContain(String(mail!.payload.unsubscribeUrl));
    // mail do właściciela konta: List-Unsubscribe prowadzi do ustawień powiadomień (bez one-click)
    const own = renderMail(alertMails(h, a.email)[0]!);
    expect(own.headers?.['List-Unsubscribe']).toMatch(/\/dashboard\/alerts>$/);
    expect(own.headers?.['List-Unsubscribe-Post']).toBeUndefined();

    // one-click jak klient pocztowy (RFC 8058): POST formularza na adres z nagłówka
    const target = new URL(r.headers!['List-Unsubscribe']!.slice(1, -1));
    const res = await h.app.inject({ method: 'POST', url: `${target.pathname}${target.search}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    expect(res.statusCode).toBe(200);
    expect(await channelOf(h, a.token, 'Babcia', 'email')).toMatchObject({ enabled: false, verified: false, verifyStatus: 'unsubscribed' });
    const au = (await h.ctx.db.query(`SELECT actor_type, entity_id, meta FROM audit_log WHERE action='alerts.channel_unsubscribed'`)).rows;
    expect(au).toEqual([{ actor_type: 'system', entity_id: a.accountId, meta: { channel: 'email' } }]);
    // ponowny wypis (strona z linku) – bez zmian i bez drugiego wpisu audytu
    expect((await h.api('POST', '/v1/alerts/unsubscribe', { body: { token: target.searchParams.get('token') } })).json).toEqual({ ok: true });
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='alerts.channel_unsubscribed'`)).rows[0].n).toBe(1);
    expect((await h.api('POST', '/v1/alerts/unsubscribe', { body: { token: 'u1.nope' } })).json.code).toBe('invalid_token');

    h.clock.advance(30 * 60_000);
    await alarm(h, a.instanceId);
    expect(alertMails(h, 'babcia@example.test')).toHaveLength(1);
  });

  it('dzienny limit maili alarmowych na adres: ponad limit e-mail jest pominięty (email_daily_limit), reszta kanałów bez zmian', async () => {
    h = await createHarness({ env: { ALERT_EMAIL_DAILY_LIMIT: '2' } });
    const a = await trial(h);
    for (let i = 0; i < 3; i++) {
      await alarm(h, a.instanceId);
      h.clock.advance(30 * 60_000);
    }
    expect(alertMails(h, a.email)).toHaveLength(2);
    const last = (await h.ctx.db.query(`SELECT id FROM alert_log WHERE instance_id=$1 AND rule='urgent_low' ORDER BY id DESC LIMIT 1`, [a.instanceId])).rows[0];
    expect(await deliveriesOf(h, last.id)).toContainEqual({ kind: 'email', status: 'skipped', recipient_name: a.email, error: 'email_daily_limit' });
  });

  it('istniejący kanał sprzed migracji: alarmy dalej idą, jedna prośba o potwierdzenie, po 14 dniach bez potwierdzenia – wyłączony (audyt, panel)', async () => {
    h = await createHarness();
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    // jak migracja 056: kanał niepotwierdzony sprzed niej, bez prośby
    await h.ctx.db.query(`DELETE FROM alert_channel_verifications`);
    await h.ctx.db.query(`DELETE FROM email_outbox WHERE template='alert_channel_verification'`);
    await h.ctx.db.query(`UPDATE alert_channels SET verify_grace=true, verify_sent_at=NULL, verify_deadline=NULL WHERE kind='email'`);
    expect(await channelOf(h, a.token, 'Babcia', 'email')).toMatchObject({ verified: false, verifyStatus: 'grace', verifyDeadline: null });

    await runMaintenanceTick(h.ctx);
    await runMaintenanceTick(h.ctx);
    const asks = h.mailer.sent.filter((m) => m.template === 'alert_channel_verification');
    expect(asks.map((m) => m.to)).toEqual(['babcia@example.test']);
    const deadline = new Date(h.clock.now().getTime() + 14 * 86_400_000).toISOString();
    expect(await channelOf(h, a.token, 'Babcia', 'email')).toMatchObject({ verifyStatus: 'grace', verifyDeadline: deadline, enabled: true });

    // w okresie przejściowym alarm idzie (bez „Zajmuję się” – akcje tylko z potwierdzonego kanału)
    await alarm(h, a.instanceId);
    const mails = alertMails(h, 'babcia@example.test');
    expect(mails).toHaveLength(1);
    expect(mails[0]!.payload.ackUrl).toBeUndefined();

    h.clock.advance(14 * 86_400_000 + 60_000);
    await runMaintenanceTick(h.ctx);
    expect(await channelOf(h, await h.tokenFor(a.accountId), 'Babcia', 'email')).toMatchObject({ verifyStatus: 'lapsed', enabled: false });
    expect((await h.ctx.db.query(`SELECT actor_type, entity_id, meta FROM audit_log WHERE action='alerts.channel_unverified_disabled'`)).rows)
      .toEqual([{ actor_type: 'system', entity_id: a.accountId, meta: { channel: 'email' } }]);
    expect(h.mailer.sent.filter((m) => m.template === 'alert_channel_verification')).toHaveLength(1);
    await alarm(h, a.instanceId);
    expect(alertMails(h, 'babcia@example.test')).toHaveLength(1);
  });
});
