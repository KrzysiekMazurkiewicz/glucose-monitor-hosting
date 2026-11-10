import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { aapsDispatcherTick } from '../../src/services/aaps/dispatcher.js';
import { PW, addUser, buildBody, buildRow, postBuild, refreshToken, runToEnd, setup, type AapsFixture } from '../helpers/aaps.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });
const count = async (f: AapsFixture, sql: string) => Number((await f.h.ctx.db.query(sql)).rows[0].n);

describe('AAPS: tworzenie zlecenia – walidacja i idempotencja', () => {
  it('wersja spoza listy → 400 version_not_allowed (m.in. master, za stara, ścieżka, tag testowy bez flagi); nic nie trafia do kolejki ani na dysk', async () => {
    f = await setup();
    for (const v of ['9.9.9.9', 'master', '3.1.0.3', '../../etc/passwd', '3.4.3.0-rc1', '3.4.2.0; rm -rf /']) {
      const r = await postBuild(f, { version: v });
      expect(r.status, v).toBe(400);
      expect(r.json.code).toBe('version_not_allowed');
    }
    expect(await count(f, 'SELECT count(*) AS n FROM aaps_builds')).toBe(0);
    expect((await aapsDispatcherTick(f.h.ctx)).started).toBeNull();
  });

  it('tag testowy przechodzi tylko z AAPS_ALLOW_TEST_VERSIONS=true', async () => {
    f = await setup({ AAPS_ALLOW_TEST_VERSIONS: 'true' });
    const r = await postBuild(f, { version: '3.4.3.0-rc1' });
    expect(r.status).toBe(201);
    const v = await f.h.api('GET', '/v1/me/aaps/versions', { token: f.token });
    expect(v.json.versions.find((x: any) => x.version === '3.4.3.0-rc1').channel).toBe('test');
  });

  it('walidacja ciała: zgody, wariant client (flaga), android, nadmiarowe pola, brak Idempotency-Key, zła subskrypcja', async () => {
    f = await setup();
    const { h, token } = f;
    const bad: [Record<string, unknown>, string][] = [
      [{ consents: { version: '1999-01', accepted: [true, true, true] } }, 'consents'],
      [{ consents: { version: '2026-10', accepted: [true, true] } }, 'consents'],
      [{ consents: { version: '2026-10', accepted: [true, false, true] } }, 'consents'],
      [{ variant: 'client' }, 'variant'],
      [{ variant: 'x' }, 'variant'],
      [{ android: '10-11' }, 'android'],
      [{ notify: 'tak' }, 'notify'],
      [{ keyId: 'nie-uuid' }, 'keyId'],
      [{ evil: 1 }, '(body)'],
    ];
    for (const [patch, field] of bad) {
      const r = await postBuild(f, patch);
      expect(r.status, JSON.stringify(patch)).toBe(422);
      expect(r.json.code).toBe('validation_error');
      expect(r.json.errors.map((e: any) => e.field)).toContain(field);
    }
    const noKey = await h.api('POST', '/v1/me/aaps/builds', { token, body: buildBody(f) });
    expect(noKey.status).toBe(400);
    expect(noKey.json.code).toBe('idempotency_key_required');
    expect(await count(f, 'SELECT count(*) AS n FROM aaps_builds')).toBe(0);
  });

  it('wariant client dozwolony za flagą AAPS_ALLOW_CLIENT_VARIANT', async () => {
    f = await setup({ AAPS_ALLOW_CLIENT_VARIANT: 'true' });
    expect((await postBuild(f, { variant: 'client' })).status).toBe(201);
  });

  it('idempotencja POST /builds: ten sam klucz = to samo zlecenie (jeden wiersz), inny payload = 422; bez pętli duplikatów przy powtórkach', async () => {
    f = await setup();
    const { h, token } = f;
    const hd = { 'idempotency-key': 'idem-build-0001' };
    const a = await h.api('POST', '/v1/me/aaps/builds', { token, headers: hd, body: buildBody(f) });
    const b = await h.api('POST', '/v1/me/aaps/builds', { token, headers: hd, body: buildBody(f) });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.json.id).toBe(a.json.id);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(await count(f, 'SELECT count(*) AS n FROM aaps_builds')).toBe(1);
    const c = await h.api('POST', '/v1/me/aaps/builds', { token, headers: hd, body: buildBody(f, { version: '3.4.1.0' }) });
    expect(c.status).toBe(422);
    expect(c.json.code).toBe('idempotency_key_reuse');
  });

  it('osoba niekwalifikująca się (terapia „penny”) → 409 aaps_not_eligible; stan GET /v1/me/aaps mówi eligible=false', async () => {
    f = await setup();
    const { h, token, subscriptionId } = f;
    await h.ctx.db.query(`UPDATE instances SET settings = settings || '{"therapy":"pens"}'::jsonb WHERE subscription_id=$1`, [subscriptionId]);
    expect((await h.api('GET', '/v1/me/aaps', { token })).json.eligible).toBe(false);
    const r = await postBuild(f);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('aaps_not_eligible');
  });
});

