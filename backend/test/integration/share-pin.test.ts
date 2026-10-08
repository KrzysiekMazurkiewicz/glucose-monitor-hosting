import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/crypto/password.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { adminLogs } from '../../src/services/admin-console.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { flushOutbox } from '../../src/services/outbox.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-078 (PR-24): PIN linku „Udostępnianie” odporny na zgadywanie. Licznik błędów nie jest zerowany ani blokadą, ani poprawnym PIN-em (wygasa po dobie),
 * z eskalacją: po 3 blokadach link nieaktywny do decyzji właściciela, audyt `share.pin_locked` i e-mail do właściciela konta (bez danych zdrowotnych).
 * Nowe linki mają PIN 6-cyfrowy, stare 4-cyfrowe działają dalej.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const MIN = 60_000;
const HOUR = 60 * MIN;

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `pi${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

/** konto z jednym linkiem „Raport dla lekarza” z PIN-em; zwraca token linku, PIN i funkcje do kolejnych żądań */
async function linkWithPin(hh: Harness) {
  const a = await trial(hh);
  await pollGlucose(hh.ctx);
  const made = await hh.api('POST', `/v1/me/share?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { label: 'dr Nowak', scope: 'report', days: null, pin: true } });
  expect(made.status).toBe(201);
  const token = (made.json.link.url as string).split('/v/')[1]!;
  const pin = made.json.pin as string;
  const wrong = pin === '000000' ? '111111' : '000000';
  const view = (p?: string) => hh.api('GET', `/v1/share/${token}`, p === undefined ? {} : { headers: { 'x-share-pin': p } });
  /** pięć złych PIN-ów z rzędu: statusy odpowiedzi */
  const fiveWrong = async () => {
    const out: Awaited<ReturnType<typeof view>>[] = [];
    for (let i = 0; i < 5; i++) out.push(await view(wrong));
    return out;
  };
  const list = async () => (await hh.api('GET', '/v1/me/share', { token: await hh.tokenFor(a.accountId) })).json.links[0];
  const auditRows = async (action: string) => (await hh.ctx.db.query('SELECT actor_type, entity_id, meta FROM audit_log WHERE action=$1 ORDER BY id', [action])).rows;
  return { a, token, pin, wrong, view, fiveWrong, list, auditRows, linkId: made.json.link.id as string };
}

describe('PIN linku: licznik błędów (AUD-078)', () => {
  it('poprawny PIN nie zeruje licznika: 4 złe, dobry, zły → 429 pin_locked', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    for (const left of [4, 3, 2, 1]) {
      const r = await l.view(l.wrong);
      expect(r.status).toBe(401);
      expect(r.json).toMatchObject({ code: 'pin_invalid', triesLeft: left });
    }
    expect((await l.view(l.pin)).status).toBe(200); // dobry PIN jako piąta próba wpuszcza…
    const last = await l.view(l.wrong); //              …ale nie zdejmuje czterech błędów
    expect(last.status).toBe(429);
    expect(last.json).toMatchObject({ code: 'pin_locked', retryAfterSeconds: 900 });
    expect((await l.view(l.pin)).status).toBe(429); // blokada obowiązuje także dobry PIN
    h.clock.advance(16 * MIN);
    expect((await l.view(l.pin)).status).toBe(200);
  });

  it('widok odświeżany co minutę z dobrym PIN-em się nie blokuje (dobre próby nie liczą się jako błędy)', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    for (let i = 0; i < 20; i++) { // limit 30/min/IP trasy publicznej liczy czas rzeczywisty, nie zegar testu
      expect((await l.view(l.pin)).status, `odświeżenie ${i}`).toBe(200);
      h.clock.advance(MIN);
    }
    expect((await l.view(l.wrong)).json).toMatchObject({ code: 'pin_invalid', triesLeft: 4 });
  });

  it('błędy starsze niż doba wygasają: 4 złe, +25 h, 4 złe → bez blokady; piąty w nowej dobie blokuje', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    for (let i = 0; i < 4; i++) expect((await l.view(l.wrong)).status).toBe(401);
    h.clock.advance(25 * HOUR);
    const again = [];
    for (let i = 0; i < 4; i++) again.push(await l.view(l.wrong));
    expect(again.map((r) => r.status)).toEqual([401, 401, 401, 401]);
    expect(again[0]!.json.triesLeft).toBe(4); // nowa doba liczy od zera
    expect((await l.view(l.wrong)).status).toBe(429);
  });

  it('równoległe zgadywanie z dobrym PIN-em w serii: najwyżej 5 rozstrzygnięć (200 albo 401), reszta 429', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    const others = Array.from({ length: 12 }, (_, i) => String(100_000 + i)).filter((g) => g !== l.pin).slice(0, 11);
    const guesses = [l.pin, ...others].sort(() => Math.random() - 0.5);
    const burst = await Promise.all(guesses.map((g) => l.view(g)));
    const decided = burst.filter((r) => r.status === 200 || r.status === 401).length;
    expect(decided).toBeLessThanOrEqual(5);
    expect(burst.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(7);
  });
});

