import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createHarness, payRecurring, placeOrder, subRow, type Harness, type OrderResult } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { DAY_MS } from '../../src/domain/time.js';
import { LIMIT_BOUNDS, PREVIEW_ACCOUNTS_MAX, effectiveAdminLimits } from '../../src/services/admin-limits.js';
import { makeAdmin as makeAapsAdmin, postBuild, runToEnd, setup, buildRow, type AapsFixture } from '../helpers/aaps.js';

let h: Harness | undefined;
let f: AapsFixture | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  await f?.h.close();
  f = undefined;
});

async function makeAdmin(hh: Harness, panelRole?: 'support' | 'finance') {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await hh.ctx.db.query(
    `INSERT INTO accounts(email, password_hash, role, totp_enabled, panel_role) VALUES ($1,$2,'admin',true,$3) RETURNING id`,
    [email, await hashPassword('admin-password-123'), panelRole ?? null],
  )).rows[0].id as string;
  await hh.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, hh.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await hh.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, hh.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, email, token: res.json.session.token as string };
}

const putLimits = (hh: Harness, token: string, body: Record<string, unknown>) =>
  hh.api('PUT', '/v1/admin/settings/limits', { token, body });
const preview = (hh: Harness, token: string, body?: Record<string, unknown>) =>
  hh.api('POST', '/v1/admin/settings/limits/preview', { token, ...(body ? { body } : {}) });