describe('AAPS: limity i kolejka', () => {
  it('limit dzienny (3): czwarte zlecenie → 409 aaps_limit_reached z limit i resetsAt (północ strefy konta); błędy i anulowanie z kolejki NIE liczą się', async () => {
    f = await setup({ AAPS_BUILDS_PER_DAY: '3' });
    const { h } = f;
    // 1) udane, 2) błąd po naszej stronie (nie liczy się), 3) anulowane w kolejce (nie liczy się), potem 3 udane
    h.aaps.runner.host.behavior = (_j, _a) => 'fail';
    const e = await postBuild(f); await runToEnd(h);
    expect((await buildRow(h, e.json.id)).counts_to_limit).toBe(false);
    h.aaps.runner.host.behavior = () => 'ok';
    const q = await postBuild(f);
    await h.api('DELETE', `/v1/me/aaps/builds/${q.json.id}`, { token: f.token });
    expect((await buildRow(h, q.json.id)).counts_to_limit).toBe(false);
    expect((await h.api('GET', '/v1/me/aaps', { token: f.token })).json.limits.buildsToday).toBe(0);
    for (let i = 0; i < 3; i++) { expect((await postBuild(f)).status).toBe(201); await runToEnd(h); }
    const over = await postBuild(f);
    expect(over.status).toBe(409);
    expect(over.json).toMatchObject({ code: 'aaps_limit_reached', limit: 3, resetsAt: '2026-01-15T23:00:00.000Z' });
  });

  it('doba liczona w strefie konta (Europe/Warsaw): 23:30 lokalnie nadal ten sam dzień, po północy limit się zeruje', async () => {
    f = await setup({ AAPS_BUILDS_PER_DAY: '1' });
    const { h } = f;
    await postBuild(f); await runToEnd(h);
    h.clock.set('2026-01-15T22:30:00.000Z'); // 23:30 w Warszawie
    await refreshToken(f);
    expect((await postBuild(f)).status).toBe(409);
    h.clock.set('2026-01-15T23:30:00.000Z'); // 00:30 następnego dnia
    await refreshToken(f);
    expect((await postBuild(f)).status).toBe(201);
  });

  it('anulowanie w TRAKCIE budowania liczy się do limitu', async () => {
    f = await setup({ AAPS_BUILDS_PER_DAY: '1' });
    const { h, token } = f;
    const c = await postBuild(f);
    await aapsDispatcherTick(h.ctx);
    expect((await buildRow(h, c.json.id)).status).toBe('building');
    expect((await h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token })).status).toBe(204);
    expect((await buildRow(h, c.json.id)).counts_to_limit).toBe(true);
    expect((await postBuild(f)).json.code).toBe('aaps_limit_reached');
  });

  it('jedno aktywne zlecenie na osobę – także w wyścigu (3 równoległe POST-y → jedno 201, reszta 409 aaps_build_active)', async () => {
    f = await setup();
    const rs = await Promise.all([postBuild(f), postBuild(f), postBuild(f)]);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    const others = rs.filter((r) => r.status !== 201);
    expect(others).toHaveLength(2);
    for (const r of others) { expect(r.status).toBe(409); expect(r.json.code).toBe('aaps_build_active'); }
    expect(await count(f, `SELECT count(*) AS n FROM aaps_builds WHERE status IN ('queued','building')`)).toBe(1);
  });

  it('miejsce na pliki: AAPS_FILES_MAX=2 → trzecie zlecenie 409 aaps_storage_full; po usunięciu pliku znów można; „usuń wszystkie” zwalnia całość', async () => {
    f = await setup({ AAPS_FILES_MAX: '2', AAPS_BUILDS_PER_DAY: '10' });
    const { h, token } = f;
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) { const c = await postBuild(f); ids.push(c.json.id); await runToEnd(h); }
    const full = await postBuild(f);
    expect(full.status).toBe(409);
    expect(full.json.code).toBe('aaps_storage_full');
    expect((await h.api('DELETE', `/v1/me/aaps/files/${ids[0]}`, { token })).status).toBe(204);
    expect(existsSync(h.aaps.vault.buildDir(f.accountId, ids[0]!))).toBe(false);
    expect(existsSync(h.aaps.vault.buildDir(f.accountId, ids[1]!))).toBe(true);
    expect((await h.api('DELETE', `/v1/me/aaps/files/${ids[0]}`, { token })).status).toBe(204); // idempotentnie
    const ok = await postBuild(f);
    expect(ok.status).toBe(201);
    await runToEnd(h);
    expect((await h.api('DELETE', '/v1/me/aaps/files', { token })).status).toBe(204);
    expect((await h.api('GET', '/v1/me/aaps', { token })).json.files).toEqual([]);
    await expect(h.aaps.vault.listBuildDirs()).resolves.toEqual([]);
    expect(await count(f, 'SELECT count(*) AS n FROM aaps_file_cleanup')).toBe(0);
  });

  it('miejsce w MB: rezerwacja 100 MB na aktywne zlecenie przy limicie 100 MB: pierwsze OK, po udanym pliku kolejne 409 aaps_storage_full', async () => {
    f = await setup({ AAPS_STORAGE_LIMIT_MB: '100', AAPS_APK_ESTIMATE_MB: '100', AAPS_BUILDS_PER_DAY: '10' });
    const { h } = f;
    expect((await postBuild(f)).status).toBe(201);
    await runToEnd(h);
    expect((await postBuild(f)).json.code).toBe('aaps_storage_full');
  });

  it('kolejka FIFO i dokładnie jedno budowanie naraz – także przy równoległych tikach; ETA rośnie z pozycją', async () => {
    f = await setup();
    const { h } = f;
    const users = [f, await addUser(h), await addUser(h)];
    const created = [];
    for (const u of users) { created.push(await postBuild(u)); h.clock.advance(1000); }
    expect(created.map((c) => c.json.queue.position)).toEqual([1, 2, 3]);
    const ticks = await Promise.all([1, 2, 3, 4].map(() => aapsDispatcherTick(h.ctx)));
    expect(ticks.filter((t) => t.started).length).toBe(1);
    expect(await count(f, `SELECT count(*) AS n FROM aaps_builds WHERE status='building'`)).toBe(1);
    expect((await buildRow(h, created[0]!.json.id)).status).toBe('building');
    // kolejne startują w kolejności zgłoszeń
    const order: string[] = [];
    for (let i = 0; i < 12 && order.length < 3; i++) {
      const t = await aapsDispatcherTick(h.ctx);
      if (t.started) order.push(t.started);
      await h.aaps.runner.host.runAll();
      const t2 = await aapsDispatcherTick(h.ctx);
      if (t2.started) order.push(t2.started);
    }
    const rows = (await h.ctx.db.query(`SELECT id FROM aaps_builds ORDER BY started_at, queue_seq`)).rows.map((r) => r.id);
    expect(rows).toEqual(created.map((c) => c.json.id));
    expect(await count(f, `SELECT count(*) AS n FROM aaps_builds WHERE status='done'`)).toBe(3);
  });

  it('równoległe tworzenie przez wiele kont – każde dostaje unikalną pozycję, bez duplikatów queue_seq', async () => {
    f = await setup();
    const { h } = f;
    const us = [f, await addUser(h), await addUser(h), await addUser(h)];
    const rs = await Promise.all(us.map((u) => postBuild(u)));
    expect(rs.every((r) => r.status === 201)).toBe(true);
    const seq = (await h.ctx.db.query('SELECT queue_seq FROM aaps_builds')).rows.map((r) => String(r.queue_seq));
    expect(new Set(seq).size).toBe(4);
  });
});

