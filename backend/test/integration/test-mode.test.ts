import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { computeMaxInstances } from '../../src/domain/capacity.js';
import { validateSubdomain } from '../../src/domain/subdomain.js';
import { createHarness, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';

const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

describe('konfiguracja trybu testowego (FREE_PLAN_ONLY_TEST_MODE, MAX_INSTANCES, INSTANCE_RUNTIME)', () => {
  it('domyślnie tryb testowy wyłączony, runtime docker, brak twardego limitu', () => {
    const c = loadConfig(baseEnv);
    expect(c.freePlanOnlyTestMode).toBe(false);
    expect(c.instanceRuntime).toBe('docker');
    expect(c.capacity.maxInstances).toBeUndefined();
    expect(c.traefik.mode).toBe('labels');
  });
  it('tryb testowy: limit domyślnie 3, MAX_INSTANCES go nadpisuje, pusty MAX_INSTANCES = domyślny', () => {
    expect(loadConfig({ ...baseEnv, FREE_PLAN_ONLY_TEST_MODE: 'true' }).capacity.maxInstances).toBe(3);
    expect(loadConfig({ ...baseEnv, FREE_PLAN_ONLY_TEST_MODE: 'true', MAX_INSTANCES: '5' }).capacity.maxInstances).toBe(5);
    expect(loadConfig({ ...baseEnv, FREE_PLAN_ONLY_TEST_MODE: 'true', MAX_INSTANCES: '' }).capacity.maxInstances).toBe(3);
    expect(loadConfig({ ...baseEnv, MAX_INSTANCES: '2' }).capacity.maxInstances).toBe(2);
  });
  it('błędne wartości zatrzymują start', () => {
    expect(() => loadConfig({ ...baseEnv, MAX_INSTANCES: 'abc' })).toThrow();
    expect(() => loadConfig({ ...baseEnv, MAX_INSTANCES: '-1' })).toThrow();
    expect(() => loadConfig({ ...baseEnv, INSTANCE_RUNTIME: 'k8s' })).toThrow();
    expect(() => loadConfig({ ...baseEnv, TRAEFIK_MODE: 'nginx' })).toThrow();
  });
  it('computeMaxInstances = min(budżet pamięci, maxInstances); 0 blokuje wszystko', () => {
    const c = { nodeMemoryMb: 24576, nodeReserveMb: 12800, instanceMemLimitMb: 192 };
    expect(computeMaxInstances(c)).toBe(61);
    expect(computeMaxInstances({ ...c, maxInstances: 3 })).toBe(3);
    expect(computeMaxInstances({ ...c, maxInstances: 500 })).toBe(61); // limit nie podnosi budżetu pamięci
    expect(computeMaxInstances({ ...c, maxInstances: 0 })).toBe(0);
    expect(computeMaxInstances({ ...c, nodeReserveMb: 30000, maxInstances: 3 })).toBe(0);
  });
  it('INSTANCE_CPUS: puste/0 = brak limitu, 0.5 => capacity.instanceCpus', () => {
    expect(loadConfig(baseEnv).capacity.instanceCpus).toBeUndefined();
    expect(loadConfig({ ...baseEnv, INSTANCE_CPUS: '' }).capacity.instanceCpus).toBeUndefined();
    expect(loadConfig({ ...baseEnv, INSTANCE_CPUS: '0.5' }).capacity.instanceCpus).toBe(0.5);
    expect(() => loadConfig({ ...baseEnv, INSTANCE_CPUS: '-1' })).toThrow();
  });
  it('RESERVED_SUBDOMAINS_EXTRA: nazwy dodatkowo zarezerwowane (np. hosty Zosi) są odrzucane', () => {
    const c = loadConfig({ ...baseEnv, RESERVED_SUBDOMAINS_EXTRA: ' Zosia, zosia-cgm ,' });
    expect(c.reservedSubdomainsExtra).toEqual(['zosia', 'zosia-cgm']);
    expect(validateSubdomain('zosia', c.reservedSubdomainsExtra)).toEqual({ ok: false, reason: 'reserved' });
    expect(validateSubdomain('Zosia-CGM', c.reservedSubdomainsExtra)).toEqual({ ok: false, reason: 'reserved' });
    expect(validateSubdomain('zosia2', c.reservedSubdomainsExtra)).toEqual({ ok: true, name: 'zosia2' });
    expect(validateSubdomain('zosia')).toEqual({ ok: true, name: 'zosia' });
  });
});

describe('tryb testowy w API: tylko plan darmowy, limit instancji', () => {
  const free = (subdomain: string) => ({ planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card' });
  it('GET /v1/plans pokazuje tylko darmowe, /v1/payment-methods jest puste; checkout płatnego planu = 404 plan_not_found i nic nie powstaje', async () => {
    h = await createHarness({ env: { FREE_PLAN_ONLY_TEST_MODE: 'true' } });
    const plans = await h.api('GET', '/v1/plans');
    expect(plans.json.items.map((p: any) => p.id)).toEqual(['trial-14d']);
    expect((await h.api('GET', '/v1/payment-methods')).json.items).toEqual([]);
    expect((await h.api('GET', '/v1/billing/capabilities')).json.methods).toEqual([]);
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'paid-0001-xyz' }, body: { planId: 'standard-month-eur', subdomain: 'paidtry', apiSecret: 'free-secret-1234567', method: 'card' } });
    expect(r.status).toBe(404);
    expect(r.json.code).toBe('plan_not_found');
    expect(h.payments.checkouts).toHaveLength(0);
    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM instances')).rows[0].n)).toBe(0);
  });
  it('darmowy plan w trybie testowym tworzy instancję bez dostawcy płatności (również gdy metoda nie jest dostępna)', async () => {
    h = await createHarness({ env: { FREE_PLAN_ONLY_TEST_MODE: 'true' } });
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'free-0001-xyz' }, body: free('testfree') });
    expect(r.status).toBe(202);
    await h.queue.drain();
    expect(h.payments.checkouts).toHaveLength(0);
    expect(h.runtime.containers.has('ns-testfree')).toBe(true);
    expect((await h.ctx.db.query(`SELECT status FROM instances WHERE subdomain='testfree'`)).rows[0].status).toBe('running');
  });
  it('limit MAX_INSTANCES=2: trzeci checkout = 409 capacity_full, /v1/status pokazuje total=2', async () => {
    h = await createHarness({ env: { FREE_PLAN_ONLY_TEST_MODE: 'true', MAX_INSTANCES: '2' } });
    for (const sd of ['limit-one', 'limit-two']) {
      const u = await h.signup();
      expect((await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': `k-${sd}-000001` }, body: free(sd) })).status).toBe(202);
      await h.queue.drain();
    }
    const u3 = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u3.token, headers: { 'idempotency-key': 'k-limit-three-1' }, body: free('limit-three') });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('capacity_full');
    expect(h.runtime.containers.size).toBe(2);
    const st = await h.api('GET', '/v1/status');
    expect(st.json.capacity).toMatchObject({ total: 2, taken: 2, free: 0 });
  });
  it('bez trybu testowego płatne plany działają jak dotąd (regresja)', async () => {
    h = await createHarness();
    expect((await h.api('GET', '/v1/plans')).json.items.length).toBeGreaterThan(1);
    expect((await h.api('GET', '/v1/payment-methods')).json.items.length).toBeGreaterThan(0);
  });
  it('saga odmawia instancji planu płatnego w trybie testowym (np. stare dane z trybu fake + admin retry) – nic nie powstaje', async () => {
    h = await createHarness();
    const o = await placeOrder(h, { subdomain: 'old-paid' });
    await payRecurring(h, o);
    (h.ctx.config as { freePlanOnlyTestMode: boolean }).freePlanOnlyTestMode = true; // włączono tryb testowy na tej samej bazie
    await h.queue.drain();
    expect(h.runtime.containers.has('ns-old-paid')).toBe(false);
    expect((await h.ctx.db.query(`SELECT status FROM instances WHERE subdomain='old-paid'`)).rows[0].status).not.toBe('running');
  });
  it('zarezerwowana subdomena z configu daje 422 subdomain_invalid w checkout', async () => {
    h = await createHarness({ env: { RESERVED_SUBDOMAINS_EXTRA: 'zosia-cgm' } });
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'k-resv-0000001' }, body: free('zosia-cgm') });
    expect(r.status).toBe(422);
    expect(r.json.code).toBe('subdomain_invalid');
  });
});

