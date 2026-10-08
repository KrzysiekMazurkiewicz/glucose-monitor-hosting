import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderMail } from '../../src/infra/mail-templates.js';
import { createLoops, loopSettingsFromEnv } from '../../src/orchestrator/loops.js';
import { pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-030, druga część: awaria pobierania u wielu instancji naraz (sieć Dockera, Mongo, timeouty – po stronie serwisu) to JEDEN alarm
 * operatora (log error, zadanie z błędem w heartbeat pętli care i w /v1/status, mail z odstępem), a nie wiadomość z fali alarmów rodzin.
 * Alarmy rodzin idą bez zmian (decyzja o wyciszaniu SMS należy do właściciela).
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; vi.restoreAllMocks(); });

const MIN = 60_000;
const OPS = 'ops@example.test';

/** konto z próbną instancją i odbiorcą na Telegramie (jak w glucose-fresh-snapshot.test.ts) */
async function family(hh: Harness, chatId: string) {
  const u = await hh.signup();
  const subdomain = `go${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${r.json.subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
  hh.telegram.push({ chatId, name: 'Kamil', text: `/start ${code}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  return { subdomain, chatId, email: u.email };
}
async function families(hh: Harness, n: number) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await family(hh, String(100 + i)));
  await pollGlucose(hh.ctx);
  return out;
}
async function outageMails(hh: Harness) {
  const rows: { to_email: string; template: string; payload: Record<string, unknown> }[] = (await hh.ctx.db.query(
    `SELECT to_email, template, payload FROM email_outbox WHERE template LIKE 'glucose_fetch_outage%' ORDER BY id`,
  )).rows;
  return rows;
}
async function heartbeat(hh: Harness) {
  const row: { failed_tasks: string[] } | undefined = (await hh.ctx.db.query(`SELECT failed_tasks FROM orchestrator_heartbeats WHERE loop='care'`)).rows[0];
  return row?.failed_tasks;
}
const careLoop = (hh: Harness) => createLoops(hh.ctx, loopSettingsFromEnv({})).find((l) => l.name === 'care')!;
const outageErrors = (errors: string[] | undefined) => (errors ?? []).filter((e) => e.startsWith('glucoseOutage'));
function spyLog(hh: Harness) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  hh.ctx.log = log;
  return log;
}