async function limitsRow(hh: Harness) {
  return (await hh.ctx.db.query(`SELECT value FROM admin_settings WHERE key='limits'`)).rows[0] as { value: unknown } | undefined;
}
const auditCount = async (hh: Harness) =>
  Number((await hh.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='admin.limits.updated'`)).rows[0].n);

describe('admin limits: zapis, wersja, role', () => {
  it('GET pokazuje efektywne wartości, granice, domyślne z env i version 0', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const s = await h.api('GET', '/v1/admin/settings', { token: a.token });
    expect(s.status).toBe(200);
    expect(s.json.limits).toMatchObject({
      buildsPerDay: 3, apkFiles: 5, apkStorageMb: 500, fileDays: 30, dataAfterSuspendDays: 60, version: 0,
      bounds: LIMIT_BOUNDS,
      defaults: { buildsPerDay: 3, apkFiles: 5, apkStorageMb: 500, fileDays: 30, dataAfterSuspendDays: 60 },
    });
    expect(s.json.admins.find((x: { email: string }) => x.email === a.email).role).toBe('owner');
  });

  it('granice min i max przechodzą; o 1 poza i ułamek → 422 z errors i bounds; zły zapis niczego nie zmienia', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const fields: Array<[string, number, number]> = [
      ['buildsPerDay', 1, 20],
      ['apkFiles', 1, 10],
      ['apkStorageMb', 50, 2000],
      ['fileDays', 1, 90],
      ['dataAfterSuspendDays', 30, 90],
    ];
    let version = 0;
    for (const [field, min, max] of fields) {
      const lo = await putLimits(h, a.token, { version, [field]: min });
      expect(lo.status, field).toBe(200);
      expect(lo.json.value[field]).toBe(min);
      version = lo.json.version;
      const hi = await putLimits(h, a.token, { version, [field]: max });
      expect(hi.status, field).toBe(200);
      expect(hi.json.value[field]).toBe(max);
      version = hi.json.version;
      const under = await putLimits(h, a.token, { version, [field]: min - 1 });
      expect(under.status, field).toBe(422);
      expect(under.json.code).toBe('validation_failed');
      expect(under.json.errors[0]).toEqual({ field, code: 'min', message: `Must be at least ${min}` });
      expect(under.json.bounds[field]).toEqual({ min, max });
      const over = await putLimits(h, a.token, { version, [field]: max + 1 });
      expect(over.status, field).toBe(422);
      expect(over.json.errors[0]).toEqual({ field, code: 'max', message: `Must be at most ${max}` });
      expect(over.json.bounds[field]).toEqual({ min, max });
      const frac = await putLimits(h, a.token, { version, [field]: min + 0.5 });
      expect(frac.status, field).toBe(422);
      expect(frac.json.errors.find((e: { field: string }) => e.field === field)).toEqual({ field, code: 'type', message: 'Must be an integer' });
      expect(frac.json.bounds[field]).toEqual({ min, max });
      expect((await h.api('GET', '/v1/admin/settings', { token: a.token })).json.limits.version).toBe(version);
    }
    const before = JSON.stringify((await limitsRow(h))?.value);
    const atomic = await putLimits(h, a.token, { version, buildsPerDay: 2, apkFiles: 99 });
    expect(atomic.status).toBe(422);
    expect(atomic.json.code).toBe('validation_failed');
    expect(atomic.json.bounds.apkFiles).toEqual(LIMIT_BOUNDS.apkFiles);
    expect(JSON.stringify((await limitsRow(h))?.value)).toBe(before);
    expect((await h.api('GET', '/v1/admin/settings', { token: a.token })).json.limits.version).toBe(version);
  });

  it('dwa równoległe PUT z tą samą version: jeden 200, drugi 409 stale_version', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    const [x, y] = await Promise.all([
      putLimits(h, a.token, { version: 0, buildsPerDay: 2 }),
      putLimits(h, a.token, { version: 0, buildsPerDay: 4 }),
    ]);
    const ok = [x, y].find((r) => r.status === 200);
    const stale = [x, y].find((r) => r.status === 409);
    expect(ok?.status).toBe(200);
    expect(stale?.status).toBe(409);
    expect(stale?.headers['content-type']).toContain('application/problem+json');
    expect(stale?.json.code).toBe('stale_version');
    expect(stale?.json.version).toBe(1);
    expect(ok?.json.version).toBe(1);
    expect([2, 4]).toContain(ok?.json.value.buildsPerDay);
    expect((await h.api('GET', '/v1/admin/settings', { token: a.token })).json.limits.buildsPerDay).toBe(ok?.json.value.buildsPerDay);
    expect((await h.api('GET', '/v1/admin/settings', { token: a.token })).json.limits.version).toBe(1);
  });

  it('support i finance dostają 403 na PUT i preview; właściciel (NULL) zapisuje', async () => {
    h = await createHarness();
    const owner = await makeAdmin(h);
    for (const role of ['support', 'finance'] as const) {
      const limited = await makeAdmin(h, role);
      const denied = await putLimits(h, limited.token, { version: 0, buildsPerDay: 2 });
      expect(denied.status, role).toBe(403);
      expect(denied.json.code).toBe('forbidden');
      const prev = await preview(h, limited.token, { accounts: 1 });
      expect(prev.status, role).toBe(403);
      expect(prev.json.code).toBe('forbidden');
    }
    expect((await putLimits(h, owner.token, { version: 0, buildsPerDay: 2 })).status).toBe(200);
    const customer = await h.signup();
    expect((await putLimits(h, customer.token, { version: 1, fileDays: 2 })).json.code).toBe('admin_2fa_required');
  });
});

describe('admin limits: efektywna wartość w AAPS i brak kasowania wstecz', () => {
  it('dzienny limit buildów w AAPS reaguje na override', async () => {
    f = await setup();
    const a = await makeAapsAdmin(f.h);
    const put = await putLimits(f.h, a.token, { version: 0, buildsPerDay: 1 });
    expect(put.status).toBe(200);
    const state = await f.h.api('GET', '/v1/me/aaps', { token: f.token });
    expect(state.json.limits.buildsPerDay).toBe(1);
    expect((await postBuild(f)).status).toBe(201);
    await runToEnd(f.h);
    const second = await postBuild(f);
    expect(second.status).toBe(409);
    expect(second.json.code).toBe('aaps_limit_reached');
    expect(second.json.limit).toBe(1);
  });

  it('skrócenie fileDays nie zmienia expires_at istniejącego pliku; nowy plik dostaje nowy termin', async () => {
    f = await setup();
    const a = await makeAapsAdmin(f.h);
    const first = await postBuild(f);
    expect(first.status).toBe(201);
    await runToEnd(f.h);
    const before = new Date((await buildRow(f.h, first.json.id)).file_expires_at).getTime();
    const now = f.h.clock.now().getTime();
    expect(before).toBe(now + 30 * DAY_MS);
    const put = await putLimits(f.h, a.token, { version: 0, fileDays: 1 });
    expect(put.status).toBe(200);
    expect(new Date((await buildRow(f.h, first.json.id)).file_expires_at).getTime()).toBe(before);
    const second = await postBuild(f);
    expect(second.status).toBe(201);
    await runToEnd(f.h);
    expect(new Date((await buildRow(f.h, second.json.id)).file_expires_at).getTime()).toBe(now + DAY_MS);
    expect(new Date((await buildRow(f.h, first.json.id)).file_expires_at).getTime()).toBe(before);
  });

  it('skrócenie dataAfterSuspendDays nie rusza istniejącego zegara; nowe zawieszenie liczy termin przy zawieszeniu', async () => {
    h = await createHarness({ env: { RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } });
    const o: OrderResult = await placeOrder(h);
    await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}` });
    await h.queue.drain();
    const a = await makeAdmin(h);
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: a.token, body: { reason: 'Powód testowy' } })).status).toBe(200);
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect((s.warn_deletion_at as Date).getTime() - (s.suspended_at as Date).getTime()).toBe(60 * DAY_MS);
    expect((s.delete_after as Date).getTime() - (s.warn_deletion_at as Date).getTime()).toBe(14 * DAY_MS);
    const stamp = {
      suspended_at: (s.suspended_at as Date).toISOString(),
      warn_deletion_at: (s.warn_deletion_at as Date).toISOString(),
      delete_after: (s.delete_after as Date).toISOString(),
    };
    expect((await putLimits(h, a.token, { version: 0, dataAfterSuspendDays: 30 })).status).toBe(200);
    const kept = await subRow(h, o.subscriptionId);
    expect({
      suspended_at: (kept.suspended_at as Date).toISOString(),
      warn_deletion_at: (kept.warn_deletion_at as Date).toISOString(),
      delete_after: (kept.delete_after as Date).toISOString(),
    }).toEqual(stamp);
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: a.token, body: { reason: 'Powód testowy' } })).status).toBe(200);
    await h.queue.drain();
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: a.token, body: { reason: 'Powód testowy' } })).status).toBe(200);
    await h.queue.drain();
    const again = await subRow(h, o.subscriptionId);
    expect((again.warn_deletion_at as Date).getTime() - (again.suspended_at as Date).getTime()).toBe(30 * DAY_MS);
    expect((again.delete_after as Date).getTime() - (again.warn_deletion_at as Date).getTime()).toBe(14 * DAY_MS);
  });
});