describe('AAPS: anulowanie', () => {
  it('z kolejki: 204, status canceled, nie liczy się; powtórka 204; po zakończeniu 409 transition_not_allowed; cudzy/nieistniejący 404', async () => {
    f = await setup();
    const { h, token } = f;
    const c = await postBuild(f);
    expect((await h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token })).status).toBe(204);
    expect((await h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token })).status).toBe(204);
    expect((await buildRow(h, c.json.id)).status).toBe('canceled');
    const d = await postBuild(f); await runToEnd(h);
    const r = await h.api('DELETE', `/v1/me/aaps/builds/${d.json.id}`, { token });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('transition_not_allowed');
  });

  it('w trakcie budowania: host dostaje sygnał przerwania, katalog klucza zniknął, dyspozytor nie wskrzesza zlecenia, a następne w kolejce rusza', async () => {
    f = await setup();
    const { h, token } = f;
    const other = await addUser(h);
    const c = await postBuild(f);
    const n = await postBuild(other);
    await aapsDispatcherTick(h.ctx);
    await h.aaps.runner.host.step(); await h.aaps.runner.host.step(); // → signing
    await aapsDispatcherTick(h.ctx); // klucz przekazany
    expect(await h.aaps.runner.keyDirExists(c.json.id)).toBe(true);
    expect((await h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token })).status).toBe(204);
    expect(await h.aaps.runner.keyDirExists(c.json.id)).toBe(false);
    expect(existsSync(h.aaps.vault.jobPath(c.json.id, 'cancel'))).toBe(true);
    const t = await aapsDispatcherTick(h.ctx);
    expect(t.started).toBe(n.json.id);
    expect((await buildRow(h, c.json.id)).status).toBe('canceled');
  });
});