describe('Masowa awaria pobierania z Nightscoutów: jeden alarm operatora (AUD-030)', () => {
  it('5 instancji, 4 z błędem pobrania → jeden mail operatora i błąd zadania w heartbeat; następny tick w odstępie – bez drugiego maila; rodziny dalej dostają alarmy; po powrocie mail „koniec”', async () => {
    h = await createHarness({ env: { OPS_ALERT_EMAIL: OPS } });
    const fams = await families(h, 5);
    const log = spyLog(h);
    const care = careLoop(h);
    for (const f of fams.slice(0, 4)) h.nightscout.failing.add(f.subdomain);
    h.clock.advance(MIN);
    const start = h.clock.now().toISOString();

    const first = await care.runOnce();
    expect(outageErrors(first!.errors)).toEqual(['glucoseOutage: mass fetch failure: 4 of 5 instances']);
    expect(await heartbeat(h)).toContain('glucoseOutage');
    const status = await h.api('GET', '/v1/status');
    expect(status.json.components).toContainEqual({ code: 'alerts', state: 'degraded' });
    let mails = await outageMails(h);
    expect(mails).toEqual([{ to_email: OPS, template: 'glucose_fetch_outage', payload: { locale: 'pl', hostId: h.config.hostId, failed: 4, attempted: 5, since: start } }]);
    // log error z liczbami i czasem
    expect(log.error).toHaveBeenCalledWith({ task: 'glucoseOutage', failed: 4, attempted: 5, since: start, mail: 'sent' }, 'glucose poll: mass fetch failure');
    // mail: tylko liczby, host i czas – bez subdomen i adresów rodzin
    for (const locale of ['pl', 'en']) {
      const m = renderMail({ template: mails[0]!.template, payload: { ...mails[0]!.payload, locale } });
      expect(m.text).toMatch(/\b4\b.*\b5\b/);
      expect(m.text).toContain(h.config.hostId);
      for (const f of fams) for (const s of [f.subdomain, f.email]) expect(`${m.subject}\n${m.text}\n${m.html}`).not.toContain(s);
    }

    // następny tick: awaria trwa, w odstępie – bez drugiego maila, błąd zadania zostaje
    h.clock.advance(MIN);
    const second = await care.runOnce();
    expect(outageErrors(second!.errors)).toEqual(['glucoseOutage: mass fetch failure: 4 of 5 instances']);
    expect(await outageMails(h)).toHaveLength(1);
    expect(log.error).toHaveBeenLastCalledWith({ task: 'glucoseOutage', failed: 4, attempted: 5, since: start, mail: 'cooldown' }, 'glucose poll: mass fetch failure');

    // alarmy rodzin nie są wyciszane: po 20 min „brak odczytów” w wariancie awarii usługi u każdej z 4 rodzin
    h.clock.advance(25 * MIN);
    await care.runOnce();
    for (const f of fams.slice(0, 4)) {
      expect(h.telegram.sent.some((m) => m.chatId === f.chatId && m.text.includes('Nie możemy pobrać danych z Nightscouta')), f.chatId).toBe(true);
    }
    expect(await outageMails(h)).toHaveLength(1);

    // awaria trwa dłużej niż odstęp (60 min od maila) – przypomnienie
    h.clock.advance(35 * MIN);
    await care.runOnce();
    mails = await outageMails(h);
    expect(mails).toHaveLength(2);
    expect(mails[1]).toMatchObject({ template: 'glucose_fetch_outage', payload: { since: start } });

    // powrót: pierwszy zdrowy tick czyści heartbeat, ale „koniec” dopiero po 10 min bez masowej awarii (mignięcie nie daje pary maili)
    h.nightscout.failing.clear();
    h.clock.advance(MIN);
    const lastMass = new Date(h.clock.now().getTime() - MIN).toISOString();
    const back = await care.runOnce();
    expect(outageErrors(back!.errors)).toEqual([]);
    expect(await heartbeat(h)).not.toContain('glucoseOutage');
    expect(await outageMails(h)).toHaveLength(2);
    h.clock.advance(10 * MIN);
    await care.runOnce();
    mails = await outageMails(h);
    expect(mails).toHaveLength(3);
    expect(mails[2]).toEqual({ to_email: OPS, template: 'glucose_fetch_outage_over', payload: { locale: 'pl', hostId: h.config.hostId, since: start, until: lastMass } });
    expect(renderMail({ template: 'glucose_fetch_outage_over', payload: mails[2]!.payload }).text).toContain('61 min');
    h.clock.advance(MIN);
    await care.runOnce();
    expect(await outageMails(h)).toHaveLength(3);

    // żadna linia logu (info, warn, error) nie zawiera subdomeny
    const logged = JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls]);
    for (const f of fams) expect(logged).not.toContain(f.subdomain);
  });

  it('1 z 5 z błędem (i 2 z 5) → bez alarmu operatorskiego; 3 z 5 → alarm', async () => {
    h = await createHarness({ env: { OPS_ALERT_EMAIL: OPS } });
    const fams = await families(h, 5);
    const log = spyLog(h);
    const care = careLoop(h);
    h.nightscout.failing.add(fams[0]!.subdomain); // jedna zepsuta instancja (np. konfiguracja klienta)
    h.clock.advance(MIN);
    expect(outageErrors((await care.runOnce())!.errors)).toEqual([]);
    expect(await heartbeat(h)).not.toContain('glucoseOutage');
    h.nightscout.failing.add(fams[1]!.subdomain);
    h.clock.advance(MIN);
    expect(outageErrors((await care.runOnce())!.errors)).toEqual([]);
    expect(await outageMails(h)).toEqual([]);
    expect(log.error.mock.calls.filter(([, msg]) => msg === 'glucose poll: mass fetch failure')).toEqual([]);
    h.nightscout.failing.add(fams[2]!.subdomain);
    h.clock.advance(MIN);
    expect(outageErrors((await care.runOnce())!.errors)).toEqual(['glucoseOutage: mass fetch failure: 3 of 5 instances']);
    expect(await outageMails(h)).toHaveLength(1);
  });

  it('próg GLUCOSE_OUTAGE_MIN_FAILED; bez OPS_ALERT_EMAIL mail idzie na BACKUP_ALERT_EMAIL, bez obu – sam log i heartbeat', async () => {
    h = await createHarness({ env: { GLUCOSE_OUTAGE_MIN_FAILED: '2', BACKUP_ALERT_EMAIL: 'backup@example.test' } });
    let fams = await families(h, 2);
    let care = careLoop(h);
    for (const f of fams) h.nightscout.failing.add(f.subdomain);
    h.clock.advance(MIN);
    expect(outageErrors((await care.runOnce())!.errors)).toEqual(['glucoseOutage: mass fetch failure: 2 of 2 instances']);
    expect((await outageMails(h)).map((m) => m.to_email)).toEqual(['backup@example.test']);
    await h.close();

    h = await createHarness({ env: { GLUCOSE_OUTAGE_MIN_FAILED: '2' } });
    fams = await families(h, 2);
    const log = spyLog(h);
    care = careLoop(h);
    for (const f of fams) h.nightscout.failing.add(f.subdomain);
    h.clock.advance(MIN);
    expect(outageErrors((await care.runOnce())!.errors)).toEqual(['glucoseOutage: mass fetch failure: 2 of 2 instances']);
    expect(await heartbeat(h)).toContain('glucoseOutage');
    expect(await outageMails(h)).toEqual([]);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ task: 'glucoseOutage', mail: 'no_address' }), 'glucose poll: mass fetch failure');
    // po powrocie bez maila „koniec” (nikt nie dostał maila o awarii)
    h.nightscout.failing.clear();
    h.clock.advance(11 * MIN);
    await care.runOnce();
    expect(await outageMails(h)).toEqual([]);
  });
});
