import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../../src/domain/time.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/**
 * Adres instancji po przełączeniu domeny (cutover): wiersz ma `canonical_host` (nowy adres) i, w oknie przejściowym, `legacy_host` + `legacy_until`
 * (stary adres). KAŻDE miejsce, które pokazuje klientowi adres istniejącej instancji, ma brać zapisany `canonical_host`, a nie składać adres z BASE_DOMAIN
 * procesu (po cutoverze proces może jeszcze mieć stary env, a front stare `VITE_*`): ekran Osoby, lista instancji, Źródła danych, adres uploadera
 * (xDrip+/AAPS/Loop) i mail „instancja gotowa”. Szablony maili i teksty nie mają wpisanych na sztywno hostów.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { BASE_DOMAIN: 'old.example', INSTANCE_HOST_SUFFIX: '-gh' } }); });
afterEach(async () => { await h.close(); });

async function trial() {
  const u = await h.signup();
  const subdomain = `ac${Math.random().toString(36).slice(2, 8)}`;
  const r = await h.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await h.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain, checkoutUrl: r.json.instanceUrl as string };
}
const markCutover = (instanceId: string, canonical: string, legacy: string | null, legacyUntil: Date | null) =>
  h.ctx.db.query(`UPDATE instances SET canonical_host=$2, legacy_host=$3, legacy_until=$4 WHERE id=$1`, [instanceId, canonical, legacy, legacyUntil]);

describe('adres instancji przed cutoverem', () => {
  it('nowa instancja dostaje adres ze starego BASE_DOMAIN i sufiksu (canonical_host zapisany przy zakładaniu)', async () => {
    const o = await trial();
    expect(o.checkoutUrl).toBe(`https://${o.subdomain}-gh.old.example`);
    const me = (await h.api('GET', '/v1/me', { token: o.token })).json;
    expect(me.instance.url).toBe(`https://${o.subdomain}-gh.old.example`);
    expect(me.instance).toMatchObject({ legacyHost: null, legacyUntil: null });
  });
});

describe('adres instancji po cutoverze (canonical_host ustawiony)', () => {
  it('ekran Osoby, lista instancji, Źródła danych i uploader pokazują nowy adres, a stary tylko jako uwaga z datą końca', async () => {
    const o = await trial();
    const until = new Date(h.clock.now().getTime() + 40 * DAY_MS);
    await markCutover(o.instanceId, `${o.subdomain}.glucarehub.com`, `${o.subdomain}-gh.old.example`, until);
    const token = await h.tokenFor(o.accountId);

    const me = (await h.api('GET', '/v1/me', { token })).json;
    expect(me.instance.url).toBe(`https://${o.subdomain}.glucarehub.com`);
    expect(me.instance.legacyHost).toBe(`${o.subdomain}-gh.old.example`);
    expect(me.instance.legacyUntil).toBe(until.toISOString());
    expect(me.instances[0].instance.url).toBe(`https://${o.subdomain}.glucarehub.com`);
    expect((await h.api('GET', '/v1/me/instances', { token })).json.items[0].instance.url).toBe(`https://${o.subdomain}.glucarehub.com`);

    const sources = (await h.api('GET', '/v1/me/data-sources', { token })).json;
    expect(sources.items[0].url).toBe(`https://${o.subdomain}.glucarehub.com`);

    const up = (await h.api('GET', '/v1/me/data-source/uploader', { token })).json;
    expect(up.url).toBe(`https://${o.subdomain}.glucarehub.com`);
    expect(up.xdripUrl).toMatch(new RegExp(`@${o.subdomain}\\.glucarehub\\.com/api/v1/$`));
    // żaden adres „główny” nie wskazuje na starą domenę (stary host wolno wymienić tylko w legacyHost)
    for (const shown of [me.instance.url, me.instances[0].instance.url, sources.items[0].url, up.url, up.xdripUrl]) expect(shown).not.toContain('old.example');
  });

  it('po terminie okna przejściowego stary adres znika z odpowiedzi, nowy zostaje', async () => {
    const o = await trial();
    const until = new Date(h.clock.now().getTime() + 5 * DAY_MS);
    await markCutover(o.instanceId, `${o.subdomain}.glucarehub.com`, `${o.subdomain}-gh.old.example`, until);
    h.clock.advanceDays(6);
    const me = (await h.api('GET', '/v1/me', { token: await h.tokenFor(o.accountId) })).json;
    expect(me.instance).toMatchObject({ url: `https://${o.subdomain}.glucarehub.com`, legacyHost: null, legacyUntil: null });
  });

  it('mail „instancja gotowa” niesie zapisany canonical_host, a nie adres złożony z env procesu', async () => {
    const u = await h.signup();
    const subdomain = `ar${Math.random().toString(36).slice(2, 8)}`;
    const r = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
    });
    expect(r.status).toBe(202);
    // cutover zdążył przestawić wiersz, zanim kolejka dokończyła zakładanie instancji
    await h.ctx.db.query(`UPDATE instances SET canonical_host=$2 WHERE id=$1`, [r.json.instanceId, `${subdomain}.glucarehub.com`]);
    await h.queue.drain();
    const mail = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='instance_ready'`)).rows;
    expect(mail).toHaveLength(1);
    expect(mail[0].payload.url).toBe(`https://${subdomain}.glucarehub.com`);
    for (const locale of ['pl', 'en', 'de'] as const) {
      const text = renderMail({ template: 'instance_ready', payload: { ...mail[0].payload, locale } }).text;
      expect(text).toContain(`${subdomain}.glucarehub.com`);
      expect(text).not.toContain('old.example');
    }
  });
});