describe('admin limits: retencja dociśnięta do 30–90', () => {
  it('env 10 → 30, env 500 → 90, env 45 → 45; start się udaje; ostrzeżenie bez danych klientów', async () => {
    for (const [env, want, warns] of [['10', 30, true], ['500', 90, true], ['45', 45, false]] as const) {
      const hh = await createHarness({ env: { RETENTION_DAYS: env } });
      const seen: unknown[] = [];
      hh.ctx.log = { info() {}, error() {}, warn(obj) { seen.push(obj); } };
      try {
        expect(hh.ctx.config.retentionDays, env).toBe(Number(env));
        const eff = await effectiveAdminLimits(hh.ctx);
        expect(eff.dataAfterSuspendDays, env).toBe(want);
        await effectiveAdminLimits(hh.ctx);
        expect(seen, env).toHaveLength(warns ? 1 : 0);
        const text = JSON.stringify(seen);
        expect(text).not.toMatch(/@|account|email|subdomain/i);
        const settings = await hh.api('GET', '/v1/admin/settings', { token: (await makeAdmin(hh)).token });
        expect(settings.json.limits.dataAfterSuspendDays, env).toBe(want);
        expect(settings.json.limits.defaults.dataAfterSuspendDays, env).toBe(Number(env));
      } finally {
        await hh.close();
      }
    }
  });

  it('nowe zawieszenie dostaje okno z wartości dociśniętej (env 10 → 30 dni)', async () => {
    h = await createHarness({ env: { RETENTION_DAYS: '10', DELETION_WARNING_DAYS: '14' } });
    const o = await placeOrder(h);
    await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}` });
    await h.queue.drain();
    const a = await makeAdmin(h);
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: a.token, body: { reason: 'Powód testowy' } })).status).toBe(200);
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect((s.warn_deletion_at as Date).getTime() - (s.suspended_at as Date).getTime()).toBe(30 * DAY_MS);
    expect((s.delete_after as Date).getTime() - (s.warn_deletion_at as Date).getTime()).toBe(14 * DAY_MS);
  });
});

describe('admin limits: PUT zwraca efektywną retencję', () => {
  it('ciało 10 albo 29 → 422 validation_failed i brak zapisu (kontrakt, nie ciche dociskanie)', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    for (const raw of [10, 29]) {
      const res = await putLimits(h, a.token, { version: 0, dataAfterSuspendDays: raw });
      expect(res.status, String(raw)).toBe(422);
      expect(res.json.code).toBe('validation_failed');
      expect(res.json.errors[0]).toEqual({ field: 'dataAfterSuspendDays', code: 'min', message: 'Must be at least 30' });
      expect(res.json.bounds.dataAfterSuspendDays).toEqual({ min: 30, max: 90 });
    }
    expect(await limitsRow(h)).toBeUndefined();
    expect(await auditCount(h)).toBe(0);
  });

  it('200 z PUT przy RETENTION_DAYS 10 albo 29 pokazuje 30, tak samo jak późniejszy GET; env nie jest zapisywany', async () => {
    for (const env of ['10', '29']) {
      const hh = await createHarness({ env: { RETENTION_DAYS: env } });
      try {
        const a = await makeAdmin(hh);
        const put = await putLimits(hh, a.token, { version: 0, buildsPerDay: 2 });
        expect(put.status, env).toBe(200);
        expect(put.json.value.dataAfterSuspendDays, env).toBe(30);
        const get = await hh.api('GET', '/v1/admin/settings', { token: a.token });
        expect(get.json.limits.dataAfterSuspendDays, env).toBe(put.json.value.dataAfterSuspendDays);
        const row = (await limitsRow(hh))?.value as { version?: number; buildsPerDay?: number; dataAfterSuspendDays?: number };
        expect(row, env).toMatchObject({ version: 1, buildsPerDay: 2 });
        expect(row, env).not.toHaveProperty('dataAfterSuspendDays');
      } finally {
        await hh.close();
      }
    }
  });

  it('wiersz z retencją 29: udany PUT zapisuje 30 i 200 jest zgodne z GET', async () => {
    h = await createHarness();
    const a = await makeAdmin(h);
    await h.ctx.db.query(
      `INSERT INTO admin_settings(key, value, updated_at) VALUES ('limits', $1::jsonb, now())`,
      [JSON.stringify({ version: 0, dataAfterSuspendDays: 29 })],
    );
    const put = await putLimits(h, a.token, { version: 0, buildsPerDay: 2 });
    expect(put.status).toBe(200);
    expect(put.json.value.dataAfterSuspendDays).toBe(30);
    expect(put.json.value.buildsPerDay).toBe(2);
    const get = await h.api('GET', '/v1/admin/settings', { token: a.token });
    expect(get.json.limits.dataAfterSuspendDays).toBe(30);
    const row = (await limitsRow(h))?.value as { version: number; buildsPerDay: number; dataAfterSuspendDays: number };
    expect(row).toMatchObject({ version: 1, buildsPerDay: 2, dataAfterSuspendDays: 30 });
    const meta = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='admin.limits.updated'`)).rows[0].meta as { changes: Array<{ field: string; from: number; to: number }> };
    expect(meta.changes).toEqual(expect.arrayContaining([
      { field: 'buildsPerDay', from: 3, to: 2 },
      { field: 'dataAfterSuspendDays', from: 29, to: 30 },
    ]));
  });
});

