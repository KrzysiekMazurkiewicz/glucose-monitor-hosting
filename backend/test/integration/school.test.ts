import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pollGlucose } from '../../src/services/glucose.js';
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
    expect(saved.json).toMatchObject({ saved: true, card });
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
    expect(v.json).toMatchObject({ childName: 'Zosia', className: '3b', status: 'ok', value: 120, instruction: '', contacts: card.contacts });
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
});
