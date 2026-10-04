import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileRouteWriter } from '../../src/infra/traefik-file.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { runDomainCutover } from '../../src/services/domain-cutover.js';
import { createHarness, type Harness } from '../helpers/harness.js';

const NEW = 'glucarehub.com';
const DAY = 86_400_000;

describe('domain cutover (pliki Traefika + baza, bez HTTP do Nightscouta)', () => {
  let h: Harness;
  let dir: string;
  beforeEach(async () => {
    h = await createHarness({ env: { TRAEFIK_MODE: 'file' } });
    dir = await mkdtemp(join(tmpdir(), 'cutover-'));
  });
  afterEach(async () => {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  });

  const cfg = () => ({ ...h.config, baseDomain: NEW, instanceHostSuffix: '', legacyHostDays: 60, legacyBaseDomain: '', legacyHostSuffix: '' });
  const writer = () => new FileRouteWriter({ dir, baseDomain: NEW, hostSuffix: '', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] });
  const fileOf = (sub: string) => join(dir, `ns-${sub}.yml`);

  async function running(subdomain: string, status = 'running') {
    const u = await h.signup(`${subdomain}@example.test`);
    const sub = (await h.ctx.db.query(
      `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`,
      [u.accountId],
    )).rows[0].id as string;
    await h.ctx.db.query(
      `INSERT INTO instances(account_id, subscription_id, subdomain, status, api_secret_enc, mem_limit_mb, host_id) VALUES ($1,$2,$3,$4,'x',192,$5)`,
      [u.accountId, sub, subdomain, status, h.config.hostId],
    );
    return u;
  }

  async function row(subdomain: string) {
    return (await h.ctx.db.query(
      `SELECT canonical_host, legacy_host, legacy_until, domain_notice_sent_at FROM instances WHERE subdomain=$1`,
      [subdomain],
    )).rows[0] as { canonical_host: string | null; legacy_host: string | null; legacy_until: Date | null; domain_notice_sent_at: Date | null };
  }

  async function go(action: 'migrate' | 'rollback' | 'expire' | 'notify', dryRun: boolean, now = h.clock.now()) {
    return runDomainCutover({ db: h.ctx.db, writer: writer(), config: cfg(), now, dryRun, action });
  }

  it('dry-run nic nie zmienia, apply stawia oba Host, drugi przebieg nie przedłuża okna, API oddaje canonical', async () => {
    const u = await running('anna');
    await new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('anna');
    const before = await readFile(fileOf('anna'), 'utf8');
    expect(h.runtime.containers.size).toBe(0);

    const preview = await go('migrate', true);
    expect(preview).toMatchObject({ dryRun: true, examined: 1, changed: 1 });
    expect(await readFile(fileOf('anna'), 'utf8')).toBe(before);
    expect(await row('anna')).toMatchObject({ canonical_host: null, legacy_host: null, legacy_until: null });

    const applied = await go('migrate', false);
    expect(applied.changed).toBe(1);
    const y = await readFile(fileOf('anna'), 'utf8');
    expect(y).toContain('rule: "Host(`anna.glucarehub.com`)"');
    expect(y).toContain('rule: "Host(`anna-gh.old.example`)"');
    expect(y).toContain('ns-anna-legacy:');
    expect(y.match(/url: "http:\/\/ns-anna:1337"/g)).toHaveLength(1);
    expect(y.match(/only-npm@file/g)).toHaveLength(2);
    expect(y).not.toMatch(/redirect|301|302/i);
    const saved = await row('anna');
    expect(saved.canonical_host).toBe('anna.glucarehub.com');
    expect(saved.legacy_host).toBe('anna-gh.old.example');
    const until = new Date(saved.legacy_until!).getTime();
    expect(until).toBe(h.clock.now().getTime() + 60 * DAY);

    const again = await go('migrate', false);
    expect(again).toMatchObject({ changed: 0, skipped: 1 });
    expect(new Date((await row('anna')).legacy_until!).getTime()).toBe(until);
    expect(h.runtime.containers.size).toBe(0);

    const me = await h.api('GET', '/v1/me', { token: u.token });
    expect(me.status).toBe(200);
    expect(me.json.instance.url).toBe('https://anna.glucarehub.com');
    expect(me.json.instance.legacyHost).toBe('anna-gh.old.example');
    expect(me.json.instance.legacyUntil).toBe(new Date(until).toISOString());

    expect((await go('expire', false)).changed).toBe(0);
    expect(await readFile(fileOf('anna'), 'utf8')).toBe(y);

    expect((await go('notify', true)).notified).toBe(1);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox`)).rows[0].n).toBe(0);
    expect((await go('notify', false)).notified).toBe(1);
    const queued = (await h.ctx.db.query(`SELECT template, payload FROM email_outbox`)).rows;
    expect(queued).toHaveLength(1);
    expect(queued[0].template).toBe('domain_moved');
    expect(JSON.stringify(queued)).not.toContain(u.email);
    for (const locale of ['pl', 'en'] as const) {
      const mail = renderMail({ template: 'domain_moved', payload: { ...queued[0].payload, locale } });
      expect(mail.text).toContain('anna.glucarehub.com');
      expect(mail.text).toContain('anna-gh.old.example');
      expect(mail.text).toMatch(/2026/);
    }
    expect((await go('notify', false)).notified).toBe(0);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox`)).rows[0].n).toBe(1);
    expect((await row('anna')).domain_notice_sent_at).toBeTruthy();

    const rolled = await go('rollback', false);
    expect(rolled.changed).toBe(1);
    const back = await readFile(fileOf('anna'), 'utf8');
    expect(back).toContain('rule: "Host(`anna-gh.old.example`)"');
    expect(back).not.toContain('anna.glucarehub.com');
    expect(back).not.toContain('ns-anna-legacy:');
    expect(await row('anna')).toMatchObject({ canonical_host: 'anna-gh.old.example', legacy_host: null, legacy_until: null });
    expect((await row('anna')).domain_notice_sent_at).toBeTruthy();

    await go('migrate', false);
    const dual = await readFile(fileOf('anna'), 'utf8');
    expect(dual).toContain('anna.glucarehub.com');
    expect(dual).toContain('anna-gh.old.example');
    h.clock.advanceDays(61);
    const later = h.clock.now();
    const fileBeforeExpire = await readFile(fileOf('anna'), 'utf8');
    expect((await go('expire', true, later)).changed).toBe(1);
    expect(await readFile(fileOf('anna'), 'utf8')).toBe(fileBeforeExpire);
    expect((await row('anna')).legacy_host).toBe('anna-gh.old.example');
    expect((await go('expire', false, later)).changed).toBe(1);
    const expired = await readFile(fileOf('anna'), 'utf8');
    expect(expired).toContain('rule: "Host(`anna.glucarehub.com`)"');
    expect(expired).not.toContain('old.example');
    expect(expired).not.toContain('-legacy:');
    expect(await row('anna')).toMatchObject({ canonical_host: 'anna.glucarehub.com', legacy_host: null, legacy_until: null });
    expect((await go('expire', false, later)).changed).toBe(0);
    expect((await go('migrate', false, later)).changed).toBe(0);
    expect(await row('anna')).toMatchObject({ legacy_host: null });
  });

  it('instancja zatrzymana nie dostaje nowego pliku', async () => {
    await running('route-one', 'stopped');
    const r = await go('migrate', false);
    expect(r).toMatchObject({ examined: 0, changed: 0 });
    expect(await row('route-one')).toMatchObject({ canonical_host: null, legacy_host: null });
    await expect(readFile(fileOf('route-one'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(h.runtime.containers.size).toBe(0);
  });
});
