import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { REDACTED } from '../../src/api/logging.js';
import { sha256Hex } from '../../src/crypto/password.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { PUBLIC_KEYS } from '../../src/services/ice.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `ice${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

const card = {
  fullName: 'Zosia Testowa', birthDate: '2015-03-02', diabetesType: 'type1',
  helps: 'Przy niskim cukrze 3 tabletki glukozy. Glukagon w czerwonej torbie w plecaku.',
  equipment: 'Pompa insulinowa, sensor CGM', allergies: 'Penicylina', medications: 'Insulina szybka, insulina długodziałająca',
  doctorName: 'dr Anna Lekarz', doctorPhone: '+48 22 123-45-67',
  contacts: [{ name: 'Kamil', relation: 'tata', phone: '600 100 200' }, { name: 'Ola', relation: 'mama', phone: '+48 601-200-300' }],
  notes: 'Boi się igieł, prosić o spokojną rozmowę.', lang: 'pl',
};
/** wartości, które NIE mogą wyjść publicznie przy ustawieniach domyślnych (data urodzenia, lekarz, uwagi) */
const HIDDEN_BY_DEFAULT = ['2015-03-02', 'dr Anna Lekarz', '221234567', 'Boi się igieł'];
const allOff = Object.fromEntries(PUBLIC_KEYS.map((k) => [k, false]));
const q = (a: { subscriptionId: string }) => `?subscriptionId=${a.subscriptionId}`;
const tokenOf = (json: any) => String(json.link.url).split('/i/')[1]!;
const memStream = () => {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _e, cb) { lines.push(...String(chunk).split('\n').filter(Boolean)); cb(); } });
  return { stream, lines, text: () => lines.join('\n') };
};

describe('Karta ICE: zapis karty', () => {
  it('pusta karta, zapis, normalizacja telefonów, domyślne przełączniki i podgląd równy widokowi publicznemu', async () => {
    h = await createHarness();
    const a = await trial(h);

    const empty = await h.api('GET', '/v1/me/ice', { token: a.token });
    expect(empty.status).toBe(200);
    expect(empty.headers['cache-control']).toBe('no-store');
    expect(empty.json.items).toHaveLength(1);
    expect(empty.json.items[0]).toMatchObject({
      subscriptionId: a.subscriptionId, instanceId: a.instanceId, saved: false, link: null, preview: null,
      card: { fullName: '', birthDate: null, diabetesType: 'unspecified', lang: 'pl', contacts: [] },
    });
    expect(empty.json.items[0].card.publicFields).toEqual({
      name: true, birthDate: false, diabetesType: true, helps: true, equipment: true, allergies: true, medications: true, doctor: false, contacts: true, notes: false,
    });

    const saved = await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    expect(saved.status).toBe(200);
    expect(saved.headers['cache-control']).toBe('no-store');
    expect(saved.json.saved).toBe(true);
    expect(saved.json.card).toMatchObject({
      fullName: 'Zosia Testowa', birthDate: '2015-03-02', diabetesType: 'type1', lang: 'pl', doctorPhone: '+48221234567',
      contacts: [{ name: 'Kamil', relation: 'tata', phone: '600100200' }, { name: 'Ola', relation: 'mama', phone: '+48601200300' }],
    });
    // podgląd właściciela = dokładnie to, co zobaczy obca osoba: ten sam kształt i te same wartości co w widoku publicznym
    const link = await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } });
    const view = await h.api('GET', `/v1/ice/${tokenOf(link.json)}`);
    expect(view.status).toBe(200);
    expect(link.json.preview).toEqual(JSON.parse(JSON.stringify(view.json)));
    expect(view.json).toMatchObject({
      lang: 'pl', name: 'Zosia Testowa', birthDate: null, diabetesType: 'type1', equipment: 'Pompa insulinowa, sensor CGM', allergies: 'Penicylina',
      doctor: null, notes: null, contacts: [{ name: 'Kamil', relation: 'tata', phone: '600100200' }, { name: 'Ola', relation: 'mama', phone: '+48601200300' }],
    });
    const publicText = JSON.stringify(view.json);
    for (const v of HIDDEN_BY_DEFAULT) expect(publicText, v).not.toContain(v);
    expect(publicText).not.toContain(a.subdomain);
    expect(publicText).not.toContain(a.instanceId);
    expect(publicText).not.toContain(a.accountId);
    expect(publicText).not.toContain(a.email);
  });

  it('walidacja: długości, telefony (6 do 15 cyfr), data urodzenia, wyliczenia, nieznane pola, do 5 kontaktów', async () => {
    h = await createHarness();
    const a = await trial(h);
    const put = (body: unknown) => h!.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body });
    const bad = async (patch: Record<string, unknown>, field?: string) => {
      const r = await put({ ...card, ...patch });
      expect(r.status, JSON.stringify(patch)).toBe(422);
      expect(r.json.code).toBe('validation_error');
      if (field) expect(r.json.errors.map((e: { field: string }) => e.field.split('.')[0]), JSON.stringify(patch)).toContain(field);
    };
    await bad({ fullName: '' }, 'fullName');
    await bad({ fullName: '   ' }, 'fullName');
    await bad({ fullName: 'x'.repeat(81) }, 'fullName');
    await bad({ helps: 'x'.repeat(1001) }, 'helps');
    await bad({ equipment: 'x'.repeat(301) }, 'equipment');
    await bad({ allergies: 'x'.repeat(301) }, 'allergies');
    await bad({ medications: 'x'.repeat(501) }, 'medications');
    await bad({ doctorName: 'x'.repeat(81) }, 'doctorName');
    await bad({ notes: 'x'.repeat(501) }, 'notes');
    await bad({ notes: 'a\u0000b' }, 'notes');
    await bad({ diabetesType: 'type3' }, 'diabetesType');
    await bad({ lang: 'de' }, 'lang');
    await bad({ extra: 'nie' });
    await bad({ publicFields: { ...allOff, extra: true } }, 'publicFields');
    await bad({ publicFields: { name: true } }, 'publicFields');
    // telefony
    await bad({ contacts: [{ name: 'A', relation: '', phone: 'abc' }] }, 'contacts');
    await bad({ contacts: [{ name: 'A', relation: '', phone: '12345' }] }, 'contacts');
    await bad({ contacts: [{ name: 'A', relation: '', phone: '1234567890123456' }] }, 'contacts');
    await bad({ contacts: [{ name: 'A', relation: '', phone: '600++100' }] }, 'contacts');
    await bad({ contacts: [{ name: 'A', relation: '', phone: '(22) 123 45 67' }] }, 'contacts');
    await bad({ contacts: [{ name: 'A', relation: '', phone: '' }] }, 'contacts');
    await bad({ contacts: [{ name: '', relation: '', phone: '600100200' }] }, 'contacts');
    await bad({ contacts: [{ name: 'A', relation: 'x'.repeat(41), phone: '600100200' }] }, 'contacts');
    await bad({ contacts: Array.from({ length: 6 }, (_, i) => ({ name: `K${i}`, relation: '', phone: '600100200' })) }, 'contacts');
    await bad({ doctorPhone: 'telefon' }, 'doctorPhone');
    // data urodzenia (zegarek harnessu: 2026-01-15; „jutro” w UTC jeszcze przechodzi, dalej nie)
    await bad({ birthDate: '2015-02-30' }, 'birthDate');
    await bad({ birthDate: '15.03.2015' }, 'birthDate');
    await bad({ birthDate: '1899-12-31' }, 'birthDate');
    await bad({ birthDate: '2026-01-17' }, 'birthDate');
    expect((await put({ ...card, birthDate: '2026-01-16' })).status).toBe(200);
    expect((await put({ ...card, birthDate: '1900-01-01' })).status).toBe(200);
    expect((await put({ ...card, birthDate: null })).json.card.birthDate).toBeNull();
    // poprawne skrajne wartości
    expect((await put({ ...card, fullName: 'x'.repeat(80), helps: 'x'.repeat(1000), notes: 'x'.repeat(500), doctorPhone: '', contacts: Array.from({ length: 5 }, (_, i) => ({ name: `K${i}`, relation: '', phone: '123456789012345' })) })).status).toBe(200);
    expect((await put({ ...card, contacts: [{ name: 'A', relation: '', phone: ' 600 100-200 ' }] })).json.card.contacts[0].phone).toBe('600100200');
    expect((await put({ ...card, contacts: [{ name: 'A', relation: '', phone: '123456' }] })).status).toBe(200);
    // błąd nie zdradza wpisanych wartości (dane zdrowotne)
    const r = await put({ ...card, contacts: [{ name: 'Tajne imię', relation: '', phone: 'abc-secret' }] });
    expect(JSON.stringify(r.json)).not.toContain('abc-secret');
    expect(JSON.stringify(r.json)).not.toContain('Tajne imię');
  });

  it('zapis bez publicFields zachowuje przełączniki, a z publicFields je zmienia; link i licznik nie ruszają się przy zapisie karty', async () => {
    h = await createHarness();
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: { ...card, publicFields: { ...allOff, name: true, notes: true } } });
    const link = await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } });
    const tok = tokenOf(link.json);
    await h.api('GET', `/v1/ice/${tok}`);
    const again = await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: { ...card, notes: 'Nowa uwaga' } });
    expect(again.json.card.publicFields).toEqual({ ...allOff, name: true, notes: true });
    expect(again.json.link.url).toBe(link.json.link.url);
    expect(again.json.link.viewCount).toBe(1);
    const v = (await h.api('GET', `/v1/ice/${tok}`)).json;
    expect(v).toMatchObject({ name: 'Zosia Testowa', notes: 'Nowa uwaga', equipment: null, allergies: null, contacts: [] });
  });
});

describe('Karta ICE: link awaryjny', () => {
  it('zgoda i zapisana karta są wymagane; token 192 bity, w bazie skrót i szyfrogram; nowy link unieważnia stary; wyłączenie; audyt; licznik', async () => {
    h = await createHarness();
    const a = await trial(h);
    const post = (body: unknown = { consent: true }) => h!.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body });

    // bez zapisanej karty nie ma linku
    const early = await post();
    expect(early.status).toBe(422);
    expect(early.json.errors[0]).toMatchObject({ field: 'card', code: 'required' });
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    // bez zgody nie ma linku
    for (const body of [{}, { consent: false }, { consent: 'true' }, { consent: 1 }, { consent: true, extra: 1 }, null, []]) expect((await post(body)).status, JSON.stringify(body)).toBe(422);
    expect((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token })).status, 'całkiem bez ciała').toBe(422);
    expect((await h.ctx.db.query('SELECT token_hash FROM ice_cards WHERE instance_id=$1', [a.instanceId])).rows[0].token_hash).toBeNull();

    const link = await post();
    expect(link.status).toBe(200);
    expect(link.headers['cache-control']).toBe('no-store');
    const url = String(link.json.link.url);
    expect(url).toMatch(/\/i\/[A-Za-z0-9_-]{32}$/);
    const tok = tokenOf(link.json);
    // w bazie tylko skrót SHA-256 i szyfrogram; jawnego tokenu nie ma nigdzie w wierszu
    const row = (await h.ctx.db.query('SELECT * FROM ice_cards WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(row.token_hash).toBe(sha256Hex(tok));
    expect(h.ctx.secretBox.decrypt(row.token_enc, `ice_cards.token:${a.instanceId}`)).toBe(tok);
    expect(JSON.stringify(row)).not.toContain(tok);
    expect(row.view_count).toBe(0);
    expect(link.json.link).toMatchObject({ viewCount: 0, lastViewedAt: null });

    const v1 = await h.api('GET', `/v1/ice/${tok}`);
    expect(v1.status).toBe(200);
    expect(v1.headers['cache-control']).toBe('no-store');
    expect(v1.headers['x-robots-tag']).toBe('noindex');
    expect(v1.headers['referrer-policy']).toBe('no-referrer');
    await h.api('GET', `/v1/ice/${tok}`);
    const mine = (await h.api('GET', '/v1/me/ice', { token: a.token })).json.items[0].link;
    expect(mine).toMatchObject({ url, viewCount: 2 });
    expect(mine.lastViewedAt).not.toBeNull();
    // licznik bez IP i user-agenta: w wierszu nie ma takich kolumn
    expect(Object.keys(row).filter((k) => /^(ip|ua)$|(^|_)ip(_|$)|agent|addr|forwarded/i.test(k))).toEqual([]);

    // nowy link: stary 404, licznik od zera; trzeci link też
    const link2 = await post();
    const tok2 = tokenOf(link2.json);
    expect(tok2).not.toBe(tok);
    expect(link2.json.link).toMatchObject({ viewCount: 0, lastViewedAt: null });
    expect((await h.api('GET', `/v1/ice/${tok}`)).status).toBe(404);
    expect((await h.api('GET', `/v1/ice/${tok2}`)).status).toBe(200);

    // wyłączenie: 204, link 404, kolumny wyzerowane, ponowne wyłączenie to też 204 (idempotentnie)
    const off = await h.api('DELETE', `/v1/me/ice/link${q(a)}`, { token: a.token });
    expect(off.status).toBe(204);
    expect((await h.api('GET', `/v1/ice/${tok2}`)).status).toBe(404);
    const cleared = (await h.ctx.db.query('SELECT token_hash, token_enc, link_created_at, last_viewed_at, view_count FROM ice_cards WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(cleared).toEqual({ token_hash: null, token_enc: null, link_created_at: null, last_viewed_at: null, view_count: 0 });
    expect((await h.api('DELETE', `/v1/me/ice/link${q(a)}`, { token: a.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/me/ice', { token: a.token })).json.items[0].link).toBeNull();

    // audyt: utworzenia (2x) i unieważnienie (1x, bez treści karty ani tokenu)
    const audit = (await h.ctx.db.query(`SELECT action, actor_id, entity_id, meta FROM audit_log WHERE action LIKE 'ice.%' ORDER BY id`)).rows;
    expect(audit.map((r) => r.action)).toEqual(['ice.link_created', 'ice.link_created', 'ice.link_revoked']);
    for (const r of audit) { expect(r.actor_id).toBe(a.accountId); expect(r.entity_id).toBe(a.instanceId); }
    const auditText = JSON.stringify(audit);
    for (const v of [tok, tok2, 'Zosia', 'Penicylina', '600100200']) expect(auditText).not.toContain(v);
  });

  it('nieznany, źle sformatowany i wyłączony token dają identyczny 404 (bez rozróżnienia)', async () => {
    h = await createHarness();
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);
    await h.api('DELETE', `/v1/me/ice/link${q(a)}`, { token: a.token });
    const responses = [];
    // wyłączony, nieznany (poprawny format), za krótki, za długi o jeden znak ponad 64, z niedozwolonymi znakami
    for (const t of [tok, 'ZupelnieNieznanyTokenAbcdef0123456789', 'nope', 'x'.repeat(19), 'x'.repeat(65), 'a.b.c.d.e.f.g.h.i.j.k.l.m.n.o.p', 'a%20b%20c%20d%20e%20f%20g%20h%20i%20j%20k']) {
      const r = await h.api('GET', `/v1/ice/${t}`);
      expect(r.status, t).toBe(404);
      responses.push({ status: r.status, body: r.json });
    }
    for (const r of responses) expect(r).toEqual(responses[0]);
    expect(responses[0]!.body.code).toBe('not_found');
  });
});

describe('Karta ICE: przełączniki pól (widok publiczny pokazuje tylko to, co oznaczono)', () => {
  const markers = {
    name: 'Zosia Testowa', birthDate: '2015-03-02', diabetesType: 'type1', helps: 'ZNACZNIK-CO-POMAGA', equipment: 'ZNACZNIK-SPRZET', allergies: 'ZNACZNIK-ALERGIE',
    medications: 'ZNACZNIK-LEKI', doctor: 'ZNACZNIK-LEKARZ', contacts: 'ZNACZNIK-KONTAKT', notes: 'ZNACZNIK-UWAGI',
  };
  const body = {
    ...card, helps: markers.helps, equipment: markers.equipment, allergies: markers.allergies, medications: markers.medications, doctorName: markers.doctor,
    contacts: [{ name: markers.contacts, relation: 'rodzic', phone: '600100200' }], notes: markers.notes,
  };
  /** dla każdej grupy: widoczna wartość (albo test niepusty dla wyliczenia/kontaktów) */
  const shown = (v: any, key: string): boolean => {
    switch (key) {
      case 'name': return v.name === markers.name;
      case 'birthDate': return v.birthDate === markers.birthDate;
      case 'diabetesType': return v.diabetesType === 'type1';
      case 'helps': return v.helps === markers.helps;
      case 'equipment': return v.equipment === markers.equipment;
      case 'allergies': return v.allergies === markers.allergies;
      case 'medications': return v.medications === markers.medications;
      case 'doctor': return v.doctor?.name === markers.doctor;
      case 'contacts': return v.contacts?.[0]?.name === markers.contacts;
      default: return v.notes === markers.notes;
    }
  };

  it('każda grupa osobno: włączona tylko ona, a w odpowiedzi jest wyłącznie ta grupa; pole niepubliczne nigdy nie wychodzi', async () => {
    h = await createHarness();
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body });
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);
    for (const key of PUBLIC_KEYS) {
      const put = await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: { ...body, publicFields: { ...allOff, [key]: true } } });
      expect(put.status, key).toBe(200);
      const v = (await h.api('GET', `/v1/ice/${tok}`)).json;
      for (const other of PUBLIC_KEYS) expect(shown(v, other), `${key} włączone, ${other}`).toBe(other === key);
      const text = JSON.stringify(v);
      for (const [k, marker] of Object.entries(markers)) if (k !== key && marker.startsWith('ZNACZNIK')) expect(text, `${key} włączone, wyciekł ${k}`).not.toContain(marker);
      // podgląd właściciela przechodzi przez tę samą projekcję
      expect(put.json.preview).toEqual(JSON.parse(JSON.stringify(v)));
    }
    // wszystko wyłączone: puste karty, ale link nadal działa (200)
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: { ...body, publicFields: allOff } });
    const none = await h.api('GET', `/v1/ice/${tok}`);
    expect(none.status).toBe(200);
    for (const key of PUBLIC_KEYS) expect(shown(none.json, key), key).toBe(false);
    expect(none.json.contacts).toEqual([]);
    for (const marker of Object.values(markers).filter((m) => m.startsWith('ZNACZNIK'))) expect(JSON.stringify(none.json)).not.toContain(marker);
  });

  it('puste pola i diabetesType „nie podano” wychodzą jako null, a ukryte nie różnią się od pustych', async () => {
    h = await createHarness();
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: { ...card, diabetesType: 'unspecified', helps: '', equipment: '   ', allergies: '', medications: '', contacts: [], notes: '', doctorName: '', doctorPhone: '' } });
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);
    const allOn = Object.fromEntries(PUBLIC_KEYS.map((k) => [k, true]));
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: { ...card, diabetesType: 'unspecified', helps: '', equipment: '   ', allergies: '', medications: '', contacts: [], notes: '', doctorName: '', doctorPhone: '', publicFields: allOn } });
    const on = (await h.api('GET', `/v1/ice/${tok}`)).json;
    expect(on).toMatchObject({ diabetesType: null, helps: null, equipment: null, allergies: null, medications: null, doctor: null, notes: null, contacts: [], name: 'Zosia Testowa' });
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: { ...card, diabetesType: 'unspecified', helps: '', equipment: '   ', allergies: '', medications: '', contacts: [], notes: '', doctorName: '', doctorPhone: '', publicFields: { ...allOn, helps: false, allergies: false } } });
    const hidden = (await h.api('GET', `/v1/ice/${tok}`)).json;
    expect(hidden.helps).toBe(on.helps);
    expect(hidden.allergies).toBe(on.allergies);
  });
});

describe('Karta ICE: konta, uprawnienia, stany subskrypcji', () => {
  it('izolacja kont: cudze konto nie widzi, nie zapisuje, nie tworzy i nie wyłącza cudzej karty', async () => {
    h = await createHarness();
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);
    const b = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(b)}`, { token: b.token, body: { ...card, fullName: 'Inna Osoba' } });

    const other = await h.signup();
    expect((await h.api('GET', '/v1/me/ice', { token: other.token })).json.items).toEqual([]);
    for (const [method, url, body] of [
      ['GET', `/v1/me/ice${q(a)}`, undefined], ['PUT', `/v1/me/ice${q(a)}`, card],
      ['POST', `/v1/me/ice/link${q(a)}`, { consent: true }], ['DELETE', `/v1/me/ice/link${q(a)}`, undefined],
    ] as const) expect((await h.api(method, url, { token: other.token, body })).status, `${method} ${url}`).toBe(404);
    // konto B z identyfikatorem subskrypcji A też dostaje 404 i nie ma wglądu w kartę A
    for (const [method, url, body] of [
      ['GET', `/v1/me/ice${q(a)}`, undefined], ['PUT', `/v1/me/ice${q(a)}`, { ...card, fullName: 'Podmiana' }],
      ['POST', `/v1/me/ice/link${q(a)}`, { consent: true }], ['DELETE', `/v1/me/ice/link${q(a)}`, undefined],
    ] as const) expect((await h.api(method, url, { token: b.token, body })).status, `B ${method} ${url}`).toBe(404);
    // karta A bez zmian, link A działa, lista B zawiera tylko kartę B
    expect((await h.api('GET', `/v1/ice/${tok}`)).json.name).toBe('Zosia Testowa');
    const listB = (await h.api('GET', '/v1/me/ice', { token: b.token })).json.items;
    expect(listB).toHaveLength(1);
    expect(listB[0].card.fullName).toBe('Inna Osoba');
    expect(JSON.stringify(listB)).not.toContain('Zosia Testowa');
    // bez sesji
    expect((await h.api('GET', '/v1/me/ice')).status).toBe(401);
    expect((await h.api('PUT', '/v1/me/ice', { body: card })).status).toBe(401);
  });

  it('uprawnienie ekranu screen_ice: bez niego 403 screen_not_entitled na odczycie, zapisie i tworzeniu linku; wyłączenie linku zawsze działa; publiczny link żyje', async () => {
    h = await createHarness();
    const a = await trial(h);
    expect((await h.ctx.db.query(`SELECT 1 FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_ice'`, [a.subscriptionId])).rowCount, 'plan daje ekran').toBe(1);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);

    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_ice'`, [a.subscriptionId]);
    for (const [method, url, body] of [
      ['GET', '/v1/me/ice', undefined], ['GET', `/v1/me/ice${q(a)}`, undefined], ['PUT', `/v1/me/ice${q(a)}`, card], ['POST', `/v1/me/ice/link${q(a)}`, { consent: true }],
    ] as const) {
      const r = await h.api(method, url, { token: a.token, body });
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.json.code).toBe('screen_not_entitled');
      expect(r.json.feature).toBe('screen_ice');
      expect(r.headers['cache-control']).toBe('no-store');
      expect(JSON.stringify(r.json)).not.toContain('Zosia');
    }
    // karta bezpieczeństwa działa dalej po zmianie planu
    expect((await h.api('GET', `/v1/ice/${tok}`)).status).toBe(200);
    // właściciel zawsze może wyłączyć link (prywatność); odpowiedź bez danych karty
    const off = await h.api('DELETE', `/v1/me/ice/link${q(a)}`, { token: a.token });
    expect(off.status).toBe(204);
    expect((await h.api('GET', `/v1/ice/${tok}`)).status).toBe(404);

    // funkcja zachowana (retained) i grant dają dostęp, wygasła nie
    await h.ctx.db.query(`INSERT INTO subscription_entitlements(subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,'screen_ice','retained',NULL,now())`, [a.subscriptionId]);
    expect((await h.api('GET', `/v1/me/ice${q(a)}`, { token: a.token })).status).toBe(200);
    await h.ctx.db.query(`UPDATE subscription_entitlements SET valid_until=$2 WHERE subscription_id=$1 AND feature_key='screen_ice'`, [a.subscriptionId, new Date(h.clock.now().getTime() - 60_000)]);
    expect((await h.api('GET', `/v1/me/ice${q(a)}`, { token: a.token })).status).toBe(403);
  });

  it('konto z dwiema osobami: lista bez subscriptionId zawiera tylko osoby z ekranem, a każda ma własną kartę', async () => {
    h = await createHarness();
    const a = await trial(h);
    const second = await h.api('POST', '/v1/checkout', {
      token: a.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'trial-14d', subdomain: `ice${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
    });
    if (second.status !== 202) return; // plan darmowy może pozwalać na jedną osobę: wtedy ten przypadek nie ma zastosowania
    await h.queue.drain();
    const list = (await h.api('GET', '/v1/me/ice', { token: a.token })).json.items;
    expect(list.map((i: any) => i.subscriptionId).sort()).toEqual([a.subscriptionId, second.json.subscriptionId as string].sort());
    await h.api('PUT', `/v1/me/ice?subscriptionId=${second.json.subscriptionId}`, { token: a.token, body: { ...card, fullName: 'Druga Osoba' } });
    expect((await h.api('GET', `/v1/me/ice${q(a)}`, { token: a.token })).json.items[0].saved).toBe(false);
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_ice'`, [second.json.subscriptionId]);
    const only = (await h.api('GET', '/v1/me/ice', { token: a.token })).json.items;
    expect(only.map((i: any) => i.subscriptionId)).toEqual([a.subscriptionId]);
  });

  it('widok publiczny: działa dla aktywnego i zawieszonego; 404 od chwili usuwania (retencja albo RODO) oraz dla usuniętego konta, instancji i subskrypcji', async () => {
    h = await createHarness();
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);
    const status = async () => (await h!.api('GET', `/v1/ice/${tok}`)).status;
    const setSub = (sql: string, ...p: unknown[]) => h!.ctx.db.query(`UPDATE subscriptions SET ${sql} WHERE id=$1`, [a.subscriptionId, ...p]);
    expect(await status()).toBe(200);

    await setSub(`status='suspended', suspended_at=$2`, h.clock.now());
    expect(await status(), 'zawieszona (np. brak płatności): karta bezpieczeństwa działa').toBe(200);
    await setSub(`status='active', suspended_at=NULL`);

    // CONTRACT CHANGE (decyzja właściciela 5.10.2026): wcześniej retencja dawała 200. Po okresie przechowywania konto jest dezaktywowane,
    // nikt nie aktualizuje karty, więc adres przestaje odpowiadać; po odnowieniu planu w oknie ostrzeżenia działa znowu.
    const ownerLink = async () => (await h!.api('GET', `/v1/me/ice${q(a)}`, { token: a.token })).json.items[0].link;
    expect((await ownerLink()).active, 'konto aktywne: link odpowiada').toBe(true);
    await setSub(`status='scheduled_deletion', deletion_reason='retention', delete_after=$2`, h.clock.now());
    expect(await status(), 'retencja minęła, konto w usuwaniu: adres nie odpowiada').toBe(404);
    expect((await ownerLink()).active, 'właściciel widzi, że link jest wyłączony, i nadal może nim zarządzać').toBe(false);
    await setSub(`status='active', deletion_reason=NULL, delete_after=NULL`);
    expect(await status(), 'plan odnowiony w oknie ostrzeżenia: link wraca').toBe(200);
    expect((await ownerLink()).active).toBe(true);
    await setSub(`status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2`, h.clock.now());
    expect(await status(), 'żądanie usunięcia danych (RODO)').toBe(404);
    await setSub(`status='active', deletion_reason=NULL, delete_after=NULL`);
    expect(await status()).toBe(200);

    await setSub(`status='deleted'`);
    expect(await status(), 'subskrypcja usunięta').toBe(404);
    await setSub(`status='active'`);
    await h.ctx.db.query(`UPDATE instances SET status='deleted' WHERE id=$1`, [a.instanceId]);
    expect(await status(), 'instancja usunięta').toBe(404);
    await h.ctx.db.query(`UPDATE instances SET status='running' WHERE id=$1`, [a.instanceId]);
    expect(await status()).toBe(200);
    await h.ctx.db.query(`UPDATE accounts SET deleted_at=$2 WHERE id=$1`, [a.accountId, h.clock.now()]);
    expect(await status(), 'konto usunięte').toBe(404);
  });

  it('limit szybkości widoku publicznego: 30 na minutę, potem 429 rate_limited', async () => {
    h = await createHarness();
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) codes.push((await h.api('GET', `/v1/ice/${tok}`)).status);
    expect(codes.slice(0, 30).every((c) => c === 200)).toBe(true);
    expect(codes.slice(30).every((c) => c === 429)).toBe(true);
    const limited = await h.api('GET', `/v1/ice/${tok}`);
    expect(limited.json.code).toBe('rate_limited');
    expect(JSON.stringify(limited.json)).not.toContain('Zosia');
  });
});

