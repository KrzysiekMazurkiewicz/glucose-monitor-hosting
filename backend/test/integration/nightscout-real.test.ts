import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpNightscoutReader } from '../../src/infra/nightscout-reader.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { syncJournal } from '../../src/services/ns-sync.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/**
 * Opt-in: prawdziwy Nightscout (scripts/nightscout-local.sh), nie atrapa.
 * Pomijany w CI, dopóki nie ma NS_REAL_URL i NS_REAL_SECRET (API_SECRET tej instancji, min. 12 znaków).
 * Porty 3000/3001/54777 zostają dla testów kontraktowych – Nightscout stoi na 1337.
 */
const baseUrl = process.env.NS_REAL_URL?.replace(/\/$/, '');
const apiSecret = process.env.NS_REAL_SECRET;

describe.skipIf(!baseUrl || !apiSecret)('prawdziwy Nightscout (NS_REAL_URL)', () => {
  let h: Harness;
  let token = '';
  let subdomain = '';
  let hash = '';

  async function ns(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'api-secret': hash,
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path.split('?')[0]} HTTP ${res.status} ${text.slice(0, 240)}`);
    return text ? JSON.parse(text) : null;
  }

  beforeAll(async () => {
    hash = createHash('sha1').update(apiSecret!).digest('hex');
    const profiles = await ns('GET', '/api/v1/profile.json?count=50');
    for (const doc of Array.isArray(profiles) ? profiles : []) {
      if (doc?._id) await ns('DELETE', `/api/v1/profile/${doc._id}`);
    }
    h = await createHarness();
    // prawdziwy klient orchestratora, skierowany na lokalną instancję zamiast ns-<subdomena>:1337
    h.ctx.nightscout = new HttpNightscoutReader(15_000, 'http', baseUrl);
    subdomain = `ns${Math.random().toString(36).slice(2, 8)}`;
    const u = await h.signup();
    token = u.token;
    const r = await h.api('POST', '/v1/checkout', {
      token,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        planId: 'trial-14d', subdomain, apiSecret, method: 'card',
        settings: { units: 'mg/dl', timezone: 'Europe/Warsaw' },
      },
    });
    expect(r.status).toBe(202);
    await h.queue.drain();
  }, 120_000);

  afterAll(async () => { await h?.close(); });

  it('odczytuje status i glukozę przez klienta orchestratora', async () => {
    const target = { subdomain, apiSecret: apiSecret! };
    const status = await h.ctx.nightscout!.get(target, '/api/v1/status.json') as { status?: string; version?: string };
    expect(status).toMatchObject({ status: 'ok', version: '15.0.8' });

    const at = h.clock.now().getTime() - 5 * 60_000;
    await ns('POST', '/api/v1/entries/', [{ type: 'sgv', sgv: 121, date: at, dateString: new Date(at).toISOString(), direction: 'Flat', device: 'glucohost-real' }]);
    expect(await pollGlucose(h.ctx)).toMatchObject({ polled: 1, failed: 0 });
    const view = await h.api('GET', '/v1/me/glucose', { token });
    expect(view.status).toBe(200);
    const item = view.json.items.find((x: { subdomain: string }) => x.subdomain === subdomain);
    expect(item.readings).toContainEqual([at, 121, 'Flat']);
    expect(item.unreachable).toBe(false);
  });

  it('zapisuje dwa wpisy dziennika z tą samą minutą i oba są w Nightscoucie', async () => {
    // Nightscout 15 domyślnie zwraca tylko ostatnie ~4 dni, a zegar testu stoi w styczniu – trzeba podać dolną granicę.
    const at = new Date(h.clock.now().getTime() - 30 * 60_000).toISOString();
    const notes = [`real-ns-${randomUUID()}`, `real-ns-${randomUUID()}`];
    const ids: string[] = [];
    for (const note of notes) {
      const created = await h.api('POST', '/v1/me/journal', { token, body: { kind: 'note', at, note } });
      expect(created.status).toBe(201);
      ids.push(created.json.id as string);
    }
    expect(await syncJournal(h.ctx)).toMatchObject({ written: 2, failed: 0 });
    const q = new URLSearchParams({ count: '20', 'find[created_at][$gte]': new Date(h.clock.now().getTime() - 2 * 3_600_000).toISOString() });
    const found = (await ns('GET', `/api/v1/treatments.json?${q}`)) as { _id: string; glucohost_id?: string; notes?: string; eventType?: string; enteredBy?: string; identifier?: string }[];
    const ours = found.filter((d) => ids.includes(d.glucohost_id ?? ''));
    expect(ours).toHaveLength(2);
    expect(new Set(ours.map((d) => d._id)).size).toBe(2);
    for (const id of ids) {
      const doc = ours.find((d) => d.glucohost_id === id);
      expect(doc).toMatchObject({ eventType: 'Note', enteredBy: 'GlucareHub', identifier: id, glucohost_id: id });
      expect(doc!.notes).toContain(notes[ids.indexOf(id)]!);
    }
  });

  it('zapisuje profil terapii i Nightscout oddaje ten sam dokument', async () => {
    const name = `R${Math.random().toString(36).slice(2, 8)}`;
    const body = {
      name, dia: 4.5,
      basal: [{ min: 0, value: 0.5 }, { min: 420, value: 0.9 }],
      carbRatio: [{ min: 0, value: 12 }],
      sens: [{ min: 0, value: 50 }],
      targets: [{ min: 0, low: 90, high: 130 }],
    };
    const saved = await h.api('PUT', '/v1/me/therapy/profile', { token, body });
    expect(saved.status).toBe(200);
    expect(saved.json.profileEdit).toMatchObject({ state: 'pending' });
    expect(await syncJournal(h.ctx)).toMatchObject({ profiles: 1, failed: 0 });
    const docs = await ns('GET', '/api/v1/profile.json?count=10');
    const doc = (docs as { defaultProfile?: string; enteredBy?: string; store?: Record<string, { dia?: number; basal?: { value: number }[] }> }[])
      .find((d) => d.defaultProfile === name);
    expect(doc).toMatchObject({ enteredBy: 'GlucareHub', defaultProfile: name });
    expect(doc!.store![name]).toMatchObject({ dia: 4.5, basal: [{ time: '00:00', value: 0.5, timeAsSeconds: 0 }, { time: '07:00', value: 0.9, timeAsSeconds: 25200 }] });
    const view = await h.api('GET', '/v1/me/therapy', { token });
    expect(view.json.profileEdit).toMatchObject({ state: 'synced' });
    expect(view.json.profile).toMatchObject({ name, dia: 4.5 });
  });
});