describe('admin limits: podgląd pojemności', () => {
  it('bez plików source=assumed; z plikiem measured; accounts 0 jest ok, duża liczba jest over; podgląd niczego nie zapisuje', async () => {
    h = await createHarness();
    const customer = await h.signup();
    const a = await makeAdmin(h);
    const empty = await preview(h, a.token, {});
    expect(empty.status).toBe(200);
    expect(empty.json.assumptions.avgApkMb).toEqual({ value: 100, source: 'assumed' });
    expect(empty.json.assumptions.avgBuildMinutes).toEqual({ value: 20, source: 'assumed' });
    expect(empty.json.assumptions.buildWindow).toEqual({ start: '02:00', end: '05:00', tz: 'Europe/Warsaw', minutes: 180 });
    expect(empty.json.assumptions.builderConcurrency).toBe(1);
    expect(empty.json.assumptions.accounts).toBe(1);
    expect(typeof empty.json.assumptions.diskFreeMb).toBe('number');
    expect(empty.json.disk.status).not.toBe('unknown');

    const o = await placeOrder(h);
    await payRecurring(h, o);
    await h.queue.drain();
    const now = h.clock.now();
    const started = new Date(now.getTime() - 10 * 60_000);
    await h.ctx.db.query(
      `INSERT INTO aaps_builds(account_id, subscription_id, key_name, version, variant, android, status, stage, consent_version, consent_at,
         created_at, started_at, finished_at, file_name, file_size_bytes, file_expires_at)
       VALUES ($1,$2,'klucz','3.4.2.0','full','12+','done','done','v1',$3,$3,$4,$3,'a.apk',$5,$6)`,
      [o.accountId, o.subscriptionId, now, started, 50 * 1024 * 1024, new Date(now.getTime() + 30 * DAY_MS)],
    );
    const measured = await preview(h, a.token, {});
    expect(measured.json.assumptions.avgApkMb).toEqual({ value: 50, source: 'measured' });
    expect(measured.json.assumptions.avgBuildMinutes).toEqual({ value: 10, source: 'measured' });

    const zero = await preview(h, a.token, { accounts: 0 });
    expect(zero.status).toBe(200);
    expect(zero.json.assumptions.accounts).toBe(0);
    expect(zero.json.builders.status).toBe('ok');
    expect(zero.json.disk.status).toBe('ok');
    const overAccounts = await preview(h, a.token, { accounts: 1e308 });
    expect(overAccounts.status).toBe(422);
    expect(overAccounts.json.code).toBe('validation_failed');
    expect(overAccounts.json.errors).toEqual([{ field: 'accounts', code: 'max', message: `Must be at most ${PREVIEW_ACCOUNTS_MAX}` }]);
    const huge = await preview(h, a.token, { accounts: 100_000 });
    expect(huge.json.builders.status).toBe('over');
    expect(huge.json.disk.status).toBe('over');
    expect(huge.json.disk.freeAfterWorstCaseMb).toBeLessThan(0);

    const before = JSON.stringify((await limitsRow(h))?.value ?? null);
    const audits = await auditCount(h);
    const again = await preview(h, a.token, { accounts: 3, limits: { buildsPerDay: 2 } });
    expect(again.status).toBe(200);
    expect(JSON.stringify((await limitsRow(h))?.value ?? null)).toBe(before);
    expect(await auditCount(h)).toBe(audits);
    const bad = await preview(h, a.token, { limits: { apkFiles: 99 } });
    expect(bad.status).toBe(422);
    expect(bad.json.code).toBe('validation_failed');
    expect(bad.json.errors[0]).toEqual({ field: 'apkFiles', code: 'max', message: 'Must be at most 10' });
    expect(bad.json.bounds.apkFiles).toEqual({ min: 1, max: 10 });
    expect(JSON.stringify((await limitsRow(h))?.value ?? null)).toBe(before);
    expect(await auditCount(h)).toBe(audits);
    const saved = await putLimits(h, a.token, { version: 0, buildsPerDay: 2 });
    expect(saved.status).toBe(200);
    const meta = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='admin.limits.updated'`)).rows[0].meta;
    expect(JSON.stringify(meta)).not.toContain(customer.email);
    expect(JSON.stringify(meta)).not.toContain(o.email);
  });

  it('byLimit zawsze ma pięć kluczy (także 0); konto w kilku limitach liczy się raz jako unikalne', async () => {
    h = await createHarness({ env: { RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } });
    const a = await makeAdmin(h);
    const keys = ['apkFiles', 'apkStorageMb', 'buildsPerDay', 'dataAfterSuspendDays', 'fileDays'];
    const empty = await preview(h, a.token, { accounts: 0 });
    expect(empty.status).toBe(200);
    expect(Object.keys(empty.json.impacted.byLimit).sort()).toEqual(keys);
    expect(empty.json.impacted.byLimit).toEqual({ buildsPerDay: 0, apkFiles: 0, apkStorageMb: 0, fileDays: 0, dataAfterSuspendDays: 0 });
    expect(empty.json.impacted.accountsOverNewLimits).toBe(0);
    for (const k of keys) expect(Number.isInteger(empty.json.impacted.byLimit[k]), k).toBe(true);

    const wide = await placeOrder(h);
    await payRecurring(h, wide);
    await h.queue.drain();
    expect((await h.api('POST', `/v1/admin/subscriptions/${wide.subscriptionId}/suspend`, { token: a.token, body: { reason: 'Powód testowy' } })).status).toBe(200);
    await h.queue.drain();
    const now = h.clock.now();
    const expires = new Date(now.getTime() + 10 * DAY_MS);
    for (let i = 0; i < 2; i++) {
      await h.ctx.db.query(
        `INSERT INTO aaps_builds(account_id, subscription_id, key_name, version, variant, android, status, stage, consent_version, consent_at,
           created_at, finished_at, file_name, file_size_bytes, file_expires_at, counts_to_limit)
         VALUES ($1,$2,'klucz','3.4.2.0','full','12+','done','done','v1',$3,$3,$3,'a.apk',1024,$4,true)`,
        [wide.accountId, wide.subscriptionId, now, expires],
      );
    }
    const buildsOnly = await placeOrder(h);
    await payRecurring(h, buildsOnly);
    await h.queue.drain();
    for (let i = 0; i < 2; i++) {
      await h.ctx.db.query(
        `INSERT INTO aaps_builds(account_id, subscription_id, key_name, version, variant, android, status, stage, consent_version, consent_at, created_at, counts_to_limit)
         VALUES ($1,$2,'klucz','3.4.2.0','full','12+','canceled','queued','v1',$3,$3,true)`,
        [buildsOnly.accountId, buildsOnly.subscriptionId, now],
      );
    }
    const sim = await preview(h, a.token, {
      limits: { buildsPerDay: 1, apkFiles: 1, apkStorageMb: 50, fileDays: 1, dataAfterSuspendDays: 30 },
    });
    expect(sim.status).toBe(200);
    expect(Object.keys(sim.json.impacted.byLimit).sort()).toEqual(keys);
    expect(sim.json.impacted.byLimit).toEqual({ buildsPerDay: 2, apkFiles: 1, apkStorageMb: 0, fileDays: 1, dataAfterSuspendDays: 1 });
    expect(sim.json.impacted.accountsOverNewLimits).toBe(2);
  });
});

describe('admin limits: zgodność OpenAPI', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
  const diff = readFileSync(new URL('../../CONTRACT-DIFF.md', import.meta.url), 'utf8');

  it('ścieżki, Problem.bounds/version, AdminSettings.limits i CONTRACT-DIFF', () => {
    const put = spec.paths['/v1/admin/settings/limits'].put;
    const post = spec.paths['/v1/admin/settings/limits/preview'].post;
    expect(put.responses['409'].$ref).toBe('#/components/responses/Problem');
    expect(put.responses['422'].$ref).toBe('#/components/responses/Problem');
    expect(put.responses['429'].$ref).toBe('#/components/responses/RateLimited');
    expect(post.responses['422'].$ref).toBe('#/components/responses/Problem');
    expect(JSON.stringify(put)).toContain('stale_version');
    expect(JSON.stringify(put)).toContain('validation_failed');
    expect(JSON.stringify(post)).toContain('validation_failed');
    expect(JSON.stringify(put.parameters)).toContain('CsrfToken');
    const limits = spec.components.schemas.AdminSettings.properties.limits;
    expect(limits.required).toEqual(expect.arrayContaining(['buildsPerDay', 'apkFiles', 'apkStorageMb', 'fileDays', 'dataAfterSuspendDays', 'bounds', 'defaults', 'version']));
    expect(spec.components.schemas.AdminSettings.properties.admins.items.properties.role.enum).toEqual(['owner', 'support', 'finance']);
    expect(spec.components.schemas.Problem.properties.bounds).toBeDefined();
    expect(spec.components.schemas.Problem.properties.version).toBeDefined();
    expect(spec.components.schemas.AdminLimitsState.required).toEqual(['value', 'version']);
    const byLimit = spec.components.schemas.AdminLimitsPreview.properties.impacted.properties.byLimit;
    expect(byLimit.required).toEqual(['buildsPerDay', 'apkFiles', 'apkStorageMb', 'fileDays', 'dataAfterSuspendDays']);
    expect(byLimit.additionalProperties).toBe(false);
    expect(byLimit.properties.dataAfterSuspendDays.description).toContain('warn_deletion_at');
    expect(byLimit.properties.dataAfterSuspendDays.description).toContain('0');
    expect(spec.components.schemas.Problem.properties.code.description).toContain('stale_version');
    expect(spec.components.schemas.AdminLimitsPreviewRequest.properties.accounts.maximum).toBe(1_000_000);
    expect(spec.components.schemas.AdminLimitsPut.properties.dataAfterSuspendDays).toMatchObject({ minimum: 30, maximum: 90 });
    expect(spec.components.schemas.AdminLimitValues.properties.dataAfterSuspendDays).toMatchObject({ minimum: 30, maximum: 90 });
    expect(spec.components.schemas.AdminLimitDefaults.properties.dataAfterSuspendDays.minimum).toBeUndefined();
    expect(spec.components.schemas.AdminLimitDefaults.properties.dataAfterSuspendDays.maximum).toBeUndefined();
    expect(spec.components.schemas.AdminSettings.properties.limits.properties.defaults.$ref).toBe('#/components/schemas/AdminLimitDefaults');
    expect(JSON.stringify(put)).toContain('dociśnięte do 30–90');
    expect(JSON.stringify(put)).toContain('nie ciche dociskanie');
    expect(diff).toContain('109 ścieżek, 125 operacji');
    expect(diff).toContain('admin.limits.updated');
    expect(diff).toContain('nie ciche dociskanie');
    expect(diff).toContain('niebędące liczbą całkowitą');
    expect(diff).toContain('AdminLimitDefaults');
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain('panel_role');
  });
});
