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
    return runDomainCutover({
      db: h.ctx.db, writer: writer(), config: cfg(), now, dryRun, action,
      ...(dryRun ? {} : { allConfirmed: true, except: ['__out_of_cutover__'] }),
    });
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
    expect(r).toMatchObject({ examined: 1, changed: 0, skipped: 1 });
    expect(await row('route-one')).toMatchObject({ canonical_host: null, legacy_host: null });
    await expect(readFile(fileOf('route-one'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(h.runtime.containers.size).toBe(0);
  });

  it('jedyny host w domenie BASE_DOMAIN nie staje się canonical_host', async () => {
    await running('anna');
    const old = new FileRouteWriter({ dir, baseDomain: 'xyz-365.com', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] });
    await old.writeRoute('anna');
    const before = await readFile(fileOf('anna'), 'utf8');
    expect(before.match(/Host\(`/g)).toHaveLength(1);
    const stale = {
      ...h.config,
      baseDomain: 'xyz-365.com',
      instanceHostSuffix: '-gh',
      legacyBaseDomain: 'glucarehub.com',
      legacyHostSuffix: '',
      legacyHostDays: 60,
    };
    await expect(runDomainCutover({
      db: h.ctx.db, writer: old, config: stale, now: h.clock.now(), dryRun: false, action: 'migrate',
      allConfirmed: true, except: ['__out_of_cutover__'],
    })).rejects.toThrow(/canonical_host|BASE_DOMAIN|nowej domeny/);
    expect(await row('anna')).toMatchObject({ canonical_host: null, legacy_host: null });
    expect(await readFile(fileOf('anna'), 'utf8')).toBe(before);
  });

  it('przegrany --expire nie wpisuje z powrotem starego routera', async () => {
    await running('anna');
    await new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('anna');
    expect((await go('migrate', false)).changed).toBe(1);
    h.clock.advanceDays(61);
    const later = h.clock.now();
    const real = writer();
    let armed = false;
    const racing = {
      readRoute: (sub: string) => real.readRoute(sub),
      render: (sub: string, opts?: { legacyHost?: string | null; primaryHost?: string | null }) => real.render(sub, opts),
      canonicalHost: (sub: string) => real.canonicalHost(sub),
      removeRoute: (sub: string) => real.removeRoute(sub),
      listRoutes: () => real.listRoutes(),
      async writeRoute(sub: string, opts?: { legacyHost?: string | null; primaryHost?: string | null }) {
        if (!armed && !opts?.legacyHost) {
          armed = true;
          const future = new Date(later.getTime() + 365 * DAY);
          await h.ctx.db.query(`UPDATE instances SET legacy_until=$2 WHERE subdomain=$1 AND legacy_host IS NOT NULL`, [sub, future]);
        }
        await real.writeRoute(sub, opts);
      },
    };
    await runDomainCutover({ db: h.ctx.db, writer: racing, config: cfg(), now: later, dryRun: false, action: 'expire', allConfirmed: true, except: ['__out_of_cutover__'] });
    const y = await readFile(fileOf('anna'), 'utf8');
    expect(y).toContain('rule: "Host(`anna.glucarehub.com`)"');
    expect(y).not.toContain('old.example');
    expect(y).not.toContain('-legacy:');
    expect((await row('anna')).legacy_host).toBeNull();
  });

  it('instancja stopped dostaje okno 60 dni w bazie, bez pliku, i jeden mail', async () => {
    const u = await running('halted', 'stopped');
    const c = { ...cfg(), legacyBaseDomain: 'old.example', legacyHostSuffix: '-gh' };
    const applied = await runDomainCutover({ db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'migrate', allConfirmed: true, except: ['__out_of_cutover__'] });
    expect(applied.changed).toBe(1);
    const saved = await row('halted');
    expect(saved.canonical_host).toBe('halted.glucarehub.com');
    expect(saved.legacy_host).toBe('halted-gh.old.example');
    expect(new Date(saved.legacy_until!).getTime()).toBe(h.clock.now().getTime() + 60 * DAY);
    await expect(readFile(fileOf('halted'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    const again = await runDomainCutover({ db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'migrate', allConfirmed: true, except: ['__out_of_cutover__'] });
    expect(again.changed).toBe(0);
    expect(new Date((await row('halted')).legacy_until!).getTime()).toBe(new Date(saved.legacy_until!).getTime());
    const note = await runDomainCutover({ db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'notify', allConfirmed: true, except: ['__out_of_cutover__'] });
    expect(note.notified).toBe(1);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='domain_moved'`)).rows[0].n).toBe(1);
    expect((await runDomainCutover({ db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'notify', allConfirmed: true, except: ['__out_of_cutover__'] })).notified).toBe(0);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox`)).rows[0].n).toBe(1);
    const opts = (await import('../../src/orchestrator/routing.js')).routeFileOpts(c, h.clock.now(), 'halted', await row('halted'));
    const resumed = writer().render('halted', opts);
    expect(resumed).toContain('rule: "Host(`halted.glucarehub.com`)"');
    expect(resumed).toContain('rule: "Host(`halted-gh.old.example`)"');
    expect(h.runtime.containers.size).toBe(0);
    expect(u.email).toBeTruthy();
  });

  it('--except, RESERVED_SUBDOMAINS_EXTRA i CUTOVER_EXCLUDE pomijają wiersz w raporcie', async () => {
    await running('zosiam');
    await running('mama');
    await running('anna');
    await new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('anna');
    await new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('zosiam');
    await new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('mama');
    const c = { ...cfg(), legacyBaseDomain: 'old.example', legacyHostSuffix: '-gh', reservedSubdomainsExtra: ['mama'], cutoverExclude: ['mama-gh'] };
    const preview = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: true, action: 'migrate', except: ['zosiam'],
    } as Parameters<typeof runDomainCutover>[0]);
    expect(preview.excluded).toEqual(expect.arrayContaining(['zosiam', 'mama']));
    expect(preview.excluded).not.toContain('anna');
    expect(preview.changed).toBe(1);
    expect(await row('zosiam')).toMatchObject({ canonical_host: null });
    const applied = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'migrate', allConfirmed: true, except: ['zosiam-gh'],
    } as Parameters<typeof runDomainCutover>[0]);
    expect(applied.excluded).toEqual(expect.arrayContaining(['zosiam', 'mama']));
    expect((await row('anna')).canonical_host).toBe('anna.glucarehub.com');
    expect((await row('zosiam')).canonical_host).toBeNull();
    expect((await row('mama')).canonical_host).toBeNull();
    const zosiaFile = await readFile(fileOf('zosiam'), 'utf8');
    expect(zosiaFile).not.toContain('glucarehub.com');
  });

  it('rollback cofa też instancję stopped: baza wraca na stary host, plik bez zmian', async () => {
    await running('stoppy', 'stopped');
    await new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('stoppy');
    const fileBefore = await readFile(fileOf('stoppy'), 'utf8');
    expect((await go('migrate', false)).changed).toBe(1);
    expect(await row('stoppy')).toMatchObject({ canonical_host: 'stoppy.glucarehub.com', legacy_host: 'stoppy-gh.old.example' });
    const rolled = await go('rollback', false);
    expect(rolled.changed).toBe(1);
    expect(await row('stoppy')).toMatchObject({ canonical_host: 'stoppy-gh.old.example', legacy_host: null, legacy_until: null });
    expect(await readFile(fileOf('stoppy'), 'utf8')).toBe(fileBefore);
  });

  it('rollback ostrzega w logu o instancji bez starego hosta (założonej po cutoverze)', async () => {
    await running('nowy');
    await h.ctx.db.query(`UPDATE instances SET canonical_host='nowy.glucarehub.com' WHERE subdomain='nowy'`);
    const lines: Record<string, unknown>[] = [];
    const r = await runDomainCutover({ db: h.ctx.db, writer: writer(), config: cfg(), now: h.clock.now(), dryRun: true, action: 'rollback', log: (e) => lines.push(e) });
    expect(r).toMatchObject({ examined: 0, changed: 0, errors: 0 });
    expect(lines).toContainEqual(expect.objectContaining({ subdomain: 'nowy', result: 'no-legacy-host' }));
  });

  it('rollback cofa też instancję zawieszoną po migracji; --expire stopped czyści tylko bazę', async () => {
    await running('wstrz');
    await running('stoppy2', 'stopped');
    const old = new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] });
    await old.writeRoute('wstrz');
    await old.writeRoute('stoppy2');
    expect((await go('migrate', false)).changed).toBe(2);
    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended' WHERE id = (SELECT subscription_id FROM instances WHERE subdomain='wstrz')`);
    const rolled = await go('rollback', false);
    expect(rolled.held).toEqual([]);
    expect(await row('wstrz')).toMatchObject({ canonical_host: 'wstrz-gh.old.example', legacy_host: null, legacy_until: null });
    expect(await row('stoppy2')).toMatchObject({ canonical_host: 'stoppy2-gh.old.example', legacy_host: null });
    expect(await readFile(fileOf('wstrz'), 'utf8')).not.toContain('wstrz.glucarehub.com');

    await h.ctx.db.query(`UPDATE subscriptions SET status='active' WHERE id = (SELECT subscription_id FROM instances WHERE subdomain='wstrz')`);
    expect((await go('migrate', false)).changed).toBe(2);
    h.clock.advanceDays(61);
    const fileBefore = await readFile(fileOf('stoppy2'), 'utf8');
    const expired = await go('expire', false, h.clock.now());
    expect(expired.changed).toBe(2);
    expect(await row('stoppy2')).toMatchObject({ legacy_host: null, legacy_until: null, canonical_host: 'stoppy2.glucarehub.com' });
    expect(await readFile(fileOf('stoppy2'), 'utf8')).toBe(fileBefore);
    expect(await readFile(fileOf('wstrz'), 'utf8')).not.toContain('ns-wstrz-legacy');
  });

  it('rollback odrzuca legacy spoza etykiety instancji i spoza LEGACY_BASE_DOMAIN', async () => {
    await running('anna');
    const until = new Date(h.clock.now().getTime() + 60 * DAY);
    await h.ctx.db.query(
      `UPDATE instances SET canonical_host=$2, legacy_host=$3, legacy_until=$4 WHERE subdomain=$1`,
      ['anna', 'anna.glucarehub.com', 'evil.old.example', until],
    );
    await writer().writeRoute('anna', { legacyHost: 'anna-gh.old.example' });
    const before = await readFile(fileOf('anna'), 'utf8');
    const c = { ...cfg(), legacyBaseDomain: 'old.example', legacyHostSuffix: '-gh' };
    const rolled = await runDomainCutover({ db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'rollback', allConfirmed: true, except: ['__out_of_cutover__'] });
    expect(rolled).toMatchObject({ changed: 0, skipped: 1 });
    expect(await readFile(fileOf('anna'), 'utf8')).toBe(before);
    expect((await row('anna')).legacy_host).toBe('evil.old.example');
  });

  it('--renotify po failed czyści znacznik i klucz, a sent zostawia', async () => {
    await running('anna');
    await new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('anna');
    const c = { ...cfg(), legacyBaseDomain: 'old.example', legacyHostSuffix: '-gh' };
    await runDomainCutover({ db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'migrate', allConfirmed: true, except: ['__out_of_cutover__'] });
    await runDomainCutover({ db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'notify', allConfirmed: true, except: ['__out_of_cutover__'] });
    const id = (await h.ctx.db.query(`SELECT id FROM instances WHERE subdomain='anna'`)).rows[0].id as string;
    await h.ctx.db.query(`UPDATE email_outbox SET status='failed', last_error='smtp down' WHERE dedupe_key=$1`, [`domain-moved:${id}`]);
    expect((await runDomainCutover({ db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'notify', allConfirmed: true, except: ['__out_of_cutover__'] })).notified).toBe(0);
    const again = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'notify', renotify: true,
      allConfirmed: true, except: ['__out_of_cutover__'],
    } as Parameters<typeof runDomainCutover>[0]);
    expect(again.notified).toBe(1);
    const queued = (await h.ctx.db.query(`SELECT status FROM email_outbox WHERE dedupe_key=$1`, [`domain-moved:${id}`])).rows;
    expect(queued).toEqual([{ status: 'pending' }]);
    await h.ctx.db.query(`UPDATE email_outbox SET status='sent', sent_at=$2 WHERE dedupe_key=$1`, [`domain-moved:${id}`, h.clock.now()]);
    const sent = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'notify', renotify: true,
      allConfirmed: true, except: ['__out_of_cutover__'],
    } as Parameters<typeof runDomainCutover>[0]);
    expect(sent.notified).toBe(0);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE dedupe_key=$1 AND status='sent'`, [`domain-moved:${id}`])).rows[0].n).toBe(1);
  });

  it('--renotify nie rusza maila pending ani sending', async () => {
    await running('anna');
    await new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('anna');
    const c = { ...cfg(), legacyBaseDomain: 'old.example', legacyHostSuffix: '-gh' };
    const base = { db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), allConfirmed: true, except: ['__out_of_cutover__'] };
    await runDomainCutover({ ...base, dryRun: false, action: 'migrate' });
    await runDomainCutover({ ...base, dryRun: false, action: 'notify' });
    const id = (await h.ctx.db.query(`SELECT id FROM instances WHERE subdomain='anna'`)).rows[0].id as string;
    for (const status of ['pending', 'sending']) {
      await h.ctx.db.query(`UPDATE email_outbox SET status=$2 WHERE dedupe_key=$1`, [`domain-moved:${id}`, status]);
      const again = await runDomainCutover({ ...base, dryRun: false, action: 'notify', renotify: true });
      expect(again.notified).toBe(0);
      expect((await h.ctx.db.query(`SELECT status FROM email_outbox WHERE dedupe_key=$1`, [`domain-moved:${id}`])).rows).toEqual([{ status }]);
      expect((await row('anna')).domain_notice_sent_at).toBeTruthy();
    }
  });

  it('--apply bez --only i bez --all-confirmed odmawia, dry-run pokazuje pominięte, wykluczona instancja stoi', async () => {
    await running('anna');
    await running('zosiam');
    const old = new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] });
    await old.writeRoute('anna');
    await old.writeRoute('zosiam');
    const annaBefore = await readFile(fileOf('anna'), 'utf8');
    const zosiaBefore = await readFile(fileOf('zosiam'), 'utf8');
    const c = { ...cfg(), legacyBaseDomain: 'old.example', legacyHostSuffix: '-gh', cutoverExclude: [] as string[], reservedSubdomainsExtra: [] as string[] };
    await expect(runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'migrate',
    })).rejects.toThrow(/--only|all-confirmed/);
    expect(await row('anna')).toMatchObject({ canonical_host: null, legacy_host: null, domain_notice_sent_at: null });
    expect(await readFile(fileOf('anna'), 'utf8')).toBe(annaBefore);

    const preview = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: true, action: 'migrate', except: ['zosiam'],
    });
    expect(preview.dryRun).toBe(true);
    expect(preview.excluded).toContain('zosiam');
    expect(preview.excluded).not.toContain('anna');
    expect(preview.changed).toBe(1);
    expect(await readFile(fileOf('zosiam'), 'utf8')).toBe(zosiaBefore);

    const applied = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'migrate',
      only: ['anna', 'zosiam'], except: ['zosiam'],
    });
    expect(applied.excluded).toContain('zosiam');
    expect((await row('anna')).canonical_host).toBe('anna.glucarehub.com');
    expect(await row('zosiam')).toMatchObject({ canonical_host: null, legacy_host: null, domain_notice_sent_at: null });
    expect(await readFile(fileOf('zosiam'), 'utf8')).toBe(zosiaBefore);
    const until = new Date(h.clock.now().getTime() + 60 * DAY);
    await h.ctx.db.query(
      `UPDATE instances SET canonical_host=$2, legacy_host=$3, legacy_until=$4 WHERE subdomain=$1`,
      ['zosiam', 'zosiam.glucarehub.com', 'zosiam-gh.old.example', until],
    );
    const note = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'notify',
      allConfirmed: true, except: ['zosiam'],
    });
    expect(note.notified).toBe(1);
    expect(note.excluded).toContain('zosiam');
    const queued = JSON.stringify((await h.ctx.db.query(`SELECT payload FROM email_outbox`)).rows);
    expect(queued).toContain('anna.glucarehub.com');
    expect(queued).not.toContain('zosiam');
    expect((await row('zosiam')).domain_notice_sent_at).toBeNull();
    expect(await readFile(fileOf('zosiam'), 'utf8')).toBe(zosiaBefore);
    expect((await row('anna')).canonical_host).toBe('anna.glucarehub.com');
  });

  it('writeRoute jednej instancji nie przerywa reszty i podnosi liczbę błędów', async () => {
    await running('anna');
    await running('broken');
    const old = new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] });
    await old.writeRoute('anna');
    await old.writeRoute('broken');
    const brokenBefore = await readFile(fileOf('broken'), 'utf8');
    const real = writer();
    const flaky = {
      readRoute: (sub: string) => real.readRoute(sub),
      render: (sub: string, opts?: { legacyHost?: string | null; primaryHost?: string | null }) => real.render(sub, opts),
      canonicalHost: (sub: string) => real.canonicalHost(sub),
      removeRoute: (sub: string) => real.removeRoute(sub),
      listRoutes: () => real.listRoutes(),
      async writeRoute(sub: string, opts?: { legacyHost?: string | null; primaryHost?: string | null }) {
        if (sub === 'broken') throw new Error('disk full');
        await real.writeRoute(sub, opts);
      },
    };
    const c = { ...cfg(), legacyBaseDomain: 'old.example', legacyHostSuffix: '-gh' };
    const result = await runDomainCutover({
      db: h.ctx.db, writer: flaky, config: c, now: h.clock.now(), dryRun: false, action: 'migrate',
      allConfirmed: true, except: ['zosiam'],
    });
    expect(result.errors).toBe(1);
    expect(result.changed).toBe(1);
    expect((await row('anna')).canonical_host).toBe('anna.glucarehub.com');
    expect(await readFile(fileOf('anna'), 'utf8')).toContain('anna.glucarehub.com');
    expect(await row('broken')).toMatchObject({ canonical_host: null, legacy_host: null });
    expect(await readFile(fileOf('broken'), 'utf8')).toBe(brokenBefore);
  });

  it('suspended i scheduled_deletion są pomijane przy running, w dry-run i apply, z powodem', async () => {
    await running('anna');
    await running('beata');
    await running('cela');
    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended' WHERE id = (SELECT subscription_id FROM instances WHERE subdomain='beata')`);
    await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', delete_after=now() + interval '14 days' WHERE id = (SELECT subscription_id FROM instances WHERE subdomain='cela')`);
    const old = new FileRouteWriter({ dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] });
    for (const sub of ['anna', 'beata', 'cela']) await old.writeRoute(sub);
    const beataBefore = await readFile(fileOf('beata'), 'utf8');
    const celaBefore = await readFile(fileOf('cela'), 'utf8');
    const c = { ...cfg(), legacyBaseDomain: 'old.example', legacyHostSuffix: '-gh' };
    const preview = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: true, action: 'migrate', except: ['zosiam'],
    });
    expect(preview.held).toEqual(expect.arrayContaining([
      { subdomain: 'beata', reason: 'suspended' },
      { subdomain: 'cela', reason: 'scheduled_deletion' },
    ]));
    expect(preview.changed).toBe(1);
    const applied = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'migrate',
      allConfirmed: true, except: ['zosiam'],
    });
    expect(applied.held).toEqual(expect.arrayContaining([
      { subdomain: 'beata', reason: 'suspended' },
      { subdomain: 'cela', reason: 'scheduled_deletion' },
    ]));
    expect((await row('anna')).canonical_host).toBe('anna.glucarehub.com');
    expect(await row('beata')).toMatchObject({ canonical_host: null, legacy_host: null, domain_notice_sent_at: null });
    expect(await row('cela')).toMatchObject({ canonical_host: null, legacy_host: null, domain_notice_sent_at: null });
    expect(await readFile(fileOf('beata'), 'utf8')).toBe(beataBefore);
    expect(await readFile(fileOf('cela'), 'utf8')).toBe(celaBefore);
    expect((await h.ctx.db.query(`SELECT status FROM instances WHERE subdomain='beata'`)).rows[0].status).toBe('running');
    const note = await runDomainCutover({
      db: h.ctx.db, writer: writer(), config: c, now: h.clock.now(), dryRun: false, action: 'notify',
      allConfirmed: true, except: ['zosiam'],
    });
    expect(note.notified).toBe(1);
    expect(note.held.map((x) => x.subdomain).sort()).toEqual(['beata', 'cela']);
    const queued = JSON.stringify((await h.ctx.db.query(`SELECT payload FROM email_outbox`)).rows);
    expect(queued).toContain('anna');
    expect(queued).not.toContain('beata');
    expect(queued).not.toContain('cela');
  });
});
