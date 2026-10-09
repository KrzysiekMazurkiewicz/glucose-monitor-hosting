import { afterEach, describe, expect, it } from 'vitest';
import { runCareTick } from '../../src/orchestrator/scheduler.js';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { sendNightReports } from '../../src/services/shifts.js';
import { checkoutPerson, createHarness, type Harness } from '../helpers/harness.js';

/*
 * Decyzja właściciela 9.10.2026 (R2B-4): osoba bez ekranu, który ustawia dyżury (`screen_shifts`) albo godziny ciszy (`screen_alerts`, Powiadomienia),
 * nie ma tych ustawień w silniku alarmów – jej alarm idzie od razu do wszystkich odbiorców, bez kolejności dyżuru i bez wyciszenia nocnego. Nic ukrytego
 * przed rodziną nie może wyciszać alarmu. Uprawnienie sprawdzane w chwili oceny (co tick), jak tryby (`screen_modes`, mode-rules.ts).
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

type Person = { token: string; accountId: string; subscriptionId: string; instanceId: string };

/** osoba z instancją: nowe konto (okres próbny) albo kolejna osoba konta `owner` (płatny Standard, checkoutPerson) – obie z wszystkimi ekranami planu */
async function person(hh: Harness, owner?: { token: string; accountId: string }): Promise<Person> {
  const u = owner ?? await hh.signup();
  const subdomain = `ps${Math.random().toString(36).slice(2, 8)}`;
  const r = await checkoutPerson(hh, u.token, { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } });
  expect([201, 202], JSON.stringify(r.json)).toContain(r.status);
  await hh.queue.drain();
  // `json` z h.api to ciało odpowiedzi (any); `as` nazywa typ z kontraktu trasy
  return { token: u.token, accountId: u.accountId, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string };
}

async function join(hh: Harness, token: string, chatId: string, name: string) {
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token });
  hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
  await pollTelegram(hh.ctx);
}