describe('dokumentacja trybu testowego: każda nowa zmienna jest w TEST-MODE-QNAP.md, .env.example i wzorze .env.testmode.example', () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  const VARS = ['FREE_PLAN_ONLY_TEST_MODE', 'MAX_INSTANCES', 'MAX_INSTANCES_PER_ACCOUNT', 'INSTANCE_RUNTIME', 'RESERVED_SUBDOMAINS_EXTRA', 'INSTANCE_CPUS', 'TRAEFIK_MODE', 'TRAEFIK_DYNAMIC_DIR',
    'TRAEFIK_ENTRYPOINT', 'TRAEFIK_TLS', 'TRAEFIK_ROUTER_MIDDLEWARES', 'RESEND_API_KEY', 'MAIL_FROM', 'INSTANCE_HOST_SUFFIX'];
  it('lista zmiennych', () => {
    const doc = read('deploy/staging/TEST-MODE-QNAP.md'), env = read('.env.example'), tm = read('deploy/staging/.env.testmode.example');
    for (const v of VARS) { expect(doc, v).toContain(`\`${v}\``); expect(env, v).toContain(`${v}=`); }
    for (const v of VARS.filter((x) => x !== 'RESEND_API_KEY')) expect(tm, v).toContain(`${v}=`);
    expect(tm).toMatch(/^# RESEND_API_KEY=/m); // klucz nigdy w pliku wzorcowym
    expect(tm).not.toMatch(/^RESEND_API_KEY=.+/m);
    expect(env).toMatch(/^RESEND_API_KEY=$/m);
  });
  it('wzór trybu testowego jest poprawny dla loadConfig i włącza bezpieczne wartości', () => {
    const vars = Object.fromEntries(read('deploy/staging/.env.testmode.example').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.split('=')[0]!, l.slice(l.indexOf('=') + 1).split('#')[0]!.trim()]));
    const c = loadConfig({ ...baseEnv, ...vars, CORS_ORIGIN: 'https://glucohost.xyz-365.com' });
    expect(c).toMatchObject({ freePlanOnlyTestMode: true, instanceRuntime: 'docker', baseDomain: 'xyz-365.com', instanceHostSuffix: '-gh', dockerNetwork: 'glucohost-ns', resendApiKey: '', mailFrom: 'noreply@xyz-365.com' });
    expect(c.capacity.maxInstances).toBe(3);
    expect(c.traefik).toMatchObject({ mode: 'file', tls: false, entryPoint: 'web', middlewares: ['only-npm@file'] });
    expect(computeMaxInstances(c.capacity)).toBe(3);
  });
  it('pakiet nie zawiera sekretów ani etykiet traefik.* w Traefiku opartym o Dockera', () => {
    const tr = read('deploy/staging/traefik/traefik.yml');
    expect(tr).not.toMatch(/providers:\s*\n\s*docker/);
    expect(tr).toMatch(/file:\s*\n\s*directory:/);
    expect(read('deploy/staging/docker-compose.test-mode.yml')).not.toMatch(/re_[A-Za-z0-9]{16,}|RESEND_API_KEY:\s*\S/);
  });
});