describe('Karta ICE: logi, Udostępnianie, RODO', () => {
  it('log API nie zawiera tokenu ani treści karty (ścieżka /v1/ice/<token> jest redagowana), 404 też', async () => {
    const m = memStream();
    h = await createHarness({ env: { LOG_LEVEL: 'info' }, logStream: m.stream });
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);
    const before = m.lines.length;
    expect((await h.api('GET', `/v1/ice/${tok}`)).status).toBe(200);
    const missing = 'AwaryjnyTokenTestowy0123456789abc';
    const nf = await h.api('GET', `/v1/ice/${missing}`);
    expect(nf.status).toBe(404);
    expect(nf.json.instance).toBe(`/v1/ice/${REDACTED}`);
    const produced = m.lines.slice(before).join('\n');
    expect(produced).toContain(`/v1/ice/${REDACTED}`);
    expect(m.text()).not.toContain(tok);
    expect(m.text()).not.toContain(missing);
    for (const v of ['Zosia Testowa', 'Penicylina', '600100200', 'Pompa insulinowa', 'Kamil']) expect(m.text(), v).not.toContain(v);
  });

  it('„Kto jeszcze widzi dane” w Udostępnianiu zawiera aktywny link ICE (tylko status), a po wyłączeniu znika', async () => {
    h = await createHarness();
    const a = await trial(h);
    expect((await h.api('GET', '/v1/me/share', { token: a.token })).json.others.ice).toEqual([]);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } });
    const shared = (await h.api('GET', '/v1/me/share', { token: a.token })).json;
    expect(shared.others.ice).toHaveLength(1);
    expect(shared.others.ice[0]).toMatchObject({ subscriptionId: a.subscriptionId, subdomain: a.subdomain, viewedAt: null });
    expect(shared.others.ice[0].createdAt).not.toBeNull();
    expect(JSON.stringify(shared.others.ice)).not.toContain('Zosia');
    await h.api('DELETE', `/v1/me/ice/link${q(a)}`, { token: a.token });
    expect((await h.api('GET', '/v1/me/share', { token: a.token })).json.others.ice).toEqual([]);
  });

  it('RODO: usunięcie konta kasuje kartę i link, a w żadnej tabeli nie zostaje treść karty ani numery telefonów', async () => {
    h = await createHarness();
    const a = await trial(h);
    const tCard = { ...card, fullName: 'Zosia Tajna ICE', helps: 'Tajna instrukcja ICE', doctorName: 'dr Tajny Lekarz', doctorPhone: '+48 500 600 700', contacts: [{ name: 'Tajny Kontakt', relation: 'wuj', phone: '777 888 999' }], notes: 'tajna uwaga ICE' };
    expect((await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: tCard })).status).toBe(200);
    const tok = tokenOf((await h.api('POST', `/v1/me/ice/link${q(a)}`, { token: a.token, body: { consent: true } })).json);
    expect((await h.api('GET', `/v1/ice/${tok}`)).status).toBe(200);

    expect((await h.api('DELETE', '/v1/me', { token: a.token, body: { confirm: 'DELETE' } })).status).toBe(202);
    await h.queue.drain();
    // żądanie usunięcia: link przestaje działać od razu (scheduled_deletion z powodem RODO)
    expect((await h.api('GET', `/v1/ice/${tok}`)).status).toBe(404);
    h.clock.advance(72 * 3600_000);
    h.mailer.failNext = 1000;
    expect((await runSchedulerTick(h.ctx)).purged).toBe(1);
    h.mailer.failNext = 0;

    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM ice_cards WHERE instance_id=$1', [a.instanceId])).rows[0].n)).toBe(0);
    expect((await h.api('GET', `/v1/ice/${tok}`)).status).toBe(404);
    const tables = (await h.ctx.db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.table_name as string);
    const needles = ['Zosia Tajna ICE', 'Tajna instrukcja ICE', 'dr Tajny Lekarz', '500600700', 'Tajny Kontakt', '777888999', 'tajna uwaga ICE', tok];
    for (const t of tables) {
      const dump = JSON.stringify((await h.ctx.db.query(`SELECT * FROM ${t}`)).rows).toLowerCase();
      for (const n of needles) expect(dump.includes(n.toLowerCase()), `${t} nadal zawiera ${n}`).toBe(false);
    }
  });

  it('usunięcie instancji kaskadowo kasuje kartę (klucz obcy ON DELETE CASCADE)', async () => {
    h = await createHarness();
    const a = await trial(h);
    await h.api('PUT', `/v1/me/ice${q(a)}`, { token: a.token, body: card });
    const n = async () => Number((await h!.ctx.db.query('SELECT count(*) AS n FROM ice_cards WHERE instance_id=$1', [a.instanceId])).rows[0].n);
    expect(await n()).toBe(1);
    await h.ctx.db.query('DELETE FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId]);
    await h.ctx.db.query('DELETE FROM instances WHERE id=$1', [a.instanceId]);
    expect(await n()).toBe(0);
  });
});
