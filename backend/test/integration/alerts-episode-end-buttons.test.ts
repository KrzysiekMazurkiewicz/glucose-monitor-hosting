import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { actionToken } from '../../src/services/alert-channels.js';
import { actWithToken, evaluateAlerts, flushAlerts, flushFollowups, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-065, druga część: po „koniec alarmu” kopie alarmów epizodu w Telegramie tracą „Zajmuję się” i „Drzemkę” (zostaje „Otwórz wykres”)
 * i dostają godzinę końca. Edycje robi krok następstw (`flushFollowups`) po wysyłce alarmów, raz na epizod; stary przycisk dalej
 * odpowiada „Ten alarm już minął.”. Alarm testowy nie ma epizodu – bez zmian.
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const MIN = 60_000;
const APP = { APP_URL: 'https://app.example.com' };
const CHART = { text: '📈 Otwórz wykres', url: 'https://app.example.com/dashboard/today' };
async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `ee${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  for (const [chatId, name] of [['111', 'Kamil'], ['222', 'Ola']]) {
    const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token });
    hh.telegram.push({ chatId: chatId!, name: name!, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
    await pollTelegram(hh.ctx);
  }
  return { ...u, instanceId: r.json.instanceId as string, q };
}
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const logOf = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;
const stateOf = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query('SELECT * FROM alert_state WHERE instance_id=$1 AND rule=$2', [instanceId, rule])).rows[0];
const press = async (hh: Harness, chatId: string, name: string, data: string) => {
  const id = `cb${randomUUID().slice(0, 6)}`;
  hh.telegram.push({ chatId, name, callback: { id, data } });
  await pollTelegram(hh.ctx);
  return hh.telegram.answers.find((x) => x.id === id)?.text;
};
const tick = async (hh: Harness) => { await evaluateAlerts(hh.ctx); await flushAlerts(hh.ctx); };
/** tylko „bardzo niski” (52 mg/dL to też „niski”), żeby liczyć wiadomości jednego alarmu */
const onlyUrgent = (hh: Harness, a: { token: string; q: string }) => hh.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: false, telegram: true, email: false }] } });

/** kopie alarmu w Telegramie wg wiersza alert_log: czat, message_id (atrapa: pozycja w `sent`, 1-based), treść z chwili wysyłki */
const copiesOf = (row: { delivery: { chats?: Record<string, string>; messages?: Record<string, string> } | null }) =>
  Object.entries(row.delivery?.chats ?? {}).map(([mid, chat]) => ({ mid: Number(mid), chat, text: row.delivery!.messages![mid]! }));
const now = (hh: Harness, mid: number) => ({ text: hh.telegram.sent[mid - 1]!.text, buttons: hh.telegram.sent[mid - 1]!.buttons });
const editsOf = (hh: Harness, mids: number[]) => hh.telegram.edits.filter((e) => mids.includes(e.messageId)).length;
/** czaty, które dostały „koniec alarmu” danej reguły */
const resolvedTo = (hh: Harness, label: string) => hh.telegram.sent.filter((m) => m.text.includes(`koniec alarmu: ${label}`)).map((m) => m.chatId);

describe('Koniec alarmu zdejmuje przyciski z kopii alarmów epizodu (AUD-065)', () => {
  it('alarm → cukier wraca → koniec alarmu: kopie u Kamila i Oli bez a:/s:, z dopiskiem; stary przycisk daje „Ten alarm już minął.”; test bez zmian', async () => {
    h = await createHarness({ env: APP });
    const a = await family(h);
    await onlyUrgent(h, a);
    // alarm testowy z panelu: nie ma epizodu, więc koniec alarmu go nie dotyczy
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
    await flushAlerts(h.ctx);
    const test = (await logOf(h, a.instanceId, 'test'))[0];
    const testCopies = copiesOf(test);
    expect(testCopies).toHaveLength(2);
    const testBefore = testCopies.map((c) => now(h!, c.mid));

    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    h.clock.advance(16 * MIN);
    await setReadings(h, a.instanceId, [55, 52, 50, 49]);
    await tick(h);
    const [first, second] = await logOf(h, a.instanceId, 'urgent_low');
    expect(copiesOf(first)).toHaveLength(2);
    expect(copiesOf(second)).toHaveLength(2);
    // Kamil zajmuje się drugim alarmem (11:16): jego kopia ma „Cofnij”, Oli – sam wykres
    expect(await press(h, '111', 'Kamil', `a:${second.id}`)).toBe('Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 30 min.');

    // 11:21 cukier wraca – koniec epizodu, „koniec alarmu” do obojga, potem krok następstw
    h.clock.advance(5 * MIN);
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await tick(h);
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toBeUndefined();
    expect(resolvedTo(h, 'bardzo niski').sort()).toEqual(['111', '222']);
    await flushFollowups(h.ctx);

    for (const c of copiesOf(first)) expect(now(h, c.mid)).toEqual({ text: `${c.text}\n✅ Alarm minął o 11:21`, buttons: [CHART] });
    for (const c of copiesOf(second)) expect(now(h, c.mid)).toEqual({ text: `${c.text}\n✋ Kamil zajmuje się od 11:16\n✅ Alarm minął o 11:21`, buttons: [CHART] });
    // „koniec alarmu” sam nie ma przycisków; alarm testowy zostaje z przyciskami
    for (const m of h.telegram.sent.filter((x) => x.text.includes('koniec alarmu: bardzo niski'))) expect(m.buttons).toEqual([]);
    expect(testCopies.map((c) => now(h!, c.mid))).toEqual(testBefore);
    expect(testBefore[0]!.buttons.map((b) => b.data ?? b.url)).toEqual([`a:${test.id}`, `s:${test.id}`, CHART.url]);

    // klik w stary przycisk (np. z telefonu, który nie odświeżył wiadomości) – jak dotąd
    expect(await press(h, '222', 'Ola', `a:${first.id}`)).toBe('Ten alarm już minął.');
    expect(await press(h, '222', 'Ola', `s:${second.id}`)).toBe('Ten alarm już minął.');
    expect(await press(h, '111', 'Kamil', `u:${second.id}`)).toBe('Nie da się już cofnąć.');

    // raz na epizod: kolejne przebiegi nic już nie edytują
    const edits = h.telegram.edits.length;
    await tick(h);
    await flushFollowups(h.ctx);
    expect(h.telegram.edits.length).toBe(edits);
  });

  it('nowy epizod tej samej reguły ma przyciski; edycje końca poprzedniego go nie dotykają', async () => {
    h = await createHarness({ env: APP });
    const a = await family(h);
    await onlyUrgent(h, a);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    const old = (await logOf(h, a.instanceId, 'urgent_low'))[0];
    // epizod A kończy się o 11:05; krok następstw nie zdążył przed nowym epizodem B (11:35)
    h.clock.advance(5 * MIN);
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await tick(h);
    h.clock.advance(30 * MIN);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    const cur = (await logOf(h, a.instanceId, 'urgent_low')).at(-1);
    expect(cur.id).not.toBe(old.id);
    const curCopies = copiesOf(cur);
    expect(curCopies).toHaveLength(2);
    const curBefore = curCopies.map((c) => now(h!, c.mid));
    for (const c of curBefore) expect(c.buttons.map((b) => b.data ?? b.url)).toEqual([`a:${cur.id}`, `s:${cur.id}`, CHART.url]);

    await flushFollowups(h.ctx);
    for (const c of copiesOf(old)) expect(now(h, c.mid)).toEqual({ text: `${c.text}\n✅ Alarm minął o 11:05`, buttons: [CHART] });
    expect(curCopies.map((c) => now(h!, c.mid))).toEqual(curBefore);
    expect(editsOf(h, curCopies.map((c) => c.mid))).toBe(0);

    // przyciski B działają, stary przycisk A – nie
    expect(await press(h, '222', 'Ola', `a:${old.id}`)).toBe('Ten alarm już minął.');
    expect(await press(h, '222', 'Ola', `a:${cur.id}`)).toBe('Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 30 min.');
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: 'Ola' });

    // koniec B (11:40): kopie B tracą przyciski, kopii A nikt drugi raz nie edytuje
    const oldEdits = editsOf(h, copiesOf(old).map((c) => c.mid));
    h.clock.advance(5 * MIN);
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await tick(h);
    await flushFollowups(h.ctx);
    for (const c of curCopies) expect(now(h, c.mid)).toEqual({ text: `${c.text}\n✋ Ola zajmuje się od 11:35\n✅ Alarm minął o 11:40`, buttons: [CHART] });
    expect(editsOf(h, copiesOf(old).map((c) => c.mid))).toBe(oldEdits);
  });

  it('błąd edycji nie psuje wysyłki „koniec alarmu”, a ponowienie tej wysyłki nie powtarza edycji', async () => {
    h = await createHarness({ env: APP });
    const a = await family(h);
    await onlyUrgent(h, a);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    const alarm = (await logOf(h, a.instanceId, 'urgent_low'))[0];
    const copies = copiesOf(alarm);
    expect(copies).toHaveLength(2);
    const before = copies.map((c) => now(h!, c.mid));

    // Telegram rzuca przy każdej edycji, a „koniec alarmu” do Oli chwilowo nie dochodzi (ponowienie)
    h.telegram.editThrow = new Error('socket hang up');
    h.telegram.failing.add('222');
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await tick(h);
    let resolved = (await logOf(h, a.instanceId, 'resolved'))[0];
    expect(resolved).toMatchObject({ status: 'queued', attempts: 1 });
    expect(resolvedTo(h, 'bardzo niski')).toEqual(['111']);
    await expect(flushFollowups(h.ctx)).resolves.toMatchObject({ done: expect.any(Number) });
    // edycja próbowana raz na kopię, błąd tylko w logu; kopie zostają, stary przycisk i tak odpowiada „minął”
    expect(editsOf(h, copies.map((c) => c.mid))).toBe(2);
    expect(copies.map((c) => now(h!, c.mid))).toEqual(before);
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM alert_followups WHERE done_at IS NULL')).rows[0].n).toBe(0);
    expect(await press(h, '222', 'Ola', `a:${alarm.id}`)).toBe('Ten alarm już minął.');

    // Telegram wraca: ponowienie „koniec alarmu” dochodzi do Oli, kopii nikt drugi raz nie edytuje
    h.telegram.editThrow = null;
    h.telegram.failing.delete('222');
    h.clock.advance(MIN);
    await flushAlerts(h.ctx);
    resolved = (await logOf(h, a.instanceId, 'resolved'))[0];
    expect(resolved).toMatchObject({ status: 'sent', attempts: 2 });
    expect(resolvedTo(h, 'bardzo niski')).toEqual(['111', '222']);
    await flushFollowups(h.ctx);
    expect(editsOf(h, copies.map((c) => c.mid))).toBe(2);
  });

  it('dyżur i eskalacja: kopie alarmu u osoby na dyżurze i alarmu do wszystkich tracą przyciski', async () => {
    h = await createHarness({ env: APP }); // czwartek 11:00 w Warszawie – dyżur dzienny
    const a = await family(h);
    const rec = (await h.api('GET', '/v1/me/shifts', { token: a.token })).json.recipients.map((r: { id: string }) => r.id);
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, week: Array.from({ length: 7 }, () => ({ day: rec[0], night: rec[1] })) } })).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    await tick(h);
    // bez „Zajmuję się” po 10 min – ten sam alarm do wszystkich
    h.clock.advance(11 * MIN);
    await setReadings(h, a.instanceId, [72, 65, 64, 63]);
    await tick(h);
    const [duty, esc] = await logOf(h, a.instanceId, 'low');
    expect(duty).toMatchObject({ only_recipient: rec[0], escalated: false });
    expect(esc).toMatchObject({ only_recipient: null, escalated: true });
    expect(copiesOf(duty).map((c) => c.chat)).toEqual(['111']);
    expect(copiesOf(esc).map((c) => c.chat).sort()).toEqual(['111', '222']);

    // 11:15 cukier wraca: „koniec alarmu” do wszystkich (po eskalacji), wszystkie kopie bez przycisków
    h.clock.advance(4 * MIN);
    await setReadings(h, a.instanceId, [90, 100, 110, 120]);
    await tick(h);
    await flushFollowups(h.ctx);
    expect(resolvedTo(h, 'niski cukier').sort()).toEqual(['111', '222']);
    for (const c of [...copiesOf(duty), ...copiesOf(esc)]) expect(now(h, c.mid)).toEqual({ text: `${c.text}\n✅ Alarm minął o 11:15`, buttons: [CHART] });
    expect(await press(h, '111', 'Kamil', `a:${duty.id}`)).toBe('Ten alarm już minął.');
  });

  it('notka z akcji przyjętej przez API idzie przed edycjami końca epizodu; budżet czasu dzieli edycje na kolejne przebiegi', async () => {
    h = await createHarness({ env: APP });
    const a = await family(h);
    await onlyUrgent(h, a);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    h.clock.advance(16 * MIN);
    await setReadings(h, a.instanceId, [55, 52, 50, 49]);
    await tick(h);
    const alarms = await logOf(h, a.instanceId, 'urgent_low');
    expect(alarms).toHaveLength(2);
    h.clock.advance(5 * MIN);
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await tick(h);
    const pending = async () => (await h!.ctx.db.query(`SELECT action FROM alert_followups WHERE done_at IS NULL ORDER BY id`)).rows.map((r) => r.action as string);
    expect(await pending()).toEqual(['resolved', 'resolved']);

    // potem Ola potwierdza alarm testowy linkiem (API bez bota): następstwo czeka w kolejce za edycjami końca epizodu
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
    const test = (await logOf(h, a.instanceId, 'test'))[0];
    const ch = (await h.ctx.db.query(`SELECT c.id FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id WHERE r.name='Ola' AND c.kind='telegram'`)).rows[0].id as string;
    const apiCtx = { ...h.ctx, telegram: undefined, sms: undefined, push: undefined };
    expect(await actWithToken(apiCtx, { token: actionToken(h.config.jwtSecret, test.id, ch, h.clock.now()), action: 'ack' })).toMatchObject({ ok: true, reason: 'acked' });
    expect(await pending()).toEqual(['resolved', 'resolved', 'ack']);

    // jeden przebieg na jedno następstwo: najpierw edycje „Ola zajmuje się” pod alarmem testowym
    expect(await flushFollowups(h.ctx, { max: 1 })).toEqual({ done: 1 });
    expect(await pending()).toEqual(['resolved', 'resolved']);
    for (const c of copiesOf(test)) expect(now(h, c.mid).text).toBe(`${c.text}\n✋ Ola zajmuje się od 11:21`);
    // budżet 0: co najmniej jedno następstwo na przebieg, reszta w następnym
    expect(await flushFollowups(h.ctx, { budgetMs: 0 })).toEqual({ done: 1 });
    expect(await pending()).toEqual(['resolved']);
    expect(await flushFollowups(h.ctx, { budgetMs: 0 })).toEqual({ done: 1 });
    expect(await pending()).toEqual([]);
    for (const c of alarms.flatMap(copiesOf)) expect(now(h, c.mid)).toEqual({ text: `${c.text}\n✅ Alarm minął o 11:21`, buttons: [CHART] });
  });
});