describe('INSTANCE_HOST_SUFFIX w API: adres w odpowiedziach, mailu i pliku routingu', () => {
  const free = (subdomain: string) => ({ planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card' });
  const sfxEnv = { FREE_PLAN_ONLY_TEST_MODE: 'true', BASE_DOMAIN: 'xyz-365.com', INSTANCE_HOST_SUFFIX: '-gh', TRAEFIK_MODE: 'file', TRAEFIK_ENTRYPOINT: 'web', TRAEFIK_TLS: 'false' };
  it('checkout zwraca instanceUrl z sufiksem, mail „instancja gotowa” niesie ten sam adres, /v1/me też', async () => {
    h = await createHarness({ env: sfxEnv });
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'sfx-0000001-xyz' }, body: free('nazwa') });
    expect(r.status).toBe(202);
    expect(r.json.instanceUrl).toBe('https://nazwa-gh.xyz-365.com');
    await h.queue.drain();
    const mail = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='instance_ready'`)).rows;
    expect(mail).toHaveLength(1);
    expect(mail[0].payload.url).toBe('https://nazwa-gh.xyz-365.com');
    expect((await h.api('GET', '/v1/me', { token: u.token })).json.instance.url).toBe('https://nazwa-gh.xyz-365.com');
    expect(h.runtime.containers.get('ns-nazwa')).toBeDefined(); // nazwa kontenera/bazy bez sufiksu
    expect(h.routes.routes.has('nazwa')).toBe(true);
  });
  it('bez sufiksu adres bez zmian', async () => {
    h = await createHarness({ env: { ...sfxEnv, INSTANCE_HOST_SUFFIX: '' } });
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'sfx-0000002-xyz' }, body: free('nazwa') });
    expect(r.json.instanceUrl).toBe('https://nazwa.xyz-365.com');
  });
  it('dostępność nazwy i checkout: za długa nazwa (41) = too_long; nazwa zarezerwowana jako <sub>-gh też jest odrzucona', async () => {
    h = await createHarness({ env: { ...sfxEnv, RESERVED_SUBDOMAINS_EXTRA: 'zosia-gh' } });
    expect((await h.api('GET', `/v1/subdomain/${'a'.repeat(41)}/available`)).json).toMatchObject({ available: false, reason: 'too_long' });
    expect((await h.api('GET', '/v1/subdomain/zosia/available')).json).toMatchObject({ available: false, reason: 'reserved' });
    expect((await h.api('GET', '/v1/subdomain/zosia2/available')).json).toMatchObject({ available: true });
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'sfx-0000003-xyz' }, body: free('zosia') });
    expect(r.status).toBe(422);
    expect(r.json.code).toBe('subdomain_invalid');
  });
});