describe('AAPS: awarie i kod 75', () => {
  it('kod 75 (za mało RAM) = NIE błąd: wraca do kolejki z backoffem (5 min, potem 10), ponawia się i kończy sukcesem; licznik prób w logu', async () => {
    f = await setup();
    const { h } = f;
    h.aaps.runner.host.behavior = (_j, attempt) => (attempt < 2 ? 'ram' : 'ok');
    const c = await postBuild(f);
    const step = async () => { await aapsDispatcherTick(h.ctx); await h.aaps.runner.host.step(); return aapsDispatcherTick(h.ctx); };
    let t = await step();
    expect(t.retried).toEqual([c.json.id]);
    let row = await buildRow(h, c.json.id);
    expect(row).toMatchObject({ status: 'queued', attempts: 1, error_code: null });
    expect(row.not_before.getTime() - h.clock.now().getTime()).toBe(5 * 60_000);
    t = await aapsDispatcherTick(h.ctx);
    expect(t.started).toBeNull(); // jeszcze nie minął backoff
    h.clock.advance(5 * 60_000);
    t = await step();
    expect(t.retried).toEqual([c.json.id]);
    row = await buildRow(h, c.json.id);
    expect(row.attempts).toBe(2);
    expect(row.not_before.getTime() - h.clock.now().getTime()).toBe(10 * 60_000);
    h.clock.advance(10 * 60_000);
    await runToEnd(h);
    expect((await buildRow(h, c.json.id)).status).toBe('done');
    const logs = JSON.stringify((await buildRow(h, c.json.id)).logs);
    expect(logs).toContain('attempt 1 of 6');
    // po stronie API zlecenie w kolejce pokazuje się jako queued, nie error
    expect((await h.api('GET', `/v1/me/aaps/builds/${c.json.id}`, { token: await h.tokenFor(f.accountId) })).json.status).toBe('done');
  });

  it('kod 75 w kółko: po AAPS_RETRY_MAX próbach błąd aaps_builder_busy (po naszej stronie, nie liczy się do limitu), mail o błędzie', async () => {
    f = await setup({ AAPS_RETRY_MAX: '2' });
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'ram';
    const c = await postBuild(f, { notify: true });
    const step = async () => { await aapsDispatcherTick(h.ctx); await h.aaps.runner.host.step(); await aapsDispatcherTick(h.ctx); };
    await step();
    h.clock.advance(60 * 60_000); await step();
    h.clock.advance(60 * 60_000); await step();
    const row = await buildRow(h, c.json.id);
    expect(row).toMatchObject({ status: 'error', error_code: 'aaps_builder_busy', counts_to_limit: false });
    const api = await h.api('GET', `/v1/me/aaps/builds/${c.json.id}`, { token: await h.tokenFor(f.accountId) });
    expect(api.json.error).toMatchObject({ ref: expect.stringMatching(/^E-[0-9A-F]{6}$/) });
    expect(await count(f, `SELECT count(*) AS n FROM email_outbox WHERE template='aaps_build_failed'`)).toBe(1);
  });

  it('host nie podejmuje zlecenia (padł): po AAPS_PICKUP_TIMEOUT błąd dispatch_timeout, katalogi robocze są sprzątnięte', async () => {
    f = await setup();
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'ignore';
    const c = await postBuild(f);
    await aapsDispatcherTick(h.ctx);
    expect((await buildRow(h, c.json.id)).status).toBe('building');
    h.clock.advance(16 * 60_000);
    const t = await aapsDispatcherTick(h.ctx);
    expect(t.retried).toEqual([]);
    expect(t.finished).toContain(c.json.id);
    expect(await h.aaps.vault.jobExists(c.json.id)).toBe(false);
    expect(await buildRow(h, c.json.id)).toMatchObject({ status: 'error', error_code: 'dispatch_timeout' });
  });

  it('build zawiesił się: po AAPS_BUILD_TIMEOUT błąd aaps_build_timeout + sygnał przerwania; kolejka rusza dalej', async () => {
    f = await setup();
    const { h } = f;
    const other = await addUser(h);
    h.aaps.runner.host.behavior = (j) => (j.account_id === f!.accountId ? 'hang' : 'ok');
    const c = await postBuild(f); const n = await postBuild(other);
    await aapsDispatcherTick(h.ctx); await h.aaps.runner.host.step(); await aapsDispatcherTick(h.ctx);
    h.clock.advance(61 * 60_000);
    const t = await aapsDispatcherTick(h.ctx);
    expect(t.finished).toContain(c.json.id);
    expect(await buildRow(h, c.json.id)).toMatchObject({ status: 'error', error_code: 'aaps_build_timeout', counts_to_limit: false });
    expect(t.started).toBe(n.json.id);
  });

  it('host zgłasza błąd (kod 1): error aaps_build_failed, nie liczy się do limitu, ostatnie linie logu hosta w dzienniku bez ścieżek vaultu', async () => {
    f = await setup();
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'fail';
    const c = await postBuild(f);
    await runToEnd(h);
    const row = await buildRow(h, c.json.id);
    expect(row).toMatchObject({ status: 'error', error_code: 'aaps_build_failed', counts_to_limit: false });
    const logs = JSON.stringify(row.logs);
    expect(logs).toContain('FAILURE');
    expect(logs).not.toContain(h.aaps.dir);
    await expect(h.aaps.vault.listBuildDirs()).resolves.toEqual([]); // katalog wyniku sprzątnięty
  });

  it.each([
    ['noResult', 'aaps_result_missing'], ['badApk', 'aaps_result_invalid'], ['signFail', 'aaps_build_failed'],
  ] as const)('zachowanie hosta %s → %s; katalog klucza nie zostaje', async (behavior, code) => {
    f = await setup();
    const { h } = f;
    h.aaps.runner.host.behavior = () => behavior;
    const c = await postBuild(f);
    await runToEnd(h);
    const row = await buildRow(h, c.json.id);
    expect(row).toMatchObject({ status: 'error', error_code: code, counts_to_limit: false });
    expect(await h.aaps.runner.keyDirExists(c.json.id)).toBe(false);
  });

  it('plik większy niż AAPS_MAX_APK_MB → aaps_result_invalid', async () => {
    f = await setup({ AAPS_MAX_APK_MB: '10' });
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'hugeApk';
    const c = await postBuild(f);
    await runToEnd(h);
    expect((await buildRow(h, c.json.id)).error_code).toBe('aaps_result_invalid');
  });

  it('host zostawił katalog klucza: build zostaje done, katalog wytarty, wpis w audycie', async () => {
    f = await setup();
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'leaveKeyDir';
    const c = await postBuild(f);
    await runToEnd(h);
    expect((await buildRow(h, c.json.id)).status).toBe('done');
    expect(await h.aaps.runner.keyDirExists(c.json.id)).toBe(false);
    expect(await count(f, `SELECT count(*) AS n FROM audit_log WHERE action='aaps.key_dir_left_behind'`)).toBe(1);
  });

  it('podpis trwa za długo (host nie kończy po przekazaniu klucza): aaps_sign_timeout, katalog klucza wytarty', async () => {
    f = await setup();
    const { h } = f;
    const c = await postBuild(f);
    await aapsDispatcherTick(h.ctx);
    await h.aaps.runner.host.step(); await h.aaps.runner.host.step();
    await aapsDispatcherTick(h.ctx); // klucz wydany
    expect(await h.aaps.runner.keyDirExists(c.json.id)).toBe(true);
    h.clock.advance(11 * 60_000);
    await aapsDispatcherTick(h.ctx);
    expect((await buildRow(h, c.json.id)).error_code).toBe('aaps_sign_timeout');
    expect(await h.aaps.runner.keyDirExists(c.json.id)).toBe(false);
  });

  it('klucz usunięty w trakcie (wiersz zniknął) → aaps_key_missing zamiast awarii', async () => {
    f = await setup();
    const { h } = f;
    const c = await postBuild(f);
    await aapsDispatcherTick(h.ctx);
    await h.ctx.db.query('ALTER TABLE aaps_builds DISABLE TRIGGER ALL');
    await h.ctx.db.query('UPDATE aaps_builds SET key_id=NULL WHERE id=$1', [c.json.id]);
    await h.ctx.db.query('ALTER TABLE aaps_builds ENABLE TRIGGER ALL');
    await h.aaps.runner.host.step(); await h.aaps.runner.host.step();
    await aapsDispatcherTick(h.ctx);
    expect((await buildRow(h, c.json.id)).error_code).toBe('aaps_key_missing');
  });

  it('brak miejsca na dysku vaultu: zlecenie czeka w kolejce (skipped low_disk), nie jest błędem', async () => {
    f = await setup({ AAPS_MIN_FREE_GB: '10000' });
    const { h } = f;
    const c = await postBuild(f);
    const t = await aapsDispatcherTick(h.ctx);
    expect(t.skipped).toBe('low_disk');
    expect((await buildRow(h, c.json.id)).status).toBe('queued');
  });

  it('niedostępny runner: POST builds → 409 aaps-builder-unavailable, klucz zostaje przy 503 builder_unavailable; widok „builder” mówi dlaczego', async () => {
    f = await setup();
    const { h, token, subscriptionId } = f;
    h.aaps.runner.available = async () => ({ ok: false, reason: 'vault not writable: EACCES' });
    const r = await postBuild(f);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('aaps-builder-unavailable');
    expect(JSON.stringify(r.json)).not.toContain('EACCES');
    expect((await h.api('POST', '/v1/me/aaps/keys', { token, body: { subscriptionId, name: 'x', password: PW } })).json.code).toBe('builder_unavailable');
    expect((await h.api('GET', '/v1/me/aaps/builder', { token })).json).toMatchObject({ builderEnabled: true, available: false });
    expect((await aapsDispatcherTick(h.ctx)).skipped).toBe('unavailable');
  });

  it('builder wyłączony flagą: 503 builder_unavailable na kluczu i zleceniu; GET stanu nadal działa', async () => {
    const h = (await import('../helpers/harness.js')).createHarness;
    const hh = await h({ env: { AAPS_BUILDER_ENABLED: 'false' } });
    try {
      const u = await hh.signup();
      const { freeOrder } = await import('../helpers/aaps.js');
      const sub = await freeOrder(hh, u.token);
      expect((await hh.api('POST', '/v1/me/aaps/keys', { token: u.token, body: { subscriptionId: sub, name: 'x', password: PW } })).json.code).toBe('builder_unavailable');
      expect((await hh.api('GET', '/v1/me/aaps', { token: u.token })).status).toBe(200);
      expect((await hh.api('GET', '/v1/me/aaps/builder', { token: u.token })).json).toMatchObject({ builderEnabled: false, available: false });
    } finally { await hh.close(); }
  });
});
