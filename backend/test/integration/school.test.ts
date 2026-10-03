import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/crypto/password.js';
import { DAY_MS } from '../../src/domain/time.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { runRetention } from '../../src/services/retention.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `sz${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}
const setLast = (hh: Harness, instanceId: string, mgdl: number) =>
  hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify([[hh.clock.now().getTime() - 60_000, mgdl, 'FortyFiveDown']])]);

const card = {
  childName: 'Zosia', className: '3b', condition: 'cukrzyca typu 1 · pompa', lowText: '3 tabletki glukozy z plecaka, sprawdzić po 15 min.', highText: 'Woda, zadzwonić do rodzica.',
  glucagon: 'U pielęgniarki, gabinet 12', contacts: [{ name: 'Kamil', phone: '600 100 200' }], lowThreshold: 70, highThreshold: 250,
};

describe('Pakiet szkolny', () => {
  it('karta, link dla nauczycielki (stan i instrukcja rodzica), nowy link unieważnia stary, wyłączenie', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;

    const empty = await h.api('GET', '/v1/me/school', { token: a.token });
    expect(empty.json.items[0]).toMatchObject({ subscriptionId: a.subscriptionId, saved: false, link: null, card: { lowThreshold: 70, highThreshold: 250 } });

    const saved = await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: card });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ saved: true, card: { ...card, showValue: true } });
    expect((await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: { ...card, highThreshold: 100, lowThreshold: 80 } })).status).toBe(422);
    expect((await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: { ...card, contacts: [{ name: 'X', phone: 'abc' }] } })).status).toBe(422);

    const link = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    const url = link.json.link.url as string;
    expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{32}$/);
    const tok = url.split('/s/')[1]!;

    await setLast(h, a.instanceId, 120);
    let v = await h.api('GET', `/v1/school/${tok}`);
    expect(v.status).toBe(200);
    expect(v.headers['cache-control']).toBe('no-store');
    expect(v.json).toMatchObject({ childName: 'Zosia', className: '3b', status: 'ok', showValue: true, value: 120, instruction: '', contacts: card.contacts });
    await setLast(h, a.instanceId, 62);
    v = await h.api('GET', `/v1/school/${tok}`);
    expect(v.json).toMatchObject({ status: 'low', value: 62, instruction: card.lowText, glucagon: card.glucagon });
    expect(JSON.stringify(v.json)).not.toContain(a.subdomain); // adres Nightscouta nie wychodzi w publicznym widoku
    expect((await h.api('GET', '/v1/me/school', { token: a.token })).json.items[0].link.viewedAt).not.toBeNull();

    // nowy link → stary 404; wyłączenie → 404
    const again = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    const tok2 = (again.json.link.url as string).split('/s/')[1]!;
    expect((await h.api('GET', `/v1/school/${tok}`)).status).toBe(404);
    expect((await h.api('GET', `/v1/school/${tok2}`)).status).toBe(200);
    const off = await h.api('DELETE', `/v1/me/school/link${q}`, { token: a.token });
    expect(off.json.link).toBeNull();
    expect((await h.api('GET', `/v1/school/${tok2}`)).status).toBe(404);
    expect((await h.api('GET', '/v1/school/nope')).status).toBe(404);

    // cudze konto
    const other = await h.signup();
    expect((await h.api('GET', '/v1/me/school', { token: other.token })).json.items).toEqual([]);
    expect((await h.api('PUT', `/v1/me/school${q}`, { token: other.token, body: card })).status).toBe(404);
  });

  it('„co widzi nauczycielka”: domyślnie liczba; „tylko stan” – API widoku nie wysyła wartości ani zmiany, zostaje stan, strzałka i instrukcja', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;
    const now = () => h!.clock.now().getTime();
    const setTwo = (prev: number, last: number) =>
      h!.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [a.instanceId, JSON.stringify([[now() - 6 * 60_000, prev, 'FortyFiveUp'], [now() - 60_000, last, 'FortyFiveUp']])]);
    const view = async (t: string) => (await h!.api('GET', `/v1/school/${t}`)).json;
    const numbers = (v: Record<string, unknown>, x: number) => Object.entries(v).filter(([, y]) => y === x).map(([k]) => k);

    // link bez zapisanej karty: liczba widoczna (jak dotąd)
    const link = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    expect(link.json.card.showValue).toBe(true);
    const tok = (link.json.link.url as string).split('/s/')[1]!;
    await setTwo(113, 128);
    expect(await view(tok)).toMatchObject({ status: 'ok', showValue: true, value: 128, delta5: 15, direction: 'FortyFiveUp' });

    const saved = await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: { ...card, showValue: false } });
    expect(saved.status).toBe(200);
    expect(saved.json.card).toEqual({ ...card, showValue: false });
    let v = await view(tok);
    expect(v).toMatchObject({ status: 'ok', showValue: false, value: null, delta5: null, direction: 'FortyFiveUp', instruction: '' });
    expect(v.at).not.toBeNull();
    expect(numbers(v, 128)).toEqual([]);
    expect(numbers(v, 15)).toEqual([]);
    await setTwo(70, 62);
    v = await view(tok);
    expect(v).toMatchObject({ status: 'low', showValue: false, value: null, delta5: null, instruction: card.lowText, glucagon: card.glucagon });
    expect(numbers(v, 62)).toEqual([]);

    // zapis bez pola (starszy klient) i nowy link nie zmieniają ustawienia; powrót do liczby
    expect((await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: card })).json.card.showValue).toBe(false);
    const tok2 = ((await h.api('POST', `/v1/me/school/link${q}`, { token: a.token })).json.link.url as string).split('/s/')[1]!;
    expect(await view(tok2)).toMatchObject({ showValue: false, value: null });
    expect((await h.api('GET', '/v1/me/school', { token: a.token })).json.items[0].card.showValue).toBe(false);
    expect((await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: { ...card, showValue: true } })).json.card.showValue).toBe(true);
    expect(await view(tok2)).toMatchObject({ status: 'low', showValue: true, value: 62, delta5: -8 });
    expect((await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: { ...card, showValue: 'no' } })).status).toBe(422);
  });

  it('karta zapisana przed migracją 022: nauczycielka dalej widzi liczbę', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;
    const tok = ((await h.api('POST', `/v1/me/school/link${q}`, { token: a.token })).json.link.url as string).split('/s/')[1]!;
    await h.ctx.db.query('ALTER TABLE school_cards DROP COLUMN show_value');
    await h.ctx.db.query(readFileSync(new URL('../../migrations/022_quiet_low_school_value.sql', import.meta.url), 'utf8'));
    expect((await h.ctx.db.query('SELECT show_value FROM school_cards WHERE instance_id=$1', [a.instanceId])).rows[0].show_value).toBe(true);
    await setLast(h, a.instanceId, 120);
    expect((await h.api('GET', `/v1/school/${tok}`)).json).toMatchObject({ status: 'ok', showValue: true, value: 120 });
  });

  it('puste i białoznakowe childName w publicznym widoku to „Dziecko”, bez subdomeny', async () => {
    h = await createHarness();
    const a = await trial(h);
    const q = `?subscriptionId=${a.subscriptionId}`;
    const link = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    const tok = (link.json.link.url as string).split('/s/')[1]!;
    const storedName = async () => (await h!.ctx.db.query('SELECT child_name FROM school_cards WHERE instance_id=$1', [a.instanceId])).rows[0].child_name as string;
    const publicView = async () => {
      const v = await h!.api('GET', `/v1/school/${tok}`);
      expect(v.status).toBe(200);
      expect(JSON.stringify(v.json).toLowerCase()).not.toContain(a.subdomain.toLowerCase());
      return v.json;
    };

    const trimmed = await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: { ...card, childName: '  Zosia  ' } });
    expect(trimmed.status).toBe(200);
    expect(await storedName()).toBe('Zosia');
    expect((await publicView()).childName).toBe('Zosia');

    for (const childName of ['', '   ', '\t\n ']) {
      const saved = await h.api('PUT', `/v1/me/school${q}`, { token: a.token, body: { ...card, childName } });
      expect(saved.status).toBe(200);
      expect(saved.json.card.childName).toBe('');
      expect(await storedName()).toBe('');
      expect((await publicView()).childName).toBe('Dziecko');
    }

    await h.ctx.db.query('UPDATE school_cards SET child_name=$2 WHERE instance_id=$1', [a.instanceId, ' \t\n\u00A0 ']);
    expect(await storedName()).toBe(' \t\n\u00A0 ');
    expect((await publicView()).childName).toBe('Dziecko');
  });

  it('link bez zapisanej karty zostawia puste child_name: publicznie „Dziecko”, GET /v1/me/school puste imię', async () => {
    h = await createHarness();
    const a = await trial(h);
    const q = `?subscriptionId=${a.subscriptionId}`;

    const before = await h.api('GET', '/v1/me/school', { token: a.token });
    expect(before.json.items[0]).toMatchObject({ saved: false, link: null, subdomain: a.subdomain, card: { childName: '' } });

    const link = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    expect(link.status).toBe(200);
    expect(link.json.card.childName).toBe('');
    const tok = (link.json.link.url as string).split('/s/')[1]!;
    expect((await h.ctx.db.query('SELECT child_name FROM school_cards WHERE instance_id=$1', [a.instanceId])).rows[0].child_name).toBe('');

    const me = await h.api('GET', '/v1/me/school', { token: a.token });
    expect(me.json.items[0].card.childName).toBe('');
    expect(me.json.items[0].saved).toBe(true);

    const v = await h.api('GET', `/v1/school/${tok}`);
    expect(v.status).toBe(200);
    expect(v.json.childName).toBe('Dziecko');
    expect(JSON.stringify(v.json).toLowerCase()).not.toContain(a.subdomain.toLowerCase());
  });

  it('link wygasa po SCHOOL_LINK_TTL_DAYS (404 jak wyłączony), odnowienie; w bazie tylko skrót i szyfrogram; bez Referer', async () => {
    h = await createHarness();
    const a = await trial(h);
    const q = `?subscriptionId=${a.subscriptionId}`;
    expect(h.ctx.config.schoolLinkTtlDays).toBe(180);
    const link = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    const tok = (link.json.link.url as string).split('/s/')[1]!;
    const expiresAt = new Date(link.json.link.expiresAt as string);
    expect(expiresAt.getTime()).toBe(h.clock.now().getTime() + 180 * DAY_MS);

    const row = (await h.ctx.db.query('SELECT * FROM school_cards WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(row.token).toBeNull();
    expect(row.token_hash).toBe(sha256Hex(tok));
    expect(h.ctx.secretBox.decrypt(row.token_enc, `school_cards.token:${a.instanceId}`)).toBe(tok);
    expect(JSON.stringify(row)).not.toContain(tok);

    const v = await h.api('GET', `/v1/school/${tok}`);
    expect(v.status).toBe(200);
    expect(v.headers['referrer-policy']).toBe('no-referrer');

    h.clock.set(expiresAt.getTime() - 60_000);
    expect((await h.api('GET', `/v1/school/${tok}`)).status).toBe(200);
    h.clock.set(expiresAt);
    const gone = await h.api('GET', `/v1/school/${tok}`);
    expect(gone.status).toBe(404);
    expect(gone.json.code).toBe('not_found');
    // rodzic dalej widzi link z datą wygaśnięcia i tworzy nowy (po pół roku – nowa sesja)
    const token = await h.tokenFor(a.accountId);
    const mine = (await h.api('GET', '/v1/me/school', { token })).json.items[0].link;
    expect(new Date(mine.expiresAt).getTime()).toBe(expiresAt.getTime());
    const renewed = await h.api('POST', `/v1/me/school/link${q}`, { token });
    const tok2 = (renewed.json.link.url as string).split('/s/')[1]!;
    expect(new Date(renewed.json.link.expiresAt).getTime()).toBe(expiresAt.getTime() + 180 * DAY_MS);
    expect((await h.api('GET', `/v1/school/${tok2}`)).status).toBe(200);
    expect((await h.api('GET', `/v1/school/${tok}`)).status).toBe(404);
  });

  it('TTL z env; jawny token sprzed migracji 021 działa po skrócie, a zadanie retention go szyfruje', async () => {
    h = await createHarness({ env: { SCHOOL_LINK_TTL_DAYS: '30' } });
    const a = await trial(h);
    const q = `?subscriptionId=${a.subscriptionId}`;
    const link = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    expect(new Date(link.json.link.expiresAt).getTime()).toBe(h.clock.now().getTime() + 30 * DAY_MS);

    // stan sprzed 021: token jawnie, bez skrótu / szyfrogramu / daty wygaśnięcia – migracja liczy skrót i datę
    const legacy = 'LegacyToken_0123456789abcdefghij';
    await h.ctx.db.query(
      `UPDATE school_cards SET token=$2, token_hash=NULL, token_enc=NULL, token_expires_at=NULL, token_at=$3 WHERE instance_id=$1`,
      [a.instanceId, legacy, new Date(h.clock.now().getTime() - 10 * DAY_MS)],
    );
    await h.ctx.db.query(readFileSync(new URL('../../migrations/021_privacy_retention.sql', import.meta.url), 'utf8'));
    let row = (await h.ctx.db.query('SELECT * FROM school_cards WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(row.token_hash).toBe(sha256Hex(legacy));
    expect(new Date(row.token_expires_at).getTime()).toBe(h.clock.now().getTime() + 170 * DAY_MS);
    expect((await h.api('GET', `/v1/school/${legacy}`)).status).toBe(200);
    expect((await h.api('GET', '/v1/me/school', { token: a.token })).json.items[0].link.url).toMatch(new RegExp(`/s/${legacy}$`));

    expect((await runRetention(h.ctx)).schoolTokens).toBe(1);
    row = (await h.ctx.db.query('SELECT * FROM school_cards WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(row.token).toBeNull();
    expect(h.ctx.secretBox.decrypt(row.token_enc, `school_cards.token:${a.instanceId}`)).toBe(legacy);
    expect((await h.api('GET', `/v1/school/${legacy}`)).status).toBe(200);
    expect((await h.api('GET', '/v1/me/school', { token: a.token })).json.items[0].link.url).toMatch(new RegExp(`/s/${legacy}$`));
    expect((await runRetention(h.ctx)).schoolTokens).toBe(0);
  });

  it('aktywne konto 200; zawieszone i po żądaniu usunięcia 404 (osobna ścieżka niż Udostępnianie)', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;
    const link = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    const tok = (link.json.link.url as string).split('/s/')[1]!;
    await setLast(h, a.instanceId, 120);
    expect((await h.api('GET', `/v1/school/${tok}`)).status).toBe(200);

    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended', suspended_at=$2 WHERE id=$1`, [a.subscriptionId, h.clock.now()]);
    const sus = await h.api('GET', `/v1/school/${tok}`);
    expect(sus.status).toBe(404);
    expect(sus.json.code).toBe('not_found');

    await h.ctx.db.query(`UPDATE subscriptions SET status='active', suspended_at=NULL WHERE id=$1`, [a.subscriptionId]);
    expect((await h.api('GET', `/v1/school/${tok}`)).status).toBe(200);

    await h.ctx.db.query(
      `UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`,
      [a.subscriptionId, h.clock.now()],
    );
    expect((await h.api('GET', `/v1/school/${tok}`)).status).toBe(404);
  });
});