describe('PIN linku: eskalacja blokad (AUD-078)', () => {
  it('3 blokady → link nieaktywny do decyzji właściciela, audyt share.pin_locked i e-mail do właściciela', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);

    // cykl 1 i 2: zwykła blokada na 15 min, po niej znów 5 prób
    for (const cycle of [1, 2]) {
      const r = await l.fiveWrong();
      expect(r.map((x) => x.status), `cykl ${cycle}`).toEqual([401, 401, 401, 401, 429]);
      expect(r.slice(0, 4).map((x) => x.json.triesLeft), `cykl ${cycle}: próby do najbliższej blokady`).toEqual([4, 3, 2, 1]);
      expect(r[4]!.json).toMatchObject({ code: 'pin_locked', retryAfterSeconds: 900 });
      expect(r[4]!.json.blocked).toBeUndefined();
      h.clock.advance(16 * MIN);
    }
    expect((await l.list())).toMatchObject({ pinLocks: 2, pinBlocked: false });
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='share_pin_blocked'`)).rows[0].n).toBe(0); // e-mail dopiero po trzeciej

    // cykl 3: trzecia blokada = link nieaktywny (bez czasu, bez retryAfterSeconds)
    const third = await l.fiveWrong();
    expect(third.map((x) => x.status)).toEqual([401, 401, 401, 401, 429]);
    expect(third[4]!.json).toMatchObject({ code: 'pin_locked', blocked: true });
    expect(third[4]!.json.retryAfterSeconds).toBeUndefined();
    expect(third[4]!.headers['retry-after']).toBeUndefined();

    // cykl 4 po 16 minutach, po dobie i po tygodniu: dalej zablokowany, także dla dobrego PIN-u i bez PIN-u
    for (const wait of [16 * MIN, 24 * HOUR, 7 * 24 * HOUR]) {
      h.clock.advance(wait);
      for (const p of [l.pin, l.wrong, undefined]) {
        const r = await l.view(p);
        expect(r.status).toBe(429);
        expect(r.json).toMatchObject({ code: 'pin_locked', blocked: true });
      }
    }

    // audyt: jedna pozycja na każdą blokadę, bez PIN-ów, tokenów i etykiety
    const rows = await l.auditRows('share.pin_locked');
    expect(rows.map((r) => r.meta)).toEqual([
      expect.objectContaining({ locks: 1, blocked: false }),
      expect.objectContaining({ locks: 2, blocked: false }),
      expect.objectContaining({ locks: 3, blocked: true, mailed: true }),
    ]);
    expect(rows.every((r) => r.actor_type === 'system' && r.entity_id === l.a.instanceId)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(l.token);
    expect(JSON.stringify(rows)).not.toContain(l.pin);
    expect(JSON.stringify(rows)).not.toContain('dr Nowak');
    // konsola admina czyta te wpisy po ludzku (z nazwą osoby jako celem), nie jako surowy kod akcji
    const logged = (await adminLogs(h.ctx, 'system')).filter((x) => x.text === 'A read-only share link was locked after wrong PINs');
    expect(logged).toHaveLength(3);
    expect(logged.every((x) => x.target === l.a.subdomain)).toBe(true);

    // e-mail: jeden, do właściciela konta, tylko po trzeciej blokadzie, bez etykiety linku, osoby i danych zdrowotnych
    expect((await flushOutbox(h.ctx)).failed).toBe(0);
    const blocked = h.mailer.sent.filter((m) => m.template === 'share_pin_blocked');
    expect(blocked).toHaveLength(1);
    const mail = blocked[0]!;
    expect(mail).toMatchObject({ to: l.a.email, template: 'share_pin_blocked' });
    expect(Object.keys(mail.payload ?? {}).sort()).toEqual(['link', 'locale']);
    const text = renderMail(mail).text;
    expect(text).toContain('/dashboard/share');
    for (const secret of ['dr Nowak', l.a.subdomain, l.token, l.pin, 'mg/dL', 'glukoz', 'glucose']) expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
    // panel właściciela widzi stan
    expect(await l.list()).toMatchObject({ hasPin: true, pinLength: 6, pinLocks: 3, pinBlocked: true });
  });

  it('równoległa seria przy drugiej blokadzie: dokładnie jedna próba zakłada trzecią (jeden audyt, jeden e-mail), reszta dostaje 429 blocked', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    // stan po dwóch blokadach i dziewięciu błędach w dobie: następny zły PIN to dziesiąty, czyli trzecia blokada
    await h.ctx.db.query('UPDATE share_links SET pin_fails=9, pin_fail_since=$2, pin_locks=2 WHERE id=$1', [l.linkId, h.clock.now()]);
    const burst = await Promise.all(Array.from({ length: 12 }, () => l.view(l.wrong)));
    expect(burst.map((r) => r.status)).toEqual(Array(12).fill(429));
    expect(burst.every((r) => r.json.blocked === true)).toBe(true);
    expect((await l.auditRows('share.pin_locked')).map((r) => r.meta.locks)).toEqual([3]);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='share_pin_blocked'`)).rows[0].n).toBe(1);
    expect(await l.list()).toMatchObject({ pinLocks: 3, pinBlocked: true });
  });

  it('odblokowanie w panelu (POST /v1/me/share/:id/unlock): cudze konto 404, audyt share.pin_unlocked, PIN działa znowu, liczniki od zera', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    for (const wait of [16 * MIN, 16 * MIN, 0]) {
      await l.fiveWrong();
      h.clock.advance(wait);
    }
    expect((await l.view(l.pin)).status).toBe(429);

    const owner = await h.tokenFor(l.a.accountId);
    const other = await h.signup();
    expect((await h.api('POST', `/v1/me/share/${l.linkId}/unlock`, { token: other.token })).status).toBe(404);
    expect((await h.api('POST', `/v1/me/share/${randomUUID()}/unlock`, { token: owner })).status).toBe(404);
    expect((await h.api('POST', '/v1/me/share/nie-uuid/unlock', { token: owner })).status).toBe(404);
    expect((await h.api('POST', `/v1/me/share/${l.linkId}/unlock`)).status).toBe(401);
    expect((await l.view(l.pin)).status).toBe(429); // żadna z tych prób niczego nie odblokowała

    const un = await h.api('POST', `/v1/me/share/${l.linkId}/unlock`, { token: owner });
    expect(un.status).toBe(200);
    expect(un.json).toMatchObject({ id: l.linkId, pinBlocked: false, pinLocks: 0, pinFailed: 0, pinLength: 6, hasPin: true });
    expect((await l.auditRows('share.pin_unlocked')).map((r) => ({ actor: r.actor_type, entity: r.entity_id }))).toEqual([{ actor: 'customer', entity: l.a.instanceId }]);
    expect((await adminLogs(h.ctx, 'customer')).some((x) => x.text === 'Unlocked a read-only share link after wrong PINs')).toBe(true);
    expect((await l.view(l.pin)).status).toBe(200);
    // od zera: cztery złe nie blokują, piąty tak (pierwsza blokada, nie trzecia)
    const again = await l.fiveWrong();
    expect(again.map((x) => x.status)).toEqual([401, 401, 401, 401, 429]);
    expect(again[4]!.json.blocked).toBeUndefined();
  });

  it('e-mail o blokadzie idzie tylko na potwierdzony adres; link i tak jest zablokowany, a audyt mówi, że maila nie było', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    await h.ctx.db.query('UPDATE accounts SET email_verified_at=NULL WHERE id=$1', [l.a.accountId]);
    for (const wait of [16 * MIN, 16 * MIN, 0]) {
      await l.fiveWrong();
      h.clock.advance(wait);
    }
    expect((await l.view(l.pin)).json).toMatchObject({ code: 'pin_locked', blocked: true });
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='share_pin_blocked'`)).rows[0].n).toBe(0);
    expect((await l.auditRows('share.pin_locked')).at(-1)!.meta).toMatchObject({ locks: 3, blocked: true, mailed: false, mailSkipped: 'unverified_email' });
  });

  it('retry po 429 w kliencie HTTP (ten sam zły PIN jeszcze raz) nie zakłada drugiej blokady ani drugiego e-maila', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    for (const wait of [16 * MIN, 16 * MIN, 0]) {
      const r = await l.fiveWrong();
      expect(r[4]!.status).toBe(429);
      expect((await l.view(l.wrong)).status).toBe(429); // powtórka tego samego żądania
      h.clock.advance(wait);
    }
    expect((await l.auditRows('share.pin_locked')).map((r) => r.meta.locks)).toEqual([1, 2, 3]);
    expect((await flushOutbox(h.ctx)).failed).toBe(0);
    expect(h.mailer.sent.filter((m) => m.template === 'share_pin_blocked')).toHaveLength(1);
  });
});

describe('PIN linku: długość (AUD-078)', () => {
  it('nowy link ma PIN 6 cyfr, pin_required i pin_invalid niosą pinLength, 4 cyfry do niego nie pasują (i liczą się jako błąd)', async () => {
    h = await createHarness();
    const l = await linkWithPin(h);
    expect(l.pin).toMatch(/^\d{6}$/);
    expect(await l.list()).toMatchObject({ hasPin: true, pinLength: 6, pinLocks: 0, pinBlocked: false, pinFailed: 0 });
    const ask = await l.view();
    expect(ask.status).toBe(401);
    expect(ask.json).toMatchObject({ code: 'pin_required', pinLength: 6 });
    const short = await l.view(l.pin.slice(0, 4));
    expect(short.json).toMatchObject({ code: 'pin_invalid', triesLeft: 4, pinLength: 6 });
    expect(await l.list()).toMatchObject({ pinFailed: 1 }); // właściciel widzi próby
    expect((await l.view(l.pin)).status).toBe(200);
  });

  it('link bez PIN-u: pinLength null; PIN 6-cyfrowy jest losowany z 1 000 000 (nie 10 000)', async () => {
    h = await createHarness();
    const a = await trial(h);
    const open = await h.api('POST', `/v1/me/share?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { label: 'Babcia', scope: 'now', days: null, pin: false } });
    expect(open.json.pin).toBeNull();
    expect(open.json.link).toMatchObject({ hasPin: false, pinLength: null, pinBlocked: false, pinLocks: 0, pinFailed: 0 });
    const pins = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const r = await h.api('POST', `/v1/me/share?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { label: `L${i}`, scope: 'now', days: 7, pin: true } });
      expect(r.json.pin).toMatch(/^\d{6}$/);
      pins.add(r.json.pin);
    }
    expect(pins.size).toBeGreaterThan(8); // 12 losowań z 10^6: powtórki praktycznie nie istnieją
  });

  it('stary link z 4-cyfrowym PIN-em (sprzed migracji 068) działa dalej; panel widzi pinLength 4; dla niego 6 cyfr to zły PIN', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const token = 'legacyPinLinkLegacyPinLink0042';
    const id = randomUUID();
    await h.ctx.db.query(
      `INSERT INTO share_links(id, account_id, instance_id, label, scope, token_hash, token_enc, pin_hash, created_at) VALUES ($1,$2,$3,'Stary','now',$4,$5,$6,$7)`,
      [id, a.accountId, a.instanceId, sha256Hex(token), h.ctx.secretBox.encrypt(token, `share_links.token:${id}`), sha256Hex(`share-pin:${token}:4821`), h.clock.now()],
    );
    const get = (p?: string) => h!.api('GET', `/v1/share/${token}`, p === undefined ? {} : { headers: { 'x-share-pin': p } });
    expect((await get()).json).toMatchObject({ code: 'pin_required', pinLength: 4 });
    expect((await get('4821')).status).toBe(200);
    expect((await get('482100')).json).toMatchObject({ code: 'pin_invalid', pinLength: 4 });
    expect((await get('1111')).json).toMatchObject({ code: 'pin_invalid', triesLeft: 3 });
    const row = (await h.api('GET', '/v1/me/share', { token: a.token })).json.links.find((x: { id: string }) => x.id === id);
    expect(row).toMatchObject({ hasPin: true, pinLength: 4, pinBlocked: false });
  });
});

describe('szablon share_pin_blocked', () => {
  it('PL i EN: temat, link do panelu, bez danych; brak linku w payloadzie niczego nie psuje', () => {
    for (const locale of ['pl', 'en']) {
      const m = renderMail({ template: 'share_pin_blocked', payload: { locale, link: 'https://app.example.test/dashboard/share' } }, 'ZzMarka');
      expect(m.subject.length).toBeGreaterThan(10);
      expect(m.text).toContain('https://app.example.test/dashboard/share');
      expect(m.text).toContain('— ZzMarka');
      expect(m.html).toContain('href="https://app.example.test/dashboard/share"');
      expect(renderMail({ template: 'share_pin_blocked', payload: { locale } }).text.length).toBeGreaterThan(40);
    }
    expect(renderMail({ template: 'share_pin_blocked', payload: { locale: 'pl' } }).subject).toMatch(/PIN/);
    expect(renderMail({ template: 'share_pin_blocked', payload: { locale: 'en' } }).subject).toMatch(/PIN/);
  });
});