/** ustawienia alarmów osoby (zapis z ekranem, przed jego utratą); bez reguł sprzętu i pętli, które po przestawieniu zegara też by alarmowały */
async function alertSettings(hh: Harness, token: string, p: Person, quiet: { enabled: boolean; muteLow?: boolean }) {
  const off = (rule: string) => ({ rule, enabled: false, telegram: true, email: false });
  const r = await hh.api('PUT', `/v1/me/alerts?subscriptionId=${p.subscriptionId}`, {
    token, body: { quiet: { enabled: quiet.enabled, start: '22:00', end: '07:00', ...(quiet.muteLow !== undefined ? { muteLow: quiet.muteLow } : {}) }, rules: [off('loop_stale'), off('sensor_ending'), off('phone_battery')] },
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}

/** grafik: w dzień Kamil, w nocy Ola (każdy dzień tygodnia) */
async function roster(hh: Harness, token: string, body: Record<string, unknown> = {}) {
  const rec = (await hh.api('GET', '/v1/me/shifts', { token })).json.recipients as { id: string; name: string }[];
  const id = (name: string) => rec.find((r) => r.name === name)!.id;
  const r = await hh.api('PUT', '/v1/me/shifts', { token, body: { enabled: true, week: Array.from({ length: 7 }, () => ({ day: id('Kamil'), night: id('Ola') })), ...body } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return { kamil: id('Kamil'), ola: id('Ola') };
}

/** osoba traci ekran planu (admin zabrał go planowi, a opłacony okres minął) / dostaje go z powrotem */
const dropScreen = (hh: Harness, p: Person, screen: string) =>
  hh.ctx.db.query('DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key=$2', [p.subscriptionId, `screen_${screen}`]);
const giveScreen = (hh: Harness, p: Person, screen: string) =>
  hh.ctx.db.query(`INSERT INTO subscription_entitlements (subscription_id, feature_key, source, created_at) VALUES ($1,$2,'plan',$3) ON CONFLICT DO NOTHING`, [p.subscriptionId, `screen_${screen}`, hh.clock.now()]);

/** odczyty co 5 min kończące się minutę temu (ostatni = values.at(-1)) */
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const logOf = async (hh: Harness, instanceId: string, rule: string) =>
  (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;
/** wiadomości z przyciskiem danego alarmu = ile razy ten alarm dotarł do czatu */
const deliveriesOf = (hh: Harness, chatId: string, logId: string) =>
  hh.telegram.sent.filter((m) => m.chatId === chatId && m.buttons.some((b) => b.data === `a:${logId}`));
const textsTo = (hh: Harness, chatId: string, part: string) => hh.telegram.sent.filter((m) => m.chatId === chatId && m.text.includes(part));

const LOW = [90, 80, 72, 65];
const NORMAL = [80, 90, 100, 110];
/** 02:00 w Warszawie (zimą UTC+1): w godzinach ciszy 22–07 i na dyżurze nocnym czwartku (Ola) */
const NIGHT = '2026-01-16T01:00:00Z';

describe('Dyżury i godziny ciszy tylko z ekranem planu (decyzja właściciela 9.10.2026)', () => {
  it('dyżury: osoba z ekranem Dyżurów – alarm najpierw do dyżurnego jak dotąd; osoba bez ekranu na tym samym koncie – od razu do wszystkich, bez dopisku o dyżurze', async () => {
    h = await createHarness(); // T0 = czwartek 11:00 w Warszawie – dyżur dzienny (Kamil)
    const a = await person(h);
    const b = await person(h, a);
    await pollGlucose(h.ctx);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    for (const p of [a, b]) await alertSettings(h, a.token, p, { enabled: false });
    const { kamil } = await roster(h, a.token);
    await dropScreen(h, b, 'shifts');

    for (const p of [a, b]) await setReadings(h, p.instanceId, LOW);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [la] = await logOf(h, a.instanceId, 'low');
    const [lb] = await logOf(h, b.instanceId, 'low');
    // osoba z ekranem: tylko Kamil, z dopiskiem o dyżurze (jak dotąd)
    expect(la).toMatchObject({ status: 'sent', only_recipient: kamil });
    expect(deliveriesOf(h, '111', la.id)).toHaveLength(1);
    expect(deliveriesOf(h, '111', la.id)[0]!.text).toContain('Masz dyżur');
    expect(deliveriesOf(h, '222', la.id)).toHaveLength(0);
    // osoba bez ekranu: od razu do wszystkich, epizod bez dyżurnego
    expect(lb).toMatchObject({ status: 'sent', only_recipient: null, escalated: false });
    expect(deliveriesOf(h, '111', lb.id)).toHaveLength(1);
    expect(deliveriesOf(h, '222', lb.id)).toHaveLength(1);
    expect(deliveriesOf(h, '111', lb.id)[0]!.text).not.toContain('Masz dyżur');
    expect((await h.ctx.db.query(`SELECT routed_to FROM alert_state WHERE instance_id=$1 AND rule='low'`, [b.instanceId])).rows[0].routed_to).toBeNull();

    // po 11 min bez reakcji eskaluje tylko alarm osoby z dyżurem; alarm osoby bez ekranu nie ma czego eskalować
    h.clock.advance(11 * 60_000);
    for (const p of [a, b]) await setReadings(h, p.instanceId, [72, 65, 64, 63]);
    await evaluateAlerts(h.ctx);
    expect((await logOf(h, a.instanceId, 'low')).map((r) => r.escalated)).toEqual([false, true]);
    expect(await logOf(h, b.instanceId, 'low')).toHaveLength(1);
  });

  it('godziny ciszy: osoba z ekranem Powiadomień – wyciszony niski i wysoki czekają w nocy jak dotąd; osoba bez ekranu – oba wychodzą także w nocy, również przy domyślnych godzinach ciszy', async () => {
    h = await createHarness();
    const a = await person(h);
    const b = await person(h, a);
    const c = await person(h, a);
    await pollGlucose(h.ctx);
    await join(h, a.token, '111', 'Kamil');
    // A i B: cisza 22–07 z wyciszonym niskim, zapisana z ekranem; C bez zapisu (domyślne 22–07, niski przebija ciszę, wysoki nie)
    for (const p of [a, b]) await alertSettings(h, a.token, p, { enabled: true, muteLow: true });
    const plain = await h.api('PUT', `/v1/me/alerts?subscriptionId=${c.subscriptionId}`, {
      token: a.token, body: { rules: ['loop_stale', 'sensor_ending', 'phone_battery'].map((rule) => ({ rule, enabled: false, telegram: true, email: false })) },
    });
    expect(plain.json.quiet).toEqual({ enabled: true, start: '22:00', end: '07:00', muteLow: false });
    await dropScreen(h, b, 'alerts');
    await dropScreen(h, c, 'alerts');

    h.clock.set(NIGHT);
    for (const p of [a, b, c]) await setReadings(h, p.instanceId, LOW);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0); // jak dotąd: „wyciszaj w nocy także niski”
    expect(await logOf(h, b.instanceId, 'low')).toMatchObject([{ status: 'queued', value: 65 }]);
    expect(await logOf(h, c.instanceId, 'low')).toMatchObject([{ status: 'queued', value: 65 }]);
    await flushAlerts(h.ctx);
    expect(deliveriesOf(h, '111', (await logOf(h, b.instanceId, 'low'))[0].id)).toHaveLength(1);

    // wysoki od 40 min: osoba z ekranem – cisza go wstrzymuje (jak dotąd); bez ekranu – wychodzi, także przy domyślnych 22–07
    for (const p of [a, b, c]) await setReadings(h, p.instanceId, [300, 300, 300, 300, 300, 300, 300, 300, 300]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'high')).toHaveLength(0);
    expect(await logOf(h, b.instanceId, 'high')).toMatchObject([{ status: 'queued', value: 300 }]);
    expect(await logOf(h, c.instanceId, 'high')).toMatchObject([{ status: 'queued', value: 300 }]);
    // zapisane ustawienie zostaje (wraca razem z ekranem), widok go nie zmienia
    const token = await h.tokenFor(a.accountId);
    const items = (await h.api('GET', '/v1/me/alerts', { token })).json.items as { subscriptionId: string; quiet: unknown }[];
    expect(items.find((x) => x.subscriptionId === b.subscriptionId)!.quiet).toEqual({ enabled: true, start: '22:00', end: '07:00', muteLow: true });
  });

  it('dwa ticki naraz (dwa orchestratory): osoba bez ekranów Dyżurów i Powiadomień dostaje w nocy jeden alarm, do wszystkich, każdy odbiorca raz', async () => {
    h = await createHarness();
    const a = await person(h);
    await pollGlucose(h.ctx);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await alertSettings(h, a.token, a, { enabled: true, muteLow: true });
    await roster(h, a.token);
    await dropScreen(h, a, 'shifts');
    await dropScreen(h, a, 'alerts');

    h.clock.set(NIGHT); // dyżur nocny: Ola
    await setReadings(h, a.instanceId, LOW);
    h.ctx.nightscout = undefined; // odczyty ustawione wyżej; pollGlucose w przebiegu ich nie nadpisze
    const runs = await Promise.all([runCareTick(h.ctx), runCareTick(h.ctx)]);
    for (const r of runs) expect(r.errors).toEqual([]);
    const low = await logOf(h, a.instanceId, 'low');
    expect(low).toHaveLength(1);
    expect(low[0]).toMatchObject({ status: 'sent', only_recipient: null, escalated: false });
    expect(deliveriesOf(h, '111', low[0].id)).toHaveLength(1);
    expect(deliveriesOf(h, '222', low[0].id)).toHaveLength(1);

    // kolejne dwa ticki naraz minutę później: bez drugiego wiersza i bez drugiej wysyłki (ponowienie dopiero po 30 min)
    h.clock.advance(60_000);
    await setReadings(h, a.instanceId, LOW);
    await Promise.all([runCareTick(h.ctx), runCareTick(h.ctx)]);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(1);
    expect(deliveriesOf(h, '111', low[0].id)).toHaveLength(1);
    expect(deliveriesOf(h, '222', low[0].id)).toHaveLength(1);
  });

  it('utrata Dyżurów w trakcie epizodu: alarm u dyżurnego od razu idzie do wszystkich (jedna eskalacja przy dwóch tickach naraz); po przywróceniu ekranu nowy epizod znowu przez dyżur', async () => {
    h = await createHarness(); // czwartek 11:00 – dyżur dzienny (Kamil)
    const a = await person(h);
    await pollGlucose(h.ctx);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await alertSettings(h, a.token, a, { enabled: false });
    const { kamil } = await roster(h, a.token);

    await setReadings(h, a.instanceId, LOW);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [first] = await logOf(h, a.instanceId, 'low');
    expect(first).toMatchObject({ status: 'sent', only_recipient: kamil });
    expect(deliveriesOf(h, '222', first.id)).toHaveLength(0);

    // minutę później plan traci Dyżury: nie czekamy 10 min na eskalację – reszta rodziny dostaje alarm w najbliższym ticku, raz
    await dropScreen(h, a, 'shifts');
    h.clock.advance(60_000);
    await setReadings(h, a.instanceId, [80, 72, 65, 64]);
    h.ctx.nightscout = undefined;
    await Promise.all([runCareTick(h.ctx), runCareTick(h.ctx)]);
    const rows = await logOf(h, a.instanceId, 'low');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ status: 'sent', escalated: true, only_recipient: null });
    expect(deliveriesOf(h, '222', rows[1].id)).toHaveLength(1);
    expect(deliveriesOf(h, '111', rows[1].id)).toHaveLength(1);

    // ekran wraca: epizod zostaje przy wszystkich do końca („koniec alarmu” do obojga), nowy epizod znowu najpierw do dyżurnego
    await giveScreen(h, a, 'shifts');
    h.clock.advance(5 * 60_000);
    await setReadings(h, a.instanceId, NORMAL);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(textsTo(h, '222', 'koniec alarmu: niski cukier')).toHaveLength(1);
    expect(textsTo(h, '111', 'koniec alarmu: niski cukier')).toHaveLength(1);
    h.clock.advance(5 * 60_000);
    await setReadings(h, a.instanceId, LOW);
    await evaluateAlerts(h.ctx);
    expect((await logOf(h, a.instanceId, 'low')).at(-1)).toMatchObject({ only_recipient: kamil, escalated: false });
  });

  it('koniec ekranu Powiadomień w trakcie epizodu (valid_until minął): niski wstrzymany przez ciszę wychodzi w następnym ticku; po przywróceniu cisza znowu wstrzymuje ponowienia', async () => {
    h = await createHarness();
    const a = await person(h);
    await pollGlucose(h.ctx);
    await join(h, a.token, '111', 'Kamil');
    await alertSettings(h, a.token, a, { enabled: true, muteLow: true });

    h.clock.set(NIGHT);
    await setReadings(h, a.instanceId, LOW);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0); // z ekranem: cisza wycisza niski (jak dotąd)

    // opłacony okres z ekranem kończy się w nocy (funkcja zachowana do valid_until)
    await h.ctx.db.query(`UPDATE subscription_entitlements SET valid_until=$2 WHERE subscription_id=$1 AND feature_key='screen_alerts'`, [a.subscriptionId, new Date(h.clock.now().getTime() + 30_000)]);
    h.clock.advance(60_000);
    await setReadings(h, a.instanceId, LOW);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const rows = await logOf(h, a.instanceId, 'low');
    expect(rows).toMatchObject([{ status: 'sent', value: 65 }]);
    expect(deliveriesOf(h, '111', rows[0].id)).toHaveLength(1);

    // ekran wraca: ponowienie trwającego epizodu (po 30 min) znowu czeka do końca ciszy
    await h.ctx.db.query(`UPDATE subscription_entitlements SET valid_until=NULL WHERE subscription_id=$1 AND feature_key='screen_alerts'`, [a.subscriptionId]);
    h.clock.advance(31 * 60_000);
    await setReadings(h, a.instanceId, LOW);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(1);
  });

  it('raport z nocy: gdy osoba w raporcie nie ma ekranu Dyżurów, raport idzie do wszystkich (raz, także przy dwóch przebiegach naraz); z ekranem u każdej osoby – do dyżuru jak dotąd', async () => {
    h = await createHarness({ start: '2026-01-15T05:30:00.000Z' }); // 6:30 w Warszawie
    const a = await person(h);
    const b = await person(h, a);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await join(h, a.token, '333', 'Babcia');
    await roster(h, a.token, { nightReport: true });
    await dropScreen(h, b, 'shifts');
    const base = Date.parse('2026-01-14T21:30:00Z'); // 22:30 w środę
    for (const p of [a, b]) {
      for (let i = 0; i < 12; i++) {
        await h.ctx.db.query('INSERT INTO glucose_readings(instance_id, at, mgdl) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [p.instanceId, new Date(base + i * 30 * 60_000), i === 5 ? 66 : 120]);
      }
    }
    h.clock.advance(40 * 60_000); // 7:10 – początek dyżuru dziennego
    const runs = await Promise.all([sendNightReports(h.ctx), sendNightReports(h.ctx)]);
    expect(runs.reduce((n, r) => n + r.reports, 0)).toBe(1);
    for (const chat of ['111', '222', '333']) expect(textsTo(h, chat, 'Raport z nocy')).toHaveLength(1);
    expect(textsTo(h, '333', 'Raport z nocy')[0]!.text).toContain('Minimum 66 mg/dL');

    // następnego ranka obie osoby mają ekran: raport tylko do dyżuru nocnego i dziennego (Babcia go nie dostaje)
    await giveScreen(h, b, 'shifts');
    h.clock.advance(86_400_000);
    expect((await sendNightReports(h.ctx)).reports).toBe(1);
    expect(textsTo(h, '111', 'Raport z nocy')).toHaveLength(2);
    expect(textsTo(h, '222', 'Raport z nocy')).toHaveLength(2);
    expect(textsTo(h, '333', 'Raport z nocy')).toHaveLength(1);
  });
});
